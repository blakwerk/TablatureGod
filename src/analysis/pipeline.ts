// The full analysis pipeline (roadmap 5, "Pipeline overview"). Pure and deterministic:
// the same model and settings always produce the same result. Runs in a Web Worker in the app.
import type { Bar, Chord, FretPosition, InstrumentConfig, KeyCandidate, Note, NoteEvent, NoteModel } from '../types';
import { defaults, clone, type ChordConfig, type DenoiseConfig, type FingeringConfig, type KeyConfig, type QuantizeConfig, type SeparationConfig, type SeparationWeights, type PresetName, type SimplifyConfig, type SkillProfileName } from '../config';
import { detectKey } from './key/key';
import { recognizeChords } from './chords/chords';
import { separate, type Corrections, type SeparationResult } from './separation/separate';
import { applyHardFilters } from './denoise/hardFilters';
import { quantize } from './quantize/quantize';
import { type FingerEvent } from '../fingering/fingering';
import { selfSimilarityFilter, svdFilter } from './denoise/stage2';
import { simplifyPart } from './simplify/simplify';
import type { Violation } from './feasibility/feasibility';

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
  separation: SeparationConfig;
  weights: SeparationWeights;
  /** User reassignments (noteId -> part); always override automatic labels. */
  corrections: Corrections;
  preset: PresetName;
  simplify: SimplifyConfig;
  /** 0..1: fraction of removable notes to keep (1 = no extra thinning). */
  density: number;
  /** Per-section density override, keyed by section id. */
  budgets: Record<string, number>;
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
    separation: clone(defaults.separation),
    weights: clone(defaults.separationWeights),
    corrections: {},
    preset: 'full',
    simplify: clone(defaults.simplify),
    density: 1,
    budgets: {},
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
  separation: SeparationResult;
  /** Active note ids per part. */
  parts: { rhythm: string[]; lead: string[] };
  /** Chords recognized on the rhythm part (shown above the rhythm tab). */
  rhythmChords: Chord[];
  /** Passages that are still hard to play after simplification (explicitly flagged as unresolvable). */
  unresolved: { rhythm: Violation[]; lead: Violation[] };
  /** Hard passages found before simplification. */
  initialViolations: { rhythm: Violation[]; lead: Violation[] };
  /** How many notes each stage removed. */
  removedBy: Record<string, number>;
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
  const sep = separate({ notes: q.model.notes, events: q.events, bars: q.bars, ppq: q.model.ppq }, settings.separation, settings.weights, settings.corrections);
  lap('separation');
  // Denoise stage 2 (optional, per part, subtractive).
  const partOf = (n: Note) => sep.assignments[n.id]?.label;
  const st2 = settings.denoise.stage2;
  for (const part of ['rhythm', 'lead'] as const) {
    const partNotes = q.model.notes.filter((n) => !n.removedBy && partOf(n) === part);
    const removals = new Map<string, string>();
    if (st2.selfSimilarity.enabled) for (const [id, r] of selfSimilarityFilter(partNotes, q.bars, q.model.ppq, st2.selfSimilarity)) removals.set(id, r);
    if (st2.svd.enabled && (part === 'rhythm' || st2.svd.applyToLead)) {
      const protectedIds = new Set<string>();
      if (part === 'lead') {
        for (const stream of sep.streams) {
          const ns = stream.noteIds.map((id) => byId.get(id)!).filter(Boolean);
          if (!ns.length) continue;
          const span = ns[ns.length - 1].onsetTicks + ns[ns.length - 1].durationTicks - ns[0].onsetTicks;
          if (span > st2.svd.protectStreamBeats * q.model.ppq) for (const n of ns) protectedIds.add(n.id);
        }
      }
      for (const [id, r] of svdFilter(partNotes, q.bars, q.model.ppq, st2.svd, { protectedIds })) if (!removals.has(id)) removals.set(id, r);
    }
    for (const [id, r] of removals) byId.get(id)!.removedBy = r as Note['removedBy'];
  }
  lap('denoise2');

  const activeIdsOf = (label: 'rhythm' | 'lead') => q.model.notes.filter((n) => !n.removedBy && partOf(n) === label).map((n) => n.id);
  const rhythmBefore = new Set(activeIdsOf('rhythm'));
  const rhythmChords = rhythmBefore.size ? recognizeChords(q.model.notes.filter((n) => rhythmBefore.has(n.id)), q.bars, settings.chords) : [];
  lap('rhythmChords');

  // Simplification + feasibility per part (fingering is solved inside, with the profile's limits).
  const preset = defaults.skillProfiles.presets[settings.preset];
  const profile = defaults.skillProfiles.profiles[settings.profile];
  const positions: Record<string, FretPosition> = {};
  const unresolved = { rhythm: [] as Violation[], lead: [] as Violation[] };
  const initialViolations = { rhythm: [] as Violation[], lead: [] as Violation[] };
  for (const part of ['rhythm', 'lead'] as const) {
    const res = simplifyPart({
      part,
      notes: q.model.notes.filter((n) => partOf(n) === part),
      bars: q.bars,
      sections: sep.sections,
      chords: rhythmChords,
      ppq: q.model.ppq,
      tempoMap: q.model.tempoMap,
      instrument: settings.instrument,
      fingering: settings.fingering,
      profile,
      preset,
      cfg: settings.simplify,
      density: settings.density,
      budgets: settings.budgets,
    });
    Object.assign(positions, res.positions);
    unresolved[part] = res.unresolved;
    initialViolations[part] = res.initial;
  }
  lap('simplify');
  const parts = { rhythm: activeIdsOf('rhythm'), lead: activeIdsOf('lead') };
  const removedBy: Record<string, number> = {};
  for (const n of q.model.notes) if (n.removedBy) removedBy[n.removedBy] = (removedBy[n.removedBy] ?? 0) + 1;
  return {
    ppq: q.model.ppq,
    tempoMap: q.model.tempoMap,
    timeSigMap: q.model.timeSigMap,
    bars: q.bars,
    barGrids: q.barGrids,
    notes: q.model.notes,
    events: q.events,
    positions,
    keyCandidates,
    key,
    chords,
    separation: sep,
    parts,
    rhythmChords,
    unresolved,
    initialViolations,
    removedBy,
    timings,
  };
}
