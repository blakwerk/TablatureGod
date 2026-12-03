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
