import { describe, expect, it } from 'vitest';
import { chordOf, clickSelect, dragSet, dropTarget, hitNote, notesInBox, rectFromPoints, type NoteRect, type StaffRect } from '../../src/ui/selection';

const note = (id: string, x: number, y: number, track = 0, beatKey = `${track}:0:0:${x}`): NoteRect => ({ id, track, beatKey, x, y, w: 8, h: 10 });

describe('note picking geometry', () => {
  const rects = [note('a', 10, 10, 0, 'b1'), note('b', 10, 22, 0, 'b1'), note('c', 40, 10, 0, 'b2'), note('d', 40, 120, 1, 'b3'), note('c', 70, 10, 0, 'b4')];

  it('hits the notehead under the pointer, with a little slack', () => {
    expect(hitNote(rects, 14, 15)?.id).toBe('a');
    expect(hitNote(rects, 14, 27)?.id).toBe('b');
    expect(hitNote(rects, 20, 15)?.id).toBe('a'); // 2px right of the box, inside the padding
    expect(hitNote(rects, 30, 60)).toBeNull();
  });

  it('box-selects every note touching the box once, even when tied across beats', () => {
    expect(notesInBox(rects, rectFromPoints(80, 0, 0, 40))).toEqual(['a', 'b', 'c']);
    expect(notesInBox(rects, rectFromPoints(35, 100, 60, 140))).toEqual(['d']);
  });

  it('finds the whole chord of a notehead', () => {
    expect(chordOf(rects, rects[1])).toEqual(['a', 'b']);
  });

  it('drops on the staff under the pointer, or the nearest one in the gap', () => {
    const staves: StaffRect[] = [
      { track: 0, bar: 0, x: 0, y: 0, w: 100, h: 50 },
      { track: 1, bar: 0, x: 0, y: 100, w: 100, h: 50 },
      { track: 0, bar: 1, x: 100, y: 0, w: 100, h: 50 },
    ];
    expect(dropTarget(staves, 50, 120)?.track).toBe(1);
    expect(dropTarget(staves, 50, 90)?.track).toBe(1); // in the gap, closer to lead
    expect(dropTarget(staves, 50, 60)?.track).toBe(0);
    expect(dropTarget(staves, 150, 20)?.bar).toBe(1);
    expect(dropTarget(staves, 50, 400)).toBeNull();
  });

  it('click selects, shift-click toggles', () => {
    let sel = clickSelect(new Set(), ['a'], false);
    sel = clickSelect(sel, ['c'], true);
    expect([...sel]).toEqual(['a', 'c']);
    sel = clickSelect(sel, ['a'], true);
    expect([...sel]).toEqual(['c']);
    expect([...clickSelect(sel, ['b'], false)]).toEqual(['b']);
  });

  it('dragging a picked note moves the whole pick; dragging another note moves just that one', () => {
    const sel = new Set(['a', 'b']);
    expect([...dragSet(sel, ['b'], false)]).toEqual(['a', 'b']);
    expect([...dragSet(sel, ['d'], false)]).toEqual(['d']);
    expect([...dragSet(sel, ['d'], true)]).toEqual(['a', 'b', 'd']);
  });
});
