// Quantization and event clustering (roadmap 5.4). Pure.
import type { Bar, Note, NoteEvent, NoteModel } from '../../types';
import type { QuantizeConfig } from '../../config';
import { barIndexAt, buildBars, modelEndTick, msToTicksAt } from '../time';

export type GridName = '1/8' | '1/16' | '1/32' | '1/8T' | '1/16T';

export function gridStep(grid: string, ppq: number): number {
  switch (grid) {
    case '1/8':
      return ppq / 2;
    case '1/16':
      return ppq / 4;
    case '1/32':
      return ppq / 8;
    case '1/8T':
      return ppq / 3;
    case '1/16T':
      return ppq / 6;
    default:
      throw new Error(`Unknown grid ${grid}`);
  }
}

export const isTriplet = (grid: string) => grid.endsWith('T');

export interface QuantizeResult {
  model: NoteModel; // notes with snapped onsetTicks/durationTicks
  events: NoteEvent[];
  bars: Bar[];
  barGrids: string[]; // chosen grid per bar
}

export function quantize(model: NoteModel, cfg: QuantizeConfig): QuantizeResult {
  const notes: Note[] = model.notes.map((n) => ({ ...n }));
  const active = notes.filter((n) => !n.removedBy).sort((a, b) => a.rawOnsetTicks - b.rawOnsetTicks || a.pitch - b.pitch);
  const bars = buildBars(model, modelEndTick(model) + model.ppq);

  // 1. Onset clustering.
  const clusters: Note[][] = [];
  let current: Note[] = [];
  let start = -Infinity;
  let last = -Infinity;
  for (const n of active) {
    // Chain-link notes within the window of the previous note (covers strum spread plus jitter),
    // but never let one cluster span more than maxSpanWindows windows.
    const win = msToTicksAt(cfg.clusterWindowMs, n.rawOnsetTicks, model.ppq, model.tempoMap);
    if (current.length && n.rawOnsetTicks - last <= win && n.rawOnsetTicks - start <= win * cfg.maxClusterSpanWindows) {
      current.push(n);
    } else {
      if (current.length) clusters.push(current);
      current = [n];
      start = n.rawOnsetTicks;
    }
    last = n.rawOnsetTicks;
  }
  if (current.length) clusters.push(current);
  // Re-join strum fragments: two neighbouring clusters close in time, at least one of them a chord,
  // with no pitch in common (a strum sounds each pitch once).
  for (let i = 0; i + 1 < clusters.length; ) {
    const a = clusters[i];
    const b = clusters[i + 1];
    const win = msToTicksAt(cfg.clusterWindowMs, a[0].rawOnsetTicks, model.ppq, model.tempoMap);
    const span = b[b.length - 1].rawOnsetTicks - a[0].rawOnsetTicks;
    const gap = median(b.map((n) => n.rawOnsetTicks)) - median(a.map((n) => n.rawOnsetTicks));
    const pitches = new Set(a.map((n) => n.pitch));
    const disjoint = b.every((n) => !pitches.has(n.pitch));
    if ((a.length >= 2 || b.length >= 2) && disjoint && gap <= win * 2 && span <= win * cfg.maxClusterSpanWindows * 1.25) {
      clusters.splice(i, 2, [...a, ...b]);
    } else i++;
  }
  const medians = clusters.map((c) => median(c.map((n) => n.rawOnsetTicks)));

  // 2. Grid choice per bar (straight vs triplet) by total snap error.
  const byBar = new Map<number, number[]>();
  medians.forEach((m, i) => {
    const b = barIndexAt(bars, m);
    if (!byBar.has(b)) byBar.set(b, []);
    byBar.get(b)!.push(i);
  });
  const grids = cfg.grids.length ? cfg.grids : ['1/16'];
  const straight = grids.filter((g) => !isTriplet(g));
  const triplets = grids.filter((g) => isTriplet(g));
  // Per-bar cost of each grid (triplet grids are penalised by tripletBias so straight wins ties),
  // then a small dynamic program with a switch penalty so the feel does not flip bar to bar on noise.
  const order = [...straight, ...triplets];
  const cost = bars.map((bar, b) => {
    const idxs = byBar.get(b) ?? [];
    return order.map((g) => {
      const e = idxs.reduce((s, i) => s + Math.abs(medians[i] - snap(medians[i], bar.startTick, gridStep(g, model.ppq))), 0);
      if (!isTriplet(g)) return e;
      return idxs.length >= cfg.minEventsForTripletBar || idxs.length === 0 ? e / cfg.tripletBias : Infinity;
    });
  });
  const switchPenalty = cfg.gridSwitchPenaltyBeats * model.ppq;
  const dp: number[][] = [];
  const back: number[][] = [];
  cost.forEach((c, b) => {
    dp.push([]);
    back.push([]);
    c.forEach((cg, g) => {
      if (b === 0) {
        dp[b][g] = cg;
        back[b][g] = g;
        return;
      }
      let best = Infinity;
      let arg = 0;
      dp[b - 1].forEach((prev, pg) => {
        const v = prev + (pg === g ? 0 : switchPenalty);
        if (v < best) [best, arg] = [v, pg];
      });
      dp[b][g] = best + cg;
      back[b][g] = arg;
    });
  });
  const barGrids: string[] = new Array(bars.length);
  let g = dp[bars.length - 1].indexOf(Math.min(...dp[bars.length - 1]));
  for (let b = bars.length - 1; b >= 0; b--) {
    barGrids[b] = order[g];
    g = back[b][g];
  }

  // 3. Snap events and durations; merge events that snap to the same tick.
  const byTick = new Map<number, Note[]>();
  clusters.forEach((c, i) => {
    const b = barIndexAt(bars, medians[i]);
    const step = gridStep(barGrids[b], model.ppq);
    const onset = snap(medians[i], bars[b].startTick, step);
    for (const n of c) {
      const end = n.rawOnsetTicks + n.durationTicks;
      const endBar = barIndexAt(bars, end);
      const endStep = gridStep(barGrids[endBar], model.ppq);
      const snappedEnd = snap(end, bars[endBar].startTick, endStep);
      n.onsetTicks = onset;
      n.durationTicks = Math.max(step, snappedEnd - onset);
    }
    if (!byTick.has(onset)) byTick.set(onset, []);
    byTick.get(onset)!.push(...c);
  });
  const events: NoteEvent[] = [...byTick.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([tick, ns], i) => ({
      id: `e${i}`,
      onsetTicks: tick,
      noteIds: ns.sort((a, b) => a.pitch - b.pitch).map((n) => n.id),
    }));
  // Same pitch twice in one event: keep the louder, mark the other as a merged duplicate.
  const byId = new Map(notes.map((n) => [n.id, n]));
  for (const ev of events) {
    const seen = new Map<number, Note>();
    ev.noteIds = ev.noteIds.filter((id) => {
      const n = byId.get(id)!;
      const prev = seen.get(n.pitch);
      if (prev) {
        const loser = prev.velocity >= n.velocity ? n : prev;
        loser.removedBy = 'merged_duplicate';
        if (loser === prev) seen.set(n.pitch, n);
        return loser !== n;
      }
      seen.set(n.pitch, n);
      return true;
    });
    ev.noteIds = ev.noteIds.filter((id) => !byId.get(id)!.removedBy);
  }
  // Drop trailing bars that only existed as snapping headroom.
  let lastEnd = 1;
  for (const n of notes) if (!n.removedBy) lastEnd = Math.max(lastEnd, n.onsetTicks + n.durationTicks);
  let keep = bars.findIndex((b) => b.startTick >= lastEnd);
  if (keep <= 0) keep = bars.length;
  return { model: { ...model, notes }, events: events.filter((e) => e.noteIds.length > 0), bars: bars.slice(0, keep), barGrids: barGrids.slice(0, keep) };
}

function snap(tick: number, origin: number, step: number): number {
  return Math.round(origin + Math.round((tick - origin) / step) * step);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}
