// Tab Forge UI (roadmap 5.14). Browser-only; all analysis runs in the worker via AnalysisClient.
import { parseMidi, selectTracks, type ParseResult } from '../parser/parseMidi';
import { defaultSettings, type PipelineResult, type PipelineSettings } from '../analysis/pipeline';
import { buildAlphaTex, type BeatRef, type RenderTrack } from '../render/alphatex';
import { TabPlayer, AT_PPQ } from '../playback/player';
import { AnalysisClient } from '../workers/client';
import { chordName, keyName, parseTuning, pitchName, PITCH_NAMES, tuningText } from '../analysis/chords/names';
import { defaults } from '../config';
import type { Note, NoteModel } from '../types';
import { $, esc, fmtTime, toast } from './dom';

interface Sample {
  file: string;
  title: string;
}

export class App {
  private root: HTMLElement;
  private player!: TabPlayer;
  private client = new AnalysisClient();
  private parsed: ParseResult | null = null;
  private fileName = '';
  private model: NoteModel | null = null;
  private settings: PipelineSettings = defaultSettings();
  private result: PipelineResult | null = null;
  private beats: BeatRef[][][] = [];
  private notesById = new Map<string, Note>();
  private samples: Sample[] = [];
  private playing = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.innerHTML = this.shell();
    this.player = new TabPlayer($('#score', root), $('#score-scroll', root), {
      onRendered: () => this.afterRender(),
      onReady: () => this.updatePlayerBar(),
      onState: (p) => {
        this.playing = p;
        this.updatePlayerBar();
      },
      onPosition: (cur, end) => {
        $('#time', this.root).textContent = `${fmtTime(cur)} / ${fmtTime(end)}`;
      },
    });
    (window as unknown as { tabForge: App }).tabForge = this;
    this.bind();
    this.loadSamples();
  }

  // ---------------------------------------------------------------- layout

  private shell(): string {
    return `
<div class="app">
  <header class="topbar">
    <div class="brand"><span class="brand-mark" aria-hidden="true">♪</span>Tab Forge</div>
    <div class="file-name" id="file-name">No file loaded</div>
    <div class="topbar-actions">
      <label class="btn primary" for="file-input">Open MIDI</label>
      <input id="file-input" type="file" accept=".mid,.midi,audio/midi,audio/x-midi" hidden />
      <select id="sample-select" aria-label="Load a sample song"><option value="">Samples…</option></select>
    </div>
  </header>
  <div class="layout">
    <aside class="sidebar" id="sidebar" aria-label="Settings"></aside>
    <main class="main">
      <div class="strip" id="strip" hidden></div>
      <div class="score-scroll" id="score-scroll">
        <div class="empty" id="empty">
          <h1>Turn MIDI guitar into tab</h1>
          <p>Open a MIDI file (for example, a Suno stem converted to MIDI) or drop it anywhere on this page. Tab Forge cleans it up, places it on the fretboard and plays it back.</p>
          <div class="row"><label class="btn primary" for="file-input">Open MIDI file</label><button class="btn" id="try-sample">Try a sample</button></div>
        </div>
        <div class="paper" id="paper" hidden>
          <div class="busy" id="busy" hidden>Analysing…</div>
          <div id="score"></div>
          <div class="overlay" id="overlay"></div>
        </div>
      </div>
    </main>
  </div>
  <footer class="playerbar" id="playerbar">
    <button class="btn" id="play" aria-label="Play" disabled>▶ Play</button>
    <button class="btn" id="stop" aria-label="Back to start" disabled>⏮</button>
    <button class="btn" id="loop" aria-pressed="false" disabled title="Loop the selected bars (drag across bars to select)">⟲ Loop</button>
    <label class="row">Tempo <select id="speed" aria-label="Tempo scale"></select></label>
    <span class="time" id="time">0:00 / 0:00</span>
    <span id="playback-modes"></span>
  </footer>
</div>
<div class="drop-overlay" id="drop">Drop a MIDI file to open it</div>
<div class="tooltip" id="tooltip" role="tooltip"></div>
<div class="toast" role="status" aria-live="polite"></div>
<dialog id="track-dialog">
  <form method="dialog">
    <h2>Choose tracks</h2>
    <p class="hint">This file has several tracks with notes. The ones you pick are merged into one guitar part before analysis.</p>
    <div id="track-list" class="panel-body" style="padding:0"></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn primary" value="ok">Import</button></div>
  </form>
</dialog>`;
  }

  private bind() {
    const input = $('#file-input', this.root) as HTMLInputElement;
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (f) await this.openFile(f.name, new Uint8Array(await f.arrayBuffer()));
      input.value = '';
    });
    const sel = $('#sample-select', this.root) as HTMLSelectElement;
    sel.addEventListener('change', () => {
      if (sel.value) this.openSample(sel.value);
      sel.value = '';
    });
    $('#try-sample', this.root).addEventListener('click', () => this.samples[0] && this.openSample(this.samples[0].file));

    // drag and drop anywhere
    const drop = $('#drop', this.root.ownerDocument.body);
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      depth++;
      drop.classList.add('show');
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) drop.classList.remove('show');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      drop.classList.remove('show');
      const f = e.dataTransfer?.files?.[0];
      if (f) await this.openFile(f.name, new Uint8Array(await f.arrayBuffer()));
    });

    const speed = $('#speed', this.root) as HTMLSelectElement;
    for (let p = 100; p >= 50; p -= 5) speed.add(new Option(`${p}%`, String(p / 100)));
    speed.addEventListener('change', () => (this.player.speed = Number(speed.value)));
    $('#play', this.root).addEventListener('click', () => this.player.playPause());
    $('#stop', this.root).addEventListener('click', () => this.player.stop());
    const loop = $('#loop', this.root);
    loop.addEventListener('click', () => {
      const on = loop.getAttribute('aria-pressed') !== 'true';
      loop.setAttribute('aria-pressed', String(on));
      this.player.looping = on;
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLButtonElement) && this.player.isReady) {
        e.preventDefault();
        this.player.playPause();
      }
    });
    const score = $('#score', this.root);
    score.addEventListener('mousemove', (e) => this.hover(e));
    score.addEventListener('mouseleave', () => ($('#tooltip', document.body).style.display = 'none'));
  }

  private async loadSamples() {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}samples/index.json`);
      this.samples = (await res.json()) as Sample[];
      const sel = $('#sample-select', this.root) as HTMLSelectElement;
      for (const s of this.samples) sel.add(new Option(s.title, s.file));
    } catch {
      /* samples are optional */
    }
  }

  async openSample(file: string) {
    const res = await fetch(`${import.meta.env.BASE_URL}samples/${file}`);
    await this.openFile(file, new Uint8Array(await res.arrayBuffer()));
  }

  // ---------------------------------------------------------------- import

  async openFile(name: string, bytes: Uint8Array) {
    let parsed: ParseResult;
    try {
      parsed = parseMidi(bytes);
    } catch (e) {
      toast(`Could not read ${name}: ${e instanceof Error ? e.message : e}`);
      return;
    }
    if (parsed.noteTracks.length === 0) {
      toast(`${name} has no notes.`);
      return;
    }
    let tracks = parsed.noteTracks;
    if (tracks.length > 1) tracks = await this.askTracks(parsed);
    if (!tracks.length) return;
    this.parsed = parsed;
    this.fileName = name;
    this.model = selectTracks(parsed, tracks);
    this.settings.restored = [];
    $('#file-name', this.root).textContent = name;
    $('#empty', this.root).hidden = true;
    $('#paper', this.root).hidden = false;
    this.onModelLoaded();
    await this.analyse();
  }

  /** Hook for later milestones (song hash, feedback). */
  protected onModelLoaded() {}

  private askTracks(parsed: ParseResult): Promise<number[]> {
    const dlg = $('#track-dialog', document.body) as HTMLDialogElement;
    const list = $('#track-list', dlg);
    list.innerHTML = parsed.noteTracks
      .map(
        (i) =>
          `<label class="check"><input type="checkbox" value="${i}" checked /> ${esc(parsed.trackNames[i])} <span class="hint">(${parsed.noteCounts[i]} notes)</span></label>`,
      )
      .join('');
    return new Promise((resolve) => {
      dlg.addEventListener(
        'close',
        () => {
          const picked = [...list.querySelectorAll('input:checked')].map((x) => Number((x as HTMLInputElement).value));
          resolve(picked);
        },
        { once: true },
      );
      dlg.showModal();
    });
  }

  // ---------------------------------------------------------------- analysis + render

  async analyse() {
    if (!this.model) return;
    $('#busy', this.root).hidden = false;
    try {
      const result = await this.client.run(this.model, this.settings);
      if (!result) return;
      this.result = result;
      this.notesById = new Map(result.notes.map((n) => [n.id, n]));
      this.renderSidebar();
      this.renderStrip();
      this.renderScore();
    } catch (e) {
      toast(`Analysis failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      $('#busy', this.root).hidden = true;
    }
  }

  private renderScore() {
    const r = this.result!;
    const active = r.notes.filter((n) => !n.removedBy);
    const tracks: RenderTrack[] = [{ name: 'Guitar', kind: 'tab', notes: active, positions: r.positions, chords: r.chords, program: 25 }];
    const out = buildAlphaTex({ ppq: r.ppq, bars: r.bars, tempoMap: r.tempoMap, instrument: this.settings.instrument, tracks });
    this.beats = out.beats;
    this.player.load(out.tex, [0], tracks.length);
  }

  private afterRender() {
    this.updatePlayerBar();
  }

  private updatePlayerBar() {
    const ready = !!this.player?.isReady && !!this.result;
    for (const id of ['#play', '#stop', '#loop']) ($(id, this.root) as HTMLButtonElement).disabled = !ready;
    const play = $('#play', this.root);
    play.textContent = this.playing ? '❚❚ Pause' : '▶ Play';
    play.setAttribute('aria-label', this.playing ? 'Pause' : 'Play');
  }

  private renderStrip() {
    const r = this.result!;
    const strip = $('#strip', this.root);
    strip.hidden = false;
    const active = r.notes.filter((n) => !n.removedBy).length;
    const removed = r.notes.length - active;
    const bpm = Math.round(r.tempoMap[0]?.bpm ?? 120);
    strip.innerHTML = `
      <span class="stat"><b>${r.bars.length}</b> bars</span>
      <span class="stat"><b>${bpm}</b> bpm</span>
      <span class="stat">Key <b>${keyName(r.key)}</b>${this.settings.keyOverride ? ' (manual)' : ''}</span>
      <span class="stat"><b>${active}</b> notes</span>
      <span class="stat" title="Removed by cleanup filters"><b>${removed}</b> removed</span>`;
  }

  protected renderSidebar() {
    const s = this.settings;
    const d = s.denoise.stage1;
    const side = $('#sidebar', this.root);
    const openState = new Map<string, boolean>();
    side.querySelectorAll('details.panel').forEach((d) => openState.set(d.querySelector('summary')!.textContent!, (d as HTMLDetailsElement).open));
    const scrollTop = side.scrollTop;
    side.innerHTML = `${this.instrumentPanel()}${this.keyPanel()}
      <details class="panel">
        <summary>Cleanup</summary>
        <div class="panel-body">
          <label class="check"><input type="checkbox" data-filter="minDuration" ${d.minDuration.enabled ? 'checked' : ''}/> Remove very short notes (&lt; 1/${d.minDuration.noteValue})</label>
          <label class="check"><input type="checkbox" data-filter="velocityFloor" ${d.velocityFloor.enabled ? 'checked' : ''}/> Remove quiet notes (velocity &lt; ${d.velocityFloor.value})</label>
          <label class="check"><input type="checkbox" data-filter="outOfRange" ${d.outOfRange.enabled ? 'checked' : ''}/> Fix out-of-range notes (octave fold)</label>
          <label class="check"><input type="checkbox" data-filter="mergeDuplicates" ${d.mergeDuplicates.enabled ? 'checked' : ''}/> Merge re-attacks within ${d.mergeDuplicates.windowMs} ms</label>
          <div class="field"><label for="grid">Rhythm grid</label>
            <select id="grid">
              ${[
                ['1/16,1/8T', '1/16 or 1/8 triplet (auto per bar)'],
                ['1/16', '1/16'],
                ['1/8', '1/8'],
                ['1/32', '1/32'],
                ['1/8T', '1/8 triplet'],
                ['1/16,1/16T', '1/16 or 1/16 triplet'],
              ]
                .map(([v, l]) => `<option value="${v}" ${s.quantize.grids.join(',') === v ? 'selected' : ''}>${l}</option>`)
                .join('')}
            </select>
          </div>
        </div>
      </details>`;
    side.querySelectorAll<HTMLInputElement>('input[data-filter]').forEach((cb) =>
      cb.addEventListener('change', () => {
        (s.denoise.stage1 as Record<string, { enabled: boolean }>)[cb.dataset.filter!].enabled = cb.checked;
        this.analyse();
      }),
    );
    ($('#grid', side) as HTMLSelectElement).addEventListener('change', (e) => {
      s.quantize.grids = (e.target as HTMLSelectElement).value.split(',');
      this.analyse();
    });
    this.bindInstrumentPanel(side);
    this.bindKeyPanel(side);
    this.bindExtraPanels(side);
    side.querySelectorAll('details.panel').forEach((d) => {
      const v = openState.get(d.querySelector('summary')!.textContent!);
      if (v !== undefined) (d as HTMLDetailsElement).open = v;
    });
    side.scrollTop = scrollTop;
  }

  /** Hook for later milestones' panels. */
  protected bindExtraPanels(_side: HTMLElement) {}

  private instrumentPanel(): string {
    const inst = this.settings.instrument;
    const presets = defaults.tunings.presets.filter((p) => p.tuning.length === inst.strings);
    const current = presets.find((p) => p.tuning.join() === inst.tuning.join());
    return `
      <details class="panel" open>
        <summary>Instrument</summary>
        <div class="panel-body">
          <div class="row">
            <div class="field" style="flex:1"><label for="strings">Strings</label>
              <select id="strings">${[4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `<option ${n === inst.strings ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
            <div class="field" style="flex:1"><label for="capo">Capo</label>
              <select id="capo">${Array.from({ length: 13 }, (_, i) => `<option value="${i}" ${i === inst.capo ? 'selected' : ''}>${i === 0 ? 'None' : `Fret ${i}`}</option>`).join('')}</select></div>
            <div class="field" style="flex:1"><label for="max-fret">Frets</label>
              <select id="max-fret">${[12, 15, 17, 19, 20, 21, 22, 24].map((n) => `<option ${n === inst.maxFret ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label for="tuning-preset">Tuning</label>
            <select id="tuning-preset">
              ${presets.map((p) => `<option value="${p.id}" ${current?.id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
              <option value="custom" ${current ? '' : 'selected'}>Custom…</option>
            </select>
          </div>
          <div class="field"><label for="tuning-text">Strings, lowest first</label>
            <div class="row"><input id="tuning-text" type="text" value="${tuningText(inst.tuning)}" spellcheck="false" style="flex:1;min-width:0" aria-describedby="tuning-hint" />
            <button class="btn small" id="tuning-apply">Apply</button></div>
            <span class="hint" id="tuning-hint">Note names such as E2 A2 D3 G3 B3 E4.</span>
          </div>
        </div>
      </details>`;
  }

  private bindInstrumentPanel(side: HTMLElement) {
    const inst = this.settings.instrument;
    const apply = (tuning: number[]) => {
      inst.tuning = tuning;
      inst.strings = tuning.length;
      this.analyse();
    };
    ($('#strings', side) as HTMLSelectElement).addEventListener('change', (e) => {
      const n = Number((e.target as HTMLSelectElement).value);
      const preset = defaults.tunings.presets.find((p) => p.tuning.length === n);
      if (preset) apply([...preset.tuning]);
      else {
        // Extend or trim the current tuning in fourths from the top/bottom.
        const t = [...inst.tuning];
        while (t.length < n) t.unshift(t[0] - 5);
        while (t.length > n) t.shift();
        apply(t);
      }
    });
    ($('#capo', side) as HTMLSelectElement).addEventListener('change', (e) => {
      inst.capo = Number((e.target as HTMLSelectElement).value);
      this.analyse();
    });
    ($('#max-fret', side) as HTMLSelectElement).addEventListener('change', (e) => {
      inst.maxFret = Number((e.target as HTMLSelectElement).value);
      this.analyse();
    });
    ($('#tuning-preset', side) as HTMLSelectElement).addEventListener('change', (e) => {
      const p = defaults.tunings.presets.find((x) => x.id === (e.target as HTMLSelectElement).value);
      if (p) apply([...p.tuning]);
      else ($('#tuning-text', side) as HTMLInputElement).focus();
    });
    const applyText = () => {
      const t = parseTuning(($('#tuning-text', side) as HTMLInputElement).value);
      if (!t) {
        toast('Could not read that tuning. Use note names like E2 A2 D3 G3 B3 E4 (4 to 12 strings).');
        return;
      }
      apply(t);
    };
    $('#tuning-apply', side).addEventListener('click', applyText);
    $('#tuning-text', side).addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') applyText();
    });
  }

  private keyPanel(): string {
    const r = this.result;
    if (!r) return '';
    const ov = this.settings.keyOverride;
    const chips = r.keyCandidates
      .map((k) => {
        const pressed = k.tonic === r.key.tonic && k.mode === r.key.mode;
        return `<button class="chip" data-tonic="${k.tonic}" data-mode="${k.mode}" aria-pressed="${pressed}">${keyName(k)}<span class="score">${k.score.toFixed(2)}</span></button>`;
      })
      .join('');
    const opts = PITCH_NAMES.flatMap((n, i) =>
      (['major', 'minor'] as const).map((m) => `<option value="${i}:${m}" ${ov && ov.tonic === i && ov.mode === m ? 'selected' : ''}>${n} ${m}</option>`),
    ).join('');
    const changes = r.chords.length;
    return `
      <details class="panel" open>
        <summary>Key &amp; chords</summary>
        <div class="panel-body">
          <div class="field"><span class="field-label">Detected key (best 3)</span><div class="chips" id="key-chips">${chips}</div></div>
          <div class="field"><label for="key-manual">Set key manually</label>
            <select id="key-manual"><option value="">Use detected key</option>${opts}</select></div>
          <div class="hint">${changes} chord ${changes === 1 ? 'change' : 'changes'}: ${esc(
            r.chords.slice(0, 8).map((c) => chordName(c)).join(' · '),
          )}${changes > 8 ? ' …' : ''}</div>
        </div>
      </details>`;
  }

  private bindKeyPanel(side: HTMLElement) {
    side.querySelectorAll<HTMLButtonElement>('#key-chips .chip').forEach((b) =>
      b.addEventListener('click', () => {
        const r = this.result!;
        const k = { tonic: Number(b.dataset.tonic), mode: b.dataset.mode as 'major' | 'minor' };
        const top = r.keyCandidates[0];
        this.settings.keyOverride = top && top.tonic === k.tonic && top.mode === k.mode ? null : k;
        this.analyse();
      }),
    );
    const manual = side.querySelector('#key-manual') as HTMLSelectElement | null;
    manual?.addEventListener('change', () => {
      if (!manual.value) this.settings.keyOverride = null;
      else {
        const [t, m] = manual.value.split(':');
        this.settings.keyOverride = { tonic: Number(t), mode: m as 'major' | 'minor' };
      }
      this.analyse();
    });
  }

  // ---------------------------------------------------------------- hover explanations

  protected noteAt(e: MouseEvent): { note: Note; track: number } | null {
    const lookup = this.player.api.renderer.boundsLookup;
    if (!lookup) return null;
    const rect = $('#score', this.root).getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const beat = lookup.getBeatAtPos(x, y);
    if (!beat) return null;
    const atNote = lookup.getNoteAtPos(beat, x, y);
    const track = beat.voice.bar.staff.track.index;
    const ref = this.beats[track]?.[beat.voice.bar.index]?.[beat.index];
    if (!ref || !atNote) return null;
    const candidates = ref.noteIds.map((id) => this.notesById.get(id)!).filter(Boolean);
    const note = candidates.find((n) => n.pitch === atNote.realValue) ?? candidates[0];
    return note ? { note, track } : null;
  }

  protected describe(note: Note): string {
    const pos = this.result?.positions[note.id];
    const parts = [`<div class="t-title">${pitchName(note.pitch)}${pos ? ` · string ${this.settings.instrument.strings - pos.string}, fret ${pos.fret - this.settings.instrument.capo}` : ''}</div>`];
    parts.push(`<div>velocity ${note.velocity}</div>`);
    const tags = [...(note.flags ?? [])];
    if (note.originalPitch !== undefined) parts.push(`<div>was ${pitchName(note.originalPitch)}</div>`);
    if (tags.length) parts.push(`<div>${tags.map((t) => `<span class="tag">${t}</span>`).join('')}</div>`);
    return parts.join('');
  }

  private hover(e: MouseEvent) {
    const tip = $('#tooltip', document.body);
    const hit = this.noteAt(e);
    if (!hit) {
      tip.style.display = 'none';
      return;
    }
    tip.innerHTML = this.describe(hit.note);
    tip.style.display = 'block';
    const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
    const y = Math.min(e.clientY + 14, window.innerHeight - tip.offsetHeight - 8);
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }

  /** Converts an alphaTab tick (960 ppq) to our ticks. */
  protected fromAtTick(t: number): number {
    return (t * (this.result?.ppq ?? 480)) / AT_PPQ;
  }
  protected toAtTick(t: number): number {
    return (t * AT_PPQ) / (this.result?.ppq ?? 480);
  }

  // test hooks
  get state() {
    return { result: this.result, settings: this.settings, fileName: this.fileName, parsed: this.parsed };
  }
}
