import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseMidi, selectTracks } from '../../src/parser/parseMidi';
import { writeMidi } from '../../src/parser/writeMidi';
import { allFixtures, PPQ, fixtureTracks } from '../../src/fixtures/synth';
import { buildBars, ticksToSeconds, secondsToTicks } from '../../src/analysis/time';

describe('parser', () => {
  it('round-trips every synthetic fixture with exact pitch, onset and duration', () => {
    for (const f of allFixtures()) {
      const bytes = writeMidi({
        ppq: PPQ,
        tempoMap: f.model.tempoMap,
        timeSigMap: f.model.timeSigMap,
        tracks: [{ name: 'Guitar', notes: f.model.notes.map((n) => ({ pitch: n.pitch, onsetTicks: n.rawOnsetTicks, durationTicks: n.rawDurationTicks, velocity: n.velocity })) }],
      });
      const parsed = parseMidi(bytes);
      expect(parsed.ppq).toBe(PPQ);
      expect(parsed.notes.length, `${f.name}.${f.noise}`).toBe(f.model.notes.length);
      parsed.notes.forEach((n, i) => {
        const e = f.model.notes[i];
        expect([n.id, n.pitch, n.rawOnsetTicks, n.rawDurationTicks, n.velocity]).toEqual([e.id, e.pitch, e.rawOnsetTicks, e.rawDurationTicks, e.velocity]);
      });
      expect(parsed.tempoMap.map((t) => [t.tick, Math.round(t.bpm * 1000) / 1000])).toEqual(f.model.tempoMap.map((t) => [t.tick, t.bpm]));
      expect(parsed.timeSigMap).toEqual(f.model.timeSigMap);
    }
  });

  it('reads the generated fixture files on disk identically to the in-memory model', () => {
    const f = allFixtures(['medium']).find((x) => x.name === 'ballad-e-minor-changes')!;
    const parsed = parseMidi(readFileSync('tests/fixtures/synthetic/ballad-e-minor-changes.medium.mid'));
    expect(parsed.notes.map((n) => [n.pitch, n.rawOnsetTicks, n.rawDurationTicks])).toEqual(
      f.model.notes.map((n) => [n.pitch, n.rawOnsetTicks, n.rawDurationTicks]),
    );
  });

  it('handles multi-track files and track selection', () => {
    const f = allFixtures(['clean'])[0];
    const t = fixtureTracks(f);
    const bytes = writeMidi({
      ppq: PPQ,
      tempoMap: f.model.tempoMap,
      timeSigMap: f.model.timeSigMap,
      tracks: [
        { name: 'Rhythm', notes: t.rhythm },
        { name: 'Lead', notes: t.lead.map((n) => ({ ...n, channel: 1 })) },
      ],
    });
    const parsed = parseMidi(bytes);
    expect(parsed.trackNames).toEqual(['Conductor', 'Rhythm', 'Lead']);
    expect(parsed.noteTracks).toEqual([1, 2]);
    expect(parsed.noteCounts).toEqual([0, t.rhythm.length, t.lead.length]);
    expect(parsed.trackChannels[2]).toEqual([1]);
    const onlyLead = selectTracks(parsed, [2]);
    expect(onlyLead.notes.length).toBe(t.lead.length);
    const both = selectTracks(parsed, [1, 2]);
    expect(both.notes.length).toBe(t.rhythm.length + t.lead.length);
  });

  it('handles running notes at end of file, overlapping same-pitch notes and zero-length notes', async () => {
    const { writeMidi: w } = await import('midi-file');
    const bytes = new Uint8Array(
      w({
        header: { format: 0, numTracks: 1, ticksPerBeat: 96 },
        tracks: [
          [
            { deltaTime: 0, type: 'noteOn', channel: 0, noteNumber: 60, velocity: 100 },
            { deltaTime: 48, type: 'noteOn', channel: 0, noteNumber: 60, velocity: 90 }, // overlap re-attack
            { deltaTime: 48, type: 'noteOff', channel: 0, noteNumber: 60, velocity: 0 },
            { deltaTime: 0, type: 'noteOn', channel: 0, noteNumber: 62, velocity: 80 },
            { deltaTime: 0, type: 'noteOff', channel: 0, noteNumber: 62, velocity: 0 }, // zero length
            { deltaTime: 0, type: 'noteOn', channel: 0, noteNumber: 64, velocity: 0 }, // velocity-0 note-on without an open note
            { deltaTime: 10, type: 'noteOn', channel: 0, noteNumber: 67, velocity: 70 }, // running at EOF
            { deltaTime: 86, type: 'endOfTrack', meta: true },
          ] as never,
        ],
      }),
    );
    const m = parseMidi(bytes);
    const summary = m.notes.map((n) => [n.pitch, n.rawOnsetTicks, n.rawDurationTicks, n.removedBy ?? null]);
    expect(summary).toEqual([
      [60, 0, 48, null],
      [60, 48, 48, null],
      [62, 96, 0, 'zero_length'],
      [67, 106, 86, null],
    ]);
  });

  it('builds bars and converts time across tempo and time-signature changes', () => {
    const f = allFixtures(['clean']).find((x) => x.name === 'ballad-e-minor-changes')!;
    const bars = buildBars(f.model, 16 * 1920);
    expect(bars[7].numerator).toBe(4);
    expect(bars[8].numerator).toBe(3);
    expect(bars[8].startTick).toBe(8 * 1920);
    expect(bars[12].numerator).toBe(4);
    expect(bars[12].startTick).toBe(8 * 1920 + 4 * 1440);
    // 8 bars at 80 bpm = 24 s, then 1 beat at 96 bpm = 0.625 s
    expect(ticksToSeconds(8 * 1920 + 480, PPQ, f.model.tempoMap)).toBeCloseTo(24.625, 6);
    expect(secondsToTicks(24.625, PPQ, f.model.tempoMap)).toBeCloseTo(8 * 1920 + 480, 6);
  });
});

describe('fixtures', () => {
  it('generate deterministically', () => {
    const a = allFixtures();
    const b = allFixtures();
    expect(JSON.stringify(a)).toEqual(JSON.stringify(b));
    expect(a.length).toBe(24);
  });
});
