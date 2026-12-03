import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const file = { name: 'rock.mid', mimeType: 'audio/midi', buffer: readFileSync('tests/fixtures/synthetic/rock-a-minor.medium.mid') };
const records = (page: Page) => page.evaluate(async () => (await (window as any).tabForge.feedback.store.all()) as any[]);

async function open(page: Page) {
  await page.setInputFiles('#file-input', file);
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.section-row').first()).toBeVisible();
}

test('M5: votes and corrections persist, export/import round-trips, A/B and listening labels are recorded', async ({ page }) => {
  await page.goto('/');
  await open(page);

  // Vote on a section and on the lead part; reassign a range.
  await page.locator('.section-row button.vote[data-verdict=good]').first().click();
  await page.locator('button.vote[data-vote="part:lead"][data-verdict=bad]').click();
  await page.fill('#re-from', '1');
  await page.fill('#re-to', '2');
  await page.click('#re-lead');
  await expect.poll(async () => (await records(page)).length).toBeGreaterThanOrEqual(3);
  const kinds = (await records(page)).map((r) => r.kind).sort();
  expect(kinds).toEqual(expect.arrayContaining(['vote', 'vote', 'correction']));
  const corrections = await page.evaluate(() => Object.keys((window as any).tabForge.state.settings.corrections).length);
  expect(corrections).toBeGreaterThan(0);

  // Reload: the same song brings back the note moves and the votes.
  await page.reload();
  await open(page);
  await expect.poll(() => page.evaluate(() => Object.keys((window as any).tabForge.state.settings.corrections).length)).toBe(corrections);
  await expect(page.locator('button.vote[data-vote="part:lead"][data-verdict=bad]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.section-row button.vote[data-verdict=good]').first()).toHaveAttribute('aria-pressed', 'true');

  // A/B compare on the first section: pick B and check it is recorded.
  await page.evaluate(() => (window as any).tabForge.feedback.openAb((window as any).tabForge.state.result.separation.sections[0].id));
  await expect(page.locator('#ab-dialog')).toBeVisible();
  await page.click('#ab-dialog [data-play=A]');
  await page.click('#ab-dialog button[value=B]');
  await expect.poll(async () => (await records(page)).filter((r) => r.verdict === 'preferred_B').length).toBe(1);

  // Labelling mode: call the first line a melody.
  await page.click('#fb-listen');
  await expect(page.locator('#listen-dialog')).toBeVisible();
  await page.click('#listen-dialog [data-label=lead]');
  await page.click('#listen-dialog button[value=done]');
  await expect.poll(async () => (await records(page)).filter((r) => r.kind === 'listen').length).toBe(1);

  // Export, clear, import: the same records come back.
  const before = await records(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#fb-export')]);
  const exported = JSON.parse(readFileSync((await download.path())!, 'utf8'));
  expect(exported.format).toBe('tabforge-feedback');
  expect(exported.records).toHaveLength(before.length);
  await page.click('#fb-clear');
  await page.click('#fb-clear');
  await expect.poll(async () => (await records(page)).length).toBe(0);
  await page.setInputFiles('#fb-import', { name: 'fb.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) });
  await expect.poll(async () => (await records(page)).length).toBe(before.length);
  const sortById = (xs: any[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));
  expect(sortById(await records(page))).toEqual(sortById(before));
});
