import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('M3: two aligned tabs, confidence, reassignment, and playback modes', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#file-input', { name: 'rock.mid', mimeType: 'audio/midi', buffer: readFileSync('tests/fixtures/synthetic/rock-a-minor.medium.mid') });
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#score')).toContainText('Rhythm');
  await expect(page.locator('#score')).toContainText('Lead');
  await expect(page.locator('.section-row').first()).toBeVisible();
  const before = await page.evaluate(() => (window as any).tabForge.state.result.parts.lead.length);
  // move every note in bars 1-2 to lead
  await page.fill('#re-from', '1');
  await page.fill('#re-to', '2');
  await page.click('#re-lead');
  await page.waitForFunction((b) => (window as any).tabForge.state.result.parts.lead.length > b, before);
  const userCount = await page.evaluate(() => Object.values((window as any).tabForge.state.result.separation.assignments).filter((a: any) => a.source === 'user').length);
  expect(userCount).toBeGreaterThan(0);
  // playback modes
  await page.waitForFunction(() => (window as any).tabForge.player.isReady, null, { timeout: 30000 });
  for (const m of ['rhythm', 'lead', 'both']) await page.click(`#modes button[data-mode=${m}]`);
  await page.click('#modes button[data-mode=original]');
  await expect(page.locator('#score')).toContainText('Original', { timeout: 15000 });
  await page.click('#modes button[data-mode=both]');
  await expect(page.locator('#score')).toContainText('Lead', { timeout: 15000 });
});
