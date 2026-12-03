// The full analysis pipeline (roadmap 5, "Pipeline overview"). Pure and deterministic:
// the same model and settings always produce the same result. Runs in a Web Worker in the app.
import type { Bar, Chord, FretPosition, InstrumentConfig, KeyCandidate, Note, NoteEvent, NoteModel } from '../types';
import { defaults, clone, type ChordConfig, type DenoiseConfig, type FingeringConfig, type KeyConfig, type QuantizeConfig, type SkillProfileName } from '../config';
import { detectKey } from './key/key';
import { recognizeChords } from './chords/chords';
import { applyHardFilters } from './denoise/hardFilters';
import { quantize } from './quantize/quantize';
import { solveFingering, type FingerEvent } from '../fingering/fingering';

export interface PipelineSettings {
  instrument: InstrumentConfig;
  quantize: QuantizeConfig;
  denoise: DenoiseConfig;
  fingering: FingeringConfig;
  profile: SkillProfileName;
  restored: string[];
  keyConfig: KeyConfig;
  chords: ChordConfig;
  /** Manual key entry always overrides detection. */
  keyOverride: { tonic: number; mode: 'major' | 'minor' } | null;
}

export function defaultSettings(instrument?: InstrumentConfig): PipelineSettings {
  return {
    instrument: instrument ?? { strings: 6, tuning: [40, 45, 50, 55, 59, 64], capo: 0, maxFret: 24 },
    quantize: clone(defaults.quantize),
    denoise: clone(defaults.denoise),
    fingering: clone(defaults.fingering),
    profile: 'advanced',
    restored: [],
    keyConfig: clone(defaults.key),
    chords: clone(defaults.chords),
    keyOverride: null,
  };
}

export interface PipelineResult {
  ppq: number;
  tempoMap: NoteModel['tempoMap'];
  timeSigMap: NoteModel['timeSigMap'];
  bars: Bar[];
  barGrids: string[];
  notes: Note[]; // every note, including removed ones (removedBy set)
  events: NoteEvent[];
  positions: Record<string, FretPosition>;
  keyCandidates: KeyCandidate[];
  key: { tonic: number; mode: 'major' | 'minor' };
  /** Chords recognized on the whole (unseparated) track. */
  chords: Chord[];
  timings: Record<string, number>;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function toFingerEvents(events: NoteEvent[], byId: Map<string, Note>, include?: (n: Note) => boolean): FingerEvent[] {
  return events
    .map((e) => ({
      id: e.id,
      onsetTicks: e.onsetTicks,
      notes: e.noteIds
        .map((id) => byId.get(id)!)
        .filter((n) => !n.removedBy && (!include || include(n)))
        .map((n) => ({ id: n.id, pitch: n.pitch })),
    }))
    .filter((e) => e.notes.length > 0);
}

export function runPipeline(input: NoteModel, settings: PipelineSettings): PipelineResult {
  const timings: Record<string, number> = {};
  let t = now();
  const lap = (name: string) => {
    const n = now();
    timings[name] = n - t;
    t = n;
  };
  const filtered = applyHardFilters(input, settings.instrument, settings.denoise.stage1, { restored: new Set(settings.restored) });
  lap('denoise1');
  const q = quantize(filtered, settings.quantize);
  lap('quantize');
  const byId = new Map(q.model.notes.map((n) => [n.id, n]));
  const keyCandidates = q.model.notes.some((n) => !n.removedBy) ? detectKey(q.model.notes, settings.keyConfig, { ppq: q.model.ppq }) : [];
  const key = settings.keyOverride ?? (keyCandidates[0] ? { tonic: keyCandidates[0].tonic, mode: keyCandidates[0].mode } : { tonic: 0, mode: 'major' as const });
  lap('key');
  const chords = recognizeChords(q.model.notes, q.bars, settings.chords);
  lap('chords');
  const profile = defaults.skillProfiles.profiles[settings.profile];
  const fing = solveFingering(toFingerEvents(q.events, byId), settings.instrument, settings.fingering, {
    maxSpan: profile.maxFretSpan,
    part: 'mixed',
    ppq: q.model.ppq,
  });
  for (const id of fing.unplayable) {
    const n = byId.get(id);
    if (n && !n.removedBy) n.removedBy = 'no_string_available';
  }
  lap('fingering');
  return {
    ppq: q.model.ppq,
    tempoMap: q.model.tempoMap,
    timeSigMap: q.model.timeSigMap,
    bars: q.bars,
    barGrids: q.barGrids,
    notes: q.model.notes,
    events: q.events,
    positions: fing.positions,
    keyCandidates,
    key,
    chords,
    timings,
  };
}
