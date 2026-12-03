// Denoise stage 1: hard filters (roadmap 5.3). Pure, idempotent, never deletes notes.
import type { InstrumentConfig, Note, NoteModel, ReasonCode } from '../../types';
import type { Stage1Config } from '../../config';
import { msToTicksAt } from '../time';

export interface HardFilterOptions {
  /** Notes the user restored: filters leave them alone. */
  restored?: ReadonlySet<string>;
}

export function playableRange(instrument: InstrumentConfig): [number, number] {
  const low = Math.min(...instrument.tuning) + instrument.capo;
  const high = Math.max(...instrument.tuning) + instrument.maxFret;
  return [low, high];
}

const addFlag = (n: Note, f: ReasonCode) => {
  n.flags = n.flags ? (n.flags.includes(f) ? n.flags : [...n.flags, f]) : [f];
};

export function applyHardFilters(
  model: NoteModel,
  instrument: InstrumentConfig,
  cfg: Stage1Config,
  opts: HardFilterOptions = {},
): NoteModel {
  const restored = opts.restored ?? new Set<string>();
  const notes: Note[] = model.notes.map((n) => ({ ...n, flags: n.flags ? [...n.flags] : undefined }));
  const eligible = (n: Note) => !n.removedBy && !restored.has(n.id);

  const minTicks = (model.ppq * 4) / cfg.minDuration.noteValue;
  const [low, high] = playableRange(instrument);

  for (const n of notes) {
    if (!eligible(n)) continue;
    if (cfg.minDuration.enabled && n.rawDurationTicks < minTicks) {
      n.removedBy = 'too_short';
      continue;
    }
    if (cfg.velocityFloor.enabled && n.velocity < cfg.velocityFloor.value) {
      n.removedBy = 'too_quiet';
      continue;
    }
    if (cfg.outOfRange.enabled && (n.pitch < low || n.pitch > high)) {
      let p = n.pitch;
      if (cfg.outOfRange.octaveFold) {
        while (p < low) p += 12;
        while (p > high) p -= 12;
      }
      if (cfg.outOfRange.octaveFold && p >= low && p <= high) {
        n.originalPitch = n.originalPitch ?? n.pitch;
        n.pitch = p;
        addFlag(n, 'octave_folded');
      } else {
        n.removedBy = 'out_of_range';
      }
    }
  }

  if (cfg.mergeDuplicates.enabled) {
    const byPitch = new Map<number, Note[]>();
    for (const n of notes) {
      if (n.removedBy) continue;
      if (!byPitch.has(n.pitch)) byPitch.set(n.pitch, []);
      byPitch.get(n.pitch)!.push(n);
    }
    for (const list of byPitch.values()) {
      list.sort((a, b) => a.rawOnsetTicks - b.rawOnsetTicks || a.id.localeCompare(b.id));
      let keeper: Note | null = null;
      for (const n of list) {
        if (keeper && !restored.has(n.id)) {
          const window = msToTicksAt(cfg.mergeDuplicates.windowMs, keeper.rawOnsetTicks, model.ppq, model.tempoMap);
          if (n.rawOnsetTicks - keeper.rawOnsetTicks <= window) {
            n.removedBy = 'merged_duplicate';
            const end = Math.max(keeper.rawOnsetTicks + keeper.durationTicks, n.rawOnsetTicks + n.rawDurationTicks);
            if (end > keeper.rawOnsetTicks + keeper.durationTicks) {
              keeper.durationTicks = end - keeper.rawOnsetTicks;
              addFlag(keeper, 'merge_extended');
            }
            continue;
          }
        }
        keeper = n;
      }
    }
  }
  return { ...model, notes };
}

export function activeNotes(notes: Note[]): Note[] {
  return notes.filter((n) => !n.removedBy);
}
