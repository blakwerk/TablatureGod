import { describe, expect, it } from 'vitest';
import * as alphaTab from '@coderline/alphatab';
import { buildAlphaTex, splitTicks } from '../../src/render/alphatex';
import { runPipeline, defaultSettings } from '../../src/analysis/pipeline';
import { allFixtures } from '../../src/fixtures/synth';

const settings = new alphaTab.Settings();

function load(tex: string) {
  return alphaTab.importer.ScoreLoader.loadAlphaTex(tex, settings);
}

function beatTicks(beat: alphaTab.model.Beat): number {
  const base = 3840 / beat.duration; // alphaTab uses 960 per quarter
  let t = base * (beat.dots === 1 ? 1.5 : 1);
  if (beat.tupletNumerator > 0) t = (t * beat.tupletDenominator) / beat.tupletNumerator;
  return t;
}

describe('splitTicks', () => {
  it('decomposes straight, dotted and triplet spans exactly', () => {
    const sum = (ps: { ticks: number }[]) => ps.reduce((a, p) => a + p.ticks, 0);
    for (const t of [480, 720, 360, 160, 320, 1920, 1440, 120, 600, 840, 1000 - 40]) expect(sum(splitTicks(t, 480))).toBeCloseTo(t, 3);
    expect(splitTicks(720, 480)).toEqual([{ dur: 4, dots: 1, tuplet: 0, ticks: 720 }]);
    expect(splitTicks(160, 480)).toEqual([{ dur: 8, dots: 0, tuplet: 3, ticks: 160 }]);
  });
});

describe('alphaTex rendering', () => {
  it('renders every fixture as a single tab track whose bars match the bar grid and whose notes match the fingering', () => {
    for (const f of allFixtures(['clean', 'high'])) {
      const r = runPipeline(f.model, defaultSettings());
      const notes = r.notes.filter((n) => !n.removedBy);
      const out = buildAlphaTex({
        ppq: r.ppq,
        bars: r.bars,
        tempoMap: r.tempoMap,
        instrument: defaultSettings().instrument,
        tracks: [{ name: 'Guitar', kind: 'tab', notes, positions: r.positions }],
      });
      const score = load(out.tex);
      const staff = score.tracks[0].staves[0];
      expect(staff.bars.length, f.name).toBe(r.bars.length);
      staff.bars.forEach((bar, i) => {
        const expected = ((r.bars[i].endTick - r.bars[i].startTick) / r.ppq) * 960;
        const total = bar.voices[0].beats.reduce((s, b) => s + beatTicks(b), 0);
        expect(total, `${f.name} bar ${i}`).toBeCloseTo(expected, 0);
        expect(bar.masterBar.timeSignatureNumerator).toBe(r.bars[i].numerator);
      });
      // every non-tie note rendered once with the right pitch
      let count = 0;
      staff.bars.forEach((bar, bi) => {
        bar.voices[0].beats.forEach((beat, k) => {
          const ref = out.beats[0][bi][k];
          if (ref.tie) return;
          beat.notes.forEach((n) => {
            count++;
            expect(ref.noteIds.length).toBe(beat.notes.length);
            expect(n.realValue).toBe(notes.find((x) => ref.noteIds.includes(x.id) && x.pitch === n.realValue)?.pitch);
          });
        });
      });
      expect(count, f.name).toBe(notes.length);
      // tempo changes survive
      const tempos = score.masterBars.flatMap((m) => m.tempoAutomations.map((a) => Math.round(a.value)));
      expect(tempos).toEqual(r.tempoMap.map((t) => Math.round(t.bpm)));
    }
  });

  it('writes capo-relative frets and two aligned tracks with chord names', () => {
    const f = allFixtures(['clean'])[0];
    const s = defaultSettings();
    s.instrument.capo = 2;
    const r = runPipeline(f.model, s);
    const notes = r.notes.filter((n) => !n.removedBy);
    const half = Math.floor(notes.length / 2);
    const out = buildAlphaTex({
      ppq: r.ppq,
      bars: r.bars,
      tempoMap: r.tempoMap,
      instrument: s.instrument,
      tracks: [
        { name: 'Rhythm', kind: 'tab', notes: notes.slice(0, half), positions: r.positions, chords: [{ startTick: 0, endTick: 1920, root: 7, quality: 'maj', confidence: 1 }] },
        { name: 'Lead', kind: 'tab', notes: notes.slice(half), positions: r.positions },
        { name: 'Original', kind: 'score', notes },
      ],
    });
    const score = load(out.tex);
    expect(score.tracks.map((t) => t.staves[0].bars.length)).toEqual([r.bars.length, r.bars.length, r.bars.length]);
    expect(score.tracks[0].staves[0].capo).toBe(2);
    expect(score.tracks[0].staves[0].bars[0].voices[0].beats[0].chord?.name).toBe('G');
    const all = score.tracks.slice(0, 2).flatMap((t) => t.staves[0].bars.flatMap((b) => b.voices[0].beats.flatMap((x) => x.notes.filter((n) => !n.isTieDestination).map((n) => n.realValue))));
    expect(all.sort()).toEqual(notes.map((n) => n.pitch).sort());
  });
});

describe('two-part rendering', () => {
  it('renders rhythm and lead for every fixture, aligned bar for bar across tempo and time-signature changes', () => {
    for (const f of allFixtures(['clean', 'high'])) {
      const r = runPipeline(f.model, defaultSettings());
      const byId = new Map(r.notes.map((n) => [n.id, n]));
      const out = buildAlphaTex({
        ppq: r.ppq,
        bars: r.bars,
        tempoMap: r.tempoMap,
        instrument: defaultSettings().instrument,
        tracks: [
          { name: 'Rhythm', kind: 'tab', notes: r.parts.rhythm.map((id) => byId.get(id)!), positions: r.positions, chords: r.rhythmChords },
          { name: 'Lead', kind: 'tab', notes: r.parts.lead.map((id) => byId.get(id)!), positions: r.positions },
        ],
      });
      const score = load(out.tex);
      for (const t of score.tracks) {
        const bars = t.staves[0].bars;
        expect(bars.length, `${f.name} ${t.name}`).toBe(r.bars.length);
        bars.forEach((bar, i) => {
          const total = bar.voices[0].beats.reduce((s, b) => s + beatTicks(b), 0);
          expect(total, `${f.name} ${t.name} bar ${i}`).toBeCloseTo(((r.bars[i].endTick - r.bars[i].startTick) / r.ppq) * 960, 0);
        });
      }
    }
  });
});

describe('pitched (score) staff ties', () => {
  it('writes ties that alphaTab accepts on a score staff', () => {
    // A whole note starting on beat 3 crosses the barline, so the second bar opens with a tie.
    const note = { id: 'n1', pitch: 64, onsetTicks: 960, durationTicks: 1920, velocity: 90 };
    const bars = [
      { index: 0, startTick: 0, endTick: 1920, numerator: 4, denominator: 4 },
      { index: 1, startTick: 1920, endTick: 3840, numerator: 4, denominator: 4 },
    ];
    const out = buildAlphaTex({
      ppq: 480,
      bars: bars as never,
      tempoMap: [{ tick: 0, bpm: 120 }] as never,
      instrument: defaultSettings().instrument,
      tracks: [{ name: 'Original', kind: 'score', notes: [note as never] }],
    });
    expect(out.tex).not.toMatch(/(^|[\s(])-[.\s)]/m);
    const score = load(out.tex);
    const beats = score.tracks[0].staves[0].bars[1].voices[0].beats;
    expect(beats[0].notes[0].isTieDestination).toBe(true);
  });
});
