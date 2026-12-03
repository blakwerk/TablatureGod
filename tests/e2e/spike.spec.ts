import { test, expect } from '@playwright/test';

test('S1: two-track tab renders and plays', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#at svg').first()).toBeVisible({ timeout: 30000 });
  await page.waitForFunction(() => (window as any).tfApi?.isReadyForPlayback === true, null, { timeout: 30000 });
  await page.click('#play');
  await page.waitForFunction(() => (window as any).tfApi.tickPosition > 0, null, { timeout: 15000 });
});
