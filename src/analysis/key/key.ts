// Key detection: Krumhansl-Schmuckler on a duration- and velocity-weighted pitch-class histogram (roadmap 5.5). Pure.
import type { KeyCandidate, Note } from '../../types';
import type { KeyConfig } from '../../config';

export interface KeyContext {
  /** Song start and end ticks: notes in the first and last `edgeBeats` beats get extra weight (openings and cadences). */
  startTick?: number;
  endTick?: number;
  ppq?: number;
}

export function pitchClassHistogram(notes: Note[], cfg?: KeyConfig, ctx: KeyContext = {}): number[] {
  const h = new Array(12).fill(0);
  const active = notes.filter((n) => !n.removedBy);
  // Lowest note of each onset carries harmonic weight (bass).
  const lowest = new Map<number, number>();
  for (const n of active) lowest.set(n.onsetTicks, Math.min(lowest.get(n.onsetTicks) ?? Infinity, n.pitch));
  const edge = cfg && ctx.ppq ? cfg.edgeBeats * ctx.ppq : 0;
  for (const n of active) {
    let w = n.durationTicks * (n.velocity / 127);
    if (cfg) {
      if (lowest.get(n.onsetTicks) === n.pitch) w *= 1 + cfg.bassWeight;
      if (edge && ((ctx.startTick !== undefined && n.onsetTicks < ctx.startTick + edge) || (ctx.endTick !== undefined && n.onsetTicks >= ctx.endTick - edge)))
        w *= 1 + cfg.edgeWeight;
    }
    h[((n.pitch % 12) + 12) % 12] += w;
  }
  return h;
}

function correlation(a: number[], b: number[]): number {
  const ma = a.reduce((s, x) => s + x, 0) / a.length;
  const mb = b.reduce((s, x) => s + x, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Returns the top candidates (default 3), best first, from all 24 major and minor keys. */
export function detectKey(notes: Note[], cfg: KeyConfig, ctx: KeyContext = {}): KeyCandidate[] {
  const active = notes.filter((n) => !n.removedBy);
  const c: KeyContext = { ppq: ctx.ppq, startTick: ctx.startTick ?? active.reduce((m, n) => Math.min(m, n.onsetTicks), Infinity), endTick: ctx.endTick ?? active.reduce((m, n) => Math.max(m, n.onsetTicks + n.durationTicks), 0) };
  const h = pitchClassHistogram(notes, cfg, c);
  const all: KeyCandidate[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ['major', 'minor'] as const) {
      const profile = mode === 'major' ? cfg.majorProfile : cfg.minorProfile;
      const rotated = profile.map((_, i) => profile[(i - tonic + 12) % 12]);
      all.push({ tonic, mode, score: correlation(h, rotated) });
    }
  }
  all.sort((a, b) => b.score - a.score || a.tonic - b.tonic);
  return all.slice(0, cfg.candidates);
}

/** Pitch classes of the key's diatonic scale. */
export function scalePitchClasses(k: { tonic: number; mode: 'major' | 'minor' }): number[] {
  const steps = k.mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10];
  return steps.map((s) => (s + k.tonic) % 12);
}
