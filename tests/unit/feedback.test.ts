import { describe, expect, it } from 'vitest';
import { readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { buildFixture } from '../../src/fixtures/synth';
import { runPipeline, defaultSettings } from '../../src/analysis/pipeline';
import { defaults } from '../../src/config';
import {
  abRecord,
  correctionRecord,
  exportFeedback,
  parseFeedback,
  revertRecord,
  songHash,
  voteRecord,
  type FeedbackRecord,
} from '../../src/feedback/records';
import { FeedbackStore, IdbBackend, MemoryBackend } from '../../src/feedback/store';
import { evaluateSamples, fitWeights, samplesFromFeedback } from '../../src/feedback/tune';
import { alternativeSplit } from '../../src/feedback/ab';
import { tune, LIVE_WEIGHTS } from '../../scripts/tune-weights';

const fx = buildFixture('rock-a-minor', 'medium');
const r = runPipeline(fx.model, defaultSettings());
const a = r.separation.assignments;
const ids = Object.keys(a);
let n = 0;
const meta = () => ({ id: `r${n++}`, songHash: 'h1', weightsVersion: 'hand-2', timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString() });
const cfg = defaults.feedback.tuning;

describe('feedback records', () => {
  it('hashes the same bytes to the same song and different bytes apart', () => {
    const x = new Uint8Array([1, 2, 3]);
    expect(songHash(x)).toBe(songHash(new Uint8Array([1, 2, 3])));
    expect(songHash(x)).not.toBe(songHash(new Uint8Array([1, 2, 4])));
  });

  it('round-trips through export and import, and rejects other files', () => {
    const recs: FeedbackRecord[] = [
      voteRecord(meta(), { scope: 'section', verdict: 'good', noteIds: ids.slice(0, 10), assignments: a, barRange: [0, 3] }),
      correctionRecord(meta(), { corrected: [{ noteId: ids[0], label: 'lead' }], assignments: a, barRange: [0, 0] }),
    ];
    const text = exportFeedback(recs, '2026-01-02T00:00:00.000Z');
    const back = parseFeedback(text);
    expect(back.skipped).toBe(0);
    expect(back.records).toEqual(JSON.parse(JSON.stringify(recs)));
    expect(() => parseFeedback('{"hello":1}')).toThrow(/feedback file/);
    expect(() => parseFeedback('nope')).toThrow(/JSON/);
    const bad = JSON.parse(text);
    bad.records.push({ id: 'x' });
    expect(parseFeedback(JSON.stringify(bad)).skipped).toBe(1);
  });

  it('records mean features and the predicted label for corrections', () => {
    const lead = ids.filter((id) => a[id].label === 'lead').slice(0, 3);
    const rec = correctionRecord(meta(), { corrected: lead.map((id) => ({ noteId: id, label: 'rhythm' })), assignments: a });
    expect(rec.predicted).toBe('lead');
    expect(rec.verdict).toBe('corrected');
    expect(Object.keys(rec.noteFeatures!)).toEqual(lead);
    expect(rec.meanFeatures.register).toBeCloseTo(lead.reduce((s, id) => s + a[id].features.register, 0) / 3, 3);
  });
});

describe('feedback store', () => {
  it('persists records and sessions across reopening (IndexedDB) and de-duplicates imports', async () => {
    const factory = new IDBFactory();
    const s1 = new FeedbackStore(new IdbBackend(factory));
    const rec = voteRecord(meta(), { scope: 'part', verdict: 'bad', noteIds: ids.slice(0, 5), assignments: a, part: 'lead' });
    await s1.add(rec);
    await s1.putSession({ songHash: 'h1', fileName: 'x.mid', corrections: { [ids[0]]: 'lead' }, restored: [], votes: { 'part:lead': 'bad' }, updated: 't' });
    const s2 = new FeedbackStore(new IdbBackend(factory)); // a "reload"
    expect((await s2.forSong('h1')).map((x) => x.id)).toEqual([rec.id]);
    expect((await s2.getSession('h1'))?.votes['part:lead']).toBe('bad');
    expect(await s2.importRecords([rec, { ...rec, id: 'other' }])).toBe(1);
    expect((await s2.all()).length).toBe(2);
    await s2.clear();
    expect(await s2.all()).toEqual([]);
  });

  it('has an in-memory fallback with the same behaviour', async () => {
    const s = new FeedbackStore(new MemoryBackend());
    const rec = voteRecord(meta(), { scope: 'part', verdict: 'good', noteIds: ids.slice(0, 5), assignments: a, part: 'rhythm' });
    await s.add(rec);
    await s.add({ ...rec, verdict: 'bad' }); // same id replaces
    expect((await s.all()).map((x) => x.verdict)).toEqual(['bad']);
  });
});

describe('tuning', () => {
  it('turns corrections into strong labels, honours reverts, and ignores bad votes', () => {
    const [x, y, z] = ids;
    const recs = [
      voteRecord(meta(), { scope: 'section', verdict: 'good', noteIds: [x, y, z], assignments: a }),
      voteRecord(meta(), { scope: 'section', verdict: 'bad', noteIds: ids.slice(3, 20), assignments: a }),
      correctionRecord(meta(), { corrected: [{ noteId: x, label: 'lead' }, { noteId: y, label: 'lead' }], assignments: a }),
      revertRecord(meta(), [y], a),
    ];
    const s = samplesFromFeedback(recs, cfg);
    // x: correction (strong, lead); y: correction reverted -> falls back to the good vote; z: good vote; bad vote unused.
    expect(s).toHaveLength(3);
    expect(s.filter((q) => q.source === 'correction')).toHaveLength(1);
    expect(s.find((q) => q.source === 'correction')!.y).toBe(1);
    expect(s.filter((q) => q.source === 'goodVote')).toHaveLength(2);
  });

  it('fits weights that lower the loss on the samples, deterministically', () => {
    const recs = [correctionRecord(meta(), { corrected: ids.slice(0, 40).map((id) => ({ noteId: id, label: a[id].label === 'lead' ? 'rhythm' : 'lead' })), assignments: a })];
    const s = samplesFromFeedback(recs, cfg);
    const small = { ...cfg, iterations: 300 };
    const w1 = fitWeights(s, defaults.separationWeights, small, 'v');
    const w2 = fitWeights(s, defaults.separationWeights, small, 'v');
    expect(w1).toEqual(w2);
    expect(evaluateSamples(w1, s).logLoss).toBeLessThan(evaluateSamples(defaults.separationWeights, s).logLoss);
  });

  it('runs end to end on the simulated feedback file and never overwrites live config', () => {
    const live = readFileSync(LIVE_WEIGHTS, 'utf8');
    const dir = mkdtempSync(join(tmpdir(), 'tune-'));
    const out = tune({
      feedbackFiles: ['tests/fixtures/feedback/simulated.json'],
      outWeights: join(dir, 'proposed.json'),
      outReport: join(dir, 'report.md'),
      date: '2026-01-01',
      fixtureNoise: ['clean'],
      includePairs: false,
    });
    expect(existsSync(join(dir, 'proposed.json'))).toBe(true);
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toMatch(/Mean macro F1/);
    expect(out.counts.correction).toBeGreaterThan(0);
    expect(out.f1After).toBeGreaterThanOrEqual(0);
    expect(readFileSync(LIVE_WEIGHTS, 'utf8')).toBe(live);
    expect(() => tune({ feedbackFiles: [], outWeights: LIVE_WEIGHTS, outReport: join(dir, 'r.md') })).toThrow(/Refusing/);
  }, 60_000);
});

describe('A/B alternatives', () => {
  it('offers a different split for a section', () => {
    const sec = r.separation.sections[0];
    const split = alternativeSplit(
      {
        notes: r.notes,
        events: r.events,
        bars: r.bars,
        ppq: r.ppq,
        assignments: a,
        streams: r.separation.streams,
        corrections: {},
        separation: defaults.separation,
        alternative: defaults.feedback.ab.alternative,
        flipBelowConfidence: defaults.feedback.ab.flipBelowConfidence,
        minChanged: defaults.feedback.ab.minChanged,
      },
      sec.startBar,
      sec.endBar,
    );
    expect(split).not.toBeNull();
    expect(split!.changed).toBeGreaterThan(0);
    expect(Object.keys(split!.a).sort()).toEqual(Object.keys(split!.b).sort());
    const rec = abRecord(meta(), { choice: 'B', a: split!.a, b: split!.b, assignments: a, barRange: [sec.startBar, sec.endBar], alternatives: { A: 'hand-2', B: split!.bVersion } });
    expect(rec.verdict).toBe('preferred_B');
    expect(samplesFromFeedback([rec], cfg).every((q) => q.source === 'ab')).toBe(true);
  });
});
