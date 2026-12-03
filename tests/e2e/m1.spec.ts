import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('M1: a fixture imports, renders as tab, and plays', async ({ page }) => {
  await page.goto('/');
  const buffer = readFileSync('tests/fixtures/synthetic/pop-g-major.medium.mid');
  await page.setInputFiles('#file-input', { name: 'pop-g-major.mid', mimeType: 'audio/midi', buffer });
  await expect(page.locator('#strip')).toContainText('bars');
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  await page.waitForFunction(() => (window as any).tabForge.player.isReady, null, { timeout: 30000 });
  await expect(page.locator('#play')).toBeEnabled();
  await page.click('#play');
  await page.waitForFunction(() => (window as any).tabForge.player.api.tickPosition > 0, null, { timeout: 15000 });
  await page.click('#play');
});

test('M1: multi-track files ask which tracks to import', async ({ page }) => {
  await page.goto('/');
  const buffer = readFileSync('tests/fixtures/synthetic/pop-g-major.multitrack.mid');
  await page.setInputFiles('#file-input', { name: 'multi.mid', mimeType: 'audio/midi', buffer });
  await expect(page.locator('#track-dialog')).toBeVisible();
  await page.locator('#track-list input').nth(1).uncheck();
  await page.click('#track-dialog button[value=ok]');
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  const count = await page.evaluate(() => (window as any).tabForge.state.result.notes.length);
  expect(count).toBeGreaterThan(100);
});
