// Beat-level chord accuracy against fixture truth. Pure; used by tests and scripts.
import type { Chord } from '../types';
import type { ChordTruth } from '../fixtures/synth';
import { chordAt } from '../analysis/chords/chords';

export function chordAccuracy(chords: Chord[], truth: ChordTruth[]): number {
  if (!truth.length) return 1;
  let ok = 0;
  for (const t of truth) {
    const c = chordAt(chords, t.tick);
    if (c && c.root === t.root && c.quality === t.quality) ok++;
  }
  return ok / truth.length;
}
