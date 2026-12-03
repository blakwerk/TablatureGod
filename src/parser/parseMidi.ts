// MIDI file -> normalized NoteModel (roadmap 5.2). Pure: works on bytes, no DOM.
import { parseMidi as parseMidiBytes } from 'midi-file';
import type { Note, NoteModel, TempoPoint, TimeSigPoint } from '../types';

interface OpenNote {
  onset: number;
  velocity: number;
  channel: number;
}

export interface ParseResult extends NoteModel {
  /** Track indices that contain at least one note. */
  noteTracks: number[];
  /** Notes per track, for the track selection UI. */
  noteCounts: number[];
  /** Channels used per track. */
  trackChannels: number[][];
}

/**
 * Parses a Standard MIDI File.
 * - Tempo and time-signature changes from any track are merged into global maps.
 * - Overlapping same-pitch notes: a new note-on closes the still-open note of the same
 *   pitch/channel at that tick (re-attack), so notes never overlap themselves.
 * - Running notes at end of track are closed at the track's last event tick.
 * - Zero-length notes are kept but marked removedBy: 'zero_length'.
 */
export function parseMidi(bytes: Uint8Array | ArrayBuffer): ParseResult {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const midi = parseMidiBytes(data);
  const ppq = midi.header.ticksPerBeat ?? 480;
  if (!midi.header.ticksPerBeat) {
    throw new Error('SMPTE time division is not supported; only ticks-per-quarter-note MIDI files can be read.');
  }

  const tempoMap: TempoPoint[] = [];
  const timeSigMap: TimeSigPoint[] = [];
  const trackNames: string[] = [];
  const raw: Omit<Note, 'id'>[] = [];
  const noteCounts: number[] = [];
  const trackChannels: number[][] = [];

  midi.tracks.forEach((events, trackIndex) => {
    let tick = 0;
    let name = '';
    const open = new Map<string, OpenNote[]>();
    const channels = new Set<number>();
    let count = 0;
    const close = (key: string, pitch: number, at: number) => {
      const stack = open.get(key);
      if (!stack || stack.length === 0) return;
      const o = stack.shift()!;
      const dur = at - o.onset;
      raw.push({
        pitch,
        onsetTicks: o.onset,
        rawOnsetTicks: o.onset,
        durationTicks: dur,
        rawDurationTicks: dur,
        velocity: Math.max(1, Math.min(127, o.velocity)),
        trackIndex,
        channel: o.channel,
        ...(dur <= 0 ? { removedBy: 'zero_length' as const } : {}),
      });
      count++;
    };
    for (const ev of events) {
      tick += ev.deltaTime;
      switch (ev.type) {
        case 'trackName':
          if (!name) name = ev.text;
          break;
        case 'setTempo':
          tempoMap.push({ tick, bpm: 60_000_000 / ev.microsecondsPerBeat });
          break;
        case 'timeSignature':
          timeSigMap.push({ tick, numerator: ev.numerator, denominator: ev.denominator });
          break;
        case 'noteOn': {
          const key = `${ev.channel}:${ev.noteNumber}`;
          if (ev.velocity === 0) {
            close(key, ev.noteNumber, tick);
            break;
          }
          channels.add(ev.channel);
          // Same-pitch overlap: close any open note of this pitch first.
          while ((open.get(key)?.length ?? 0) > 0) close(key, ev.noteNumber, tick);
          if (!open.has(key)) open.set(key, []);
          open.get(key)!.push({ onset: tick, velocity: ev.velocity, channel: ev.channel });
          break;
        }
        case 'noteOff': {
          close(`${ev.channel}:${ev.noteNumber}`, ev.noteNumber, tick);
          break;
        }
        default:
          break;
      }
    }
    // Running notes at end of track.
    for (const [key, stack] of open) {
      const pitch = Number(key.split(':')[1]);
      while (stack.length) close(key, pitch, tick);
    }
    trackNames.push(name || `Track ${trackIndex + 1}`);
    noteCounts.push(count);
    trackChannels.push([...channels].sort((a, b) => a - b));
  });

  raw.sort(
    (a, b) =>
      a.rawOnsetTicks - b.rawOnsetTicks ||
      a.pitch - b.pitch ||
      a.trackIndex - b.trackIndex ||
      a.rawDurationTicks - b.rawDurationTicks,
  );
  const notes: Note[] = raw.map((n, i) => ({ id: `n${i}`, ...n }));

  return {
    ppq,
    tempoMap: dedupeByTick(tempoMap),
    timeSigMap: dedupeByTick(timeSigMap),
    notes,
    trackNames,
    noteTracks: noteCounts.map((c, i) => (c > 0 ? i : -1)).filter((i) => i >= 0),
    noteCounts,
    trackChannels,
  };
}

function dedupeByTick<T extends { tick: number }>(points: T[]): T[] {
  const byTick = new Map<number, T>();
  for (const p of [...points].sort((a, b) => a.tick - b.tick)) byTick.set(p.tick, p);
  return [...byTick.values()];
}

/** Keeps only notes of the selected tracks (and optionally channels), merged into one analysis track. */
export function selectTracks(model: NoteModel, trackIndices: number[], channels?: number[]): NoteModel {
  const tracks = new Set(trackIndices);
  const chans = channels ? new Set(channels) : null;
  return {
    ppq: model.ppq,
    tempoMap: model.tempoMap,
    timeSigMap: model.timeSigMap,
    trackNames: model.trackNames,
    notes: model.notes.filter((n) => tracks.has(n.trackIndex) && (!chans || chans.has(n.channel))),
  };
}
