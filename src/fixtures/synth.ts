// Synthetic fixture generator with a transcription-noise model (roadmap section 7B). Pure and deterministic.
//
// Each song is built from known parts, so every note's answer is known by construction:
// its part (rhythm/lead), its true grid onset, the chord at each beat, and the key.
import type { ChordQuality, Note, NoteModel, TempoPoint, TimeSigPoint } from '../types';
import { buildBars, msToTicksAt } from '../analysis/time';
import { hashString, mulberry32, pick, uniform, type Rng } from './rng';

export const PPQ = 480;
const STANDARD = [40, 45, 50, 55, 59, 64];

/** Open-position voicings in standard tuning: fret per string (lowest first), -1 = not played. */
export const VOICINGS: Record<string, { frets: number[]; root: number; quality: ChordQuality }> = {
  G: { frets: [3, 2, 0, 0, 0, 3], root: 7, quality: 'maj' },
  C: { frets: [-1, 3, 2, 0, 1, 0], root: 0, quality: 'maj' },
  D: { frets: [-1, -1, 0, 2, 3, 2], root: 2, quality: 'maj' },
  A: { frets: [-1, 0, 2, 2, 2, 0], root: 9, quality: 'maj' },
  E: { frets: [0, 2, 2, 1, 0, 0], root: 4, quality: 'maj' },
  F: { frets: [1, 3, 3, 2, 1, 1], root: 5, quality: 'maj' },
  Em: { frets: [0, 2, 2, 0, 0, 0], root: 4, quality: 'min' },
  Am: { frets: [-1, 0, 2, 2, 1, 0], root: 9, quality: 'min' },
  Dm: { frets: [-1, -1, 0, 2, 3, 1], root: 2, quality: 'min' },
  Bm: { frets: [-1, 2, 4, 4, 3, 2], root: 11, quality: 'min' },
  G7: { frets: [3, 2, 0, 0, 0, 1], root: 7, quality: '7' },
  E7: { frets: [0, 2, 0, 1, 0, 0], root: 4, quality: '7' },
  A7: { frets: [-1, 0, 2, 0, 2, 0], root: 9, quality: '7' },
  D7: { frets: [-1, -1, 0, 2, 1, 2], root: 2, quality: '7' },
  Cmaj7: { frets: [-1, 3, 2, 0, 0, 0], root: 0, quality: 'maj7' },
  Am7: { frets: [-1, 0, 2, 0, 1, 0], root: 9, quality: 'min7' },
  Em7: { frets: [0, 2, 0, 0, 0, 0], root: 4, quality: 'min7' },
  Dsus4: { frets: [-1, -1, 0, 2, 3, 3], root: 2, quality: 'sus4' },
  Asus2: { frets: [-1, 0, 2, 2, 0, 0], root: 9, quality: 'sus2' },
  // Power chords: root on the low E or A string.
  E5: { frets: [0, 2, 2, -1, -1, -1], root: 4, quality: '5' },
  F5: { frets: [1, 3, 3, -1, -1, -1], root: 5, quality: '5' },
  G5: { frets: [3, 5, 5, -1, -1, -1], root: 7, quality: '5' },
  A5: { frets: [-1, 0, 2, 2, -1, -1], root: 9, quality: '5' },
  B5: { frets: [-1, 2, 4, 4, -1, -1], root: 11, quality: '5' },
  C5: { frets: [-1, 3, 5, 5, -1, -1], root: 0, quality: '5' },
  D5: { frets: [-1, 5, 7, 7, -1, -1], root: 2, quality: '5' },
};

export function voicingPitches(name: string): number[] {
  const v = VOICINGS[name];
  if (!v) throw new Error(`Unknown voicing ${name}`);
  return v.frets.map((f, s) => (f < 0 ? -1 : STANDARD[s] + f)).filter((p) => p >= 0);
}

export type RhythmStyle = 'strum8' | 'strum4' | 'power8' | 'arpeggio' | 'ballad' | 'waltz' | 'shuffle';

export interface SongSpec {
  name: string;
  key: { tonic: number; mode: 'major' | 'minor' };
  tempoMap: TempoPoint[]; // ticks in PPQ
  timeSigMap: TimeSigPoint[];
  chords: string[]; // one voicing name per bar
  rhythm: RhythmStyle;
  leadBars: [number, number]; // inclusive bar range where the lead plays
  leadRegister: [number, number];
  triplet?: boolean;
  seed: number;
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

function barsFor(spec: SongSpec) {
  // Bars are built from the time-signature map; we need exactly spec.chords.length bars.
  let probe = 1;
  for (;;) {
    const bars = buildBars({ ppq: PPQ, timeSigMap: spec.timeSigMap }, probe);
    if (bars.length >= spec.chords.length) return bars.slice(0, spec.chords.length);
    probe = bars[bars.length - 1].endTick + 1;
  }
}

/** Ticks per 4/4 bar is 1920 at PPQ 480. Time signature changes in specs are given in bar indices then converted. */
function sigMapFromBars(changes: { bar: number; numerator: number; denominator: number }[]): TimeSigPoint[] {
  const out: TimeSigPoint[] = [];
  let tick = 0;
  let current = changes[0];
  let bar = 0;
  for (const c of changes) {
    while (bar < c.bar) {
      tick += ((PPQ * 4) / current.denominator) * current.numerator;
      bar++;
    }
    current = c;
    out.push({ tick, numerator: c.numerator, denominator: c.denominator });
  }
  return out;
}

export const SONGS: SongSpec[] = [
  {
    name: 'pop-g-major',
    key: { tonic: 7, mode: 'major' },
    tempoMap: [{ tick: 0, bpm: 100 }],
    timeSigMap: [{ tick: 0, numerator: 4, denominator: 4 }],
    chords: ['G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'C', 'D', 'G', 'G'],
    rhythm: 'strum8',
    leadBars: [4, 15],
    leadRegister: [67, 86],
    seed: 1,
  },
  {
    name: 'rock-a-minor',
    key: { tonic: 9, mode: 'minor' },
    tempoMap: [{ tick: 0, bpm: 120 }],
    timeSigMap: [{ tick: 0, numerator: 4, denominator: 4 }],
    chords: ['A5', 'A5', 'F5', 'G5', 'A5', 'A5', 'F5', 'G5', 'D5', 'D5', 'F5', 'E5', 'A5', 'F5', 'G5', 'A5'],
    rhythm: 'power8',
    leadBars: [2, 15],
    leadRegister: [64, 86],
    seed: 2,
  },
  {
    name: 'waltz-d-major',
    key: { tonic: 2, mode: 'major' },
    tempoMap: [{ tick: 0, bpm: 132 }],
    timeSigMap: [{ tick: 0, numerator: 3, denominator: 4 }],
    chords: ['D', 'D', 'G', 'A', 'D', 'Bm', 'G', 'A', 'D', 'D', 'G', 'A', 'Bm', 'G', 'A', 'D'],
    rhythm: 'waltz',
    leadBars: [4, 15],
    leadRegister: [66, 86],
    seed: 3,
  },
  {
    name: 'ballad-e-minor-changes',
    key: { tonic: 4, mode: 'minor' },
    tempoMap: [
      { tick: 0, bpm: 80 },
      { tick: 8 * 1920, bpm: 96 },
    ],
    timeSigMap: sigMapFromBars([
      { bar: 0, numerator: 4, denominator: 4 },
      { bar: 8, numerator: 3, denominator: 4 },
      { bar: 12, numerator: 4, denominator: 4 },
    ]),
    chords: ['Em', 'C', 'G', 'D', 'Em', 'Am', 'Em', 'D', 'Em', 'C', 'G', 'D', 'Am7', 'C', 'D', 'Em'],
    rhythm: 'ballad',
    leadBars: [2, 15],
    leadRegister: [64, 86],
    seed: 4,
  },
  {
    name: 'arpeggio-c-major',
    key: { tonic: 0, mode: 'major' },
    tempoMap: [{ tick: 0, bpm: 110 }],
    timeSigMap: [{ tick: 0, numerator: 4, denominator: 4 }],
    chords: ['C', 'Am', 'F', 'G', 'C', 'Am', 'F', 'G', 'C', 'Am', 'Dm', 'G', 'C', 'F', 'G', 'C'],
    rhythm: 'arpeggio',
    leadBars: [4, 15],
    leadRegister: [72, 88],
    seed: 5,
  },
  {
    name: 'shuffle-e-major',
    key: { tonic: 4, mode: 'major' },
    tempoMap: [{ tick: 0, bpm: 100 }],
    timeSigMap: [{ tick: 0, numerator: 4, denominator: 4 }],
    chords: ['E5', 'E5', 'A5', 'A5', 'E5', 'E5', 'B5', 'A5', 'E5', 'A5', 'E5', 'B5'],
    rhythm: 'shuffle',
    leadBars: [2, 11],
    leadRegister: [68, 88],
    triplet: true,
    seed: 6,
  },
];

export interface TrueNote {
  pitch: number;
  onsetTicks: number;
  durationTicks: number;
  velocity: number;
  label: 'rhythm' | 'lead';
  gridOnset: number;
  /** Ordered offset in ms applied by strum spread (part of "true" playing, not noise). */
  eventKey: string;
}

export interface ChordTruth {
  tick: number; // beat start
  root: number;
  quality: ChordQuality;
}

export interface CleanSong {
  spec: SongSpec;
  notes: TrueNote[];
  chordsPerBeat: ChordTruth[];
  endTick: number;
}

/** Generates the clean (noise-free) performance of a song. */
export function generateSong(spec: SongSpec): CleanSong {
  const rng = mulberry32(spec.seed * 7919 + hashString(spec.name));
  const bars = barsFor(spec);
  const notes: TrueNote[] = [];
  const chordsPerBeat: ChordTruth[] = [];
  const ms = (msVal: number, tick: number) => msToTicksAt(msVal, tick, PPQ, spec.tempoMap);

  const scale = (spec.key.mode === 'major' ? MAJOR : MINOR).map((d) => (d + spec.key.tonic) % 12);
  let leadPitch = Math.round((spec.leadRegister[0] + spec.leadRegister[1]) / 2);

  bars.forEach((bar, bi) => {
    const chordName = spec.chords[bi];
    const v = VOICINGS[chordName];
    const pitches = voicingPitches(chordName);
    const beat = bar.ticksPerBeat;
    for (let b = 0; b < bar.numerator; b++) {
      chordsPerBeat.push({ tick: bar.startTick + b * beat, root: v.root, quality: v.quality });
    }

    // ---- Rhythm part ----
    const strum = (tick: number, dur: number, vel: number, up: boolean, subset = pitches) => {
      const ordered = up ? [...subset].reverse() : subset;
      const key = `r${tick}`;
      ordered.forEach((p, i) => {
        const spread = Math.round(ms(6 * i, tick));
        notes.push({
          pitch: p,
          onsetTicks: tick + spread,
          durationTicks: Math.max(1, dur - spread),
          velocity: Math.round(vel + uniform(rng, -6, 6)),
          label: 'rhythm',
          gridOnset: tick,
          eventKey: key,
        });
      });
    };
    const eighth = beat / 2;
    switch (spec.rhythm) {
      case 'strum8': {
        const pattern = [0, 1, 3, 5, 6, 7].filter((e) => e < bar.numerator * 2);
        pattern.forEach((e, i) => {
          const next = i + 1 < pattern.length ? pattern[i + 1] : bar.numerator * 2;
          strum(bar.startTick + e * eighth, (next - e) * eighth, e % 2 === 0 ? 92 : 76, e % 2 === 1);
        });
        break;
      }
      case 'strum4':
        for (let b = 0; b < bar.numerator; b++) strum(bar.startTick + b * beat, beat, b === 0 ? 96 : 84, false);
        break;
      case 'power8':
        for (let e = 0; e < bar.numerator * 2; e++)
          strum(bar.startTick + e * eighth, Math.round(eighth * 0.7), e % 2 === 0 ? 100 : 88, false);
        break;
      case 'arpeggio': {
        const seq = [...pitches.slice(0, 4), ...pitches.slice(1, 4).reverse(), pitches[pitches.length - 1]];
        for (let e = 0; e < bar.numerator * 2; e++) {
          const p = seq[e % seq.length];
          notes.push({
            pitch: p,
            onsetTicks: bar.startTick + e * eighth,
            durationTicks: Math.round(eighth * 1.5),
            velocity: Math.round(78 + uniform(rng, -8, 8)),
            label: 'rhythm',
            gridOnset: bar.startTick + e * eighth,
            eventKey: `a${bar.startTick + e * eighth}`,
          });
        }
        break;
      }
      case 'ballad':
        for (let b = 0; b < bar.numerator; b += 2) {
          const len = Math.min(2, bar.numerator - b) * beat;
          strum(bar.startTick + b * beat, len, b === 0 ? 90 : 80, false);
        }
        break;
      case 'waltz': {
        const bass = pitches[0];
        const upper = pitches.slice(1);
        notes.push({
          pitch: bass,
          onsetTicks: bar.startTick,
          durationTicks: beat,
          velocity: 96,
          label: 'rhythm',
          gridOnset: bar.startTick,
          eventKey: `w${bar.startTick}`,
        });
        for (let b = 1; b < bar.numerator; b++) strum(bar.startTick + b * beat, beat, 78, false, upper);
        break;
      }
      case 'shuffle': {
        const trip = beat / 3;
        for (let b = 0; b < bar.numerator; b++) {
          const t0 = bar.startTick + b * beat;
          const sub = pitches.slice(0, 3);
          strum(t0, 2 * trip, 98, false, sub);
          strum(t0 + 2 * trip, trip, 82, false, sub);
        }
        break;
      }
    }

    // ---- Lead part ----
    if (bi >= spec.leadBars[0] && bi <= spec.leadBars[1]) {
      const chordTones = new Set(pitches.map((p) => p % 12));
      const unit = spec.triplet ? beat / 3 : eighth; // smallest lead step
      const unitsPerBar = Math.round((bar.endTick - bar.startTick) / unit);
      // Rhythm pattern: sequence of note lengths in units (with occasional rests).
      const choices = spec.triplet ? [[2, 1], [3], [6], [1, 1, 1], [2, 1, 3]] : [[1, 1], [2], [4], [1, 1, 2], [3, 1], [2, 2]];
      let u = bi % 2 === 1 && rng() < 0.4 ? Math.round(unitsPerBar / 4) : 0; // sometimes start late
      while (u < unitsPerBar) {
        const group = pick(rng, choices);
        for (const len of group) {
          if (u >= unitsPerBar) break;
          const l = Math.min(len, unitsPerBar - u);
          const tick = bar.startTick + u * unit;
          if (rng() < 0.1) {
            u += l; // rest
            continue;
          }
          const strong = (tick - bar.startTick) % beat === 0;
          leadPitch = nextLeadPitch(rng, leadPitch, strong ? chordTones : new Set(scale), spec.leadRegister);
          const dur = Math.max(1, Math.round(l * unit * uniform(rng, 0.8, 0.95)));
          const vel = Math.round(uniform(rng, 72, 118));
          notes.push({
            pitch: leadPitch,
            onsetTicks: tick,
            durationTicks: dur,
            velocity: vel,
            label: 'lead',
            gridOnset: tick,
            eventKey: `l${tick}`,
          });
          // Occasional double-stop a third below.
          if (l >= 2 && rng() < 0.12) {
            const below = [3, 4].map((i) => leadPitch - i).find((p) => scale.includes(((p % 12) + 12) % 12));
            if (below !== undefined)
              notes.push({ pitch: below, onsetTicks: tick, durationTicks: dur, velocity: vel - 8, label: 'lead', gridOnset: tick, eventKey: `l${tick}` });
          }
          u += l;
        }
      }
    }
  });

  notes.sort((a, b) => a.onsetTicks - b.onsetTicks || a.pitch - b.pitch);
  return { spec, notes, chordsPerBeat, endTick: bars[bars.length - 1].endTick };
}

function nextLeadPitch(rng: Rng, prev: number, allowedPcs: Set<number>, reg: [number, number]): number {
  const candidates: number[] = [];
  for (let p = reg[0]; p <= reg[1]; p++) {
    if (!allowedPcs.has(p % 12)) continue;
    const d = Math.abs(p - prev);
    if (d >= 1 && d <= 4) candidates.push(p);
  }
  if (candidates.length === 0) {
    for (let p = reg[0]; p <= reg[1]; p++) if (allowedPcs.has(p % 12)) candidates.push(p);
    candidates.sort((a, b) => Math.abs(a - prev) - Math.abs(b - prev));
    return candidates[0] ?? prev;
  }
  // Drift back toward the middle of the register.
  const mid = (reg[0] + reg[1]) / 2;
  const weights = candidates.map((p) => 1 / (1 + Math.abs(p - mid) / 8));
  let r = rng() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < candidates.length; i++) {
    r -= weights[i];
    if (r <= 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

// ---------------- Noise model ----------------

export interface NoiseLevel {
  name: string;
  jitterMs: number; // onset jitter, uniform +/-
  spurious: number; // fraction of note count added as spurious short notes
  octave: number; // fraction of notes with octave errors
  dropped: number; // fraction of notes dropped
  velocityJitter: number;
}

export const NOISE_LEVELS: NoiseLevel[] = [
  { name: 'clean', jitterMs: 0, spurious: 0, octave: 0, dropped: 0, velocityJitter: 0 },
  { name: 'low', jitterMs: 15, spurious: 0.02, octave: 0.01, dropped: 0.01, velocityJitter: 8 },
  { name: 'medium', jitterMs: 25, spurious: 0.05, octave: 0.03, dropped: 0.03, velocityJitter: 12 },
  { name: 'high', jitterMs: 40, spurious: 0.1, octave: 0.05, dropped: 0.05, velocityJitter: 20 },
];

export type TruthLabel = 'rhythm' | 'lead' | 'noise';

export interface NoteTruth {
  label: TruthLabel;
  gridOnset: number | null; // null for spurious notes
  eventKey: string | null;
  octaveError: boolean;
  truePitch: number;
}

export interface Fixture {
  name: string;
  noise: string;
  model: NoteModel;
  truth: {
    key: { tonic: number; mode: 'major' | 'minor' };
    chordsPerBeat: ChordTruth[];
    notes: Record<string, NoteTruth>; // keyed by note id in model
    droppedCount: number;
  };
}

const TRACK_INDEX = 1; // track 0 of written files is the conductor track

/** Applies the noise model and builds a NoteModel whose ids/order match what the parser produces. */
export function applyNoise(song: CleanSong, level: NoiseLevel, seed = 0): Fixture {
  const rng = mulberry32(hashString(`${song.spec.name}:${level.name}:${seed}`));
  const { tempoMap } = song.spec;
  type Work = { pitch: number; onset: number; dur: number; vel: number; truth: NoteTruth };
  const work: Work[] = [];
  let dropped = 0;
  for (const n of song.notes) {
    if (rng() < level.dropped) {
      dropped++;
      continue;
    }
    const j = level.jitterMs ? Math.round(msToTicksAt(uniform(rng, -level.jitterMs, level.jitterMs), n.onsetTicks, PPQ, tempoMap)) : 0;
    const octaveError = rng() < level.octave;
    let pitch = n.pitch;
    if (octaveError) pitch += pitch > 70 ? -12 : 12;
    const endJ = level.jitterMs ? Math.round(msToTicksAt(uniform(rng, -level.jitterMs / 2, level.jitterMs / 2), n.onsetTicks, PPQ, tempoMap)) : 0;
    const onset = Math.max(0, n.onsetTicks + j);
    const dur = Math.max(10, n.durationTicks - j + endJ);
    const vel = Math.max(1, Math.min(127, Math.round(n.velocity + uniform(rng, -level.velocityJitter, level.velocityJitter))));
    work.push({
      pitch,
      onset,
      dur,
      vel,
      truth: { label: n.label, gridOnset: n.gridOnset, eventKey: n.eventKey, octaveError, truePitch: n.pitch },
    });
  }
  const spuriousCount = Math.round(song.notes.length * level.spurious);
  for (let i = 0; i < spuriousCount; i++) {
    const onset = Math.floor(uniform(rng, 0, song.endTick - 100));
    const pitch = Math.floor(uniform(rng, 42, 90));
    work.push({
      pitch,
      onset,
      dur: Math.max(5, Math.round(msToTicksAt(uniform(rng, 15, 70), onset, PPQ, tempoMap))),
      vel: Math.floor(uniform(rng, 8, 45)),
      truth: { label: 'noise', gridOnset: null, eventKey: null, octaveError: false, truePitch: pitch },
    });
  }
  // Resolve same-pitch overlaps exactly like the parser does (a re-attack closes the earlier note).
  work.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
  const lastByPitch = new Map<number, Work>();
  const kept: Work[] = [];
  for (const w of work) {
    const prev = lastByPitch.get(w.pitch);
    if (prev && prev.onset === w.onset) {
      // exact duplicate: keep the more "real" one
      if (prev.truth.label === 'noise' && w.truth.label !== 'noise') {
        Object.assign(prev, w);
      }
      continue;
    }
    if (prev && prev.onset + prev.dur > w.onset) prev.dur = w.onset - prev.onset;
    lastByPitch.set(w.pitch, w);
    kept.push(w);
  }
  kept.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch || a.dur - b.dur);
  const notes: Note[] = [];
  const truthMap: Record<string, NoteTruth> = {};
  kept.forEach((w, i) => {
    const id = `n${i}`;
    notes.push({
      id,
      pitch: w.pitch,
      onsetTicks: w.onset,
      rawOnsetTicks: w.onset,
      durationTicks: w.dur,
      rawDurationTicks: w.dur,
      velocity: w.vel,
      trackIndex: TRACK_INDEX,
      channel: 0,
    });
    truthMap[id] = w.truth;
  });
  const model: NoteModel = {
    ppq: PPQ,
    tempoMap: song.spec.tempoMap,
    timeSigMap: song.spec.timeSigMap,
    notes,
    trackNames: ['Conductor', 'Guitar'],
  };
  return {
    name: song.spec.name,
    noise: level.name,
    model,
    truth: { key: song.spec.key, chordsPerBeat: song.chordsPerBeat, notes: truthMap, droppedCount: dropped },
  };
}

export function buildFixture(specName: string, noiseName: string, seed = 0): Fixture {
  const spec = SONGS.find((s) => s.name === specName);
  const level = NOISE_LEVELS.find((l) => l.name === noiseName);
  if (!spec || !level) throw new Error(`Unknown fixture ${specName}/${noiseName}`);
  return applyNoise(generateSong(spec), level, seed);
}

export function allFixtures(noiseNames = NOISE_LEVELS.map((l) => l.name)): Fixture[] {
  const out: Fixture[] = [];
  for (const spec of SONGS) {
    const song = generateSong(spec);
    for (const l of NOISE_LEVELS) if (noiseNames.includes(l.name)) out.push(applyNoise(song, l));
  }
  return out;
}

/** Splits a fixture into separate rhythm and lead tracks (multi-track file, for parser tests). */
export function fixtureTracks(f: Fixture) {
  const byLabel = (label: TruthLabel) =>
    f.model.notes
      .filter((n) => f.truth.notes[n.id].label === label)
      .map((n) => ({ pitch: n.pitch, onsetTicks: n.rawOnsetTicks, durationTicks: n.rawDurationTicks, velocity: n.velocity }));
  return { rhythm: byLabel('rhythm'), lead: byLabel('lead'), noise: byLabel('noise') };
}
