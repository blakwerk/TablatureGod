import { describe, expect, it } from 'vitest';
import * as alphaTab from '@coderline/alphatab';
import { buildFixture } from '../../src/fixtures/synth';
import { runPipeline, defaultSettings } from '../../src/analysis/pipeline';
import { asciiExport, gpExport, musicXmlExport } from '../../src/ui/exports';
import { keyFifths } from '../../src/render/musicxml';

const f = buildFixture('ballad-e-minor-changes', 'low');
const settings = defaultSettings();
settings.instrument.capo = 2;
const r = runPipeline(f.model, settings);
const active = (ids: string[]) => ids.length;

function noteCount(score: alphaTab.model.Score, track: number) {
  let n = 0;
  for (const bar of score.tracks[track].staves[0].bars) for (const v of bar.voices) for (const b of v.beats) for (const note of b.notes) if (!note.isTieDestination) n++;
  return n;
}

describe('exports', () => {
  it('writes ASCII tab with one line per string, every bar, and frets relative to the capo', () => {
    const txt = asciiExport(r, settings, 'ballad');
    const lines = txt.split('\n');
    expect(txt).toContain('Capo 2');
    expect(txt).toContain('[Rhythm]');
    expect(txt).toContain('[Lead]');
    const tabLines = lines.filter((l) => /^[A-Ga-g]#?b? *\|/.test(l));
    expect(tabLines.length % 6).toBe(0);
    // bars per part: count the bar cells on the top string lines of the rhythm section
    const rhythmTop = lines.slice(lines.indexOf('[Rhythm]'), lines.indexOf('[Lead]')).filter((l) => l.startsWith('e|'));
    const bars = rhythmTop.reduce((s, l) => s + l.split('|').length - 2, 0);
    expect(bars).toBe(r.bars.length);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(80);
    // a fretted note written relative to the capo
    const id = r.parts.rhythm.find((x) => r.positions[x].fret > 2)!;
    expect(txt).toContain(String(r.positions[id].fret - 2));
  });

  it('writes MusicXML that alphaTab reads back with the same bars, notes and frets', () => {
    const xml = musicXmlExport(r, settings, 'ballad');
    expect(xml).toMatch(/^<\?xml/);
    expect(xml).toContain('<sign>TAB</sign>');
    expect(xml).toContain('<capo>2</capo>');
    // every measure's durations add up to the bar length
    for (const part of xml.split('<part id=').slice(1)) {
      const measures = part.split('<measure ').slice(1);
      expect(measures.length).toBe(r.bars.length);
      measures.forEach((m, i) => {
        const total = [...m.matchAll(/<note>(?!<chord\/>)[\s\S]*?<duration>(\d+)<\/duration>/g)].reduce((s, x) => s + Number(x[1]), 0);
        expect(Math.abs(total - (r.bars[i].endTick - r.bars[i].startTick))).toBeLessThanOrEqual(2);
      });
    }
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(xml));
    expect(score.tracks.length).toBe(2);
    expect(score.masterBars.length).toBe(r.bars.length);
    expect(noteCount(score, 0)).toBe(active(r.parts.rhythm));
    expect(noteCount(score, 1)).toBe(active(r.parts.lead));
    // frets and strings survive: the lowest note of the first rhythm beat
    const byId = new Map(r.notes.map((n) => [n.id, n]));
    const first = r.parts.rhythm.map((id) => byId.get(id)!).sort((a, b) => a.onsetTicks - b.onsetTicks || a.pitch - b.pitch)[0];
    const beat = score.tracks[0].staves[0].bars.flatMap((b) => b.voices[0].beats).find((b) => b.notes.length)!;
    const low = [...beat.notes].sort((a, b) => a.realValue - b.realValue)[0];
    expect(low.fret).toBe(r.positions[first.id].fret - 2);
    expect(low.realValue).toBe(first.pitch);
  });

  it('writes a Guitar Pro 7 file that alphaTab reads back', () => {
    const bytes = gpExport(r, settings, 'ballad');
    expect(bytes.length).toBeGreaterThan(1000);
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes);
    expect(score.tracks.map((t) => t.name)).toEqual(['Rhythm', 'Lead']);
    expect(score.masterBars.length).toBe(r.bars.length);
    expect(noteCount(score, 0)).toBe(active(r.parts.rhythm));
    expect(score.tracks[0].staves[0].capo).toBe(2);
  });

  it('computes key signatures', () => {
    expect(keyFifths({ tonic: 7, mode: 'major' })).toBe(1); // G
    expect(keyFifths({ tonic: 4, mode: 'minor' })).toBe(1); // E minor
    expect(keyFifths({ tonic: 5, mode: 'major' })).toBe(-1); // F
    expect(keyFifths({ tonic: 2, mode: 'minor' })).toBe(-1); // D minor
  });
});
