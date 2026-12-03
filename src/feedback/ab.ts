// A/B alternatives for a low-confidence section (roadmap 5.10). Pure.
// B comes from a second weight set; if that agrees with A in the section, B flips the section's least confident lines.
import type { Assignment, Bar, Note, NoteEvent, PartLabel } from '../types';
import type { SeparationConfig, SeparationWeights } from '../config';
import { separate, type Corrections, type Stream } from '../analysis/separation/separate';

export interface AbInput {
  notes: Note[];
  events: NoteEvent[];
  bars: Bar[];
  ppq: number;
  assignments: Record<string, Assignment>;
  streams: Stream[];
  corrections: Corrections;
  separation: SeparationConfig;
  alternative: SeparationWeights;
  /** Streams below this mean confidence are flipped when the weight sets (almost) agree. */
  flipBelowConfidence: number;
  /** The weight-set alternative is used only if it changes at least this many notes. */
  minChanged: number;
}

export interface AbSplit {
  a: Record<string, PartLabel>;
  b: Record<string, PartLabel>;
  method: 'weights' | 'flip';
  bVersion: string;
  changed: number;
}

/** Note ids separation scored whose onset falls in [startBar, endBar]. */
export function notesInBars(input: Pick<AbInput, 'notes' | 'bars' | 'assignments'>, startBar: number, endBar: number): string[] {
  const start = input.bars[startBar]?.startTick ?? 0;
  const end = input.bars[Math.min(endBar, input.bars.length - 1)]?.endTick ?? Infinity;
  return input.notes.filter((n) => input.assignments[n.id] && n.onsetTicks >= start && n.onsetTicks < end).map((n) => n.id);
}

export function alternativeSplit(input: AbInput, startBar: number, endBar: number): AbSplit | null {
  const ids = notesInBars(input, startBar, endBar);
  if (!ids.length) return null;
  const a: Record<string, PartLabel> = Object.fromEntries(ids.map((id) => [id, input.assignments[id].label]));
  // Separation saw exactly the notes it assigned; later stages may have removed some since.
  const notes = input.notes.map((n) => (input.assignments[n.id] && n.removedBy ? { ...n, removedBy: undefined } : n));
  const alt = separate({ notes, events: input.events, bars: input.bars, ppq: input.ppq }, input.separation, input.alternative, input.corrections);
  const b: Record<string, PartLabel> = Object.fromEntries(ids.map((id) => [id, alt.assignments[id]?.label ?? a[id]]));
  const byWeights = ids.filter((id) => a[id] !== b[id]).length;
  const weightsSplit: AbSplit | null = byWeights ? { a, b, method: 'weights', bVersion: input.alternative.version, changed: byWeights } : null;
  if (byWeights >= input.minChanged) return weightsSplit;

  // Flip the section's least confident lines (never notes the user set).
  const inSection = new Set(ids);
  const conf = (s: Stream) => {
    const own = s.noteIds.filter((id) => inSection.has(id));
    return own.reduce((x, id) => x + input.assignments[id].confidence, 0) / Math.max(1, own.length);
  };
  const candidates = input.streams.filter((s) => s.noteIds.some((id) => inSection.has(id) && input.assignments[id].source !== 'user')).sort((x, y) => conf(x) - conf(y));
  if (!candidates.length) return weightsSplit;
  let pick = candidates.filter((s) => conf(s) < input.flipBelowConfidence);
  if (!pick.length) pick = [candidates[0]];
  const flip = { ...a };
  for (const s of pick)
    for (const id of s.noteIds) {
      if (!inSection.has(id) || input.assignments[id].source === 'user') continue;
      flip[id] = a[id] === 'lead' ? 'rhythm' : 'lead';
    }
  const changed = ids.filter((id) => a[id] !== flip[id]).length;
  return changed > byWeights ? { a, b: flip, method: 'flip', bVersion: 'flip-low-confidence', changed } : weightsSplit;
}
