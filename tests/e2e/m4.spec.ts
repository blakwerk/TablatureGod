import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('M4: presets, profile, density and stage-2 filters update the tab', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#file-input', { name: 'pop.mid', mimeType: 'audio/midi', buffer: readFileSync('tests/fixtures/synthetic/pop-g-major.high.mid') });
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  const count = () => page.evaluate(() => { const r = (window as any).tabForge.state.result; return r.parts.rhythm.length + r.parts.lead.length; });
  const full = await count();
  await page.selectOption('#preset', 'bareBones');
  await page.waitForFunction(() => (window as any).tabForge.state.settings.profile === 'beginner');
  await page.waitForFunction((f) => { const r = (window as any).tabForge.state.result; return r.parts.rhythm.length + r.parts.lead.length < f; }, full);
  await expect(page.locator('#preset')).toHaveValue('bareBones');
  await page.selectOption('#preset', 'playable');
  await page.waitForFunction(() => (window as any).tabForge.state.settings.profile === 'intermediate');
  await page.locator('#density').fill('0.5');
  await page.locator('#density').dispatchEvent('change');
  await page.waitForFunction(() => (window as any).tabForge.state.result.notes.some((n: any) => n.removedBy === 'density_thinned'));
  await page.click('summary:has-text("Cleanup")');
  await page.check('input[data-stage2=selfSimilarity]');
  await page.waitForFunction(() => (window as any).tabForge.state.result.notes.some((n: any) => n.removedBy === 'repetition_outlier'));
  await expect(page.locator('#sidebar')).toContainText('Hard passages');
});
