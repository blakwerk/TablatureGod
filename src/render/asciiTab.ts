// Internal model -> plain-text (ASCII) tab (roadmap M6). Pure.
// Each bar gets a column per grid slot; the grid is the coarsest of 1/8, 1/16, 1/8T, 1/16T, 1/32 that fits every onset.
import type { Bar, Chord, FretPosition, InstrumentConfig, Note } from '../types';
import { chordName, PITCH_NAMES } from '../analysis/chords/names';

export interface AsciiPart {
  name: string;
  notes: Note[];
  positions: Record<string, FretPosition>;
  chords?: Chord[];
}

export interface AsciiInput {
  title?: string;
  header?: string[];
  ppq: number;
  bars: Bar[];
  instrument: InstrumentConfig;
  parts: AsciiPart[];
  /** Maximum characters per line before wrapping to a new system. */
  width?: number;
}

const DIVISIONS = [2, 4, 3, 6, 8, 12]; // slots per beat, coarsest first

function slotsPerBeat(onsets: number[], bar: Bar, ppq: number): number {
  for (const d of DIVISIONS) {
    const step = ppq / d;
    if (onsets.every((t) => Math.abs(((t - bar.startTick) / step) - Math.round((t - bar.startTick) / step)) < 0.01)) return d;
  }
  return 12;
}

/** String labels, highest string first, padded to equal width. Repeated names get a lower-case variant like standard tab. */
function stringLabels(tuning: number[]): string[] {
  const names = tuning.map((p) => PITCH_NAMES[((p % 12) + 12) % 12]);
  const seen = new Map<string, number>();
  const labelled = names.map((n) => {
    const c = seen.get(n) ?? 0;
    seen.set(n, c + 1);
    return c === 0 ? n : n.toLowerCase();
  });
  // The top string is conventionally lower case (e) when it repeats the bottom (E).
  const top = labelled.length - 1;
  if (names[top] === names[0]) labelled[top] = names[top].toLowerCase();
  if (names[top] === names[0]) labelled[0] = names[0];
  const w = Math.max(...labelled.map((l) => l.length));
  return labelled.map((l) => l.padEnd(w)).reverse();
}

interface BarBlock {
  lines: string[]; // per string, highest first (no bar line)
  chordLine: string;
  width: number;
}

function renderBar(part: AsciiPart, bar: Bar, input: AsciiInput, notesInBar: Note[], chords: Chord[]): BarBlock {
  const { ppq, instrument } = input;
  const strings = instrument.strings;
  const onsets = [...new Set(notesInBar.map((n) => n.onsetTicks))];
  const d = slotsPerBeat([...onsets, ...chords.map((c) => c.startTick)], bar, ppq);
  const beats = ((bar.endTick - bar.startTick) / ppq) | 0 || bar.numerator;
  const slots = Math.max(1, Math.round(((bar.endTick - bar.startTick) / ppq) * d)) || beats * d;
  const step = ppq / d;
  const cells: string[][] = Array.from({ length: slots }, () => new Array<string>(strings).fill(''));
  for (const n of notesInBar) {
    const p = part.positions[n.id];
    if (!p) continue;
    const slot = Math.min(slots - 1, Math.max(0, Math.round((n.onsetTicks - bar.startTick) / step)));
    cells[slot][p.string] = String(p.fret - instrument.capo);
  }
  const chordCells = new Array<string>(slots).fill('');
  for (const c of chords) {
    const slot = Math.min(slots - 1, Math.max(0, Math.round((c.startTick - bar.startTick) / step)));
    chordCells[slot] = chordName(c);
  }
  const lines = new Array<string>(strings).fill('-');
  let chordLine = ' ';
  for (let s = 0; s < slots; s++) {
    const w = Math.max(1, ...cells[s].map((x) => x.length));
    for (let k = 0; k < strings; k++) lines[k] += cells[s][k].padEnd(w, '-') + '-';
    chordLine += ''.padEnd(w + 1, ' ');
    if (chordCells[s]) {
      const at = chordLine.length - (w + 1);
      chordLine = chordLine.slice(0, at) + chordCells[s] + chordLine.slice(at + chordCells[s].length);
    }
  }
  const width = lines[0].length;
  // string index 0 is the lowest string: print highest first
  return { lines: lines.reverse(), chordLine: chordLine.slice(0, width).padEnd(width), width };
}

export function buildAsciiTab(input: AsciiInput): string {
  const { bars, instrument } = input;
  const width = input.width ?? 80;
  const labels = stringLabels(instrument.tuning);
  const labelW = labels[0].length;
  const out: string[] = [];
  if (input.title) out.push(input.title, '='.repeat(Math.min(width, input.title.length)), '');
  for (const h of input.header ?? []) out.push(h);
  out.push(`Tuning: ${[...instrument.tuning].map((p) => PITCH_NAMES[((p % 12) + 12) % 12]).join(' ')} (low to high)${instrument.capo ? ` · Capo ${instrument.capo} (frets are relative to the capo)` : ''}`);
  out.push('');
  for (const part of input.parts) {
    out.push(`[${part.name}]`, '');
    const blocks = bars.map((bar) => {
      const ns = part.notes.filter((n) => n.onsetTicks >= bar.startTick && n.onsetTicks < bar.endTick);
      const cs = (part.chords ?? []).filter((c) => c.startTick >= bar.startTick && c.startTick < bar.endTick);
      return renderBar(part, bar, input, ns, cs);
    });
    let i = 0;
    while (i < blocks.length) {
      let used = labelW + 1;
      const row: BarBlock[] = [];
      while (i < blocks.length && (row.length === 0 || used + blocks[i].width + 1 <= width)) {
        row.push(blocks[i]);
        used += blocks[i].width + 1;
        i++;
      }
      const firstBar = i - row.length + 1;
      const hasChords = row.some((b) => b.chordLine.trim());
      out.push(`${String(firstBar).padEnd(labelW + 1)}${hasChords ? row.map((b) => b.chordLine + ' ').join('') : ''}`.trimEnd());
      for (let k = 0; k < instrument.strings; k++) out.push(`${labels[k]}|${row.map((b) => b.lines[k]).join('|')}|`);
      out.push('');
    }
  }
  return out.join('\n');
}
