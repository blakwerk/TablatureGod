// Fingering solver (roadmap 5.11): pitches -> string/fret by Viterbi over events. Pure.
import type { FretPosition, InstrumentConfig } from '../types';
import type { FingeringConfig } from '../config';

export interface FingerNote {
  id: string;
  pitch: number;
}

export interface FingerEvent {
  id: string;
  onsetTicks: number;
  notes: FingerNote[];
}

export interface FingeringOptions {
  maxSpan: number; // from the skill profile; spans beyond it are infeasible
  part: 'rhythm' | 'lead' | 'mixed';
  ppq: number;
}

export interface FingeringResult {
  positions: Record<string, FretPosition>;
  /** Notes that could not be placed on any free string (event wider than the instrument). */
  unplayable: string[];
  /** Events with no candidate within the span limit (placed anyway with a penalty). */
  overSpan: string[];
  totalCost: number;
}

interface Candidate {
  frets: number[]; // per note (same order as event.notes)
  strings: number[];
  staticCost: number;
  position: number | null; // mean fretted fret (null: all open)
  meanString: number;
}

/** Open-chord and movable barre shapes for 6-string tunings with standard intervals (fret per string, -1 = unused). */
const OPEN_SHAPES: number[][] = [
  [0, 2, 2, 1, 0, 0], // E
  [-1, 0, 2, 2, 2, 0], // A
  [-1, -1, 0, 2, 3, 2], // D
  [3, 2, 0, 0, 0, 3], // G
  [-1, 3, 2, 0, 1, 0], // C
  [-1, 0, 2, 2, 1, 0], // Am
  [0, 2, 2, 0, 0, 0], // Em
  [-1, -1, 0, 2, 3, 1], // Dm
];
const BARRE_SHAPES: number[][] = [
  [0, 2, 2, 1, 0, 0], // E shape
  [0, 2, 2, 0, 0, 0], // Em shape
  [-1, 0, 2, 2, 2, 0], // A shape
  [-1, 0, 2, 2, 1, 0], // Am shape
];
const STANDARD_INTERVALS = [0, 5, 10, 15, 19, 24];

function hasStandardIntervals(tuning: number[]): boolean {
  return tuning.length === 6 && tuning.every((p, i) => p - tuning[0] === STANDARD_INTERVALS[i]);
}

/** 1 for an open chord shape, `barreFactor` for a movable barre shape, 0 otherwise. */
function shapeMatch(strings: number[], relFrets: number[], barreFactor: number): number {
  const fits = (shape: number[], offset: number) =>
    strings.every((s, i) => shape[s] >= 0 && shape[s] + offset === relFrets[i]);
  if (OPEN_SHAPES.some((sh) => fits(sh, 0))) return 1;
  for (let n = 1; n <= 12; n++) if (BARRE_SHAPES.some((sh) => fits(sh, n))) return barreFactor;
  return 0;
}

export function fretOptions(pitch: number, inst: InstrumentConfig): FretPosition[] {
  const out: FretPosition[] = [];
  for (let s = 0; s < inst.strings; s++) {
    const fret = pitch - inst.tuning[s];
    if (fret >= inst.capo && fret <= inst.maxFret) out.push({ string: s, fret });
  }
  return out;
}

/** Fretted span ignoring open strings (fret === capo). */
export function fretSpan(frets: number[], capo: number): number {
  const fretted = frets.filter((f) => f > capo);
  return fretted.length ? Math.max(...fretted) - Math.min(...fretted) : 0;
}

function enumerate(
  notes: FingerNote[],
  inst: InstrumentConfig,
  limit: number,
): { strings: number[]; frets: number[] }[] {
  const options = notes.map((n) => fretOptions(n.pitch, inst));
  // Most-constrained notes first for faster backtracking.
  const order = notes.map((_, i) => i).sort((a, b) => options[a].length - options[b].length);
  const out: { strings: number[]; frets: number[] }[] = [];
  const strings = new Array<number>(notes.length);
  const frets = new Array<number>(notes.length);
  const used = new Set<number>();
  const rec = (k: number) => {
    if (out.length >= limit) return;
    if (k === order.length) {
      out.push({ strings: [...strings], frets: [...frets] });
      return;
    }
    const i = order[k];
    for (const o of options[i]) {
      if (used.has(o.string)) continue;
      used.add(o.string);
      strings[i] = o.string;
      frets[i] = o.fret;
      rec(k + 1);
      used.delete(o.string);
    }
  };
  rec(0);
  return out;
}

function staticCost(
  c: { strings: number[]; frets: number[] },
  inst: InstrumentConfig,
  cfg: FingeringConfig,
  opts: FingeringOptions,
  shapes: boolean,
): number {
  const w = cfg.weights;
  const n = c.frets.length;
  const span = fretSpan(c.frets, inst.capo);
  const spanCost = w.span * opts.maxSpan * Math.pow(span / Math.max(1, opts.maxSpan), w.spanSteepness);
  let high = 0;
  let open = 0;
  let sumFretted = 0;
  let countFretted = 0;
  for (const f of c.frets) {
    if (f - inst.capo > w.highFretFrom) high += f - inst.capo - w.highFretFrom;
    if (f === inst.capo) open++;
    else {
      sumFretted += f - inst.capo;
      countFretted++;
    }
  }
  // Open strings help chords; in a lead line they cause jumps across the neck, so no bonus there.
  const openBonus = opts.part === 'lead' ? 0 : w.openStringBonus;
  let cost = spanCost + (w.highFret * high) / n - (openBonus * open) / n;
  if (countFretted) cost += w.lowPositionPreference * (sumFretted / countFretted);
  if (shapes && n >= 3) cost -= w.shapeBonus * shapeMatch(c.strings, c.frets.map((f) => f - inst.capo), w.barreShapeFactor);
  return cost;
}

function candidatesFor(
  ev: FingerEvent,
  inst: InstrumentConfig,
  cfg: FingeringConfig,
  opts: FingeringOptions,
  shapes: boolean,
): { cands: Candidate[]; dropped: string[]; overSpan: boolean } {
  let notes = [...ev.notes].sort((a, b) => a.pitch - b.pitch);
  const dropped: string[] = [];
  let raw = enumerate(notes, inst, cfg.maxAssignmentsPerEvent);
  // Too many notes for the strings (or unplaceable pitches): drop inner voices, keeping bass and top.
  while (raw.length === 0 && notes.length > 0) {
    const placeable = notes.filter((n) => fretOptions(n.pitch, inst).length > 0);
    if (placeable.length < notes.length) {
      for (const n of notes) if (!placeable.includes(n)) dropped.push(n.id);
      notes = placeable;
    } else {
      const mid = notes.length > 2 ? Math.floor(notes.length / 2) : notes.length - 1;
      dropped.push(notes[mid].id);
      notes = notes.filter((_, i) => i !== mid);
    }
    raw = notes.length ? enumerate(notes, inst, cfg.maxAssignmentsPerEvent) : [];
  }
  const within = raw.filter((r) => fretSpan(r.frets, inst.capo) <= opts.maxSpan);
  const overSpan = within.length === 0 && raw.length > 0;
  const pool = within.length ? within : raw;
  const cands: Candidate[] = pool.map((r) => {
    // In a lead line an open string still anchors the hand near the nut, so it counts as position 0.
    const fretted = opts.part === 'lead' ? r.frets : r.frets.filter((f) => f > inst.capo);
    return {
      frets: r.frets,
      strings: r.strings,
      staticCost: staticCost(r, inst, cfg, opts, shapes) + (overSpan ? 50 * (fretSpan(r.frets, inst.capo) - opts.maxSpan) : 0),
      position: fretted.length ? fretted.reduce((a, b) => a + b, 0) / fretted.length : null,
      meanString: r.strings.reduce((a, b) => a + b, 0) / r.strings.length,
    };
  });
  cands.sort((a, b) => a.staticCost - b.staticCost);
  // keep note order aligned with the (possibly reduced) sorted notes
  ev.notes = notes;
  return { cands: cands.slice(0, cfg.candidatesPerEvent), dropped, overSpan };
}

export function solveFingering(
  eventsIn: FingerEvent[],
  inst: InstrumentConfig,
  cfg: FingeringConfig,
  opts: FingeringOptions,
): FingeringResult {
  const events = eventsIn.map((e) => ({ ...e, notes: [...e.notes] })).filter((e) => e.notes.length > 0);
  const shapes = opts.part !== 'lead' && hasStandardIntervals(inst.tuning);
  const unplayable: string[] = [];
  const overSpan: string[] = [];
  const layers: Candidate[][] = [];
  const kept: FingerEvent[] = [];
  for (const ev of events) {
    const { cands, dropped, overSpan: os } = candidatesFor(ev, inst, cfg, opts, shapes);
    unplayable.push(...dropped);
    if (os) overSpan.push(ev.id);
    if (cands.length) {
      layers.push(cands);
      kept.push(ev);
    }
  }
  const w = cfg.weights;
  const n = layers.length;
  if (n === 0) return { positions: {}, unplayable, overSpan, totalCost: 0 };
  let prevCost = layers[0].map((c) => c.staticCost);
  const back: Int32Array[] = [new Int32Array(layers[0].length)];
  for (let i = 1; i < n; i++) {
    const gapBeats = (kept[i].onsetTicks - kept[i - 1].onsetTicks) / opts.ppq;
    const shiftScale = gapBeats >= 2 ? 0.25 : 1; // long gaps leave time to move the hand
    const cur = layers[i];
    const prev = layers[i - 1];
    const cost = new Array<number>(cur.length);
    const bk = new Int32Array(cur.length);
    for (let j = 0; j < cur.length; j++) {
      let best = Infinity;
      let arg = 0;
      const c = cur[j];
      for (let k = 0; k < prev.length; k++) {
        const p = prev[k];
        let t = prevCost[k];
        if (c.position !== null && p.position !== null) t += w.positionShift * shiftScale * Math.abs(c.position - p.position);
        t += w.stringJump * Math.abs(c.meanString - p.meanString);
        if (t < best) {
          best = t;
          arg = k;
        }
      }
      cost[j] = best + c.staticCost;
      bk[j] = arg;
    }
    prevCost = cost;
    back.push(bk);
  }
  let idx = 0;
  for (let j = 1; j < prevCost.length; j++) if (prevCost[j] < prevCost[idx]) idx = j;
  const totalCost = prevCost[idx];
  const positions: Record<string, FretPosition> = {};
  for (let i = n - 1; i >= 0; i--) {
    const c = layers[i][idx];
    kept[i].notes.forEach((note, k) => {
      positions[note.id] = { string: c.strings[k], fret: c.frets[k] };
    });
    idx = back[i][idx];
  }
  return { positions, unplayable, overSpan, totalCost };
}
