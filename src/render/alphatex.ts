// Internal model -> alphaTex text (roadmap 5.12). Pure: the UI hands the text to alphaTab.
// Spike S1 chose alphaTex over alphaTab's score-model API (see docs/decisions.md).
import type { Bar, Chord, FretPosition, InstrumentConfig, Note, TempoPoint } from '../types';
import { chordName, pitchName } from '../analysis/chords/names';

export interface RenderTrack {
  name: string;
  kind: 'tab' | 'score';
  notes: Note[]; // quantized notes to show
  positions?: Record<string, FretPosition>; // required for tab tracks
  chords?: Chord[]; // chord names written above this track
  ghostIds?: ReadonlySet<string>; // notes drawn as ghost (removed notes shown for reference)
  program?: number; // General MIDI program
}

export interface RenderInput {
  title?: string;
  ppq: number;
  bars: Bar[];
  tempoMap: TempoPoint[];
  instrument: InstrumentConfig;
  tracks: RenderTrack[];
}

/** What each rendered beat contains, so the UI can map alphaTab beats back to our notes. */
export interface BeatRef {
  startTick: number;
  noteIds: string[];
  tie: boolean;
}

export interface RenderOutput {
  tex: string;
  /** beats[track][bar] = list of beats in voice order. */
  beats: BeatRef[][][];
}

interface Piece {
  dur: number; // 1,2,4,...
  dots: number;
  tuplet: number; // 0 or 3
  ticks: number;
}

/** Splits a span of ticks into notatable durations (largest first). Remainders below a 64th are dropped. */
export function splitTicks(ticks: number, ppq: number): Piece[] {
  const table: Piece[] = [];
  for (const dur of [1, 2, 4, 8, 16, 32, 64]) {
    const base = (ppq * 4) / dur;
    table.push({ dur, dots: 1, tuplet: 0, ticks: base * 1.5 });
    table.push({ dur, dots: 0, tuplet: 0, ticks: base });
    table.push({ dur, dots: 0, tuplet: 3, ticks: (base * 2) / 3 });
  }
  table.sort((a, b) => b.ticks - a.ticks || a.tuplet - b.tuplet);
  const out: Piece[] = [];
  let left = ticks;
  const tol = 0.5;
  const min = (ppq * 4) / 64 / 2;
  while (left > min) {
    const p = table.find((t) => t.ticks <= left + tol);
    if (!p) break;
    out.push(p);
    left -= p.ticks;
  }
  return out;
}

function tuningNames(tuning: number[]): string {
  return [...tuning].reverse().map(pitchName).join(' ');
}

function texString(s: string): string {
  return `"${s.replace(/["\\]/g, '')}"`;
}

function effects(piece: Piece, extra: string[]): string {
  const fx = [...(piece.dots ? ['d'] : []), ...(piece.tuplet ? [`tu ${piece.tuplet}`] : []), ...extra];
  return fx.length ? ` {${fx.join(' ')}}` : '';
}

export function buildAlphaTex(input: RenderInput): RenderOutput {
  const { ppq, bars, instrument } = input;
  const lines: string[] = [];
  if (input.title) lines.push(`\\title ${texString(input.title)}`);
  const tempos = [...input.tempoMap].sort((a, b) => a.tick - b.tick);
  lines.push(`\\tempo ${Math.round(tempos[0]?.bpm ?? 120)}`);
  lines.push('.');
  const beatsOut: BeatRef[][][] = [];

  input.tracks.forEach((track, ti) => {
    lines.push(`\\track ${texString(track.name)}`);
    if (track.kind === 'tab') {
      lines.push('\\staff {tabs}');
      lines.push(`\\tuning (${tuningNames(instrument.tuning)})`);
      if (instrument.capo > 0) lines.push(`\\capo ${instrument.capo}`);
    } else {
      lines.push('\\staff {score}');
    }
    if (track.program !== undefined) lines.push(`\\instrument ${track.program}`);

    const byTick = new Map<number, Note[]>();
    for (const n of track.notes) {
      if (!byTick.has(n.onsetTicks)) byTick.set(n.onsetTicks, []);
      byTick.get(n.onsetTicks)!.push(n);
    }
    const chordAt = new Map<number, Chord>();
    for (const c of track.chords ?? []) chordAt.set(c.startTick, c);
    const tempoAt = new Map<number, number>();
    if (ti === 0) for (const t of tempos.slice(1)) tempoAt.set(t.tick, t.bpm);

    const trackBeats: BeatRef[][] = [];
    let ringing: { notes: Note[]; until: number } | null = null;
    let prevSig = '';
    const noteText = (n: Note, tie: boolean): string => {
      // A bare '-' is a fretted tie; alphaTab rejects it on a pitched staff (AT218), so pitched ties use the {t} effect.
      if (track.kind === 'score') return tie ? `${pitchName(n.pitch)}{t}` : pitchName(n.pitch);
      const p = track.positions?.[n.id];
      if (!p) return '';
      const s = instrument.strings - p.string;
      const ghost = !tie && track.ghostIds?.has(n.id) ? '{g}' : '';
      return `${tie ? '-' : p.fret - instrument.capo}.${s}${ghost}`;
    };

    const barTexts: string[] = [];
    for (const bar of bars) {
      const parts: string[] = [];
      const sig = `${bar.numerator}/${bar.denominator}`;
      if (sig !== prevSig) parts.push(`\\ts (${bar.numerator} ${bar.denominator})`);
      prevSig = sig;
      const points = new Set<number>([bar.startTick, bar.endTick]);
      for (const t of byTick.keys()) if (t >= bar.startTick && t < bar.endTick) points.add(t);
      for (const t of chordAt.keys()) if (t > bar.startTick && t < bar.endTick) points.add(t);
      for (const t of tempoAt.keys()) if (t > bar.startTick && t < bar.endTick) points.add(t);
      const sorted = [...points].sort((a, b) => a - b);
      const beats: BeatRef[] = [];
      for (let i = 0; i + 1 < sorted.length; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        const extra: string[] = [];
        const chord = chordAt.get(a);
        if (chord) extra.push(`ch ${texString(chordName(chord))}`);
        const tempo = tempoAt.get(a);
        if (tempo !== undefined) extra.push(`tempo ${Math.round(tempo)}`);
        const starting = byTick.get(a);
        if (starting && starting.length) {
          const sortedNotes = [...starting].sort((x, y) => y.pitch - x.pitch);
          const len = Math.max(...sortedNotes.map((n) => n.durationTicks));
          ringing = { notes: sortedNotes, until: a + len };
          if (sortedNotes.some((n) => n.synthesized)) extra.push('txt "*"');
        }
        let fresh = !!(starting && starting.length);
        const noteLen = ringing && ringing.until > a ? Math.min(b, ringing.until) - a : 0;
        let first = true;
        const emit = (piece: Piece, kind: 'note' | 'rest', startTick: number) => {
          const fx = effects(piece, first ? extra : []);
          first = false;
          if (kind === 'rest') {
            parts.push(`r.${piece.dur}${fx}`);
            beats.push({ startTick, noteIds: [], tie: false });
            return;
          }
          const notes = ringing!.notes.filter((n) => noteText(n, !fresh) !== '');
          if (notes.length === 0) {
            parts.push(`r.${piece.dur}${fx}`);
            beats.push({ startTick, noteIds: [], tie: false });
            return;
          }
          const body = notes.map((n) => noteText(n, !fresh));
          const txt = body.length === 1 ? body[0] : `(${body.join(' ')})`;
          parts.push(`${txt}.${piece.dur}${fx}`);
          beats.push({ startTick, noteIds: notes.map((n) => n.id), tie: !fresh });
          fresh = false;
        };
        let t = a;
        if (noteLen > 0) for (const p of splitTicks(noteLen, ppq)) {
          emit(p, 'note', t);
          t += p.ticks;
        }
        const restLen = b - a - noteLen;
        if (restLen > 0) for (const p of splitTicks(restLen, ppq)) {
          emit(p, 'rest', t);
          t += p.ticks;
        }
      }
      if (beats.length === 0) {
        for (const p of splitTicks(bar.endTick - bar.startTick, ppq)) {
          parts.push(`r.${p.dur}${effects(p, [])}`);
          beats.push({ startTick: bar.startTick, noteIds: [], tie: false });
        }
      }
      trackBeats.push(beats);
      barTexts.push(parts.join(' '));
    }
    beatsOut.push(trackBeats);
    lines.push(barTexts.join(' |\n'));
  });
  return { tex: lines.join('\n') + '\n', beats: beatsOut };
}
