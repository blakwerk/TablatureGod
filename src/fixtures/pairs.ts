// Labelled-pair merging (roadmap 7A). Pure: bytes in, bytes + labels out.
import { parseMidi } from '../parser/parseMidi';
import { writeMidi } from '../parser/writeMidi';
import type { PartLabel } from '../types';
import { ticksToSeconds } from '../analysis/time';

export interface PairLabels {
  ppq: number;
  notes: { onsetTicks: number; pitch: number; label: PartLabel }[];
}

export function mergePair(rhythmBytes: Uint8Array, leadBytes: Uint8Array) {
  const r = parseMidi(rhythmBytes);
  const l = parseMidi(leadBytes);
  const warnings: string[] = [];
  const ppq = r.ppq;
  const scale = ppq / l.ppq;
  const bpmR = r.tempoMap[0]?.bpm ?? 120;
  const bpmL = l.tempoMap[0]?.bpm ?? 120;
  if (Math.abs(bpmR - bpmL) > 0.5) warnings.push(`Tempo mismatch (${bpmR} vs ${bpmL} bpm): merged data may be unrealistic.`);
  // Lead notes are re-timed onto the rhythm file's tick grid via seconds, so tempo differences cannot misalign them.
  const toRhythmTicks = (tick: number) => {
    if (Math.abs(bpmR - bpmL) <= 0.5) return Math.round(tick * scale);
    const secs = ticksToSeconds(tick, l.ppq, l.tempoMap);
    return Math.round((secs * bpmR * ppq) / 60);
  };
  const active = (n: { removedBy?: string }) => !n.removedBy;
  const rNotes = r.notes.filter(active).map((n) => ({ pitch: n.pitch, onsetTicks: n.rawOnsetTicks, durationTicks: n.rawDurationTicks, velocity: n.velocity, label: 'rhythm' as const }));
  const lNotes = l.notes.filter(active).map((n) => ({
    pitch: n.pitch,
    onsetTicks: toRhythmTicks(n.rawOnsetTicks),
    durationTicks: Math.max(1, toRhythmTicks(n.rawOnsetTicks + n.rawDurationTicks) - toRhythmTicks(n.rawOnsetTicks)),
    velocity: n.velocity,
    label: 'lead' as const,
  }));
  const all = [...rNotes, ...lNotes].sort((a, b) => a.onsetTicks - b.onsetTicks || a.pitch - b.pitch);
  // Same pitch at the same tick in both parts collapses to one note when written; label it rhythm.
  const seen = new Set<string>();
  const merged = all.filter((n) => {
    const k = `${n.onsetTicks}:${n.pitch}`;
    if (seen.has(k)) {
      warnings.push(`Duplicate note ${k} in both parts; kept once as ${n.label === 'lead' ? 'rhythm' : n.label}.`);
      return false;
    }
    seen.add(k);
    return true;
  });
  const bytes = writeMidi({
    ppq,
    tempoMap: r.tempoMap,
    timeSigMap: r.timeSigMap,
    tracks: [{ name: 'Merged guitar', notes: merged }],
  });
  const labels: PairLabels = { ppq, notes: merged.map((n) => ({ onsetTicks: n.onsetTicks, pitch: n.pitch, label: n.label })) };
  return { merged: bytes, labels, warnings };
}

/** Maps a labels file onto parsed note ids by (onset, pitch). */
export function labelsByNoteId(notes: { id: string; rawOnsetTicks: number; pitch: number }[], labels: PairLabels): Record<string, PartLabel> {
  const m = new Map(labels.notes.map((n) => [`${n.onsetTicks}:${n.pitch}`, n.label]));
  const out: Record<string, PartLabel> = {};
  for (const n of notes) {
    const l = m.get(`${n.rawOnsetTicks}:${n.pitch}`);
    if (l) out[n.id] = l;
  }
  return out;
}
