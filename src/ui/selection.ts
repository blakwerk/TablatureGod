// Pure geometry for picking, box-selecting and dragging notes in the rendered tab.
// No DOM here so it can be unit tested; app.ts feeds it rectangles read from alphaTab's bounds lookup.
import type { PartLabel } from '../types';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One drawn notehead (fret number) of one of our notes. A tied note can have several. */
export interface NoteRect extends Rect {
  id: string;
  track: number; // 0 = rhythm, 1 = lead
  beatKey: string; // notes sharing a beatKey sound together (a chord)
}

/** One bar of one staff, used as a drop target. */
export interface StaffRect extends Rect {
  track: number;
  bar: number;
}

export const TRACK_LABEL: Record<number, PartLabel> = { 0: 'rhythm', 1: 'lead' };

export function rectFromPoints(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

export function contains(r: Rect, x: number, y: number, pad = 0): boolean {
  return x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

/** The notehead under the point; with padding, the nearest one whose padded box holds the point. */
export function hitNote(rects: NoteRect[], x: number, y: number, pad = 3): NoteRect | null {
  let best: NoteRect | null = null;
  let bestD = Infinity;
  for (const r of rects) {
    if (!contains(r, x, y, pad)) continue;
    const d = Math.hypot(r.x + r.w / 2 - x, r.y + r.h / 2 - y);
    if (d < bestD) [best, bestD] = [r, d];
  }
  return best;
}

/** Ids of every note with a notehead touching the box, in drawing order, without repeats. */
export function notesInBox(rects: NoteRect[], box: Rect): string[] {
  const seen = new Set<string>();
  for (const r of rects) if (intersects(r, box)) seen.add(r.id);
  return [...seen];
}

/** Ids of every note in the same beat (chord) as the given notehead. */
export function chordOf(rects: NoteRect[], hit: NoteRect): string[] {
  return [...new Set(rects.filter((r) => r.beatKey === hit.beatKey).map((r) => r.id))];
}

/**
 * The staff bar a drop at (x, y) lands on: the bar holding the point, otherwise the vertically
 * nearest bar in the same column within `reach` pixels (so the gap between staves still counts).
 */
export function dropTarget(staves: StaffRect[], x: number, y: number, reach = 30): StaffRect | null {
  let best: StaffRect | null = null;
  let bestD = Infinity;
  for (const s of staves) {
    if (x < s.x || x > s.x + s.w) continue;
    const d = y < s.y ? s.y - y : y > s.y + s.h ? y - (s.y + s.h) : 0;
    if (d < bestD && d <= reach) [best, bestD] = [s, d];
  }
  return best;
}

/** Applies a click on a note to the selection: plain click selects only it, an additive click toggles it. */
export function clickSelect(current: ReadonlySet<string>, ids: string[], additive: boolean): Set<string> {
  if (!additive) return new Set(ids);
  const next = new Set(current);
  const allIn = ids.every((id) => next.has(id));
  for (const id of ids) {
    if (allIn) next.delete(id);
    else next.add(id);
  }
  return next;
}

/** The notes a drag moves: the selection when the grabbed note is part of it, otherwise just the grabbed note(s). */
export function dragSet(current: ReadonlySet<string>, grabbed: string[], additive: boolean): Set<string> {
  if (grabbed.some((id) => current.has(id))) return new Set(current);
  return additive ? new Set([...current, ...grabbed]) : new Set(grabbed);
}
