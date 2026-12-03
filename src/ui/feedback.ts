// Feedback controls (roadmap 5.10, 5.14): section and part votes, corrections as labels, A/B compare and
// listening labels, stored in IndexedDB with JSON export/import. Browser-only.
import type { PipelineResult, PipelineSettings } from '../analysis/pipeline';
import type { SectionSummary, Stream } from '../analysis/separation/separate';
import { ticksToSeconds } from '../analysis/time';
import { defaults } from '../config';
import type { PartLabel } from '../types';
import { alternativeSplit, type AbSplit } from '../feedback/ab';
import { abRecord, correctionRecord, exportFeedback, parseFeedback, revertRecord, voteRecord, type FeedbackRecord, type LabelledNote } from '../feedback/records';
import { FeedbackStore, type SongSession } from '../feedback/store';
import { SnippetPlayer, type SnippetNote } from '../playback/snippet';
import { downloadBlob, esc, toast } from './dom';

export interface FeedbackHost {
  result(): PipelineResult | null;
  settings(): PipelineSettings;
  analyse(): Promise<void>;
}

type VoteKey = string; // "section:<id>" | "part:<label>"

export class FeedbackController {
  readonly store = FeedbackStore.open();
  private hash = '';
  private fileName = '';
  private session: SongSession | null = null;
  private counts = { song: 0, corrections: 0, all: 0 };
  private snippet = new SnippetPlayer();
  private seq = 0;
  private clearArmed = false;

  constructor(private host: FeedbackHost) {}

  get songHash() {
    return this.hash;
  }
  get votes(): Record<VoteKey, 'good' | 'bad'> {
    return this.session?.votes ?? {};
  }

  // ---------------------------------------------------------------- session

  /** Restores this song's saved corrections and votes. Returns how many corrections were restored. */
  async songLoaded(hash: string, fileName: string): Promise<number> {
    this.hash = hash;
    this.fileName = fileName;
    const s = this.host.settings();
    try {
      this.session = (await this.store.getSession(hash)) ?? null;
    } catch {
      this.session = null;
    }
    this.session ??= { songHash: hash, fileName, corrections: {}, restored: [], votes: {}, updated: new Date().toISOString() };
    s.corrections = { ...this.session.corrections };
    s.restored = [...this.session.restored];
    await this.refreshCounts();
    return Object.keys(s.corrections).length;
  }

  /** Saves the current corrections and restored notes for this song. */
  async saveSession() {
    if (!this.session) return;
    const s = this.host.settings();
    this.session = { ...this.session, fileName: this.fileName, corrections: { ...s.corrections }, restored: [...s.restored], updated: new Date().toISOString() };
    await this.safe(() => this.store.putSession(this.session!));
  }

  private meta(kind: string) {
    return {
      id: `${this.hash}:${kind}:${Date.now().toString(36)}-${(this.seq++).toString(36)}`,
      songHash: this.hash,
      weightsVersion: this.host.settings().weights.version,
      timestamp: new Date().toISOString(),
    };
  }

  private async safe(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      toast(`Could not save feedback: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async add(r: FeedbackRecord) {
    await this.safe(() => this.store.add(r));
    await this.refreshCounts();
  }

  private async refreshCounts() {
    try {
      const all = await this.store.all();
      const song = all.filter((r) => r.songHash === this.hash);
      this.counts = { all: all.length, song: song.length, corrections: song.filter((r) => r.verdict === 'corrected').length };
    } catch {
      /* counts are cosmetic */
    }
    const el = document.querySelector('#fb-summary');
    if (el) el.textContent = this.summaryText();
  }

  private summaryText() {
    const v = Object.keys(this.votes).length;
    return `This song: ${this.counts.corrections} corrections, ${v} ${v === 1 ? 'vote' : 'votes'}. All songs: ${this.counts.all} records, kept in this browser only.`;
  }

  // ---------------------------------------------------------------- corrections

  /** Called before re-analysis, while the assignments still hold the app's guesses. */
  recordCorrections(corrected: LabelledNote[], bars: [number, number]) {
    const r = this.host.result();
    if (!r || !this.hash || !corrected.length) return;
    void this.add(correctionRecord(this.meta('fix'), { corrected, assignments: r.separation.assignments, barRange: bars }));
  }

  recordRevert(noteIds: string[]) {
    const r = this.host.result();
    if (!r || !this.hash || !noteIds.length) return;
    void this.add(revertRecord(this.meta('undo'), noteIds, r.separation.assignments));
  }

  // ---------------------------------------------------------------- votes

  voteButtons(key: VoteKey, label: string): string {
    const cur = this.votes[key];
    return `<span class="votes" role="group" aria-label="${esc(label)}">
      <button class="vote" data-vote="${key}" data-verdict="good" aria-pressed="${cur === 'good'}" title="The split is right" aria-label="${esc(label)}: right">👍</button>
      <button class="vote" data-vote="${key}" data-verdict="bad" aria-pressed="${cur === 'bad'}" title="The split is wrong" aria-label="${esc(label)}: wrong">👎</button></span>`;
  }

  async vote(key: VoteKey, verdict: 'good' | 'bad') {
    const r = this.host.result();
    if (!r || !this.session) return;
    const id = `${this.hash}:vote:${key}`;
    if (this.votes[key] === verdict) {
      delete this.session.votes[key];
      await this.safe(() => this.store.remove(id));
    } else {
      const [scope, what] = key.split(':') as ['section' | 'part', string];
      let noteIds: string[];
      let barRange: [number, number] | undefined;
      let sec: SectionSummary | undefined;
      if (scope === 'part') noteIds = r.parts[what as PartLabel];
      else {
        sec = r.separation.sections.find((x) => x.id === what);
        if (!sec) return;
        barRange = [sec.startBar, sec.endBar];
        noteIds = this.idsInBars(r, sec.startBar, sec.endBar);
      }
      const rec = voteRecord(
        { ...this.meta('vote'), id },
        { scope, verdict, noteIds, assignments: r.separation.assignments, part: scope === 'part' ? (what as PartLabel) : undefined, barRange, sectionId: sec?.id },
      );
      this.session.votes[key] = verdict;
      await this.safe(() => this.store.add(rec));
    }
    await this.saveSession();
    await this.refreshCounts();
    document.querySelectorAll<HTMLButtonElement>(`button.vote[data-vote="${key}"]`).forEach((b) => b.setAttribute('aria-pressed', String(this.votes[key] === b.dataset.verdict)));
  }

  private idsInBars(r: PipelineResult, start: number, end: number) {
    const s = r.bars[start]?.startTick ?? 0;
    const e = r.bars[Math.min(end, r.bars.length - 1)]?.endTick ?? Infinity;
    return r.notes.filter((n) => !n.removedBy && r.separation.assignments[n.id] && n.onsetTicks >= s && n.onsetTicks < e).map((n) => n.id);
  }

  bindVotes(root: HTMLElement) {
    root.querySelectorAll<HTMLButtonElement>('button.vote').forEach((b) => b.addEventListener('click', () => this.vote(b.dataset.vote!, b.dataset.verdict as 'good' | 'bad')));
    root.querySelectorAll<HTMLButtonElement>('button[data-ab]').forEach((b) => b.addEventListener('click', () => this.openAb(b.dataset.ab!)));
  }

  // ---------------------------------------------------------------- panel

  panelHtml(): string {
    if (!this.host.result()) return '';
    return `
      <details class="panel" open>
        <summary>Feedback</summary>
        <div class="panel-body">
          <div class="hint" id="fb-summary">${esc(this.summaryText())}</div>
          <div class="hint">Thumbs on each section say whether the rhythm/lead split is right. Your note moves are recorded too. Exported files feed <code>npm run tune</code>, which proposes better split weights.</div>
          <div class="row"><button class="btn small" id="fb-listen">Label lines by ear…</button></div>
          <div class="row">
            <button class="btn small" id="fb-export">Export feedback</button>
            <label class="btn small" for="fb-import">Import…</label>
            <input type="file" id="fb-import" accept=".json,application/json" hidden />
            <button class="btn small" id="fb-clear">Clear all</button>
          </div>
        </div>
      </details>`;
  }

  bindPanel(side: HTMLElement) {
    side.querySelector('#fb-export')?.addEventListener('click', () => this.exportAll());
    side.querySelector('#fb-listen')?.addEventListener('click', () => this.openListen());
    const imp = side.querySelector('#fb-import') as HTMLInputElement | null;
    imp?.addEventListener('change', async () => {
      const f = imp.files?.[0];
      imp.value = '';
      if (f) await this.importText(await f.text());
    });
    const clear = side.querySelector('#fb-clear') as HTMLButtonElement | null;
    clear?.addEventListener('click', async () => {
      if (!this.clearArmed) {
        this.clearArmed = true;
        clear.textContent = 'Click again to delete all';
        setTimeout(() => {
          this.clearArmed = false;
          if (clear.isConnected) clear.textContent = 'Clear all';
        }, 4000);
        return;
      }
      this.clearArmed = false;
      await this.safe(() => this.store.clear());
      if (this.session) this.session.votes = {};
      await this.saveSession();
      await this.refreshCounts();
      document.querySelectorAll('button.vote').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      clear.textContent = 'Clear all';
      toast('Deleted all stored feedback. Your note moves on this song stay until you clear them.');
    });
  }

  async exportAll() {
    const all = await this.store.all();
    const now = new Date().toISOString();
    downloadBlob(exportFeedback(all, now), `tabforge-feedback-${now.slice(0, 10)}.json`, 'application/json');
    toast(`Exported ${all.length} feedback records.`);
  }

  async importText(text: string) {
    try {
      const { records, skipped } = parseFeedback(text);
      const added = await this.store.importRecords(records);
      await this.refreshCounts();
      toast(`Imported ${added} new records${records.length - added ? ` (${records.length - added} were already here)` : ''}${skipped ? `, skipped ${skipped} unreadable` : ''}.`);
    } catch (e) {
      toast(`Could not import: ${e instanceof Error ? e.message : e}`);
    }
  }

  // ---------------------------------------------------------------- listening helpers

  private snippetNotes(r: PipelineResult, ids: string[], gainOf: (id: string) => number, maxBars: number): SnippetNote[] {
    const byId = new Map(r.notes.map((n) => [n.id, n]));
    const notes = ids.map((id) => byId.get(id)!).filter(Boolean).sort((a, b) => a.onsetTicks - b.onsetTicks);
    if (!notes.length) return [];
    const firstBar = r.bars.findIndex((b) => b.endTick > notes[0].onsetTicks);
    const startTick = r.bars[Math.max(0, firstBar)].startTick;
    const endTick = r.bars[Math.min(r.bars.length - 1, Math.max(0, firstBar) + maxBars - 1)].endTick;
    const t0 = ticksToSeconds(startTick, r.ppq, r.tempoMap);
    return notes
      .filter((n) => n.onsetTicks < endTick)
      .map((n) => ({
        pitch: n.pitch,
        start: ticksToSeconds(n.onsetTicks, r.ppq, r.tempoMap) - t0,
        dur: ticksToSeconds(n.onsetTicks + n.durationTicks, r.ppq, r.tempoMap) - ticksToSeconds(n.onsetTicks, r.ppq, r.tempoMap),
        gain: gainOf(n.id),
      }));
  }

  private dialog(id: string): HTMLDialogElement {
    let d = document.getElementById(id) as HTMLDialogElement | null;
    if (!d) {
      d = document.createElement('dialog');
      d.id = id;
      d.className = 'fb-dialog';
      document.body.appendChild(d);
      d.addEventListener('close', () => this.snippet.stop());
    }
    return d;
  }

  // ---------------------------------------------------------------- A/B compare

  abButton(sec: SectionSummary): string {
    return `<button class="btn small" data-ab="${sec.id}" title="Listen to two ways of splitting these bars and pick the better one">A/B</button>`;
  }

  async openAb(sectionId: string) {
    const r = this.host.result();
    const s = this.host.settings();
    if (!r) return;
    const sec = r.separation.sections.find((x) => x.id === sectionId);
    if (!sec) return;
    const cfg = defaults.feedback.ab;
    const endBar = Math.min(sec.endBar, sec.startBar + cfg.maxBars - 1);
    const split = alternativeSplit(
      {
        notes: r.notes,
        events: r.events,
        bars: r.bars,
        ppq: r.ppq,
        assignments: r.separation.assignments,
        streams: r.separation.streams,
        corrections: s.corrections,
        separation: s.separation,
        alternative: cfg.alternative,
        flipBelowConfidence: cfg.flipBelowConfidence,
        minChanged: cfg.minChanged,
      },
      sec.startBar,
      endBar,
    );
    if (!split) {
      toast('No other sensible split for these bars.');
      return;
    }
    const d = this.dialog('ab-dialog');
    d.innerHTML = `<form method="dialog">
      <h2>Which split sounds right?</h2>
      <p class="hint">Bars ${sec.startBar + 1}–${endBar + 1}. Each option plays its lead part loud and its backing quietly. Pick the one where the loud part sounds like the melody. The two differ on ${split.changed} ${split.changed === 1 ? 'note' : 'notes'}.</p>
      <div class="row ab-row">
        <button type="button" class="btn" data-play="A">▶ Play A</button>
        <button type="button" class="btn" data-play="B">▶ Play B</button>
        <button type="button" class="btn" data-play="stop">■ Stop</button>
      </div>
      <div class="row ab-row" style="justify-content:flex-end;margin-top:12px">
        <button class="btn" value="none">Not sure</button>
        <button class="btn primary" value="A">A sounds right</button>
        <button class="btn primary" value="B">B sounds right</button>
      </div></form>`;
    const play = (which: 'A' | 'B') => {
      const labels = which === 'A' ? split.a : split.b;
      const ids = Object.keys(labels);
      this.snippet.play(this.snippetNotes(r, ids, (id) => (labels[id] === 'lead' ? 1 : 0.15), cfg.maxBars));
    };
    d.querySelectorAll<HTMLButtonElement>('[data-play]').forEach((b) =>
      b.addEventListener('click', () => (b.dataset.play === 'stop' ? this.snippet.stop() : play(b.dataset.play as 'A' | 'B'))),
    );
    d.addEventListener('close', () => this.abChosen(d.returnValue, split, [sec.startBar, endBar], sec.id), { once: true });
    d.returnValue = '';
    d.showModal();
  }

  private async abChosen(choice: string, split: AbSplit, barRange: [number, number], sectionId: string) {
    const r = this.host.result();
    if (!r || (choice !== 'A' && choice !== 'B')) return;
    const s = this.host.settings();
    await this.add(
      abRecord(this.meta('ab'), {
        choice,
        a: split.a,
        b: split.b,
        assignments: r.separation.assignments,
        barRange,
        sectionId,
        alternatives: { A: s.weights.version, B: split.bVersion },
      }),
    );
    if (choice === 'B') {
      for (const [id, l] of Object.entries(split.b)) if (split.a[id] !== l) s.corrections[id] = l;
      toast('Applied split B to those bars.');
      await this.host.analyse();
    } else toast('Kept the current split. Thanks!');
  }

  // ---------------------------------------------------------------- labelling mode

  private listenQueue(r: PipelineResult): Stream[] {
    const a = r.separation.assignments;
    return r.separation.streams
      .filter((st) => st.noteIds.length >= 3 && st.noteIds.some((id) => a[id] && a[id].source !== 'user'))
      .sort((x, y) => Math.abs(x.meanPLead - 0.5) - Math.abs(y.meanPLead - 0.5))
      .slice(0, defaults.feedback.listen.maxStreams);
  }

  openListen() {
    const r = this.host.result();
    if (!r) return;
    const queue = this.listenQueue(r);
    if (!queue.length) {
      toast('No unlabelled lines left to listen to.');
      return;
    }
    const d = this.dialog('listen-dialog');
    let i = 0;
    let changed = false;
    const maxBars = defaults.feedback.listen.maxBars;
    const show = () => {
      const st = queue[i];
      const ids = st.noteIds.filter((id) => r.separation.assignments[id]);
      const first = r.notes.find((n) => n.id === ids[0]);
      const bar = first ? r.bars.findIndex((b) => b.endTick > first.onsetTicks) + 1 : 1;
      d.innerHTML = `<form method="dialog">
        <h2>What is this line? <span class="hint">(${i + 1} of ${queue.length})</span></h2>
        <p class="hint">A line of ${ids.length} notes from bar ${bar}, played on its own. Tab Forge currently calls it <b>${st.label === 'lead' ? 'melody / lead' : 'backing'}</b>.</p>
        <div class="row"><button type="button" class="btn" id="ls-play">▶ Play again</button></div>
        <div class="row ab-row" style="margin-top:12px">
          <button type="button" class="btn primary" data-label="rhythm">Backing chords</button>
          <button type="button" class="btn primary" data-label="lead">Melody / lead</button>
          <button type="button" class="btn" data-label="noise">Neither (noise)</button>
          <button type="button" class="btn" data-label="skip">Skip</button>
        </div>
        <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" value="done">Done</button></div></form>`;
      const play = () => this.snippet.play(this.snippetNotes(r, ids, () => 0.9, maxBars));
      d.querySelector('#ls-play')!.addEventListener('click', play);
      d.querySelectorAll<HTMLButtonElement>('[data-label]').forEach((b) =>
        b.addEventListener('click', () => {
          const label = b.dataset.label!;
          if (label !== 'skip') {
            changed = this.recordListen(r, ids, label as PartLabel | 'noise', bar - 1) || changed;
          }
          i++;
          if (i >= queue.length) d.close('done');
          else show();
        }),
      );
      play();
    };
    d.addEventListener(
      'close',
      () => {
        if (changed) void this.host.analyse();
      },
      { once: true },
    );
    show();
    d.showModal();
  }

  /** Records a listening label; backing/melody labels are also applied as corrections. Returns true if applied. */
  private recordListen(r: PipelineResult, ids: string[], label: PartLabel | 'noise', bar: number): boolean {
    const a = r.separation.assignments;
    const s = this.host.settings();
    if (label === 'noise') {
      void this.add(correctionRecord(this.meta('listen'), { corrected: [], assignments: a, kind: 'listen', noise: ids, barRange: [bar, bar] }));
      return false;
    }
    const corrected = ids.map((id) => ({ noteId: id, label }));
    void this.add(correctionRecord(this.meta('listen'), { corrected, assignments: a, kind: 'listen', barRange: [bar, bar] }));
    let applied = false;
    for (const id of ids)
      if (a[id]?.label !== label || s.corrections[id]) {
        s.corrections[id] = label;
        applied = true;
      }
    return applied;
  }
}

