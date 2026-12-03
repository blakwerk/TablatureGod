// Feasibility checks for fretting and picking hands (roadmap 5.9). Pure.
// Uses the same span and shift constants as the fingering solver's skill profile.
import type { FretPosition, InstrumentConfig, Note, TempoPoint } from '../../types';
import type { SkillProfile } from '../../config';
import { ticksToSeconds } from '../time';
import { fretSpan } from '../../fingering/fingering';

export type ViolationReason = 'no_position' | 'too_many_fingers' | 'span_too_wide' | 'shift_too_fast' | 'too_dense' | 'strum_too_fast';

export interface Violation {
  reason: ViolationReason;
  noteIds: string[];
  tick: number;
  detail: string;
}

export interface FeasibilityInput {
  notes: Note[]; // active notes of one part
  positions: Record<string, FretPosition>;
  instrument: InstrumentConfig;
  profile: SkillProfile;
  ppq: number;
  tempoMap: TempoPoint[];
  strumMinNotes?: number;
}

interface Ev {
  tick: number;
  ms: number;
  notes: Note[];
}

/** Fingers needed: a barre (several strings at the lowest fretted fret) counts as one finger. */
export function fingersNeeded(positions: FretPosition[], capo: number): number {
  const fretted = positions.filter((p) => p.fret > capo);
  if (!fretted.length) return 0;
  const min = Math.min(...fretted.map((p) => p.fret));
  const atMin = fretted.filter((p) => p.fret === min).length;
  return fretted.length - atMin + 1;
}

export function checkFeasibility(input: FeasibilityInput): Violation[] {
  const { instrument, profile, positions } = input;
  const strumMin = input.strumMinNotes ?? 3;
  const map = new Map<number, Note[]>();
  for (const n of input.notes) {
    if (n.removedBy) continue;
    if (!map.has(n.onsetTicks)) map.set(n.onsetTicks, []);
    map.get(n.onsetTicks)!.push(n);
  }
  const events: Ev[] = [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([tick, notes]) => ({ tick, ms: ticksToSeconds(tick, input.ppq, input.tempoMap) * 1000, notes }));
  const out: Violation[] = [];

  // Fretting hand.
  let prevPos: number | null = null;
  let prevMs = 0;
  for (const ev of events) {
    const ps = ev.notes.map((n) => positions[n.id]);
    const ids = ev.notes.map((n) => n.id);
    if (ps.some((p) => !p)) {
      out.push({ reason: 'no_position', noteIds: ids, tick: ev.tick, detail: 'No string/fret for a note' });
      continue;
    }
    const fingers = fingersNeeded(ps, instrument.capo);
    if (fingers > profile.fingers) out.push({ reason: 'too_many_fingers', noteIds: ids, tick: ev.tick, detail: `${fingers} fingers needed` });
    const span = fretSpan(
      ps.map((p) => p.fret),
      instrument.capo,
    );
    if (span > profile.maxFretSpan) out.push({ reason: 'span_too_wide', noteIds: ids, tick: ev.tick, detail: `${span}-fret stretch` });
    const fretted = ps.filter((p) => p.fret > instrument.capo).map((p) => p.fret);
    if (fretted.length) {
      const lo = Math.min(...fretted);
      const hi = Math.max(...fretted);
      if (prevPos !== null) {
        // The hand covers [prevPos, prevPos + maxSpan]; a move is needed only if the new notes fall outside.
        let moved = 0;
        if (lo < prevPos) moved = prevPos - lo;
        else if (hi > prevPos + profile.maxFretSpan) moved = hi - (prevPos + profile.maxFretSpan);
        const available = ev.ms - prevMs;
        const required = moved * profile.minShiftMsPerFret;
        if (moved > 0 && available < required) {
          out.push({ reason: 'shift_too_fast', noteIds: ids, tick: ev.tick, detail: `${moved}-fret shift in ${Math.round(available)} ms (needs ${required} ms)` });
        }
        if (moved > 0) prevPos = lo < prevPos ? lo : hi - profile.maxFretSpan;
      } else prevPos = lo;
      prevMs = ev.ms;
    }
  }

  // Picking hand: single-note attack density and strum rate, in 1-second windows.
  const windowCheck = (sel: (e: Ev) => boolean, limit: number, reason: ViolationReason) => {
    const evs = events.filter(sel);
    const flagged = new Set<number>();
    let j = 0;
    for (let i = 0; i < evs.length; i++) {
      while (evs[j].ms <= evs[i].ms - 1000) j++;
      const count = i - j + 1;
      if (count > limit) {
        const ids: string[] = [];
        for (let k = j; k <= i; k++) {
          if (!flagged.has(k)) ids.push(...evs[k].notes.map((n) => n.id));
          flagged.add(k);
        }
        if (ids.length) out.push({ reason, noteIds: ids, tick: evs[j].tick, detail: `${count} attacks in one second (limit ${limit})` });
      }
    }
  };
  windowCheck((e) => e.notes.length < strumMin, profile.maxAttacksPerSec, 'too_dense');
  windowCheck((e) => e.notes.length >= strumMin, profile.maxStrumsPerSec, 'strum_too_fast');
  return out;
}
