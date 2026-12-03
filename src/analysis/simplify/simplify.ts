// Simplification with feasibility checking (roadmap 5.9). Pure: works on the pipeline's own note objects
// for one part and records every change with a reason code. Notes are only removed, shortened/extended
// (runs) or octave-transposed (flagged); nothing is invented.
import type { Bar, Chord, FretPosition, InstrumentConfig, Note, ReasonCode, Section, TempoPoint } from '../../types';
import type { FingeringConfig, Preset, SimplifyConfig, SkillProfile } from '../../config';
import { solveFingering, type FingerEvent } from '../../fingering/fingering';
import { checkFeasibility, type Violation } from '../feasibility/feasibility';
import { chordAt, chordTones } from '../chords/chords';
import { barIndexAt } from '../time';
import { playableRange } from '../denoise/hardFilters';

export interface SimplifyInput {
  part: 'rhythm' | 'lead';
  notes: Note[]; // this part's notes (mutated: removedBy / flags / pitch for transposition)
  bars: Bar[];
  sections: Section[];
  chords: Chord[]; // rhythm-part chords (anchor)
  ppq: number;
  tempoMap: TempoPoint[];
  instrument: InstrumentConfig;
  fingering: FingeringConfig;
  profile: SkillProfile;
  preset: Preset;
  cfg: SimplifyConfig;
  density: number; // 0..1, fraction of removable notes to keep
  budgets: Record<string, number>; // per-section density override
}

export interface SimplifyResult {
  positions: Record<string, FretPosition>;
  /** Violations left after simplification: explicitly flagged as unresolvable. */
  unresolved: Violation[];
  /** Violations found before any simplification (for the UI's "hard passages" list). */
  initial: Violation[];
  removed: number;
  passes: number;
}

const active = (ns: Note[]) => ns.filter((n) => !n.removedBy);

function groupEvents(notes: Note[]): Map<number, Note[]> {
  const m = new Map<number, Note[]>();
  for (const n of active(notes)) {
    if (!m.has(n.onsetTicks)) m.set(n.onsetTicks, []);
    m.get(n.onsetTicks)!.push(n);
  }
  for (const v of m.values()) v.sort((a, b) => a.pitch - b.pitch);
  return m;
}

function flag(n: Note, r: ReasonCode) {
  n.flags = n.flags ? (n.flags.includes(r) ? n.flags : [...n.flags, r]) : [r];
}

export function simplifyPart(input: SimplifyInput): SimplifyResult {
  const { notes, bars, ppq, part, cfg, instrument } = input;
  const beat = (tick: number) => bars[barIndexAt(bars, tick)].ticksPerBeat;
  const barStart = (tick: number) => bars[barIndexAt(bars, tick)].startTick;
  const onBeat = (tick: number) => (tick - barStart(tick)) % beat(tick) === 0;
  const sectionStarts = new Set(input.sections.map((s) => bars[s.startBar]?.startTick));
  const chordStarts = new Set(input.chords.map((c) => c.startTick));
  const isChordTone = (n: Note) => {
    const c = chordAt(input.chords, n.onsetTicks);
    return !!c && chordTones(c).includes(n.pitch % 12);
  };
  let removed = 0;
  const remove = (n: Note, r: ReasonCode) => {
    if (n.removedBy) return;
    n.removedBy = r;
    removed++;
  };

  // Protected: downbeats and section starts; for rhythm, the bass of chord-change attacks.
  const protectedIds = new Set<string>();
  for (const [tick, ev] of groupEvents(notes)) {
    const downbeat = tick === barStart(tick) || sectionStarts.has(tick);
    if (downbeat) for (const n of ev) protectedIds.add(n.id);
    if (part === 'rhythm' && (chordStarts.has(tick) || downbeat)) protectedIds.add(ev[0].id);
  }

  const importance = (n: Note, ev: Note[]) =>
    (n.onsetTicks === barStart(n.onsetTicks) ? 3 : 0) +
    (onBeat(n.onsetTicks) ? 2 : 0) +
    (isChordTone(n) ? 1.5 : 0) +
    Math.min(2, n.durationTicks / ppq) +
    n.velocity / 127 +
    (part === 'rhythm' ? (ev[0] === n ? 1.5 : 0) : ev[ev.length - 1] === n ? 1 : 0);

  // ---------------- global preset steps: voice limit, downbeat emphasis, density / budgets
  if (input.preset.voiceLimit) {
    for (const ev of groupEvents(notes).values()) {
      if (ev.length <= input.preset.voiceLimit) continue;
      const keep = new Set([ev[0], ev[ev.length - 1]]);
      const c = chordAt(input.chords, ev[0].onsetTicks);
      const colour = c ? ev.find((n) => !keep.has(n) && chordTones(c).slice(1).includes(n.pitch % 12) && (n.pitch % 12) !== c.root) : undefined;
      if (colour && keep.size < input.preset.voiceLimit) keep.add(colour);
      for (const n of ev) if (!keep.has(n)) remove(n, 'voice_limit');
    }
  }
  if (input.preset.downbeatEmphasis) {
    for (const [tick, ev] of groupEvents(notes)) {
      if (onBeat(tick)) continue;
      if (part === 'rhythm' || ev.every((n) => n.durationTicks < beat(tick))) for (const n of ev) if (!protectedIds.has(n.id)) remove(n, 'downbeat_emphasis');
    }
  }
  for (const sec of input.sections) {
    const d = input.budgets[sec.id] ?? input.density;
    if (d >= 1) continue;
    const s = bars[sec.startBar].startTick;
    const e = bars[sec.endBar].endTick;
    const evs = groupEvents(notes);
    const cands: { n: Note; imp: number }[] = [];
    for (const [tick, ev] of evs) {
      if (tick < s || tick >= e) continue;
      for (const n of ev) if (!protectedIds.has(n.id)) cands.push({ n, imp: importance(n, ev) });
    }
    cands.sort((a, b) => a.imp - b.imp || a.n.onsetTicks - b.n.onsetTicks);
    const drop = Math.floor((1 - Math.max(0, d)) * cands.length);
    for (let i = 0; i < drop; i++) remove(cands[i].n, 'density_thinned');
  }

  // ---------------- rules (applied per flagged bar, least important first)
  const inBars = (barSet: Set<number>) => (n: Note) => !n.removedBy && barSet.has(barIndexAt(bars, n.onsetTicks));
  const rules: Record<string, (sel: (n: Note) => boolean) => void> = {
    ornaments: (sel) => {
      const evs = [...groupEvents(notes).entries()].sort((a, b) => a[0] - b[0]);
      const maxLen = cfg.runMaxNoteBeats * ppq;
      let run: Note[] = [];
      const flush = () => {
        if (run.length >= cfg.runMinNotes) {
          const first = run[0];
          const last = run[run.length - 1];
          for (const n of run.slice(1, -1)) if (!protectedIds.has(n.id)) remove(n, 'ornament_run');
          first.durationTicks = last.onsetTicks - first.onsetTicks;
          flag(first, 'run_reduced');
        }
        run = [];
      };
      for (const [, ev] of evs) {
        const n = ev[ev.length - 1];
        const fast = ev.length === 1 && sel(n) && n.durationTicks <= maxLen;
        if (fast && (run.length === 0 || n.onsetTicks - run[run.length - 1].onsetTicks <= maxLen)) run.push(n);
        else {
          flush();
          if (fast) run.push(n);
        }
      }
      flush();
      // grace notes: very short notes right before another note
      for (const n of active(notes)) {
        if (!sel(n) || protectedIds.has(n.id)) continue;
        if (n.durationTicks < cfg.minDurationBeats * ppq * 2 && !onBeat(n.onsetTicks)) remove(n, 'ornament_run');
      }
    },
    offbeatPickups: (sel) => {
      const evs = [...groupEvents(notes).entries()].sort((a, b) => a[0] - b[0]);
      for (let i = 0; i + 1 < evs.length; i++) {
        const [tick, ev] = evs[i];
        const [next] = evs[i + 1];
        if (onBeat(tick) || !onBeat(next) || next - tick > cfg.pickupMaxBeats * ppq) continue;
        for (const n of ev) if (sel(n) && !protectedIds.has(n.id) && (ev.length === 1 || part === 'rhythm')) remove(n, 'offbeat_pickup');
      }
    },
    voicing: (sel) => {
      for (const ev of groupEvents(notes).values()) {
        if (!sel(ev[0])) continue;
        const limit = part === 'rhythm' ? 3 : 1;
        if (ev.length <= limit) continue;
        const keep = new Set<Note>(part === 'rhythm' ? [ev[0], ev[ev.length - 1]] : [ev[ev.length - 1]]);
        const c = chordAt(input.chords, ev[0].onsetTicks);
        if (part === 'rhythm' && c) {
          const tones = chordTones(c);
          const colour = ev.find((n) => !keep.has(n) && n.pitch % 12 !== c.root && tones.includes(n.pitch % 12));
          if (colour) keep.add(colour);
        }
        for (const n of ev) if (!keep.has(n)) remove(n, 'voicing_reduced');
      }
    },
    passingTones: (sel) => {
      if (part !== 'lead') return;
      for (const n of active(notes)) {
        if (!sel(n) || protectedIds.has(n.id) || onBeat(n.onsetTicks)) continue;
        if (!isChordTone(n) && n.durationTicks <= cfg.passingToneMaxBeats * ppq) remove(n, 'passing_tone');
      }
    },
    octaveTransposition: (sel) => {
      if (part !== 'lead') return;
      const [low] = playableRange(instrument);
      for (const n of active(notes)) {
        if (!sel(n)) continue;
        const p = positions[n.id];
        if (p && p.fret - instrument.capo > cfg.transposeAboveFret && n.pitch - 12 >= low) {
          n.originalPitch = n.originalPitch ?? n.pitch;
          n.pitch -= 12;
          flag(n, 'octave_transposed');
        }
      }
    },
  };

  const solve = () =>
    solveFingering(
      [...groupEvents(notes).entries()].sort((a, b) => a[0] - b[0]).map(([tick, ev], i): FingerEvent => ({ id: `${part}${i}`, onsetTicks: tick, notes: ev.map((n) => ({ id: n.id, pitch: n.pitch })) })),
      instrument,
      input.fingering,
      { maxSpan: input.profile.maxFretSpan, part, ppq },
    );
  const check = () => checkFeasibility({ notes: active(notes), positions, instrument, profile: input.profile, ppq, tempoMap: input.tempoMap });

  let fing = solve();
  let positions = fing.positions;
  for (const id of fing.unplayable) {
    const n = notes.find((x) => x.id === id);
    if (n) remove(n, 'feasibility_fix');
  }
  if (fing.unplayable.length) positions = (fing = solve()).positions;
  let violations = check();
  const initial = violations;
  const level = new Map<number, number>();
  const byId = new Map(notes.map((n) => [n.id, n]));
  const maxPasses = input.preset.rules.length + cfg.maxPasses;
  let passes = 0;
  while (violations.length && passes < maxPasses) {
    passes++;
    const ruleBars = new Map<number, Set<number>>(); // level -> bars
    const lastResort: Violation[] = [];
    for (const v of violations) {
      const b = barIndexAt(bars, v.tick);
      const lv = level.get(b) ?? 0;
      if (lv < input.preset.rules.length) {
        if (!ruleBars.has(lv)) ruleBars.set(lv, new Set());
        ruleBars.get(lv)!.add(b);
      } else lastResort.push(v);
    }
    for (const [lv, barSet] of ruleBars) {
      rules[input.preset.rules[lv]]?.(inBars(barSet));
      for (const b of barSet) level.set(b, lv + 1);
    }
    for (const v of lastResort) fixViolation(v);
    fing = solve();
    positions = fing.positions;
    for (const id of fing.unplayable) {
      const n = byId.get(id);
      if (n) remove(n, 'feasibility_fix');
    }
    violations = check();
  }

  function fixViolation(v: Violation) {
    const ev = v.noteIds.map((id) => byId.get(id)!).filter((n) => n && !n.removedBy).sort((a, b) => a.pitch - b.pitch);
    if (!ev.length) return;
    const keepEnd = part === 'rhythm' ? ev[0] : ev[ev.length - 1];
    switch (v.reason) {
      case 'no_position':
      case 'too_many_fingers':
      case 'span_too_wide': {
        if (ev.length > 2) remove(ev[Math.floor(ev.length / 2)], 'feasibility_fix');
        else if (ev.length === 2) remove(ev.find((n) => n !== keepEnd)!, 'feasibility_fix');
        else if (v.reason === 'no_position') remove(ev[0], 'feasibility_fix');
        break;
      }
      case 'shift_too_fast': {
        if (ev.length > 1) for (const n of ev) if (n !== keepEnd) remove(n, 'feasibility_fix');
        else if (!protectedIds.has(ev[0].id)) remove(ev[0], 'feasibility_fix');
        break;
      }
      case 'too_dense':
      case 'strum_too_fast': {
        // thin every other attack in the window, off-beat attacks first
        const ticks = [...new Set(ev.map((n) => n.onsetTicks))].sort((a, b) => a - b);
        const off = ticks.filter((t) => !onBeat(t));
        const order = [...off, ...ticks.filter((t) => onBeat(t))];
        const drop = Math.max(1, Math.ceil(ticks.length / 2) - (ticks.length > 1 ? 0 : 1));
        let dropped = 0;
        for (const t of order) {
          if (dropped >= drop) break;
          const group = ev.filter((n) => n.onsetTicks === t);
          if (group.some((n) => protectedIds.has(n.id))) continue;
          for (const n of group) remove(n, 'density_thinned');
          dropped++;
        }
        break;
      }
    }
  }

  // Re-anchoring: every chord change and section start keeps a root note in the rhythm part.
  if (part === 'rhythm') {
    const anchors = new Set<number>([...chordStarts, ...[...sectionStarts].filter((t): t is number => t !== undefined)]);
    let restored = false;
    for (const tick of anchors) {
      const c = chordAt(input.chords, tick);
      if (!c) continue;
      const window = beat(tick);
      const inWin = (n: Note) => n.onsetTicks >= tick && n.onsetTicks < tick + window && n.pitch % 12 === c.root;
      if (active(notes).some(inWin)) continue;
      const lost = notes.filter((n) => n.removedBy && inWin(n) && !['too_short', 'too_quiet', 'out_of_range', 'merged_duplicate', 'zero_length', 'repetition_outlier', 'svd_low_energy'].includes(n.removedBy)).sort((a, b) => a.pitch - b.pitch)[0];
      if (lost) {
        delete lost.removedBy;
        removed--;
        flag(lost, 'reanchored');
        restored = true;
      }
    }
    if (restored) {
      fing = solve();
      positions = fing.positions;
      violations = check();
    }
  }
  return { positions, unresolved: violations, initial, removed, passes };
}
