// Thin wrapper around alphaTab's API for rendering and playback (roadmap 5.12, 5.13).
// Browser-only.
import * as alphaTab from '@coderline/alphatab';

export type PlaybackMode = 'both' | 'rhythm' | 'lead' | 'original';

export interface PlayerCallbacks {
  onRendered?: () => void;
  /** Fires once the bounds lookup (note and bar positions) is complete. */
  onLayout?: () => void;
  onReady?: () => void;
  onState?: (playing: boolean) => void;
  onPosition?: (currentMs: number, endMs: number, tick: number) => void;
  onRange?: (range: { startTick: number; endTick: number } | null) => void;
  onError?: (message: string) => void;
}

/** alphaTab measures score time in its own MIDI ticks: 960 per quarter note. */
export const AT_PPQ = 960;

export class TabPlayer {
  readonly api: alphaTab.AlphaTabApi;
  private visibleTracks: number[] = [0];
  private trackCount = 0;
  private ready = false;

  constructor(element: HTMLElement, scrollElement: HTMLElement, cb: PlayerCallbacks = {}) {
    const base = import.meta.env.BASE_URL;
    this.api = new alphaTab.AlphaTabApi(element, {
      core: { fontDirectory: `${base}font/`, engine: 'svg', includeNoteBounds: true },
      display: { layoutMode: 'Page', scale: 1.0, padding: [10, 10, 10, 10] },
      notation: { rhythmMode: 'ShowWithBars' },
      player: {
        enablePlayer: true,
        enableCursor: true,
        enableUserInteraction: true,
        soundFont: `${base}soundfont/sonivox.sf2`,
        scrollElement,
        scrollMode: 'Continuous',
      },
    } as never);
    this.api.renderFinished.on(() => cb.onRendered?.());
    this.api.postRenderFinished.on(() => cb.onLayout?.());
    this.api.error.on((e) => cb.onError?.(e instanceof Error ? e.message : String(e)));
    this.api.playerReady.on(() => {
      this.ready = true;
      cb.onReady?.();
    });
    this.api.playerStateChanged.on((e) => cb.onState?.(e.state === alphaTab.synth.PlayerState.Playing));
    this.api.playerPositionChanged.on((e) => cb.onPosition?.(e.currentTime, e.endTime, e.currentTick));
    this.api.playbackRangeChanged.on((e) => cb.onRange?.(e.playbackRange ? { startTick: e.playbackRange.startTick, endTick: e.playbackRange.endTick } : null));
  }

  get isReady(): boolean {
    return this.ready && this.api.isReadyForPlayback;
  }

  /** Loads alphaTex. `visible` are the track indices to draw; all tracks remain playable. */
  load(tex: string, visible: number[], trackCount: number) {
    this.visibleTracks = visible;
    this.trackCount = trackCount;
    this.api.tex(tex, visible);
  }

  playPause() {
    this.api.playPause();
  }
  stop() {
    this.api.stop();
  }
  set speed(v: number) {
    this.api.playbackSpeed = v;
  }
  set looping(v: boolean) {
    this.api.isLooping = v;
  }
  setRange(range: { startTick: number; endTick: number } | null) {
    this.api.playbackRange = range ? Object.assign(new alphaTab.synth.PlaybackRange(), range) : null;
  }

  /** Mutes all tracks except the given ones. */
  playOnly(trackIndices: number[]) {
    const score = this.api.score;
    if (!score) return;
    const keep = new Set(trackIndices);
    const on = score.tracks.filter((t) => keep.has(t.index));
    const off = score.tracks.filter((t) => !keep.has(t.index));
    if (off.length) this.api.changeTrackMute(off, true);
    if (on.length) this.api.changeTrackMute(on, false);
  }

  get trackTotal(): number {
    return this.trackCount;
  }
  get visible(): number[] {
    return this.visibleTracks;
  }

  print() {
    this.api.print(undefined, { display: { scale: 0.8 } } as never);
  }

  destroy() {
    this.api.destroy();
  }
}
