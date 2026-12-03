// Core data model for Tab Forge (roadmap section 5.1).
// Pure types only: no runtime code, no DOM.

/** Every analysis decision carries one of these so the UI can explain it and tests can assert on it. */
export type ReasonCode =
  // parser
  | 'zero_length'
  // denoise stage 1
  | 'too_short'
  | 'too_quiet'
  | 'out_of_range'
  | 'octave_folded'
  | 'merged_duplicate'
  | 'merge_extended'
  // fingering
  | 'no_string_available'
  // separation
  | 'sep_stream'
  | 'sep_chord_event'
  | 'sep_power_chord'
  | 'sep_user'
  | 'sep_hysteresis'
  // denoise stage 2
  | 'repetition_outlier'
  | 'svd_low_energy'
  // simplification
  | 'ornament_run'
  | 'run_reduced'
  | 'offbeat_pickup'
  | 'voicing_reduced'
  | 'passing_tone'
  | 'octave_transposed'
  | 'density_thinned'
  | 'downbeat_emphasis'
  | 'voice_limit'
  | 'reanchored'
  | 'feasibility_fix'
  | 'unresolvable';

export interface Note {
  id: string;
  pitch: number; // MIDI pitch 0-127 (may differ from originalPitch after octave folding)
  onsetTicks: number; // quantized onset
  rawOnsetTicks: number; // original onset, never discarded
  durationTicks: number; // quantized
  rawDurationTicks: number;
  velocity: number; // 1-127
  trackIndex: number;
  channel: number;
  synthesized?: boolean;
  removedBy?: ReasonCode; // set when filtered out; note is kept in the model, not deleted
  originalPitch?: number; // set when the pitch was changed (octave fold / transposition)
  flags?: ReasonCode[]; // non-removing decisions (e.g. octave_folded, run_reduced)
}

export interface TempoPoint {
  tick: number;
  bpm: number;
}

export interface TimeSigPoint {
  tick: number;
  numerator: number;
  denominator: number;
}

export interface NoteModel {
  ppq: number;
  tempoMap: TempoPoint[];
  timeSigMap: TimeSigPoint[];
  notes: Note[];
  trackNames: string[];
}

export interface NoteEvent {
  id: string;
  onsetTicks: number;
  noteIds: string[];
}

export type PartLabel = 'rhythm' | 'lead';

export interface FeatureVector {
  polyphony: number; // inverse polyphony, higher = more lead-like
  register: number;
  regularity: number; // inverse regularity
  articulation: number;
  continuity: number;
  intervalShape: number;
}

export const FEATURE_KEYS: (keyof FeatureVector)[] = [
  'polyphony',
  'register',
  'regularity',
  'articulation',
  'continuity',
  'intervalShape',
];

export interface Assignment {
  noteId: string;
  label: PartLabel;
  pLead: number; // 0..1
  confidence: number; // |pLead - 0.5| * 2
  features: FeatureVector;
  source: 'auto' | 'user';
  reasons: ReasonCode[];
  streamId?: string;
}

export interface Section {
  id: string;
  startBar: number;
  endBar: number; // inclusive
}

export type ChordQuality = 'maj' | 'min' | '7' | 'maj7' | 'min7' | 'sus2' | 'sus4' | 'dim' | '5';

export interface Chord {
  startTick: number;
  endTick: number;
  root: number; // pitch class 0-11
  quality: ChordQuality;
  confidence: number;
}

export interface FretPosition {
  string: number; // 0 = lowest-pitched string
  fret: number; // absolute fret (pitch = tuning[string] + fret); fret >= capo
}

export interface InstrumentConfig {
  strings: number; // 4-12, default 6
  tuning: number[]; // open-string MIDI pitches, lowest string first
  capo: number;
  maxFret: number;
}

export interface Bar {
  index: number;
  startTick: number;
  endTick: number; // exclusive
  numerator: number;
  denominator: number;
  ticksPerBeat: number;
}

export interface KeyCandidate {
  tonic: number; // pitch class
  mode: 'major' | 'minor';
  score: number; // correlation
}
