import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const state = (page: Page) => page.evaluate(() => {
  const s = (window as any).tabForge.state;
  return { noteRects: s.noteRects, staffRects: s.staffRects, picked: s.picked as string[], assignments: s.result.separation.assignments };
});

async function open(page: Page) {
  await page.goto('/');
  await page.setInputFiles('#file-input', { name: 'rock.mid', mimeType: 'audio/midi', buffer: readFileSync('tests/fixtures/synthetic/rock-a-minor.medium.mid') });
  await expect(page.locator('#score svg').first()).toBeVisible({ timeout: 30000 });
  await page.waitForFunction(() => (window as any).tabForge.state.noteRects.length > 0, null, { timeout: 30000 });
  return page.locator('#score').boundingBox();
}

test('drag a single note from rhythm to lead', async ({ page }) => {
  const box = (await open(page))!;
  const s = await state(page);
  const n = s.noteRects.find((r: any) => r.track === 0)!;
  const lead = s.staffRects.find((r: any) => r.track === 1 && r.x <= n.x && n.x <= r.x + r.w)!;
  expect(s.assignments[n.id].label).toBe('rhythm');
  await page.mouse.move(box.x + n.x + n.w / 2, box.y + n.y + n.h / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + n.x + 20, box.y + n.y + 20, { steps: 4 });
  await page.mouse.move(box.x + lead.x + lead.w / 2, box.y + lead.y + lead.h / 2, { steps: 8 });
  await expect(page.locator('.overlay .drop-target.lead')).toBeVisible();
  await page.mouse.up();
  await page.waitForFunction((id) => {
    const a = (window as any).tabForge.state.result.separation.assignments[id];
    return a.label === 'lead' && a.source === 'user';
  }, n.id);
});

test('shift-drag a box to pick notes, then drag them all to lead', async ({ page }) => {
  const box = (await open(page))!;
  const s = await state(page);
  const firstBar = s.staffRects.find((r: any) => r.track === 0)!;
  const inBar = s.noteRects.filter((r: any) => r.track === 0 && r.x >= firstBar.x && r.x + r.w <= firstBar.x + firstBar.w);
  expect(inBar.length).toBeGreaterThan(1);
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + firstBar.x + 1, box.y + firstBar.y + 1);
  await page.mouse.down();
  await page.mouse.move(box.x + firstBar.x + firstBar.w - 1, box.y + firstBar.y + firstBar.h - 1, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const picked = (await state(page)).picked;
  expect(picked.length).toBeGreaterThan(1);
  await expect(page.locator('.overlay .note-pick').first()).toBeVisible();
  const grab = inBar[0];
  const lead = s.staffRects.find((r: any) => r.track === 1 && r.bar === firstBar.bar)!;
  await page.mouse.move(box.x + grab.x + grab.w / 2, box.y + grab.y + grab.h / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + lead.x + lead.w / 2, box.y + lead.y + lead.h / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction((ids) => ids.every((id: string) => (window as any).tabForge.state.result.separation.assignments[id].label === 'lead'), picked);
  // the pick survives the re-render, so it can be dragged straight back; R moves it back by keyboard
  await page.waitForFunction(() => (window as any).tabForge.state.picked.length > 1);
  await page.keyboard.press('r');
  await page.waitForFunction((ids) => ids.every((id: string) => (window as any).tabForge.state.result.separation.assignments[id].label === 'rhythm'), picked);
});

test('click opens the note menu; double-click picks the whole chord', async ({ page }) => {
  const box = (await open(page))!;
  const s = await state(page);
  const counts = new Map<string, number>();
  for (const r of s.noteRects) counts.set(r.beatKey, (counts.get(r.beatKey) ?? 0) + 1);
  const chordNote = s.noteRects.find((r: any) => r.track === 0 && counts.get(r.beatKey)! > 1)!;
  const x = box.x + chordNote.x + chordNote.w / 2;
  const y = box.y + chordNote.y + chordNote.h / 2;
  await page.mouse.click(x, y);
  await expect(page.locator('#note-menu')).toBeVisible();
  await expect(page.locator('#note-menu')).toContainText('Move note to lead');
  await page.mouse.click(x, y);
  const picked = (await state(page)).picked;
  expect(picked.length).toBe(counts.get(chordNote.beatKey));
});
