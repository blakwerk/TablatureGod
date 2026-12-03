// Denoise stage 2: repetition-based filters run per part after separation (roadmap 5.8).
// Subtractive only: they return notes to remove (reason-coded) and never add, move or re-pitch notes. Pure.
import { Matrix, SVD } from 'ml-matrix';
import type { Bar, Note, ReasonCode } from '../../types';
import type { Stage2Config } from '../../config';
import { barIndexAt } from '../time';

export type Removals = Map<string, ReasonCode>;

const SLOTS_PER_BEAT = 12; // covers 16ths and triplets

function barKeyed(notes: Note[], bars: Bar[], ppq: number) {
  const perBar: Map<string, Note[]>[] = bars.map(() => new Map());
  for (const n of notes) {
    if (n.removedBy) continue;
    const b = barIndexAt(bars, n.onsetTicks);
    const slot = Math.round(((n.onsetTicks - bars[b].startTick) / ppq) * SLOTS_PER_BEAT);
    const key = `${slot}:${n.pitch}`;
    const m = perBar[b];
    if (!m.has(key)) m.set(key, []);
    m.get(key)!.push(n);
  }
  return perBar;
}

/** Notes that appear in a minority of strongly repeating bars at the same position, and are quiet or short. */
export function selfSimilarityFilter(notes: Note[], bars: Bar[], ppq: number, cfg: Stage2Config['selfSimilarity']): Removals {
  const out: Removals = new Map();
  const perBar = barKeyed(notes, bars, ppq);
  const keys = perBar.map((m) => new Set(m.keys()));
  const jaccard = (a: Set<string>, b: Set<string>) => {
    if (!a.size && !b.size) return 0;
    let inter = 0;
    for (const k of a) if (b.has(k)) inter++;
    return inter / (a.size + b.size - inter);
  };
  for (let b = 0; b < bars.length; b++) {
    if (!keys[b].size) continue;
    const similar: number[] = [];
    for (let o = 0; o < bars.length; o++) {
      if (o !== b && bars[o].numerator === bars[b].numerator && jaccard(keys[b], keys[o]) >= cfg.barSimilarityThreshold) similar.push(o);
    }
    if (similar.length < cfg.minRepeats) continue;
    for (const [key, ns] of perBar[b]) {
      const share = similar.filter((o) => keys[o].has(key)).length / similar.length;
      if (share >= cfg.minorityFraction) continue;
      for (const n of ns) {
        if (n.velocity < cfg.lowVelocity || n.durationTicks < cfg.shortBeats * ppq) out.set(n.id, 'repetition_outlier');
      }
    }
  }
  return out;
}

export interface SvdOptions {
  protectedIds?: ReadonlySet<string>;
}

/** Low-rank (SVD) filter: removes notes whose cell is weak in the rank-k reconstruction. Experimental. */
export function svdFilter(notes: Note[], bars: Bar[], ppq: number, cfg: Stage2Config['svd'], opts: SvdOptions = {}): Removals {
  const out: Removals = new Map();
  const active = notes.filter((n) => !n.removedBy);
  if (active.length === 0 || bars.length < 2) return out;
  const lo = Math.min(...active.map((n) => n.pitch));
  const hi = Math.max(...active.map((n) => n.pitch));
  const pitches = hi - lo + 1;
  const step = ppq / 4;
  const maxSteps = Math.max(...bars.map((b) => Math.ceil((b.endTick - b.startTick) / step)));
  const cols = pitches * maxSteps;
  const m = Matrix.zeros(bars.length, cols);
  const cell = (n: Note) => {
    const b = barIndexAt(bars, n.onsetTicks);
    const s = Math.min(maxSteps - 1, Math.round((n.onsetTicks - bars[b].startTick) / step));
    return { row: b, col: (n.pitch - lo) * maxSteps + s };
  };
  for (const n of active) {
    const { row, col } = cell(n);
    const v = (n.velocity / 127) * Math.min(1, n.durationTicks / ppq);
    m.set(row, col, m.get(row, col) + v);
  }
  const svd = new SVD(m, { autoTranspose: true });
  const sv = svd.diagonal;
  const total = sv.reduce((s, x) => s + x * x, 0);
  let k = 0;
  let acc = 0;
  while (k < sv.length && acc / total < cfg.energy) {
    acc += sv[k] * sv[k];
    k++;
  }
  k = Math.max(cfg.minK, Math.min(cfg.maxK, k, sv.length));
  const U = svd.leftSingularVectors.subMatrix(0, bars.length - 1, 0, k - 1);
  const V = svd.rightSingularVectors.subMatrix(0, cols - 1, 0, k - 1);
  const S = Matrix.diag(sv.slice(0, k));
  const recon = U.mmul(S).mmul(V.transpose());
  const max = m.max();
  const tau = cfg.tau * max;
  for (const n of active) {
    if (opts.protectedIds?.has(n.id)) continue;
    const { row, col } = cell(n);
    if (recon.get(row, col) < tau) out.set(n.id, 'svd_low_energy');
  }
  return out;
}
