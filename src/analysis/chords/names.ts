import type { Chord, ChordQuality } from '../../types';

export const PITCH_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export const QUALITY_SUFFIX: Record<ChordQuality, string> = {
  maj: '',
  min: 'm',
  '7': '7',
  maj7: 'maj7',
  min7: 'm7',
  sus2: 'sus2',
  sus4: 'sus4',
  dim: 'dim',
  '5': '5',
};

export function chordName(c: Pick<Chord, 'root' | 'quality'>): string {
  return PITCH_NAMES[((c.root % 12) + 12) % 12] + QUALITY_SUFFIX[c.quality];
}

export function pitchName(p: number): string {
  return `${PITCH_NAMES[((p % 12) + 12) % 12]}${Math.floor(p / 12) - 1}`;
}

export function keyName(k: { tonic: number; mode: 'major' | 'minor' }): string {
  return `${PITCH_NAMES[k.tonic]} ${k.mode}`;
}

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Parses a pitch name like "E2", "F#3" or "Bb1" into a MIDI pitch; returns null if invalid. */
export function parsePitchName(s: string): number | null {
  const m = /^\s*([A-Ga-g])([#b]?)(-?\d)\s*$/.exec(s);
  if (!m) return null;
  const pc = LETTER[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  const p = (Number(m[3]) + 1) * 12 + pc;
  return p >= 0 && p <= 127 ? p : null;
}

/** Parses a tuning written lowest string first, e.g. "E2 A2 D3 G3 B3 E4". */
export function parseTuning(s: string): number[] | null {
  const parts = s.split(/[\s,]+/).filter(Boolean);
  const pitches = parts.map(parsePitchName);
  if (pitches.length < 4 || pitches.length > 12 || pitches.some((p) => p === null)) return null;
  return pitches as number[];
}

export function tuningText(t: number[]): string {
  return t.map(pitchName).join(' ');
}
