// NoteModel -> Standard MIDI File bytes. Used by the fixture generator and pair merger. Pure.
import { writeMidi as writeMidiBytes, type MidiData, type MidiEvent } from 'midi-file';
import type { TempoPoint, TimeSigPoint } from '../types';

export interface WriteNote {
  pitch: number;
  onsetTicks: number;
  durationTicks: number;
  velocity: number;
  channel?: number;
}

export interface WriteTrack {
  name: string;
  notes: WriteNote[];
  program?: number;
}

export interface WriteOptions {
  ppq: number;
  tempoMap: TempoPoint[];
  timeSigMap: TimeSigPoint[];
  tracks: WriteTrack[];
}

interface AbsEvent {
  tick: number;
  order: number; // note-offs before note-ons at the same tick
  event: Omit<MidiEvent, 'deltaTime'>;
}

function toDelta(abs: AbsEvent[]): MidiEvent[] {
  abs.sort((a, b) => a.tick - b.tick || a.order - b.order);
  let last = 0;
  const out: MidiEvent[] = [];
  for (const a of abs) {
    out.push({ ...(a.event as object), deltaTime: Math.max(0, Math.round(a.tick - last)) } as MidiEvent);
    last = Math.round(a.tick);
  }
  return out;
}

export function writeMidi(opts: WriteOptions): Uint8Array {
  // Format 1: track 0 is the conductor track (tempo/time signature).
  const conductor: AbsEvent[] = [];
  conductor.push({ tick: 0, order: 0, event: { type: 'trackName', text: 'Conductor', meta: true } as never });
  for (const t of opts.tempoMap) {
    conductor.push({
      tick: t.tick,
      order: 1,
      event: { type: 'setTempo', microsecondsPerBeat: Math.round(60_000_000 / t.bpm), meta: true } as never,
    });
  }
  for (const s of opts.timeSigMap) {
    conductor.push({
      tick: s.tick,
      order: 1,
      event: {
        type: 'timeSignature',
        numerator: s.numerator,
        denominator: s.denominator,
        metronome: 24,
        thirtyseconds: 8,
        meta: true,
      } as never,
    });
  }
  let endTick = 0;
  const tracks: MidiEvent[][] = [];
  for (const tr of opts.tracks) {
    const abs: AbsEvent[] = [];
    abs.push({ tick: 0, order: 0, event: { type: 'trackName', text: tr.name, meta: true } as never });
    const ch = tr.notes[0]?.channel ?? 0;
    abs.push({ tick: 0, order: 1, event: { type: 'programChange', channel: ch, programNumber: tr.program ?? 25 } as never });
    for (const n of tr.notes) {
      const on = Math.round(n.onsetTicks);
      const off = Math.round(n.onsetTicks + n.durationTicks);
      endTick = Math.max(endTick, off);
      abs.push({
        tick: on,
        order: 3,
        event: { type: 'noteOn', channel: n.channel ?? 0, noteNumber: n.pitch, velocity: Math.max(1, Math.min(127, Math.round(n.velocity))) } as never,
      });
      abs.push({
        tick: off,
        order: 2,
        event: { type: 'noteOff', channel: n.channel ?? 0, noteNumber: n.pitch, velocity: 0 } as never,
      });
    }
    tracks.push(toDelta(abs));
  }
  const conductorEvents = toDelta(conductor);
  const all = [conductorEvents, ...tracks];
  for (const t of all) {
    const lastAbs = t.reduce((s, e) => s + e.deltaTime, 0);
    t.push({ type: 'endOfTrack', meta: true, deltaTime: Math.max(0, endTick - lastAbs) } as MidiEvent);
  }
  const data: MidiData = {
    header: { format: 1, numTracks: all.length, ticksPerBeat: opts.ppq },
    tracks: all,
  };
  return new Uint8Array(writeMidiBytes(data));
}
