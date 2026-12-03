import { describe, expect, it } from 'vitest';
import { solveFingering, type FingerEvent } from '../../src/fingering/fingering';
import { defaults, defaultInstrument } from '../../src/config';
import { allFixtures, voicingPitches, VOICINGS } from '../../src/fixtures/synth';
import { applyHardFilters } from '../../src/analysis/denoise/hardFilters';
import { quantize } from '../../src/analysis/quantize/quantize';
import type { InstrumentConfig } from '../../src/types';

const cfg = defaults.fingering;
const opts = { maxSpan: 5, part: 'mixed' as const, ppq: 480 };

function check(events: FingerEvent[], inst: InstrumentConfig) {
  const r = solveFingering(events, inst, cfg, opts);
  for (const ev of events) {
    const strings = new Set<number>();
    for (const n of ev.notes) {
      if (r.unplayable.includes(n.id)) continue;
      const p = r.positions[n.id];
      expect(p, n.id).toBeDefined();
      expect(inst.tuning[p.string] + p.fret).toBe(n.pitch);
      expect(p.fret).toBeGreaterThanOrEqual(inst.capo);
      expect(p.fret).toBeLessThanOrEqual(inst.maxFret);
      expect(strings.has(p.string)).toBe(false);
      strings.add(p.string);
    }
  }
  return r;
}

function fixtureEvents(name: string, noise = 'medium'): FingerEvent[] {
  const f = allFixtures([noise]).find((x) => x.name === name)!;
  const q = quantize(applyHardFilters(f.model, defaultInstrument(), defaults.denoise.stage1), defaults.quantize);
  const byId = new Map(q.model.notes.map((n) => [n.id, n]));
  return q.events.map((e) => ({ id: e.id, onsetTicks: e.onsetTicks, notes: e.noteIds.map((id) => ({ id, pitch: byId.get(id)!.pitch })) }));
}

describe('fingering', () => {
  it('reproduces every pitch exactly, never doubles a string, on all fixtures', () => {
    for (const f of allFixtures(['medium'])) check(fixtureEvents(f.name), defaultInstrument());
  });

  it('honours capo, alternative tunings and string counts', () => {
    const events = fixtureEvents('pop-g-major', 'clean');
    check(events, { strings: 6, tuning: [40, 45, 50, 55, 59, 64], capo: 2, maxFret: 24 });
    check(events, { strings: 6, tuning: [38, 45, 50, 55, 59, 64], capo: 0, maxFret: 24 });
    check(events, { strings: 6, tuning: [38, 45, 50, 55, 57, 62], capo: 0, maxFret: 24 });
    check(events, { strings: 7, tuning: [35, 40, 45, 50, 55, 59, 64], capo: 0, maxFret: 24 });
    const bass = check(events, { strings: 4, tuning: [28, 33, 38, 43], capo: 0, maxFret: 24 });
    expect(bass.unplayable.length).toBeGreaterThan(0); // chords wider than 4 strings lose inner voices
  });

  it('with a capo, no note is placed below the capo', () => {
    const r = check([{ id: 'e', onsetTicks: 0, notes: [{ id: 'a', pitch: 42 }] }], { strings: 6, tuning: [40, 45, 50, 55, 59, 64], capo: 2, maxFret: 24 });
    expect(r.positions.a).toEqual({ string: 0, fret: 2 });
  });

  it('prefers common open chord shapes for rhythm chords', () => {
    for (const name of ['C', 'G', 'D', 'Am', 'Em', 'E', 'A', 'Dm']) {
      const pitches = voicingPitches(name);
      const ev: FingerEvent = { id: 'e', onsetTicks: 0, notes: pitches.map((p, i) => ({ id: `n${i}`, pitch: p })) };
      const r = solveFingering([ev], defaultInstrument(), cfg, { ...opts, part: 'rhythm' });
      const frets = new Array(6).fill(-1);
      pitches.forEach((_, i) => {
        const p = r.positions[`n${i}`];
        frets[p.string] = p.fret;
      });
      expect(frets, name).toEqual(VOICINGS[name].frets);
    }
  });

  it('keeps an open shape when the bass is played separately (boom-chick)', () => {
    const ev = (id: string, t: number, ps: number[]): FingerEvent => ({ id, onsetTicks: t, notes: ps.map((p, i) => ({ id: `${id}-${i}`, pitch: p })) });
    const r = solveFingering([ev('a', 0, [50]), ev('b', 480, [57, 62, 66])], defaultInstrument(), cfg, { ...opts, part: 'rhythm' });
    expect(['b-0', 'b-1', 'b-2'].map((k) => r.positions[k].fret)).toEqual([2, 3, 2]);
  });

  it('solves 1,000 events in under 500 ms', () => {
    const base = fixtureEvents('pop-g-major', 'medium');
    const events: FingerEvent[] = [];
    for (let i = 0; events.length < 1000; i++) {
      const e = base[i % base.length];
      events.push({ ...e, id: `x${i}`, onsetTicks: i * 240, notes: e.notes.map((n) => ({ ...n, id: `${n.id}-${i}` })) });
    }
    const t0 = performance.now();
    solveFingering(events, defaultInstrument(), cfg, opts);
    const ms = performance.now() - t0;
    console.log(`fingering 1000 events: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(500);
  });
});
