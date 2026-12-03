import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const state = (page: Page) => page.evaluate(() => {
  const s = (window as any).tabForge.state;
  return { tuning: s.settings.instrument.tuning as number[], preset: s.settings.preset as string, corrections: Object.keys(s.settings.corrections).length };
});

async function download(page: Page, kind: string) {
  await page.click('#export-menu > summary');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click(`[data-export=${kind}]`)]);
  return { name: d.suggestedFilename(), bytes: readFileSync((await d.path())!) };
}

test('M6: full flow from import to exports', async ({ page }) => {
  await page.goto('/');
  // Import a fixture (drag-and-drop path is covered in M1; the picker here).
  await page.setInputFiles('#file-input', { name: 'waltz-d-major.mid', mimeType: 'audio/midi', buffer: readFileSync('tests/fixtures/synthetic/waltz-d-major.medium.mid') });
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#export-menu')).toBeVisible();

  // Change tuning.
  await page.selectOption('#tuning-preset', 'dropD');
  await expect.poll(async () => (await state(page)).tuning[0]).toBe(38);

  // Switch preset.
  await page.selectOption('#preset', 'bareBones');
  await expect.poll(async () => (await state(page)).preset).toBe('bareBones');
  await expect(page.locator('#preset')).toHaveValue('bareBones');

  // Reassign a range.
  await page.fill('#re-from', '3');
  await page.fill('#re-to', '4');
  await page.click('#re-rhythm');
  await expect.poll(async () => (await state(page)).corrections).toBeGreaterThan(0);

  // Vote.
  const vote = page.locator('.section-row button.vote[data-verdict=good]').first();
  await vote.click();
  await expect(vote).toHaveAttribute('aria-pressed', 'true');

  // Export feedback.
  const [fb] = await Promise.all([page.waitForEvent('download'), page.click('#fb-export')]);
  const feedback = JSON.parse(readFileSync((await fb.path())!, 'utf8'));
  expect(feedback.format).toBe('tabforge-feedback');
  expect(feedback.records.map((r: any) => r.kind)).toEqual(expect.arrayContaining(['vote', 'correction']));

  // Tab exports.
  const txt = await download(page, 'ascii');
  expect(txt.name).toBe('waltz-d-major.txt');
  expect(txt.bytes.toString()).toContain('[Rhythm]');
  expect(txt.bytes.toString()).toContain('Tuning: D A D G B E');
  const xml = await download(page, 'musicxml');
  expect(xml.name).toBe('waltz-d-major.musicxml');
  expect(xml.bytes.toString()).toContain('<score-partwise version="4.0">');
  const gp = await download(page, 'gp');
  expect(gp.name).toBe('waltz-d-major.gp');
  expect(gp.bytes.subarray(0, 2).toString()).toBe('PK'); // GP7 files are zip containers

  // Print: the print stylesheet hides the controls.
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('#score svg').first()).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
});

test('M6: usable on a phone-sized screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.setInputFiles('#file-input', { name: 'pop.mid', mimeType: 'audio/midi', buffer: readFileSync('tests/fixtures/synthetic/pop-g-major.clean.mid') });
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(page.locator('#play')).toBeVisible();
});

for (const scheme of ['light', 'dark'] as const)
test(`M6: no serious accessibility violations (axe-core, ${scheme})`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto('/');
  await page.setInputFiles('#file-input', { name: 'pop.mid', mimeType: 'audio/midi', buffer: readFileSync('tests/fixtures/synthetic/pop-g-major.clean.mid') });
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
  const violations = await page.evaluate(async () => {
    // The rendered notation SVG comes from alphaTab and is excluded.
    const res = await (window as any).axe.run({ exclude: [['#score']] }, { resultTypes: ['violations'] });
    return res.violations.filter((v: any) => v.impact === 'serious' || v.impact === 'critical').map((v: any) => `${v.id}: ${v.nodes.slice(0, 3).map((n: any) => n.target.join(' ')).join(', ')}`);
  });
  expect(violations).toEqual([]);
});
