import { describe, expect, it } from 'vitest';
import { detectKey } from '../../src/analysis/key/key';
import { recognizeChords } from '../../src/analysis/chords/chords';
import { chordName, keyName } from '../../src/analysis/chords/names';
import { runPipeline, defaultSettings } from '../../src/analysis/pipeline';
import { defaults } from '../../src/config';
import { allFixtures } from '../../src/fixtures/synth';
import { chordAccuracy } from '../../src/eval/chordEval';

describe('key detection', () => {
  it('finds the correct key on every synthetic fixture at every noise level', () => {
    const got: string[][] = [];
    for (const f of allFixtures()) {
      const r = runPipeline(f.model, defaultSettings());
      const top = detectKey(r.notes, defaults.key, { ppq: r.ppq });
      expect(top.length).toBe(3);
      got.push([`${f.name}.${f.noise}`, keyName(top[0]), keyName(f.truth.key)]);
    }
    console.log(got.map((g) => g.join(' ')).join('\n'));
    for (const [n, a, b] of got) expect(a, n).toBe(b);
  });
});

describe('chord recognition', () => {
  it('reaches at least 95% beat accuracy on clean fixtures and degrades gracefully with noise', () => {
    const rows: string[] = [];
    const accs: [string, number, number][] = [];
    for (const f of allFixtures()) {
      const r = runPipeline(f.model, defaultSettings());
      const chords = recognizeChords(r.notes, r.bars, defaults.chords);
      const acc = chordAccuracy(chords, f.truth.chordsPerBeat);
      rows.push(`${f.name}.${f.noise}: ${(acc * 100).toFixed(1)}%`);
      accs.push([`${f.name}.${f.noise}`, acc, f.noise === 'clean' ? 0.95 : 0.75]);
      for (const c of chords) {
        expect(c.confidence).toBeGreaterThanOrEqual(0);
        expect(c.confidence).toBeLessThanOrEqual(1);
      }
    }
    console.log(rows.join('\n'));
    for (const [n, a, min] of accs) expect(a, n).toBeGreaterThanOrEqual(min);
  });

  it('names chords', () => {
    expect(chordName({ root: 9, quality: 'min7' })).toBe('Am7');
    expect(chordName({ root: 10, quality: '5' })).toBe('Bb5');
  });
});

describe('tuning names', () => {
  it('parses and prints tunings', async () => {
    const { parseTuning, tuningText } = await import('../../src/analysis/chords/names');
    expect(parseTuning('E2 A2 D3 G3 B3 E4')).toEqual([40, 45, 50, 55, 59, 64]);
    expect(parseTuning('D2 A2 D3 G3 A3 D4')).toEqual([38, 45, 50, 55, 57, 62]);
    expect(parseTuning('Eb2 Ab2 Db3 Gb3 Bb3 Eb4')).toEqual([39, 44, 49, 54, 58, 63]);
    expect(parseTuning('E2 nonsense')).toBeNull();
    expect(tuningText([40, 45, 50, 55, 59, 64])).toBe('E2 A2 D3 G3 B3 E4');
  });
});
