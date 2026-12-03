import { describe, expect, it } from 'vitest';
import { quantize } from '../../src/analysis/quantize/quantize';
import { applyHardFilters } from '../../src/analysis/denoise/hardFilters';
import { defaults, defaultInstrument } from '../../src/config';
import { allFixtures } from '../../src/fixtures/synth';
import { note, model } from './helpers';

describe('quantize', () => {
  it('clusters jittered chord notes into one event and snaps it to the grid', () => {
    const m = model([note(40, 3, 400), note(47, 20, 400), note(52, 41, 380), note(64, 250, 200)]);
    const q = quantize(m, defaults.quantize);
    expect(q.events.length).toBe(2);
    expect(q.events[0].onsetTicks).toBe(0);
    expect(q.events[0].noteIds.length).toBe(3);
    expect(q.events[1].onsetTicks).toBe(240);
    // durations snap to the grid, minimum one grid step; raw values kept
    expect(q.model.notes[3].durationTicks).toBe(240);
    expect(q.model.notes[3].rawOnsetTicks).toBe(250);
  });

  it('chooses a triplet grid for bars with a triplet feel', () => {
    const notes = [];
    for (let b = 0; b < 4; b++) notes.push(note(60, b * 480 + 5, 300), note(62, b * 480 + 322, 150));
    const q = quantize(model(notes), defaults.quantize);
    expect(q.barGrids[0]).toBe('1/8T');
    expect(q.events.map((e) => e.onsetTicks).slice(0, 2)).toEqual([0, 320]);
  });

  it('meets the acceptance criteria on fixtures with up to +/-40 ms jitter', () => {
    const report: string[] = [];
    const results: { name: string; acc: number; together: number }[] = [];
    for (const f of allFixtures()) {
      const cleaned = applyHardFilters(f.model, defaultInstrument(), defaults.denoise.stage1);
      const q = quantize(cleaned, defaults.quantize);
      const real = q.model.notes.filter((n) => !n.removedBy && f.truth.notes[n.id].label !== 'noise');
      const onGrid = real.filter((n) => n.onsetTicks === f.truth.notes[n.id].gridOnset).length;
      const acc = onGrid / real.length;
      // chord notes that belong together end up in the same event
      const eventOf = new Map<string, string>();
      for (const e of q.events) for (const id of e.noteIds) eventOf.set(id, e.id);
      const groups = new Map<string, Set<string>>();
      for (const n of real) {
        const k = f.truth.notes[n.id].eventKey!;
        if (!groups.has(k)) groups.set(k, new Set());
        groups.get(k)!.add(eventOf.get(n.id)!);
      }
      const together = [...groups.values()].filter((s) => s.size === 1).length / groups.size;
      report.push(`${f.name}.${f.noise}: grid ${(acc * 100).toFixed(1)}% events ${(together * 100).toFixed(1)}%`);
      results.push({ name: `${f.name}.${f.noise}`, acc, together });
    }
    console.log(report.join('\n'));
    for (const r of results) {
      expect(r.acc, r.name).toBeGreaterThanOrEqual(0.98);
      expect(r.together, r.name).toBeGreaterThanOrEqual(0.98);
    }
  });
});
