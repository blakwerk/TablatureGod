// Chord recognition: per-beat chroma, template matching, Viterbi smoothing (roadmap 5.6). Pure.
import type { Bar, Chord, ChordQuality, Note } from '../../types';
import type { ChordConfig } from '../../config';

export const TEMPLATES: Record<ChordQuality, number[]> = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
  '5': [0, 7],
};
const QUALITIES = Object.keys(TEMPLATES) as ChordQuality[];

export interface ChordState {
  root: number;
  quality: ChordQuality;
}

export const CHORD_STATES: ChordState[] = [];
for (let root = 0; root < 12; root++) for (const quality of QUALITIES) CHORD_STATES.push({ root, quality });

export function chordTones(c: ChordState): number[] {
  return TEMPLATES[c.quality].map((i) => (i + c.root) % 12);
}

export interface Beat {
  start: number;
  end: number;
}

export function beatGrid(bars: Bar[]): Beat[] {
  const beats: Beat[] = [];
  for (const b of bars) {
    for (let i = 0; i < b.numerator; i++) {
      const start = Math.round(b.startTick + i * b.ticksPerBeat);
      beats.push({ start, end: Math.round(start + b.ticksPerBeat) });
    }
  }
  return beats;
}

/** Duration-, velocity- and register-weighted chroma for each beat, plus the lowest sounding pitch class. */
export function beatChroma(notes: Note[], beats: Beat[], cfg: ChordConfig): { chroma: number[]; bass: number | null }[] {
  const active = notes.filter((n) => !n.removedBy).sort((a, b) => a.onsetTicks - b.onsetTicks);
  const out = beats.map(() => ({ chroma: new Array(12).fill(0), bass: null as number | null, bassPitch: Infinity }));
  let bi = 0;
  for (const n of active) {
    const s = n.onsetTicks;
    const e = n.onsetTicks + n.durationTicks;
    while (bi < beats.length && beats[bi].end <= s) bi++;
    for (let j = bi; j < beats.length && beats[j].start < e; j++) {
      const overlap = Math.min(e, beats[j].end) - Math.max(s, beats[j].start);
      if (overlap <= 0) continue;
      const w = (overlap / (beats[j].end - beats[j].start)) * (n.velocity / 127) * (n.pitch >= cfg.highRegisterPitch ? cfg.highRegisterWeight : 1);
      out[j].chroma[n.pitch % 12] += w;
      if (n.pitch < out[j].bassPitch) {
        out[j].bassPitch = n.pitch;
        out[j].bass = n.pitch % 12;
      }
    }
  }
  return out.map(({ chroma, bass }) => ({ chroma, bass }));
}

function emission(rawChroma: number[], bass: number | null, st: ChordState, cfg: ChordConfig): number {
  // Compress so doubled strings (e.g. three E's in an E minor shape) do not swamp the third.
  const chroma = rawChroma.map((x) => Math.pow(x, cfg.chromaCompression));
  const tones = chordTones(st);
  let dot = 0;
  let norm = 0;
  for (let i = 0; i < 12; i++) norm += chroma[i] * chroma[i];
  if (norm === 0) return 0;
  for (const t of tones) dot += chroma[t];
  let score = dot / (Math.sqrt(norm) * Math.sqrt(tones.length));
  if (bass !== null && bass === st.root) score += cfg.bassBonus;
  score += (cfg.qualityPrior as Record<string, number>)[st.quality] ?? 0;
  return score;
}

/** Recognizes chords over the bar grid. Beats with no sounding notes continue the previous chord. */
export function recognizeChords(notes: Note[], bars: Bar[], cfg: ChordConfig): Chord[] {
  const beats = beatGrid(bars);
  if (!beats.length) return [];
  const feats = beatChroma(notes, beats, cfg);
  const S = CHORD_STATES.length;
  const em = feats.map((f) => CHORD_STATES.map((st) => emission(f.chroma, f.bass, st, cfg) * cfg.emissionScale));
  // Viterbi (maximize score): stay = 0, change = -penalty.
  const pen = cfg.changePenalty * cfg.emissionScale;
  let prev = em[0].slice();
  const back: Int16Array[] = [new Int16Array(S)];
  for (let t = 1; t < beats.length; t++) {
    let bestPrev = 0;
    for (let s = 1; s < S; s++) if (prev[s] > prev[bestPrev]) bestPrev = s;
    const cur = new Array<number>(S);
    const bk = new Int16Array(S);
    for (let s = 0; s < S; s++) {
      const stay = prev[s];
      const change = prev[bestPrev] - pen;
      if (stay >= change) {
        cur[s] = stay + em[t][s];
        bk[s] = s;
      } else {
        cur[s] = change + em[t][s];
        bk[s] = bestPrev;
      }
    }
    prev = cur;
    back.push(bk);
  }
  let s = 0;
  for (let i = 1; i < S; i++) if (prev[i] > prev[s]) s = i;
  const path = new Array<number>(beats.length);
  for (let t = beats.length - 1; t >= 0; t--) {
    path[t] = s;
    s = back[t][s];
  }
  // Merge runs into chords; confidence = mean normalized emission margin over the run.
  const chords: Chord[] = [];
  let lastSounding = -1;
  for (let t = 0; t < beats.length; t++) {
    const st = CHORD_STATES[path[t]];
    const silent = feats[t].chroma.every((x) => x === 0);
    if (!silent) lastSounding = t;
    const best = Math.max(...em[t]);
    const conf = silent ? 0 : best > 0 ? Math.max(0, Math.min(1, em[t][path[t]] / best)) * Math.min(1, best / cfg.emissionScale) : 0;
    const last = chords[chords.length - 1];
    if (last && last.root === st.root && last.quality === st.quality) {
      last.endTick = beats[t].end;
      (last as Chord & { _n: number })._n++;
      last.confidence += conf;
    } else {
      chords.push({ startTick: beats[t].start, endTick: beats[t].end, root: st.root, quality: st.quality, confidence: conf, _n: 1 } as Chord & { _n: number });
    }
  }
  // Trim trailing silence.
  const endTick = lastSounding >= 0 ? beats[lastSounding].end : 0;
  return chords
    .filter((c) => c.startTick < endTick)
    .map((c) => {
      const n = (c as Chord & { _n: number })._n;
      return { startTick: c.startTick, endTick: Math.min(c.endTick, endTick), root: c.root, quality: c.quality, confidence: c.confidence / n };
    });
}

/** Chord in effect at a tick. */
export function chordAt(chords: Chord[], tick: number): Chord | undefined {
  return chords.find((c) => c.startTick <= tick && c.endTick > tick);
}
