import { describe, expect, it } from 'vitest';
import { selfSimilarityFilter, svdFilter } from '../../src/analysis/denoise/stage2';
import { checkFeasibility, fingersNeeded } from '../../src/analysis/feasibility/feasibility';
import { runPipeline, defaultSettings } from '../../src/analysis/pipeline';
import { defaults, clone, type PresetName } from '../../src/config';
import { allFixtures, buildFixture } from '../../src/fixtures/synth';
import { note } from './helpers';
import type { Bar, Note } from '../../src/types';

const bars: Bar[] = Array.from({ length: 8 }, (_, i) => ({ index: i, startTick: i * 1920, endTick: (i + 1) * 1920, numerator: 4, denominator: 4, ticksPerBeat: 480 }));

function repeatingPart(): Note[] {
  const ns: Note[] = [];
  for (let b = 0; b < 8; b++) for (let e = 0; e < 8; e++) ns.push(note(45 + (e % 3) * 7, b * 1920 + e * 240, 200, 90, { id: `r${b}-${e}` }));
  ns.push(note(70, 3 * 1920 + 120, 60, 40, { id: 'odd' })); // quiet, short, appears in one bar only
  return ns;
}

describe('denoise stage 2', () => {
  it('self-similarity filter removes repetition outliers only, deterministically, with a reason', () => {
    const ns = repeatingPart();
    const cfg = defaults.denoise.stage2.selfSimilarity;
    const a = selfSimilarityFilter(ns, bars, 480, cfg);
    expect([...a.entries()]).toEqual([['odd', 'repetition_outlier']]);
    expect([...selfSimilarityFilter(ns, bars, 480, cfg).entries()]).toEqual([...a.entries()]);
    expect(ns.every((n) => !n.removedBy)).toBe(true); // subtractive by report only, input untouched
  });

  it('SVD filter removes low-energy notes, never touches pitch or timing, and honours protection', () => {
    const ns = repeatingPart();
    const before = JSON.stringify(ns);
    const cfg = defaults.denoise.stage2.svd;
    const out = svdFilter(ns, bars, 480, cfg);
    expect(out.get('odd')).toBe('svd_low_energy');
    expect([...out.values()].every((r) => r === 'svd_low_energy')).toBe(true);
    expect(JSON.stringify(ns)).toBe(before);
    expect(svdFilter(ns, bars, 480, cfg, { protectedIds: new Set(['odd']) }).has('odd')).toBe(false);
    expect([...svdFilter(ns, bars, 480, cfg).keys()]).toEqual([...out.keys()]);
  });

  it('removes injected noise on fixtures when enabled in the pipeline', () => {
    const f = buildFixture('pop-g-major', 'high');
    const s = defaultSettings();
    s.denoise.stage2.selfSimilarity.enabled = true;
    const r = runPipeline(f.model, s);
    const rem = r.notes.filter((n) => n.removedBy === 'repetition_outlier');
    expect(rem.length).toBeGreaterThan(0);
  });
});

describe('feasibility', () => {
  it('counts a barre as one finger', () => {
    // F major barre: 1 3 3 2 1 1
    expect(fingersNeeded([0, 1, 2, 3, 4, 5].map((s, i) => ({ string: s, fret: [1, 3, 3, 2, 1, 1][i] })), 0)).toBe(4);
    expect(fingersNeeded([{ string: 0, fret: 0 }], 0)).toBe(0);
  });

  it('flags wide stretches, fast shifts and dense runs', () => {
    const inst = defaults.skillProfiles.profiles.beginner;
    const instrument = { strings: 6, tuning: [40, 45, 50, 55, 59, 64], capo: 0, maxFret: 24 };
    const ns = [note(41, 0, 240, 90, { id: 'a' }), note(53, 0, 240, 90, { id: 'b' })]; // frets 1 and 8 on adjacent strings
    const pos = { a: { string: 0, fret: 1 }, b: { string: 1, fret: 8 } };
    const v = checkFeasibility({ notes: ns, positions: pos, instrument, profile: inst, ppq: 480, tempoMap: [{ tick: 0, bpm: 120 }] });
    expect(v.map((x) => x.reason)).toContain('span_too_wide');
    const run = Array.from({ length: 16 }, (_, i) => note(64 + (i % 2), i * 60, 60, 90, { id: `x${i}` })); // 32nds at 120 bpm = 16/s
    const runPos = Object.fromEntries(run.map((n) => [n.id, { string: 5, fret: n.pitch - 64 }]));
    expect(checkFeasibility({ notes: run, positions: runPos, instrument, profile: inst, ppq: 480, tempoMap: [{ tick: 0, bpm: 120 }] }).map((x) => x.reason)).toContain('too_dense');
    const shift = [note(65, 0, 60, 90, { id: 's1' }), note(76, 60, 60, 90, { id: 's2' })]; // fret 1 -> fret 12 in 62 ms
    const sp = { s1: { string: 5, fret: 1 }, s2: { string: 5, fret: 12 } };
    expect(checkFeasibility({ notes: shift, positions: sp, instrument, profile: inst, ppq: 480, tempoMap: [{ tick: 0, bpm: 120 }] }).map((x) => x.reason)).toContain('shift_too_fast');
  });
});

describe('simplification presets', () => {
  it('after "playable" (and every other preset), all passages pass the checks or are explicitly flagged', () => {
    let flaggedPlayable = 0;
    for (const preset of ['full', 'playable', 'bareBones'] as PresetName[]) {
      for (const f of allFixtures()) {
        const s = defaultSettings();
        s.preset = preset;
        s.profile = defaults.skillProfiles.presets[preset].profile as never;
        const r = runPipeline(f.model, s);
        const profile = defaults.skillProfiles.profiles[s.profile];
        for (const part of ['rhythm', 'lead'] as const) {
          const notes = r.parts[part].map((id) => r.notes.find((n) => n.id === id)!);
          const v = checkFeasibility({ notes, positions: r.positions, instrument: s.instrument, profile, ppq: r.ppq, tempoMap: r.tempoMap });
          // every remaining violation is reported as unresolved
          expect(v.length, `${preset} ${f.name}.${f.noise} ${part}`).toBe(r.unresolved[part].length);
          if (preset === 'playable') flaggedPlayable += v.length;
        }
        // every removed note carries a reason, every changed pitch is flagged, nothing is invented
        for (const n of r.notes) {
          if (n.originalPitch !== undefined) expect(n.flags?.some((x) => x === 'octave_folded' || x === 'octave_transposed')).toBe(true);
          expect(n.synthesized).toBeFalsy();
        }
        expect(r.notes.length).toBe(f.model.notes.length);
      }
    }
    console.log(`playable: ${flaggedPlayable} passage(s) flagged unresolvable across all fixtures`);
    expect(flaggedPlayable).toBeLessThanOrEqual(3);
  });

  it('keeps chord changes anchored: each chord change keeps a root in the rhythm part', () => {
    const f = buildFixture('pop-g-major', 'medium');
    const s = defaultSettings();
    s.preset = 'bareBones';
    s.profile = 'beginner';
    const r = runPipeline(f.model, s);
    const rhythm = new Set(r.parts.rhythm);
    for (const c of r.rhythmChords) {
      const beat = 480;
      const has = r.notes.some((n) => rhythm.has(n.id) && n.onsetTicks >= c.startTick && n.onsetTicks < c.startTick + beat && n.pitch % 12 === c.root);
      expect(has, `chord at ${c.startTick}`).toBe(true);
    }
  });

  it('density slider and per-section budgets remove notes, with reason codes, and keep downbeats', () => {
    const f = buildFixture('pop-g-major', 'clean');
    const full = runPipeline(f.model, defaultSettings());
    const s = defaultSettings();
    s.density = 0.5;
    const half = runPipeline(f.model, s);
    expect(half.parts.rhythm.length + half.parts.lead.length).toBeLessThan(full.parts.rhythm.length + full.parts.lead.length);
    expect(half.notes.some((n) => n.removedBy === 'density_thinned')).toBe(true);
    const bars = half.bars;
    const downbeatsKept = full.notes.filter((n) => !n.removedBy && bars.some((b) => b.startTick === n.onsetTicks)).every((n) => {
      const h = half.notes.find((x) => x.id === n.id)!;
      return !h.removedBy || h.removedBy !== 'density_thinned';
    });
    expect(downbeatsKept).toBe(true);
    const b = clone(defaultSettings());
    b.budgets = { [full.separation.sections[0].id]: 0.3 };
    const budget = runPipeline(f.model, b);
    const first = full.separation.sections[0];
    const inFirst = (r: typeof full) => r.notes.filter((n) => n.removedBy === 'density_thinned' && n.onsetTicks < r.bars[first.endBar].endTick).length;
    expect(inFirst(budget)).toBeGreaterThan(0);
    expect(budget.notes.filter((n) => n.removedBy === 'density_thinned' && n.onsetTicks >= budget.bars[first.endBar].endTick).length).toBe(0);
  });

  it('processes a long song quickly (5-minute song budget)', () => {
    // 6 fixtures back to back ~ 3 minutes; scale check to stay well under 5 s
    const f = buildFixture('pop-g-major', 'medium');
    const notes: Note[] = [];
    const len = 16 * 1920;
    for (let k = 0; k < 8; k++) for (const n of f.model.notes) notes.push({ ...n, id: `${n.id}-${k}`, onsetTicks: n.onsetTicks + k * len, rawOnsetTicks: n.rawOnsetTicks + k * len });
    const model = { ...f.model, notes };
    const s = defaultSettings();
    s.preset = 'playable';
    s.profile = 'intermediate';
    const t0 = performance.now();
    runPipeline(model, s);
    const ms = performance.now() - t0;
    console.log(`128 bars (~5 min at 100 bpm), ${notes.length} notes: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(5000);
  });
});
