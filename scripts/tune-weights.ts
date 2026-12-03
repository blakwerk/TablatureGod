// Tunes the separation weights from exported feedback plus labelled fixtures (roadmap 5.10): `npm run tune -- [feedback.json ...]`.
// Writes a PROPOSED weight file and a report. It never touches config/separation-weights.json.
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaults } from '../src/config';
import { allFixtures } from '../src/fixtures/synth';
import { labelsByNoteId } from '../src/fixtures/pairs';
import { parseMidi } from '../src/parser/parseMidi';
import { parseFeedback, type FeedbackRecord } from '../src/feedback/records';
import { runTuning, type LabelledSong } from '../src/eval/tuning';
import { truthLabels } from '../src/eval/separationEval';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LIVE_WEIGHTS = resolve(root, 'config/separation-weights.json');

export interface TuneOptions {
  feedbackFiles: string[];
  outWeights: string;
  outReport: string;
  date?: string;
  fixtureNoise?: string[];
  includePairs?: boolean;
}

export function loadSongs(fixtureNoise: string[], includePairs: boolean): LabelledSong[] {
  const songs: LabelledSong[] = allFixtures(fixtureNoise).map((f) => ({ name: `${f.name}.${f.noise}`, model: f.model, labels: truthLabels(f), source: 'fixture' }));
  const pairsDir = join(root, 'tests/fixtures/pairs');
  if (includePairs && existsSync(pairsDir)) {
    for (const d of readdirSync(pairsDir, { withFileTypes: true })) {
      const dir = join(pairsDir, d.name);
      if (!d.isDirectory() || !existsSync(join(dir, 'merged.mid')) || !existsSync(join(dir, 'labels.json'))) continue;
      const model = parseMidi(new Uint8Array(readFileSync(join(dir, 'merged.mid'))));
      songs.push({ name: `pair:${d.name}`, model, labels: labelsByNoteId(model.notes, JSON.parse(readFileSync(join(dir, 'labels.json'), 'utf8'))), source: 'pair' });
    }
  }
  return songs;
}

export function tune(opts: TuneOptions) {
  if (resolve(opts.outWeights) === LIVE_WEIGHTS) throw new Error('Refusing to overwrite the live weights; write a proposed file instead.');
  const records: FeedbackRecord[] = [];
  for (const f of opts.feedbackFiles) {
    const { records: rs, skipped } = parseFeedback(readFileSync(f, 'utf8'));
    if (skipped) console.warn(`${f}: skipped ${skipped} malformed records`);
    records.push(...rs);
  }
  const cfg = defaults.feedback.tuning;
  const songs = loadSongs(opts.fixtureNoise ?? cfg.fixtureNoise, opts.includePairs ?? true);
  const outcome = runTuning({ records, songs, init: defaults.separationWeights, cfg, date: opts.date ?? new Date().toISOString().slice(0, 10), feedbackFiles: opts.feedbackFiles });
  mkdirSync(dirname(opts.outWeights), { recursive: true });
  mkdirSync(dirname(opts.outReport), { recursive: true });
  writeFileSync(opts.outWeights, JSON.stringify(outcome.proposed, null, 2) + '\n');
  writeFileSync(opts.outReport, outcome.report);
  return outcome;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!files.length) console.warn('No feedback files given: tuning on labelled fixtures only. Usage: npm run tune -- feedback.json [more.json]');
  const o = tune({ feedbackFiles: files, outWeights: join(root, 'config/separation-weights.proposed.json'), outReport: join(root, 'docs/tuning-report.md') });
  console.log(`Mean macro F1 ${(o.f1Before * 100).toFixed(1)}% -> ${(o.f1After * 100).toFixed(1)}%. Proposed weights: config/separation-weights.proposed.json; report: docs/tuning-report.md`);
}
