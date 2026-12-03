// Default configuration, loaded from config/*.json. Pure modules receive config as arguments;
// this file only provides the defaults.
import quantize from '../config/quantize.json';
import denoise from '../config/denoise.json';
import separationWeights from '../config/separation-weights.json';
import separation from '../config/separation.json';
import skillProfiles from '../config/skill-profiles.json';
import tunings from '../config/tunings.json';
import chords from '../config/chords.json';
import key from '../config/key.json';
import fingering from '../config/fingering.json';
import simplify from '../config/simplify.json';
import feedback from '../config/feedback.json';
import type { InstrumentConfig } from './types';

export type QuantizeConfig = typeof quantize;
export type DenoiseConfig = typeof denoise;
export type Stage1Config = DenoiseConfig['stage1'];
export type Stage2Config = DenoiseConfig['stage2'];
export type SeparationWeights = typeof separationWeights;
export type SeparationConfig = typeof separation;
export type SkillProfile = (typeof skillProfiles)['profiles']['beginner'];
export type SkillProfileName = keyof (typeof skillProfiles)['profiles'];
export type PresetName = keyof (typeof skillProfiles)['presets'];
export type Preset = {
  profile: SkillProfileName;
  rules: string[];
  voiceLimit: number | null;
  downbeatEmphasis: boolean;
};
export type ChordConfig = typeof chords;
export type KeyConfig = typeof key;
export type FingeringConfig = typeof fingering;
export type SimplifyConfig = typeof simplify;
export type FeedbackConfig = typeof feedback;
export type TuningPreset = { id: string; name: string; tuning: number[] };

export const defaults = {
  quantize,
  denoise,
  separationWeights,
  separation,
  skillProfiles: skillProfiles as { profiles: Record<SkillProfileName, SkillProfile>; presets: Record<PresetName, Preset> },
  tunings: tunings as { presets: TuningPreset[]; default: string },
  chords,
  key,
  fingering,
  simplify,
  feedback,
};

export const STANDARD_TUNING = [40, 45, 50, 55, 59, 64];

export function defaultInstrument(): InstrumentConfig {
  return { strings: 6, tuning: [...STANDARD_TUNING], capo: 0, maxFret: 24 };
}

export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
