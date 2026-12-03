// Rhythm/lead separation (roadmap 5.7): per-note features, logistic scoring, voice streams with
// hysteresis, confidence, sections, and user corrections. Pure and deterministic.
import type { Assignment, Bar, FeatureVector, Note, NoteEvent, PartLabel, ReasonCode, Section } from '../../types';
import { FEATURE_KEYS } from '../../types';
import type { SeparationConfig, SeparationWeights } from '../../config';
import { barIndexAt } from '../time';

export interface SeparationInput {
  notes: Note[]; // quantized notes (removed ones are ignored)
  events: NoteEvent[];
  bars: Bar[];
  ppq: number;
}

export interface Stream {
  id: string;
  noteIds: string[];
  meanPLead: number;
  label: PartLabel;
}

export interface BarConfidence {
  bar: number;
  confidence: number; // mean note confidence; 1 for empty bars
  notes: number;
}

export interface SectionSummary extends Section {
  confidence: number;
  lowestBar: number;
  lowestConfidence: number;
}

export interface SeparationResult {
  assignments: Record<string, Assignment>;
  streams: Stream[];
  barConfidence: BarConfidence[];
  sections: SectionSummary[];
  novelty: number[];
}

export type Corrections = Record<string, PartLabel>;

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function score(f: FeatureVector, w: SeparationWeights): number {
  let z = w.bias;
  for (const k of FEATURE_KEYS) z += (w.weights as Record<string, number>)[k] * f[k];
  return sigmoid(z);
}

interface Ctx {
  active: Note[];
  byId: Map<string, Note>;
  eventOf: Map<string, NoteEvent>;
  eventSize: Map<string, number>;
  /** Top notes of chord events that sit well above the rest of the chord (a separate voice). */
  detached: Set<string>;
}

function context(input: SeparationInput, cfg?: SeparationConfig): Ctx {
  const active = input.notes.filter((n) => !n.removedBy).sort((a, b) => a.onsetTicks - b.onsetTicks || a.pitch - b.pitch);
  const byId = new Map(active.map((n) => [n.id, n]));
  const eventOf = new Map<string, NoteEvent>();
  const eventSize = new Map<string, number>();
  for (const e of input.events) {
    const ids = e.noteIds.filter((id) => byId.has(id));
    for (const id of ids) {
      eventOf.set(id, e);
      eventSize.set(id, ids.length);
    }
  }
  const detached = new Set<string>();
  if (cfg) {
    for (const e of input.events) {
      const ns = e.noteIds.map((id) => byId.get(id)).filter((n): n is Note => !!n).sort((a, b) => b.pitch - a.pitch);
      if (ns.length >= cfg.streams.chordEventMin && ns[0].pitch - ns[1].pitch >= cfg.streams.topVoiceGap) detached.add(ns[0].id);
    }
  }
  return { active, byId, eventOf, eventSize, detached };
}

// ------------------------------------------------------------------ voice streams

export function buildStreams(input: SeparationInput, cfg: SeparationConfig, ctx = context(input, cfg)): { streams: string[][]; streamOf: Map<string, number> } {
  const sc = cfg.streams;
  const maxGap = sc.maxGapBeats * input.ppq;
  const streams: string[][] = [];
  const last: { pitch: number; onset: number; end: number }[] = [];
  const streamOf = new Map<string, number>();
  const events = [...input.events].sort((a, b) => a.onsetTicks - b.onsetTicks);
  for (const e of events) {
    const notes = e.noteIds.map((id) => ctx.byId.get(id)).filter((n): n is Note => !!n).sort((a, b) => b.pitch - a.pitch);
    if (!notes.length) continue;
    const isChord = notes.length >= sc.chordEventMin;
    // Melodic candidates: all notes of small events; only the top note of a chord event may extend a stream.
    const candidates = isChord ? [notes[0]] : notes;
    const taken = new Set<number>();
    for (const n of candidates) {
      let best = -1;
      let bestScore = Infinity;
      for (let s = 0; s < streams.length; s++) {
        if (taken.has(s)) continue;
        const l = last[s];
        if (l.onset >= n.onsetTicks) continue;
        const interval = Math.abs(n.pitch - l.pitch);
        const gap = n.onsetTicks - l.end;
        if (interval > sc.maxInterval || gap >= maxGap) continue;
        const sc2 = interval + Math.max(0, gap) / input.ppq;
        if (sc2 < bestScore) [best, bestScore] = [s, sc2];
      }
      if (best < 0) {
        if (isChord && !ctx.detached.has(n.id)) continue; // chord notes start a stream only when detached on top
        best = streams.length;
        streams.push([]);
        last.push({ pitch: 0, onset: -Infinity, end: -Infinity });
      }
      streams[best].push(n.id);
      last[best] = { pitch: n.pitch, onset: n.onsetTicks, end: n.onsetTicks + n.durationTicks };
      streamOf.set(n.id, best);
      taken.add(best);
    }
  }
  return { streams, streamOf };
}

// ------------------------------------------------------------------ features

export function extractFeatures(input: SeparationInput, cfg: SeparationConfig, ctx = context(input, cfg), streamInfo = buildStreams(input, cfg, ctx)): Map<string, FeatureVector> {
  const { active, eventSize, eventOf } = ctx;
  const ppq = input.ppq;
  const out = new Map<string, FeatureVector>();
  if (!active.length) return out;
  const chordMin = cfg.streams.chordEventMin;

  // register: pitch percentile
  const pitches = active.map((n) => n.pitch).sort((a, b) => a - b);
  const percentile = (p: number) => {
    let lo = 0;
    let hi = pitches.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (pitches[m] < p) lo = m + 1;
      else hi = m;
    }
    let eq = lo;
    while (eq < pitches.length && pitches[eq] === p) eq++;
    return (lo + (eq - lo) / 2) / pitches.length;
  };

  // polyphony: same-event notes + 0.5 x nearby / overlapping notes of other small events
  const win = cfg.polyphonyWindowBeats * ppq;
  const small = active.filter((n) => (eventSize.get(n.id) ?? 1) < chordMin);
  const polyCount = new Map<string, number>();
  for (const n of active) polyCount.set(n.id, ((eventSize.get(n.id) ?? 1) - 1) * (ctx.detached.has(n.id) ? cfg.detachedPolyphonyFactor : 1));
  for (let i = 0; i < small.length; i++) {
    const a = small[i];
    for (let j = i + 1; j < small.length; j++) {
      const b = small[j];
      if (b.onsetTicks - a.onsetTicks >= Math.max(win, a.durationTicks + 1)) break;
      if (eventOf.get(a.id) === eventOf.get(b.id)) continue;
      const near = b.onsetTicks - a.onsetTicks < win;
      const overlaps = a.onsetTicks + a.durationTicks > b.onsetTicks;
      if (near || overlaps) {
        polyCount.set(a.id, polyCount.get(a.id)! + 0.5);
        polyCount.set(b.id, polyCount.get(b.id)! + 0.5);
      }
    }
  }

  // regularity: how often the note's (position, kind[, pitch class]) recurs in other bars
  const bars = input.bars;
  const barKeys: Set<string>[] = bars.map(() => new Set());
  const noteKey = new Map<string, { bar: number; key: string }>();
  for (const n of active) {
    const b = barIndexAt(bars, n.onsetTicks);
    const rel = Math.round(((n.onsetTicks - bars[b].startTick) / ppq) * 12); // 1/12-beat resolution covers 16ths and triplets
    const chord = (eventSize.get(n.id) ?? 1) >= chordMin && !ctx.detached.has(n.id);
    const key = chord ? `${rel}:C` : `${rel}:S:${n.pitch % 12}`;
    barKeys[b].add(key);
    noteKey.set(n.id, { bar: b, key });
  }
  const nonEmpty = barKeys.map((s, i) => (s.size ? i : -1)).filter((i) => i >= 0);

  // articulation: duration and velocity deviation
  const vels = active.map((n) => n.velocity).sort((a, b) => a - b);
  const medVel = vels[vels.length >> 1];

  const { streams, streamOf } = streamInfo;

  // interval shape per event
  const shape = new Map<string, number>();
  const pitchMedian = pitches[pitches.length >> 1];
  for (const e of input.events) {
    const ns = e.noteIds.map((id) => ctx.byId.get(id)).filter((n): n is Note => !!n).sort((a, b) => a.pitch - b.pitch);
    if (ns.length < 2) continue;
    const iv = ns[1].pitch - ns[0].pitch;
    const power = ns.length <= 3 && ns[0].pitch <= cfg.powerChordMaxPitch && (iv === 7 || iv === 12 || iv === 5) && ns.every((n) => [0, 7, 12, 19, 24, 5].includes(n.pitch - ns[0].pitch));
    const third = ns.length === 2 && [3, 4, 8, 9].includes(iv) && ns[0].pitch >= pitchMedian;
    for (const n of ns) shape.set(n.id, power ? 0 : third && streamOf.has(n.id) ? 1 : 0.5);
  }

  for (const n of active) {
    const nk = noteKey.get(n.id)!;
    let rep = 0;
    let others = 0;
    for (const b of nonEmpty) {
      if (b === nk.bar) continue;
      others++;
      if (barKeys[b].has(nk.key)) rep++;
    }
    const regularity = others ? rep / others : 0;
    const s = streamOf.get(n.id);
    out.set(n.id, {
      polyphony: 1 - clamp01(polyCount.get(n.id)! / cfg.polyphonyMax),
      register: percentile(n.pitch),
      regularity: 1 - regularity,
      articulation: 0.6 * clamp01(n.durationTicks / ppq / cfg.articulationLongBeats) + 0.4 * clamp01(Math.abs(n.velocity - medVel) / 30),
      continuity: s === undefined ? 0 : clamp01(streams[s].length / cfg.continuityFullLength),
      intervalShape: shape.get(n.id) ?? 0.5,
    });
  }
  return out;
}

// ------------------------------------------------------------------ sections

export function detectSections(input: SeparationInput, cfg: SeparationConfig): { sections: Section[]; novelty: number[] } {
  const bars = input.bars;
  const n = bars.length;
  const vecs = bars.map(() => new Array(12 + 16).fill(0));
  for (const note of input.notes) {
    if (note.removedBy) continue;
    const b = barIndexAt(bars, note.onsetTicks);
    const bar = bars[b];
    const w = note.velocity / 127;
    vecs[b][note.pitch % 12] += (w * note.durationTicks) / input.ppq;
    const slot = Math.min(15, Math.floor(((note.onsetTicks - bar.startTick) / (bar.endTick - bar.startTick)) * 16));
    vecs[b][12 + slot] += w;
  }
  const norm = vecs.map((v) => Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1);
  const sim = (a: number, b: number) => vecs[a].reduce((s, x, i) => s + x * vecs[b][i], 0) / (norm[a] * norm[b]);
  const L = Math.max(1, Math.floor(cfg.sections.kernelBars / 2));
  const novelty = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    let v = 0;
    let c = 0;
    for (let a = -L; a < L; a++) {
      for (let b = -L; b < L; b++) {
        const x = i + a;
        const y = i + b;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        const same = a < 0 === b < 0;
        v += (same ? 1 : -1) * sim(x, y);
        c++;
      }
    }
    novelty[i] = c ? Math.max(0, v / c) : 0;
  }
  const maxN = Math.max(...novelty, 1e-9);
  const boundaries: number[] = [0];
  for (let i = 1; i < n; i++) {
    const v = novelty[i] / maxN;
    const peak = novelty[i] >= novelty[i - 1] && novelty[i] >= (novelty[i + 1] ?? 0);
    if (peak && v >= cfg.sections.noveltyThreshold && novelty[i] > 0.02 && i - boundaries[boundaries.length - 1] >= cfg.sections.minSectionBars && n - i >= cfg.sections.minSectionBars) boundaries.push(i);
  }
  let starts = boundaries;
  if (boundaries.length === 1 && n > cfg.sections.fallbackBars) {
    starts = [];
    for (let i = 0; i < n; i += cfg.sections.fallbackBars) starts.push(i);
  }
  const sections: Section[] = starts.map((s, i) => ({ id: `s${i}`, startBar: s, endBar: (starts[i + 1] ?? n) - 1 }));
  return { sections, novelty };
}

// ------------------------------------------------------------------ main entry

export function separate(input: SeparationInput, cfg: SeparationConfig, weights: SeparationWeights, corrections: Corrections = {}): SeparationResult {
  const ctx = context(input, cfg);
  const streamInfo = buildStreams(input, cfg, ctx);
  const feats = extractFeatures(input, cfg, ctx, streamInfo);
  const sc = cfg.streams;
  const ppq = input.ppq;
  const raw = new Map<string, number>();
  for (const [id, f] of feats) raw.set(id, score(f, weights));

  const assignments: Record<string, Assignment> = {};
  const p = new Map(raw);
  const reasons = new Map<string, ReasonCode[]>();
  const addReason = (id: string, r: ReasonCode) => reasons.set(id, [...(reasons.get(id) ?? []), r]);

  // Stream labelling with local smoothing and hysteresis.
  const streams: Stream[] = [];
  streamInfo.streams.forEach((ids, si) => {
    const notes = ids.map((id) => ctx.byId.get(id)!);
    const mean = ids.reduce((s, id) => s + raw.get(id)!, 0) / ids.length;
    const smoothWin = sc.smoothingBeats * ppq;
    const smoothed = notes.map((n) => {
      let s = 0;
      let c = 0;
      for (const m of notes) if (Math.abs(m.onsetTicks - n.onsetTicks) <= smoothWin) {
        s += raw.get(m.id)!;
        c++;
      }
      return s / c;
    });
    const blended = smoothed.map((v) => sc.streamBlend * mean + (1 - sc.streamBlend) * v);
    const labels: PartLabel[] = blended.map((v) => (v >= 0.5 ? 'lead' : 'rhythm'));
    // Hysteresis: runs shorter than hysteresisBeats take the label of the surrounding run.
    const minRun = sc.hysteresisBeats * ppq;
    let i = 0;
    while (i < notes.length) {
      let j = i;
      while (j + 1 < notes.length && labels[j + 1] === labels[i]) j++;
      const span = notes[j].onsetTicks + notes[j].durationTicks - notes[i].onsetTicks;
      const neighbour = i > 0 ? labels[i - 1] : j + 1 < notes.length ? labels[j + 1] : null;
      if (neighbour && neighbour !== labels[i] && span < minRun) {
        for (let k = i; k <= j; k++) {
          labels[k] = neighbour;
          addReason(notes[k].id, 'sep_hysteresis');
        }
      }
      i = j + 1;
    }
    notes.forEach((n, k) => {
      // keep the probability consistent with the (possibly hysteresis-flipped) label
      let v = blended[k];
      if ((labels[k] === 'lead') !== v >= 0.5) v = labels[k] === 'lead' ? 0.5 + (0.5 - v) * 0.5 : 0.5 - (v - 0.5) * 0.5;
      p.set(n.id, v);
      addReason(n.id, 'sep_stream');
    });
    streams.push({ id: `st${si}`, noteIds: ids, meanPLead: mean, label: mean >= 0.5 ? 'lead' : 'rhythm' });
  });

  // Chord events default to rhythm unless the stream strongly says otherwise.
  for (const n of ctx.active) {
    const size = ctx.eventSize.get(n.id) ?? 1;
    const f = feats.get(n.id)!;
    if (f.intervalShape === 0) {
      // A low-register fifth/octave shape is a power chord: rhythm.
      if (p.get(n.id)! >= 0.5) p.set(n.id, Math.min(p.get(n.id)!, 0.3));
      addReason(n.id, 'sep_power_chord');
    }
    if (size >= sc.chordEventMin) {
      const si = streamInfo.streamOf.get(n.id);
      const strong = si !== undefined && streams[si].meanPLead >= sc.strongStream;
      if (!strong && p.get(n.id)! >= 0.5) p.set(n.id, Math.min(p.get(n.id)!, 0.35));
      addReason(n.id, 'sep_chord_event');
    }
  }

  for (const n of ctx.active) {
    const user = corrections[n.id];
    const pl = user ? (user === 'lead' ? 1 : 0) : p.get(n.id)!;
    const label: PartLabel = user ?? (pl >= 0.5 ? 'lead' : 'rhythm');
    const si = streamInfo.streamOf.get(n.id);
    assignments[n.id] = {
      noteId: n.id,
      label,
      pLead: pl,
      confidence: Math.abs(pl - 0.5) * 2,
      features: feats.get(n.id)!,
      source: user ? 'user' : 'auto',
      reasons: user ? ['sep_user'] : reasons.get(n.id) ?? [],
      ...(si !== undefined ? { streamId: `st${si}` } : {}),
    };
  }

  // Confidence per bar and per section.
  const perBar = input.bars.map(() => ({ sum: 0, n: 0 }));
  for (const n of ctx.active) {
    const b = barIndexAt(input.bars, n.onsetTicks);
    perBar[b].sum += assignments[n.id].confidence;
    perBar[b].n++;
  }
  const barConfidence = perBar.map((x, bar) => ({ bar, confidence: x.n ? x.sum / x.n : 1, notes: x.n }));
  const { sections, novelty } = detectSections(input, cfg);
  const summaries: SectionSummary[] = sections.map((s) => {
    const bc = barConfidence.slice(s.startBar, s.endBar + 1);
    const withNotes = bc.filter((b) => b.notes > 0);
    const list = withNotes.length ? withNotes : bc;
    const lowest = list.reduce((a, b) => (b.confidence < a.confidence ? b : a), list[0]);
    return { ...s, confidence: list.reduce((a, b) => a + b.confidence, 0) / list.length, lowestBar: lowest.bar, lowestConfidence: lowest.confidence };
  });
  return { assignments, streams, barConfidence, sections: summaries, novelty };
}

/** Note-level F1 per part against known labels (notes without a label are ignored). */
export function separationF1(assignments: Record<string, Assignment>, truth: Record<string, PartLabel | 'noise'>) {
  const stats = { rhythm: { tp: 0, fp: 0, fn: 0 }, lead: { tp: 0, fp: 0, fn: 0 } };
  let correct = 0;
  let total = 0;
  for (const [id, a] of Object.entries(assignments)) {
    const t = truth[id];
    if (t !== 'rhythm' && t !== 'lead') continue;
    total++;
    if (a.label === t) {
      correct++;
      stats[t].tp++;
    } else {
      stats[a.label].fp++;
      stats[t].fn++;
    }
  }
  const f1 = (s: { tp: number; fp: number; fn: number }) => (s.tp ? (2 * s.tp) / (2 * s.tp + s.fp + s.fn) : 0);
  const rhythm = f1(stats.rhythm);
  const lead = f1(stats.lead);
  return { rhythm, lead, macro: (rhythm + lead) / 2, accuracy: total ? correct / total : 0, total };
}
