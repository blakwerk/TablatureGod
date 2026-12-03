// Tab Forge UI (roadmap 5.14). Browser-only; all analysis runs in the worker via AnalysisClient.
import { parseMidi, selectTracks, type ParseResult } from '../parser/parseMidi';
import { defaultSettings, type PipelineResult, type PipelineSettings } from '../analysis/pipeline';
import { buildAlphaTex, type BeatRef, type RenderTrack } from '../render/alphatex';
import { TabPlayer, AT_PPQ } from '../playback/player';
import { AnalysisClient } from '../workers/client';
import { chordName, keyName, parsePitchName, parseTuning, pitchName, PITCH_NAMES, tuningText } from '../analysis/chords/names';
import { defaults, type PresetName, type SkillProfileName } from '../config';
import type { Note, NoteModel, PartLabel, FretPosition } from '../types';
import { fretOptions } from '../fingering/fingering';
import type { PlaybackMode } from '../playback/player';
import { FEATURE_KEYS } from '../types';
import { $, downloadBlob, esc, fmtTime, toast } from './dom';
import { asciiExport, baseName, gpExport, musicXmlExport, type ExportKind } from './exports';
import { FeedbackController } from './feedback';
import { songHash } from '../feedback/records';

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
  private mode: PlaybackMode = 'both';
  private showRemoved = false;
  private selection: { startBar: number; endBar: number } | null = null;
  readonly feedback = new FeedbackController({ result: () => this.result, settings: () => this.settings, analyse: () => this.analyse() });

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.innerHTML = this.shell();
    this.player = new TabPlayer($('#score', root), $('#score-scroll', root), {
      onRendered: () => this.afterRender(),
      onError: (msg) => toast(`Could not draw the tab: ${msg}`),
      onReady: () => this.updatePlayerBar(),
      onState: (p) => {
        this.playing = p;
        this.updatePlayerBar();
      },
      onPosition: (cur, end) => {
        $('#time', this.root).textContent = `${fmtTime(cur)} / ${fmtTime(end)}`;
      },
      onRange: (range) => this.onRange(range),
    });
    (window as unknown as { tabForge: App }).tabForge = this;
    this.bind();
    this.loadSamples();
  }

  // ---------------------------------------------------------------- layout

  private shell(): string {
    return `
<div class="app">
  <a class="skip-link" href="#score-scroll">Skip to the tab</a>
  <header class="topbar">
    <div class="brand"><span class="brand-mark" aria-hidden="true">♪</span>Tab Forge</div>
    <div class="file-name" id="file-name">No file loaded</div>
    <div class="topbar-actions">
      <label class="btn primary" for="file-input">Open MIDI</label>
      <input id="file-input" type="file" accept=".mid,.midi,audio/midi,audio/x-midi" hidden />
      <select id="sample-select" aria-label="Load a sample song"><option value="">Samples…</option></select>
      <details class="menu" id="export-menu" hidden>
        <summary class="btn" aria-haspopup="menu">Export</summary>
        <div class="menu-list" role="menu">
          <button class="btn small" role="menuitem" data-export="ascii">Text tab (.txt)</button>
          <button class="btn small" role="menuitem" data-export="musicxml">MusicXML for MuseScore (.musicxml)</button>
          <button class="btn small" role="menuitem" data-export="gp">Guitar Pro 7 (.gp)</button>
          <button class="btn small" role="menuitem" data-export="print">Print or save as PDF</button>
        </div>
      </details>
    </div>
  </header>
  <div class="layout">
    <aside class="sidebar" id="sidebar" aria-label="Settings"></aside>
    <main class="main">
      <div class="strip" id="strip" hidden></div>
      <div class="score-scroll" id="score-scroll" role="region" aria-label="Tab and playback" tabindex="0">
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
    <div class="seg" id="modes" role="group" aria-label="What to play">
      <button data-mode="both" aria-pressed="true">Both</button>
      <button data-mode="rhythm" aria-pressed="false">Rhythm</button>
      <button data-mode="lead" aria-pressed="false">Lead</button>
      <button data-mode="original" aria-pressed="false" title="The unseparated MIDI, for comparison">Original</button>
    </div>
  </footer>
</div>
<div class="drop-overlay" id="drop">Drop a MIDI file to open it</div>
<div class="tooltip" id="tooltip" role="tooltip"></div>
<div class="note-menu" id="note-menu" hidden></div>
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
    this.root.querySelectorAll<HTMLButtonElement>('#modes button').forEach((b) =>
      b.addEventListener('click', () => {
        this.mode = b.dataset.mode as PlaybackMode;
        this.root.querySelectorAll('#modes button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        this.applyMode();
      }),
    );
    const menu = $('#export-menu', this.root) as HTMLDetailsElement;
    menu.querySelectorAll<HTMLButtonElement>('[data-export]').forEach((b) =>
      b.addEventListener('click', () => {
        menu.open = false;
        this.exportAs(b.dataset.export as ExportKind);
      }),
    );
    document.addEventListener('click', (e) => {
      if (menu.open && !menu.contains(e.target as Node)) menu.open = false;
    });
    const score = $('#score', this.root);
    score.addEventListener('click', (e) => this.noteClick(e));
    document.addEventListener('click', (e) => {
      const menu = $('#note-menu', document.body);
      if (!menu.hidden && !menu.contains(e.target as Node) && !score.contains(e.target as Node)) menu.hidden = true;
    });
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
    this.settings.corrections = {};
    $('#file-name', this.root).textContent = name;
    $('#empty', this.root).hidden = true;
    $('#paper', this.root).hidden = false;
    const restored = await this.feedback.songLoaded(songHash(bytes), name);
    if (restored) toast(`Restored ${restored} of your note moves for this song.`);
    await this.analyse();
  }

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
      $('#export-menu', this.root).hidden = false;
      void this.feedback.saveSession();
    } catch (e) {
      toast(`Analysis failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      $('#busy', this.root).hidden = true;
    }
  }

  private renderScore() {
    const r = this.result!;
    const byPart = (ids: string[]) => ids.map((id) => this.notesById.get(id)!);
    const rhythm = byPart(r.parts.rhythm);
    const lead = byPart(r.parts.lead);
    const positions: Record<string, FretPosition> = { ...r.positions };
    const ghostIds = new Set<string>();
    if (this.showRemoved) {
      const ghosts = this.ghostNotes(positions);
      for (const g of ghosts.rhythm) (rhythm.push(g), ghostIds.add(g.id));
      for (const g of ghosts.lead) (lead.push(g), ghostIds.add(g.id));
    }
    const original = r.notes.filter((n) => !n.removedBy);
    const tracks: RenderTrack[] = [
      { name: 'Rhythm', kind: 'tab', notes: rhythm, positions, chords: r.rhythmChords, program: 25, ghostIds },
      { name: 'Lead', kind: 'tab', notes: lead, positions, program: 29, ghostIds },
      { name: 'Original', kind: 'score', notes: original, program: 26 },
    ];
    const out = buildAlphaTex({ ppq: r.ppq, bars: r.bars, tempoMap: r.tempoMap, instrument: this.settings.instrument, tracks });
    this.beats = out.beats;
    this.player.load(out.tex, this.mode === 'original' ? [2] : [0, 1], tracks.length);
  }

  /** Removed notes drawn ghosted in the part of their nearest kept neighbour, on a free string. */
  private ghostNotes(positions: Record<string, FretPosition>): { rhythm: Note[]; lead: Note[] } {
    const r = this.result!;
    const out = { rhythm: [] as Note[], lead: [] as Note[] };
    const active = r.notes.filter((n) => !n.removedBy);
    const usedStrings = new Map<number, Set<number>>();
    for (const n of active) {
      const p = r.positions[n.id];
      if (!p) continue;
      if (!usedStrings.has(n.onsetTicks)) usedStrings.set(n.onsetTicks, new Set());
      usedStrings.get(n.onsetTicks)!.add(p.string);
    }
    for (const n of r.notes) {
      if (!n.removedBy || n.removedBy === 'zero_length') continue;
      let best: Note | null = null;
      let bestD = Infinity;
      for (const a of active) {
        const d = Math.abs(a.onsetTicks - n.onsetTicks) / r.ppq + Math.abs(a.pitch - n.pitch) / 12;
        if (d < bestD) [best, bestD] = [a, d];
      }
      const label: PartLabel = best ? r.separation.assignments[best.id]?.label ?? 'rhythm' : 'rhythm';
      const used = usedStrings.get(n.onsetTicks) ?? new Set<number>();
      const opts = fretOptions(n.pitch, this.settings.instrument).filter((o) => !used.has(o.string));
      if (!opts.length) continue;
      opts.sort((a, b) => Math.abs(a.fret - 5) - Math.abs(b.fret - 5));
      positions[n.id] = opts[0];
      used.add(opts[0].string);
      usedStrings.set(n.onsetTicks, used);
      out[label].push(n);
    }
    return out;
  }

  private applyMode() {
    if (!this.result) return;
    const wantVisible = this.mode === 'original' ? [2] : [0, 1];
    if (wantVisible.join() !== this.player.visible.join()) {
      this.renderScore();
      return;
    }
    this.player.playOnly(this.mode === 'both' ? [0, 1] : this.mode === 'rhythm' ? [0] : this.mode === 'lead' ? [1] : [2]);
  }

  private afterRender() {
    this.updatePlayerBar();
    this.player.playOnly(this.mode === 'both' ? [0, 1] : this.mode === 'rhythm' ? [0] : this.mode === 'lead' ? [1] : [2]);
    this.drawOverlay();
  }

  /** Shades low-confidence bars and marks the current selection. */
  protected drawOverlay() {
    const overlay = $('#overlay', this.root);
    overlay.innerHTML = '';
    const r = this.result;
    const lookup = this.player.api.renderer.boundsLookup;
    if (!r || !lookup) return;
    const threshold = this.settings.separation.lowConfidenceThreshold;
    const low = new Set(r.separation.barConfidence.filter((b) => b.notes > 0 && b.confidence < threshold).map((b) => b.bar));
    const flagged = this.flaggedBars();
    const frag = document.createDocumentFragment();
    for (const sys of lookup.staffSystems) {
      for (const mb of sys.bars) {
        for (const bb of mb.bars) {
          const idx = bb.bar.index;
          const track = bb.bar.staff.track.index;
          if (track > 1) continue;
          const v = bb.visualBounds;
          const add = (cls: string, title: string) => {
            const d = document.createElement('div');
            d.className = cls;
            d.title = title;
            Object.assign(d.style, { left: `${v.x}px`, top: `${v.y}px`, width: `${v.w}px`, height: `${v.h}px` });
            frag.appendChild(d);
          };
          if (flagged.get(track)?.has(idx)) add('shade flag', 'Hard to play');
          else if (low.has(idx)) add('shade', 'Low confidence: listen closely');
          if (this.selection && idx >= this.selection.startBar && idx <= this.selection.endBar) add('sel', '');
        }
      }
    }
    overlay.appendChild(frag);
  }

  /** Bars flagged by feasibility checks, per track (filled in M4). */
  protected flaggedBars(): Map<number, Set<number>> {
    const r = this.result;
    const out = new Map<number, Set<number>>([
      [0, new Set()],
      [1, new Set()],
    ]);
    if (!r) return out;
    const barOf = (t: number) => r.bars.findIndex((b) => b.startTick <= t && b.endTick > t);
    for (const v of r.unresolved.rhythm) out.get(0)!.add(barOf(v.tick));
    for (const v of r.unresolved.lead) out.get(1)!.add(barOf(v.tick));
    return out;
  }

  private onRange(range: { startTick: number; endTick: number } | null) {
    const r = this.result;
    if (!r || !range) {
      this.selection = null;
    } else {
      const s = this.fromAtTick(range.startTick);
      const e = this.fromAtTick(range.endTick) - 1;
      const bar = (t: number) => Math.max(0, r.bars.findIndex((b) => b.startTick <= t && b.endTick > t));
      this.selection = { startBar: bar(s), endBar: bar(Math.max(s, e)) };
      const from = this.root.querySelector('#re-from') as HTMLInputElement | null;
      const to = this.root.querySelector('#re-to') as HTMLInputElement | null;
      if (from && to) {
        from.value = String(this.selection.startBar + 1);
        to.value = String(this.selection.endBar + 1);
      }
    }
    this.drawOverlay();
  }

  /** Reassigns notes in a bar range (optionally within a pitch range) to a part. */
  reassignRange(startBar: number, endBar: number, label: PartLabel, minPitch = 0, maxPitch = 127, from?: PartLabel) {
    const r = this.result;
    if (!r) return 0;
    const start = r.bars[Math.max(0, startBar)]?.startTick ?? 0;
    const end = r.bars[Math.min(r.bars.length - 1, endBar)]?.endTick ?? Infinity;
    let count = 0;
    const changed: { noteId: string; label: PartLabel }[] = [];
    for (const n of r.notes) {
      if (n.removedBy || n.onsetTicks < start || n.onsetTicks >= end || n.pitch < minPitch || n.pitch > maxPitch) continue;
      const a = r.separation.assignments[n.id];
      if (from && a?.label !== from) continue;
      if (a?.label !== label || a.source !== 'user') {
        this.settings.corrections[n.id] = label;
        changed.push({ noteId: n.id, label });
        count++;
      }
    }
    if (count) {
      this.feedback.recordCorrections(changed, [startBar, endBar]);
      this.analyse();
    }
    return count;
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
      <span class="stat" title="Removed by cleanup filters"><b>${removed}</b> removed</span>
      <span class="legend"><span><span class="swatch" style="background:var(--low-conf)"></span>low confidence</span><span><span class="swatch" style="background:var(--flag)"></span>hard to play</span></span>`;
  }

  protected renderSidebar() {
    const s = this.settings;
    const d = s.denoise.stage1;
    const side = $('#sidebar', this.root);
    const openState = new Map<string, boolean>();
    side.querySelectorAll('details.panel').forEach((d) => openState.set(d.querySelector('summary')!.textContent!, (d as HTMLDetailsElement).open));
    const scrollTop = side.scrollTop;
    side.innerHTML = `${this.separationPanel()}${this.feedback.panelHtml()}${this.playabilityPanel()}${this.instrumentPanel()}${this.keyPanel()}
      <details class="panel">
        <summary>Cleanup</summary>
        <div class="panel-body">
          <label class="check"><input type="checkbox" data-filter="minDuration" ${d.minDuration.enabled ? 'checked' : ''}/> Remove very short notes (&lt; 1/${d.minDuration.noteValue})</label>
          <label class="check"><input type="checkbox" data-filter="velocityFloor" ${d.velocityFloor.enabled ? 'checked' : ''}/> Remove quiet notes (velocity &lt; ${d.velocityFloor.value})</label>
          <label class="check"><input type="checkbox" data-filter="outOfRange" ${d.outOfRange.enabled ? 'checked' : ''}/> Fix out-of-range notes (octave fold)</label>
          <label class="check"><input type="checkbox" data-filter="mergeDuplicates" ${d.mergeDuplicates.enabled ? 'checked' : ''}/> Merge re-attacks within ${d.mergeDuplicates.windowMs} ms</label>
          <label class="check"><input type="checkbox" data-stage2="selfSimilarity" ${s.denoise.stage2.selfSimilarity.enabled ? 'checked' : ''}/> Repetition filter: drop odd notes in repeated bars</label>
          <label class="check"><input type="checkbox" data-stage2="svd" ${s.denoise.stage2.svd.enabled ? 'checked' : ''}/> SVD filter (experimental, rhythm part)</label>
          <label class="check"><input type="checkbox" data-stage2="svdLead" ${s.denoise.stage2.svd.applyToLead ? 'checked' : ''}/> Also apply SVD to lead (protects long lines)</label>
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
    side.querySelectorAll<HTMLInputElement>('input[data-stage2]').forEach((cb) =>
      cb.addEventListener('change', () => {
        const st2 = s.denoise.stage2;
        if (cb.dataset.stage2 === 'selfSimilarity') st2.selfSimilarity.enabled = cb.checked;
        if (cb.dataset.stage2 === 'svd') st2.svd.enabled = cb.checked;
        if (cb.dataset.stage2 === 'svdLead') st2.svd.applyToLead = cb.checked;
        this.analyse();
      }),
    );
    ($('#grid', side) as HTMLSelectElement).addEventListener('change', (e) => {
      s.quantize.grids = (e.target as HTMLSelectElement).value.split(',');
      this.analyse();
    });
    this.bindInstrumentPanel(side);
    this.bindKeyPanel(side);
    this.bindSeparationPanel(side);
    this.bindPlayabilityPanel(side);
    this.feedback.bindPanel(side);
    this.feedback.bindVotes(side);
    side.querySelectorAll('details.panel').forEach((d) => {
      const v = openState.get(d.querySelector('summary')!.textContent!);
      if (v !== undefined) (d as HTMLDetailsElement).open = v;
    });
    side.scrollTop = scrollTop;
  }


  private separationPanel(): string {
    const r = this.result;
    if (!r) return '';
    const th = this.settings.separation.lowConfidenceThreshold;
    const rows = r.separation.sections
      .map((sec) => {
        const low = sec.confidence < th;
        return `<div class="section-row" data-section="${sec.id}">
          <div><div>Bars ${sec.startBar + 1}–${sec.endBar + 1}</div>
            <div class="meta">confidence ${(sec.confidence * 100).toFixed(0)}% · lowest bar ${sec.lowestBar + 1} (${(sec.lowestConfidence * 100).toFixed(0)}%)</div>
            <div class="conf-bar ${low ? 'low' : ''}"><div style="width:${Math.round(sec.confidence * 100)}%"></div></div></div>
          <div class="row" data-votes="${sec.id}">${this.feedback.voteButtons(`section:${sec.id}`, `Bars ${sec.startBar + 1} to ${sec.endBar + 1}`)}${low ? this.feedback.abButton(sec) : ''}</div>
        </div>`;
      })
      .join('');
    const userCount = Object.keys(this.settings.corrections).length;
    const sel = this.selection;
    return `
      <details class="panel" open>
        <summary>Rhythm / lead split</summary>
        <div class="panel-body">
          <div class="hint">${r.parts.rhythm.length} rhythm notes · ${r.parts.lead.length} lead notes${userCount ? ` · ${userCount} set by you` : ''}. Shaded bars are low confidence: listen to them with the Rhythm and Lead buttons below.</div>
          <div class="row part-votes"><span>Whole rhythm part</span>${this.feedback.voteButtons('part:rhythm', 'Whole rhythm part')}<span>Whole lead part</span>${this.feedback.voteButtons('part:lead', 'Whole lead part')}</div>
          <div class="sections">${rows}</div>
          <div class="field"><span class="field-label">Reassign notes</span>
            <div class="row">Bars <input id="re-from" type="number" min="1" max="${r.bars.length}" value="${sel ? sel.startBar + 1 : 1}" style="width:64px" aria-label="From bar" />
            to <input id="re-to" type="number" min="1" max="${r.bars.length}" value="${sel ? sel.endBar + 1 : 1}" style="width:64px" aria-label="To bar" /></div>
            <div class="row">
              <select id="re-filter" aria-label="Which notes"><option value="all">All notes</option><option value="rhythm">Notes now in rhythm</option><option value="lead">Notes now in lead</option></select>
              <label class="row">at or above <input id="re-min" type="text" value="" placeholder="any" style="width:64px" aria-label="Lowest pitch" /></label>
            </div>
            <div class="row"><button class="btn small" id="re-rhythm">Move to rhythm</button><button class="btn small" id="re-lead">Move to lead</button>${userCount ? '<button class="btn small" id="re-clear">Clear my changes</button>' : ''}</div>
            <span class="hint">Tip: drag across bars in the tab to select them.</span>
          </div>
          <label class="check"><input type="checkbox" id="show-removed" ${this.showRemoved ? 'checked' : ''}/> Show removed notes (ghosted)</label>
        </div>
      </details>`;
  }

  private bindSeparationPanel(side: HTMLElement) {
    if (!this.result) return;
    const go = (label: PartLabel) => {
      const from = Number(($('#re-from', side) as HTMLInputElement).value) - 1;
      const to = Number(($('#re-to', side) as HTMLInputElement).value) - 1;
      const filter = ($('#re-filter', side) as HTMLSelectElement).value;
      const minText = ($('#re-min', side) as HTMLInputElement).value.trim();
      const min = minText ? parsePitchName(minText) ?? Number(minText) : 0;
      if (Number.isNaN(min)) return toast('Pitch must be a note name like E4 or a MIDI number.');
      const n = this.reassignRange(Math.min(from, to), Math.max(from, to), label, min, 127, filter === 'all' ? undefined : (filter as PartLabel));
      toast(n ? `Moved ${n} notes to ${label}.` : 'No notes to move in that range.');
    };
    side.querySelector('#re-rhythm')?.addEventListener('click', () => go('rhythm'));
    side.querySelector('#re-lead')?.addEventListener('click', () => go('lead'));
    side.querySelector('#re-clear')?.addEventListener('click', () => {
      this.feedback.recordRevert(Object.keys(this.settings.corrections));
      this.settings.corrections = {};
      this.analyse();
    });
    side.querySelector('#show-removed')?.addEventListener('change', (e) => {
      this.showRemoved = (e.target as HTMLInputElement).checked;
      this.renderScore();
    });
    side.querySelectorAll<HTMLElement>('.section-row').forEach((row) =>
      row.addEventListener('dblclick', () => {
        const sec = this.result!.separation.sections.find((x) => x.id === row.dataset.section)!;
        this.selection = { startBar: sec.startBar, endBar: sec.endBar };
        this.drawOverlay();
      }),
    );
  }

  private playabilityPanel(): string {
    const r = this.result;
    if (!r) return '';
    const s = this.settings;
    const presetNames: Record<PresetName, string> = { full: 'Full (everything, fixes only what is impossible)', playable: 'Playable (simplify until every check passes)', bareBones: 'Bare bones (beginner, chords and downbeats)' };
    const flagged = [...r.unresolved.rhythm.map((v) => ({ v, part: 'rhythm' })), ...r.unresolved.lead.map((v) => ({ v, part: 'lead' }))];
    const barOf = (t: number) => r.bars.findIndex((b) => b.startTick <= t && b.endTick > t);
    const budgets = r.separation.sections
      .map(
        (sec) => `<label class="row" style="justify-content:space-between"><span>Bars ${sec.startBar + 1}–${sec.endBar + 1}</span>
          <input type="range" min="0.2" max="1" step="0.05" value="${s.budgets[sec.id] ?? s.density}" data-budget="${sec.id}" aria-label="Note budget for bars ${sec.startBar + 1} to ${sec.endBar + 1}" /></label>`,
      )
      .join('');
    return `
      <details class="panel" open>
        <summary>Playability</summary>
        <div class="panel-body">
          <div class="field"><label for="preset">Simplification</label>
            <select id="preset">${(Object.keys(presetNames) as PresetName[]).map((p) => `<option value="${p}" ${s.preset === p ? 'selected' : ''}>${presetNames[p]}</option>`).join('')}</select></div>
          <div class="field"><label for="profile">Skill profile</label>
            <select id="profile">${(Object.keys(defaults.skillProfiles.profiles) as SkillProfileName[])
              .map((p) => {
                const pr = defaults.skillProfiles.profiles[p];
                return `<option value="${p}" ${s.profile === p ? 'selected' : ''}>${p[0].toUpperCase() + p.slice(1)} (stretch ${pr.maxFretSpan}, ${pr.maxAttacksPerSec} notes/s)</option>`;
              })
              .join('')}</select></div>
          <div class="field"><label for="density">Note density <span id="density-val">${Math.round(s.density * 100)}%</span></label>
            <input type="range" id="density" min="0.2" max="1" step="0.05" value="${s.density}" /></div>
          <details><summary class="hint" style="cursor:pointer">Per-section budget</summary><div class="sections" style="margin-top:6px">${budgets}</div></details>
          <div class="field"><span class="field-label">Hard passages ${flagged.length ? `(${flagged.length})` : ''}</span>
            ${
              flagged.length
                ? `<div class="flags-list">${flagged
                    .map(({ v, part }) => `<button class="btn small" data-flag-bar="${barOf(v.tick)}">Bar ${barOf(v.tick) + 1} · ${part}: ${esc(v.detail)}</button>`)
                    .join('')}</div>`
                : '<span class="hint">None: every passage passes the checks for this profile.</span>'
            }
          </div>
          <div class="hint">${Object.entries(r.removedBy)
            .map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`)
            .join(' · ')}</div>
        </div>
      </details>`;
  }

  private bindPlayabilityPanel(side: HTMLElement) {
    if (!this.result) return;
    const s = this.settings;
    side.querySelector('#preset')?.addEventListener('change', (e) => {
      s.preset = (e.target as HTMLSelectElement).value as PresetName;
      s.profile = defaults.skillProfiles.presets[s.preset].profile;
      this.analyse();
    });
    side.querySelector('#profile')?.addEventListener('change', (e) => {
      s.profile = (e.target as HTMLSelectElement).value as SkillProfileName;
      this.analyse();
    });
    const density = side.querySelector('#density') as HTMLInputElement | null;
    density?.addEventListener('input', () => ($('#density-val', side).textContent = `${Math.round(Number(density.value) * 100)}%`));
    density?.addEventListener('change', () => {
      s.density = Number(density.value);
      this.analyse();
    });
    side.querySelectorAll<HTMLInputElement>('input[data-budget]').forEach((el) =>
      el.addEventListener('change', () => {
        s.budgets[el.dataset.budget!] = Number(el.value);
        this.analyse();
      }),
    );
    side.querySelectorAll<HTMLButtonElement>('[data-flag-bar]').forEach((b) =>
      b.addEventListener('click', () => {
        const bar = Number(b.dataset.flagBar);
        this.selection = { startBar: bar, endBar: bar };
        this.drawOverlay();
        const el = this.root.querySelector('.overlay .sel') as HTMLElement | null;
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }),
    );
  }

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
    const a = this.result?.separation.assignments[note.id];
    const parts = [`<div class="t-title">${pitchName(note.pitch)}${pos ? ` · string ${this.settings.instrument.strings - pos.string}, fret ${pos.fret - this.settings.instrument.capo}` : ''}</div>`];
    if (note.removedBy) parts.push(`<div>Removed: <span class="tag">${note.removedBy}</span></div>`);
    if (a) {
      parts.push(`<div><span class="tag ${a.label}">${a.label}</span> p(lead) ${a.pLead.toFixed(2)} · confidence ${a.confidence.toFixed(2)}${a.source === 'user' ? ' · set by you' : ''}</div>`);
      parts.push(`<div class="hint">${FEATURE_KEYS.map((k) => `${k} ${a.features[k].toFixed(2)}`).join(' · ')}</div>`);
    }
    parts.push(`<div class="hint">velocity ${note.velocity}${note.originalPitch !== undefined ? ` · was ${pitchName(note.originalPitch)}` : ''}</div>`);
    const tags = [...(note.flags ?? []), ...(a?.reasons ?? [])];
    if (note.synthesized) tags.push('synthesized' as never);
    if (tags.length) parts.push(`<div>${tags.map((t) => `<span class="tag">${t}</span>`).join('')}</div>`);
    if (!note.removedBy) parts.push('<div class="hint">Click to move it to the other part.</div>');
    return parts.join('');
  }

  private noteClick(e: MouseEvent) {
    const hit = this.noteAt(e);
    const menu = $('#note-menu', document.body);
    if (!hit || !this.result) {
      menu.hidden = true;
      return;
    }
    const n = hit.note;
    if (n.removedBy) {
      menu.innerHTML = `<div class="t-title">${pitchName(n.pitch)} (removed: ${n.removedBy})</div><button class="btn small" data-act="restore">Restore this note</button>`;
    } else {
      const a = this.result.separation.assignments[n.id];
      const other: PartLabel = a?.label === 'lead' ? 'rhythm' : 'lead';
      menu.innerHTML = `<div class="t-title">${pitchName(n.pitch)} · ${a?.label ?? ''}</div>
        <button class="btn small" data-act="note">Move note to ${other}</button>
        ${a?.streamId ? `<button class="btn small" data-act="stream">Move its whole line to ${other}</button>` : ''}
        ${a?.source === 'user' ? '<button class="btn small" data-act="auto">Undo my change</button>' : ''}`;
      menu.dataset.other = other;
    }
    menu.hidden = false;
    menu.style.left = `${Math.min(e.clientX + 8, window.innerWidth - 240)}px`;
    menu.style.top = `${Math.min(e.clientY + 8, window.innerHeight - 140)}px`;
    menu.querySelectorAll<HTMLButtonElement>('button').forEach((b) =>
      b.addEventListener('click', () => {
        menu.hidden = true;
        this.noteAction(n, b.dataset.act!, menu.dataset.other as PartLabel);
      }),
    );
  }

  private noteAction(n: Note, act: string, other: PartLabel) {
    const r = this.result!;
    if (act === 'restore') {
      this.settings.restored.push(n.id);
    } else if (act === 'auto') {
      this.feedback.recordRevert([n.id]);
      delete this.settings.corrections[n.id];
    } else {
      const a = r.separation.assignments[n.id];
      const ids = act === 'stream' && a?.streamId ? r.separation.streams.find((s) => s.id === a.streamId)?.noteIds ?? [n.id] : [n.id];
      for (const id of ids) this.settings.corrections[id] = other;
      const bar = r.bars.findIndex((b) => b.startTick <= n.onsetTicks && b.endTick > n.onsetTicks);
      this.feedback.recordCorrections(
        ids.map((id) => ({ noteId: id, label: other })),
        [bar, bar],
      );
    }
    this.analyse();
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

  /** Exports the current rhythm and lead parts. */
  exportAs(kind: ExportKind) {
    const r = this.result;
    if (!r) return;
    const base = baseName(this.fileName);
    const title = base.replace(/[_-]+/g, ' ');
    try {
      if (kind === 'ascii') downloadBlob(asciiExport(r, this.settings, title), `${base}.txt`, 'text/plain');
      else if (kind === 'musicxml') downloadBlob(musicXmlExport(r, this.settings, title), `${base}.musicxml`, 'application/vnd.recordare.musicxml+xml');
      else if (kind === 'gp') downloadBlob(gpExport(r, this.settings, title) as BlobPart, `${base}.gp`, 'application/octet-stream');
      else window.print();
    } catch (e) {
      toast(`Export failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  // test hooks
  get state() {
    return { result: this.result, settings: this.settings, fileName: this.fileName, parsed: this.parsed };
  }
}
