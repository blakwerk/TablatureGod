// Export actions (roadmap M6): ASCII tab, MusicXML, Guitar Pro 7 and print/PDF. Browser-only glue over pure writers.
import * as alphaTab from '@coderline/alphatab';
import type { PipelineResult, PipelineSettings } from '../analysis/pipeline';
import { keyName } from '../analysis/chords/names';
import { buildAsciiTab } from '../render/asciiTab';
import { buildMusicXml } from '../render/musicxml';
import { buildAlphaTex } from '../render/alphatex';
import type { Note } from '../types';

export type ExportKind = 'ascii' | 'musicxml' | 'gp' | 'print';

function parts(r: PipelineResult) {
  const by = new Map(r.notes.map((n) => [n.id, n]));
  const pick = (ids: string[]) => ids.map((id) => by.get(id)).filter((n): n is Note => !!n);
  return { rhythm: pick(r.parts.rhythm), lead: pick(r.parts.lead) };
}

export function baseName(fileName: string) {
  return (fileName.replace(/\.(mid|midi)$/i, '') || 'tab').replace(/[^\w.-]+/g, '_');
}

export function asciiExport(r: PipelineResult, s: PipelineSettings, title: string): string {
  const p = parts(r);
  return buildAsciiTab({
    title,
    header: [`Key: ${keyName(r.key)} · Tempo: ${Math.round(r.tempoMap[0]?.bpm ?? 120)} bpm · Made with Tab Forge`],
    ppq: r.ppq,
    bars: r.bars,
    instrument: s.instrument,
    parts: [
      { name: 'Rhythm', notes: p.rhythm, positions: r.positions, chords: r.rhythmChords },
      { name: 'Lead', notes: p.lead, positions: r.positions },
    ],
  });
}

export function musicXmlExport(r: PipelineResult, s: PipelineSettings, title: string): string {
  const p = parts(r);
  return buildMusicXml({
    title,
    ppq: r.ppq,
    bars: r.bars,
    tempoMap: r.tempoMap,
    instrument: s.instrument,
    key: r.key,
    parts: [
      { name: 'Rhythm Guitar', notes: p.rhythm, positions: r.positions, chords: r.rhythmChords },
      { name: 'Lead Guitar', notes: p.lead, positions: r.positions },
    ],
  });
}

/** Guitar Pro 7 (.gp) through alphaTab's exporter, from the same alphaTex the app renders (rhythm and lead only). */
export function gpExport(r: PipelineResult, s: PipelineSettings, title: string): Uint8Array {
  const p = parts(r);
  const { tex } = buildAlphaTex({
    title,
    ppq: r.ppq,
    bars: r.bars,
    tempoMap: r.tempoMap,
    instrument: s.instrument,
    tracks: [
      { name: 'Rhythm', kind: 'tab', notes: p.rhythm, positions: r.positions, chords: r.rhythmChords, program: 25 },
      { name: 'Lead', kind: 'tab', notes: p.lead, positions: r.positions, program: 29 },
    ],
  });
  const settings = new alphaTab.Settings();
  const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex, settings);
  return new alphaTab.exporter.Gp7Exporter().export(score, settings);
}
