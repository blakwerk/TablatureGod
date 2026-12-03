// Tick/time helpers driven by the tempo and time-signature maps. Pure.
import type { Bar, NoteModel, TempoPoint, TimeSigPoint } from '../types';

export function sortedTempoMap(map: TempoPoint[]): TempoPoint[] {
  const m = [...map].sort((a, b) => a.tick - b.tick);
  if (m.length === 0 || m[0].tick > 0) m.unshift({ tick: 0, bpm: 120 });
  return m;
}

export function sortedTimeSigMap(map: TimeSigPoint[]): TimeSigPoint[] {
  const m = [...map].sort((a, b) => a.tick - b.tick);
  if (m.length === 0 || m[0].tick > 0) m.unshift({ tick: 0, numerator: 4, denominator: 4 });
  return m;
}

/** Tempo (bpm) in effect at a tick. */
export function bpmAt(tick: number, tempoMap: TempoPoint[]): number {
  let bpm = tempoMap.length ? tempoMap[0].bpm : 120;
  for (const t of tempoMap) {
    if (t.tick <= tick) bpm = t.bpm;
    else break;
  }
  return bpm;
}

/** Absolute seconds at a tick. */
export function ticksToSeconds(tick: number, ppq: number, tempoMap: TempoPoint[]): number {
  const map = sortedTempoMap(tempoMap);
  let secs = 0;
  for (let i = 0; i < map.length; i++) {
    const start = map[i].tick;
    const end = i + 1 < map.length ? map[i + 1].tick : Infinity;
    if (tick <= start) break;
    const span = Math.min(tick, end) - start;
    secs += (span / ppq) * (60 / map[i].bpm);
  }
  return secs;
}

export function secondsToTicks(seconds: number, ppq: number, tempoMap: TempoPoint[]): number {
  const map = sortedTempoMap(tempoMap);
  let remaining = seconds;
  for (let i = 0; i < map.length; i++) {
    const start = map[i].tick;
    const end = i + 1 < map.length ? map[i + 1].tick : Infinity;
    const secPerTick = 60 / map[i].bpm / ppq;
    const spanSecs = (end - start) * secPerTick;
    if (remaining <= spanSecs) return start + remaining / secPerTick;
    remaining -= spanSecs;
  }
  return 0;
}

/** Converts a millisecond window into ticks at the tempo in effect at `tick`. */
export function msToTicksAt(ms: number, tick: number, ppq: number, tempoMap: TempoPoint[]): number {
  const bpm = bpmAt(tick, sortedTempoMap(tempoMap));
  return (ms / 1000) * (bpm / 60) * ppq;
}

/**
 * Builds the bar grid from the time-signature map up to (at least) endTick.
 * Time signature changes are assumed to fall on bar lines; a change that does not
 * is applied at the next bar line.
 */
export function buildBars(model: Pick<NoteModel, 'ppq' | 'timeSigMap'>, endTick: number): Bar[] {
  const sigs = sortedTimeSigMap(model.timeSigMap);
  const bars: Bar[] = [];
  let tick = 0;
  let sigIdx = 0;
  let index = 0;
  const minEnd = Math.max(endTick, 1);
  while (tick < minEnd || bars.length === 0) {
    while (sigIdx + 1 < sigs.length && sigs[sigIdx + 1].tick <= tick) sigIdx++;
    const sig = sigs[sigIdx];
    const ticksPerBeat = (model.ppq * 4) / sig.denominator;
    const len = Math.round(ticksPerBeat * sig.numerator);
    bars.push({
      index,
      startTick: tick,
      endTick: tick + len,
      numerator: sig.numerator,
      denominator: sig.denominator,
      ticksPerBeat,
    });
    tick += len;
    index++;
    if (index > 100000) break;
  }
  return bars;
}

/** Index of the bar containing tick (binary search). */
export function barIndexAt(bars: Bar[], tick: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  if (tick < bars[0].startTick) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].startTick <= tick) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function modelEndTick(model: NoteModel): number {
  let end = 0;
  for (const n of model.notes) end = Math.max(end, n.rawOnsetTicks + n.rawDurationTicks, n.onsetTicks + n.durationTicks);
  return end;
}
