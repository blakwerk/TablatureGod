// Internal model -> MusicXML 4.0 (roadmap M6). Pure. One part per guitar part, written on a TAB staff with string/fret
// technical marks and full pitches, so MuseScore and other free tools can show it as tab or as notation.
import type { Bar, Chord, ChordQuality, FretPosition, InstrumentConfig, Note, TempoPoint } from '../types';
import { splitTicks } from './alphatex';

export interface XmlPart {
  name: string;
  notes: Note[];
  positions: Record<string, FretPosition>;
  chords?: Chord[];
}

export interface MusicXmlInput {
  title?: string;
  ppq: number;
  bars: Bar[];
  tempoMap: TempoPoint[];
  instrument: InstrumentConfig;
  key: { tonic: number; mode: 'major' | 'minor' };
  parts: XmlPart[];
}

const SHARP_STEPS: [string, number][] = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
const FLAT_STEPS: [string, number][] = [['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];

/** Circle-of-fifths position of the key signature (-6..6). */
export function keyFifths(key: { tonic: number; mode: 'major' | 'minor' }): number {
  const major = key.mode === 'major' ? key.tonic : (key.tonic + 3) % 12;
  let f = (major * 7) % 12;
  if (f > 6) f -= 12;
  return f;
}

function spell(pitch: number, flats: boolean) {
  const pc = ((pitch % 12) + 12) % 12;
  const [step, alter] = (flats ? FLAT_STEPS : SHARP_STEPS)[pc];
  // Octave follows the written letter (Cb/B# never occur with these tables).
  return { step, alter, octave: Math.floor(pitch / 12) - 1 };
}

const TYPE: Record<number, string> = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd', 64: '64th' };

const KIND: Record<ChordQuality, [string, string]> = {
  maj: ['major', ''],
  min: ['minor', 'm'],
  '7': ['dominant', '7'],
  maj7: ['major-seventh', 'maj7'],
  min7: ['minor-seventh', 'm7'],
  sus2: ['suspended-second', 'sus2'],
  sus4: ['suspended-fourth', 'sus4'],
  dim: ['diminished', 'dim'],
  '5': ['power', '5'],
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function buildMusicXml(input: MusicXmlInput): string {
  const { ppq, bars, instrument } = input;
  const fifths = keyFifths(input.key);
  const flats = fifths < 0;
  const tempos = [...input.tempoMap].sort((a, b) => a.tick - b.tick);
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  out.push('<score-partwise version="4.0">');
  if (input.title) out.push(`<work><work-title>${esc(input.title)}</work-title></work>`);
  out.push('<identification><encoding><software>Tab Forge</software></encoding></identification>');
  out.push('<part-list>');
  input.parts.forEach((p, i) => out.push(`<score-part id="P${i + 1}"><part-name>${esc(p.name)}</part-name></score-part>`));
  out.push('</part-list>');

  input.parts.forEach((part, pi) => {
    out.push(`<part id="P${pi + 1}">`);
    const byTick = new Map<number, Note[]>();
    for (const n of part.notes) {
      if (!part.positions[n.id]) continue;
      if (!byTick.has(n.onsetTicks)) byTick.set(n.onsetTicks, []);
      byTick.get(n.onsetTicks)!.push(n);
    }
    const chordAt = new Map<number, Chord>();
    for (const c of part.chords ?? []) chordAt.set(c.startTick, c);
    const tempoAt = new Map<number, number>();
    if (pi === 0) for (const t of tempos) tempoAt.set(t.tick, t.bpm);
    let ringing: { notes: Note[]; until: number } | null = null;
    let prevSig = '';
    const lastTick = bars[bars.length - 1]?.endTick ?? 0;

    bars.forEach((bar, bi) => {
      out.push(`<measure number="${bi + 1}">`);
      const sig = `${bar.numerator}/${bar.denominator}`;
      if (bi === 0 || sig !== prevSig) {
        const attrs: string[] = [];
        if (bi === 0) {
          attrs.push(`<divisions>${ppq}</divisions>`);
          attrs.push(`<key><fifths>${fifths}</fifths><mode>${input.key.mode}</mode></key>`);
        }
        attrs.push(`<time><beats>${bar.numerator}</beats><beat-type>${bar.denominator}</beat-type></time>`);
        if (bi === 0) {
          attrs.push('<clef><sign>TAB</sign><line>5</line></clef>');
          const tuning = instrument.tuning
            .map((p, i) => {
              const s = spell(p, false);
              return `<staff-tuning line="${i + 1}"><tuning-step>${s.step}</tuning-step>${s.alter ? `<tuning-alter>${s.alter}</tuning-alter>` : ''}<tuning-octave>${s.octave}</tuning-octave></staff-tuning>`;
            })
            .join('');
          attrs.push(`<staff-details><staff-lines>${instrument.strings}</staff-lines>${tuning}${instrument.capo ? `<capo>${instrument.capo}</capo>` : ''}</staff-details>`);
        }
        out.push(`<attributes>${attrs.join('')}</attributes>`);
      }
      prevSig = sig;

      const points = new Set<number>([bar.startTick, bar.endTick]);
      for (const t of byTick.keys()) if (t >= bar.startTick && t < bar.endTick) points.add(t);
      for (const t of chordAt.keys()) if (t > bar.startTick && t < bar.endTick) points.add(t);
      const sorted = [...points].sort((a, b) => a - b);
      for (let i = 0; i + 1 < sorted.length; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        const tempo = tempoAt.get(a);
        if (tempo !== undefined) {
          const bpm = Math.round(tempo);
          out.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type><sound tempo="${bpm}"/></direction>`);
        }
        const chord = chordAt.get(a);
        if (chord) {
          const r = spell(chord.root + 60, flats);
          const [kind, text] = KIND[chord.quality];
          out.push(`<harmony><root><root-step>${r.step}</root-step>${r.alter ? `<root-alter>${r.alter}</root-alter>` : ''}</root><kind text="${text}">${kind}</kind></harmony>`);
        }
        const starting = byTick.get(a);
        let fresh = false;
        if (starting?.length) {
          const ns = [...starting].sort((x, y) => x.pitch - y.pitch);
          ringing = { notes: ns, until: a + Math.max(...ns.map((n) => n.durationTicks)) };
          fresh = true;
        }
        const noteLen = ringing && ringing.until > a ? Math.min(b, ringing.until) - a : 0;
        let t = a;
        if (noteLen > 0) {
          const pieces = splitTicks(noteLen, ppq);
          pieces.forEach((p, k) => {
            const tieStop = !fresh || k > 0;
            // The last piece ties on if the notes keep ringing into the next segment (and nothing new starts there).
            const tieStart = k < pieces.length - 1 || (ringing!.until > b && !byTick.has(b) && b < lastTick);
            ringing!.notes.forEach((n, j) => out.push(noteXml(n, part.positions[n.id], p, j > 0, tieStop, tieStart, instrument, flats)));
            t += p.ticks;
          });
        }
        const restLen = b - a - noteLen;
        if (restLen > 0) for (const p of splitTicks(restLen, ppq)) out.push(restXml(p));
      }
      out.push('</measure>');
    });
    out.push('</part>');
  });
  out.push('</score-partwise>');
  return out.join('\n') + '\n';
}

type Piece = ReturnType<typeof splitTicks>[number];

function timing(p: Piece) {
  return `<type>${TYPE[p.dur]}</type>${p.dots ? '<dot/>' : ''}${p.tuplet ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>' : ''}`;
}

function restXml(p: Piece) {
  return `<note><rest/><duration>${Math.round(p.ticks)}</duration><voice>1</voice>${timing(p)}</note>`;
}

function noteXml(n: Note, pos: FretPosition, p: Piece, chord: boolean, tieStop: boolean, tieStart: boolean, inst: InstrumentConfig, flats: boolean) {
  const s = spell(n.pitch, flats);
  const ties = `${tieStop ? '<tie type="stop"/>' : ''}${tieStart ? '<tie type="start"/>' : ''}`;
  const tied = `${tieStop ? '<tied type="stop"/>' : ''}${tieStart ? '<tied type="start"/>' : ''}`;
  return (
    `<note>${chord ? '<chord/>' : ''}<pitch><step>${s.step}</step>${s.alter ? `<alter>${s.alter}</alter>` : ''}<octave>${s.octave}</octave></pitch>` +
    `<duration>${Math.round(p.ticks)}</duration>${ties}<voice>1</voice>${timing(p)}` +
    `<notations>${tied}<technical><string>${inst.strings - pos.string}</string><fret>${pos.fret - inst.capo}</fret></technical></notations></note>`
  );
}
