// A tiny WebAudio synth for short listening snippets (A/B compare, labelling mode). Browser-only.
// alphaTab plays whole scores; these snippets need ad-hoc note sets, so a plucked-string tone is synthesised directly.

export interface SnippetNote {
  pitch: number;
  start: number; // seconds from snippet start
  dur: number; // seconds
  gain: number; // 0..1
}

export class SnippetPlayer {
  private ctx: AudioContext | null = null;
  private nodes: AudioScheduledSourceNode[] = [];
  private timer: number | undefined;
  private onEnd: (() => void) | null = null;
  playing = false;

  play(notes: SnippetNote[], onEnd?: () => void) {
    this.stop();
    if (!notes.length) {
      onEnd?.();
      return;
    }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    this.ctx ??= new Ctx();
    const ctx = this.ctx;
    void ctx.resume();
    const t0 = ctx.currentTime + 0.05;
    const master = ctx.createGain();
    master.gain.value = 0.25;
    master.connect(ctx.destination);
    let end = 0;
    for (const n of notes) {
      const f = 440 * Math.pow(2, (n.pitch - 69) / 12);
      const start = t0 + n.start;
      const len = Math.min(Math.max(n.dur, 0.08), 2.5);
      const stopAt = start + len + 0.3;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.exponentialRampToValueAtTime(Math.max(0.001, n.gain), start + 0.005);
      env.gain.exponentialRampToValueAtTime(Math.max(0.0005, n.gain * 0.25), start + len);
      env.gain.exponentialRampToValueAtTime(0.0001, stopAt);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.min(12000, f * 8), start);
      lp.frequency.exponentialRampToValueAtTime(Math.max(200, f * 1.5), start + len);
      const a = ctx.createOscillator();
      a.type = 'sawtooth';
      a.frequency.value = f;
      const b = ctx.createOscillator();
      b.type = 'triangle';
      b.frequency.value = f * 1.003;
      a.connect(lp);
      b.connect(lp);
      lp.connect(env);
      env.connect(master);
      for (const o of [a, b]) {
        o.start(start);
        o.stop(stopAt);
        this.nodes.push(o);
      }
      end = Math.max(end, n.start + len + 0.3);
    }
    this.playing = true;
    this.onEnd = onEnd ?? null;
    this.timer = window.setTimeout(() => this.finish(), (end + 0.1) * 1000);
  }

  private finish() {
    this.playing = false;
    this.nodes = [];
    const cb = this.onEnd;
    this.onEnd = null;
    cb?.();
  }

  stop() {
    clearTimeout(this.timer);
    for (const n of this.nodes) {
      try {
        n.stop();
      } catch {
        /* already stopped */
      }
    }
    if (this.playing) this.finish();
  }
}
