import { describe, expect, it } from 'vitest';
import { applyHardFilters } from '../../src/analysis/denoise/hardFilters';
import { defaults, defaultInstrument, clone } from '../../src/config';
import { note, model } from './helpers';

const cfg = defaults.denoise.stage1;
const inst = defaultInstrument();

describe('denoise stage 1 hard filters', () => {
  it('marks notes shorter than a 1/32 note as too_short', () => {
    const m = model([note(60, 0, 59, 90, { id: 'a' }), note(62, 0, 60, 90, { id: 'b' })]);
    const out = applyHardFilters(m, inst, cfg);
    expect(out.notes.find((n) => n.id === 'a')!.removedBy).toBe('too_short');
    expect(out.notes.find((n) => n.id === 'b')!.removedBy).toBeUndefined();
  });

  it('marks quiet notes as too_quiet', () => {
    const out = applyHardFilters(model([note(60, 0, 480, 19, { id: 'a' }), note(60, 960, 480, 20, { id: 'b' })]), inst, cfg);
    expect(out.notes.map((n) => n.removedBy ?? null)).toEqual(['too_quiet', null]);
  });

  it('folds out-of-range pitches by octave, and drops them only when folding fails', () => {
    const out = applyHardFilters(model([note(30, 0, 480, 90, { id: 'low' }), note(100, 480, 480, 90, { id: 'high' })]), inst, cfg);
    const low = out.notes.find((n) => n.id === 'low')!;
    expect(low.pitch).toBe(42);
    expect(low.originalPitch).toBe(30);
    expect(low.flags).toContain('octave_folded');
    expect(out.notes.find((n) => n.id === 'high')!.pitch).toBe(88);
    const noFold = clone(cfg);
    noFold.outOfRange.octaveFold = false;
    const out2 = applyHardFilters(model([note(30, 0, 480, 90, { id: 'low' })]), inst, noFold);
    expect(out2.notes[0].removedBy).toBe('out_of_range');
    // A range narrower than an octave makes folding fail for some pitches.
    const tiny = { strings: 1, tuning: [60], capo: 0, maxFret: 5 };
    const out3 = applyHardFilters(model([note(67, 0, 480, 90)]), tiny, cfg);
    expect(out3.notes[0].removedBy).toBe('out_of_range');
  });

  it('merges same-pitch re-attacks within 30 ms', () => {
    // 120 bpm, ppq 480: 30 ms = 28.8 ticks
    const out = applyHardFilters(
      model([note(60, 0, 100, 90, { id: 'a' }), note(60, 20, 400, 80, { id: 'b' }), note(60, 600, 100, 90, { id: 'c' })]),
      inst,
      cfg,
    );
    const [a, b, c] = out.notes;
    expect(b.removedBy).toBe('merged_duplicate');
    expect(a.durationTicks).toBe(420);
    expect(a.flags).toContain('merge_extended');
    expect(c.removedBy).toBeUndefined();
  });

  it('never deletes notes, is idempotent, and respects toggles and restored notes', () => {
    const m = model([note(60, 0, 10, 90, { id: 'a' }), note(60, 5, 400, 10, { id: 'b' }), note(20, 500, 400, 90, { id: 'c' }), note(64, 900, 400, 90, { id: 'd' })]);
    const once = applyHardFilters(m, inst, cfg);
    const twice = applyHardFilters(once, inst, cfg);
    expect(once.notes.length).toBe(m.notes.length);
    expect(twice).toEqual(once);
    expect(m.notes[0].removedBy).toBeUndefined(); // input not mutated
    const off = clone(cfg);
    off.minDuration.enabled = false;
    off.velocityFloor.enabled = false;
    off.outOfRange.enabled = false;
    off.mergeDuplicates.enabled = false;
    expect(applyHardFilters(m, inst, off).notes.every((n) => !n.removedBy)).toBe(true);
    const restored = applyHardFilters(m, inst, cfg, { restored: new Set(['a']) });
    expect(restored.notes[0].removedBy).toBeUndefined();
  });

  it('removes most injected spurious notes on synthetic fixtures while keeping real ones', async () => {
    const { allFixtures } = await import('../../src/fixtures/synth');
    for (const f of allFixtures(['high'])) {
      const out = applyHardFilters(f.model, inst, cfg);
      const noise = out.notes.filter((n) => f.truth.notes[n.id].label === 'noise');
      const real = out.notes.filter((n) => f.truth.notes[n.id].label !== 'noise');
      const noiseRemoved = noise.filter((n) => n.removedBy).length / noise.length;
      const realRemoved = real.filter((n) => n.removedBy).length / real.length;
      expect(noiseRemoved, f.name).toBeGreaterThan(0.6);
      // real notes can be truncated by a spurious re-attack of the same pitch, so allow a little loss
      expect(realRemoved, f.name).toBeLessThan(0.05);
    }
  });
});
