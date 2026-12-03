import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

async function open(page: import('@playwright/test').Page, file = 'pop-g-major.clean.mid') {
  await page.goto('/');
  await page.setInputFiles('#file-input', { name: file, mimeType: 'audio/midi', buffer: readFileSync(`tests/fixtures/synthetic/${file}`) });
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
}

test('M2: key detection with override, chord names, and re-solving on tuning/capo change', async ({ page }) => {
  await open(page);
  await expect(page.locator('#strip')).toContainText('G major');
  await expect(page.locator('#key-chips .chip')).toHaveCount(3);
  await expect(page.locator('#score')).toContainText('Em');
  // manual key
  await page.selectOption('#key-manual', '9:minor');
  await expect(page.locator('#strip')).toContainText('A minor (manual)');
  // capo changes fingering, every position still reproduces its pitch
  await page.selectOption('#capo', '3');
  await page.waitForFunction(() => (window as any).tabForge.state.settings.instrument.capo === 3 && (window as any).tabForge.state.result);
  await page.waitForTimeout(500);
  const ok = await page.evaluate(() => {
    const { result, settings } = (window as any).tabForge.state;
    return result.notes.filter((n: any) => !n.removedBy).every((n: any) => {
      const p = result.positions[n.id];
      return p && settings.instrument.tuning[p.string] + p.fret === n.pitch && p.fret >= 3;
    });
  });
  expect(ok).toBe(true);
  await page.selectOption('#tuning-preset', 'dropD');
  await page.waitForTimeout(800);
  const low = await page.evaluate(() => (window as any).tabForge.state.settings.instrument.tuning[0]);
  expect(low).toBe(38);
  await page.fill('#tuning-text', 'B1 E2 A2 D3 G3 B3 E4');
  await page.click('#tuning-apply');
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as any).tabForge.state.settings.instrument.strings)).toBe(7);
});
