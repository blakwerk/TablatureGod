import type { Note, NoteModel } from '../../src/types';

let counter = 0;
export function note(pitch: number, onset: number, dur: number, velocity = 90, extra: Partial<Note> = {}): Note {
  return {
    id: extra.id ?? `t${counter++}`,
    pitch,
    onsetTicks: onset,
    rawOnsetTicks: onset,
    durationTicks: dur,
    rawDurationTicks: dur,
    velocity,
    trackIndex: 0,
    channel: 0,
    ...extra,
  };
}

export function model(notes: Note[], bpm = 120, ppq = 480): NoteModel {
  return { ppq, tempoMap: [{ tick: 0, bpm }], timeSigMap: [{ tick: 0, numerator: 4, denominator: 4 }], notes, trackNames: ['t'] };
}
