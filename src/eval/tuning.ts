// Tuning run (roadmap 5.10): feedback + labelled songs -> proposed separation weights and a report. Pure given its inputs;
// scripts/tune-weights.ts does the file reading and writing.
import { runPipeline, defaultSettings } from '../analysis/pipeline';
import { separationF1 } from '../analysis/separation/separate';
import type { FeedbackConfig, SeparationWeights } from '../config';
import type { FeatureVector, NoteModel, PartLabel } from '../types';
import { FEATURE_KEYS } from '../types';
import type { FeedbackRecord } from '../feedback/records';
import { evaluateSamples, fitWeights, sampleCounts, samplesFromFeedback, samplesFromLabels, type FitMetrics, type Sample } from '../feedback/tune';

export interface LabelledSong {
  name: string;
  model: NoteModel;
  labels: Record<string, PartLabel | 'noise'>;
  source: 'fixture' | 'pair';
}

export interface SongScore {
  name: string;
  before: number;
  after: number;
}

export interface TuningOutcome {
  proposed: SeparationWeights;
  songs: SongScore[];
  f1Before: number;
  f1After: number;
  feedback: { before: FitMetrics; after: FitMetrics };
  counts: ReturnType<typeof sampleCounts>;
  records: number;
  steps: { t: number; f1: number }[];
  step: number;
  report: string;
}

function blend(a: SeparationWeights, b: SeparationWeights, t: number, version: string): SeparationWeights {
  const r = (x: number, y: number) => Number((x + (y - x) * t).toFixed(3));
  const weights = Object.fromEntries(FEATURE_KEYS.map((k) => [k, r((a.weights as Record<string, number>)[k], (b.weights as Record<string, number>)[k])])) as SeparationWeights['weights'];
  return { version, weights, bias: r(a.bias, b.bias) };
}

function f1(model: NoteModel, labels: LabelledSong['labels'], weights: SeparationWeights) {
  const r = runPipeline(model, { ...defaultSettings(), weights });
  return { macro: separationF1(r.separation.assignments, labels).macro, assignments: r.separation.assignments };
}

export function runTuning(opts: { records: FeedbackRecord[]; songs: LabelledSong[]; init: SeparationWeights; cfg: FeedbackConfig['tuning']; date: string; feedbackFiles: string[] }): TuningOutcome {
  const { cfg, init } = opts;
  const fb = samplesFromFeedback(opts.records, cfg);
  const samples: Sample[] = [...fb];
  const before: number[] = [];
  for (const s of opts.songs) {
    const res = f1(s.model, s.labels, init);
    before.push(res.macro);
    const feats: Record<string, FeatureVector> = {};
    for (const [id, a] of Object.entries(res.assignments)) feats[id] = a.features;
    samples.push(...samplesFromLabels(feats, s.labels, s.source, cfg));
  }
  const version = `tuned-${opts.date}`;
  const fitted = fitWeights(samples, init, cfg, version);
  // The fit is per note, but the app labels whole lines (streams, hysteresis). So step from the live weights toward the
  // fitted ones and keep the step that scores best end to end on the labelled songs.
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const steps = cfg.blendSteps.map((t) => {
    const w = blend(init, fitted, t, version);
    const after = opts.songs.map((s) => f1(s.model, s.labels, w).macro);
    return { t, weights: w, after, f1: mean(after) };
  });
  const best = steps.reduce((a, b) => (b.f1 > a.f1 + 1e-9 ? b : a), steps[0]);
  const proposed = best.weights;
  const songs: SongScore[] = opts.songs.map((s, i) => ({ name: s.name, before: before[i], after: best.after[i] }));
  const f1Before = mean(before);
  const f1After = best.f1;
  const feedback = { before: evaluateSamples(init, fb), after: evaluateSamples(proposed, fb) };
  const counts = sampleCounts(samples);
  const out: TuningOutcome = { proposed, songs, f1Before, f1After, feedback, counts, records: opts.records.length, steps: steps.map((x) => ({ t: x.t, f1: x.f1 })), step: best.t, report: '' };
  out.report = report(out, opts);
  return out;
}

function report(o: TuningOutcome, opts: { init: SeparationWeights; date: string; feedbackFiles: string[]; cfg: FeedbackConfig['tuning'] }): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const d = o.f1After - o.f1Before;
  const verdict =
    d > 0.002
      ? 'The proposed weights score higher on the labelled songs. Review the per-song table, then copy them over `config/separation-weights.json`, re-run `npm test`, and record the change in `docs/decisions.md`.'
      : d < -0.002
        ? 'The proposed weights score **lower** on the labelled songs. Do not adopt them as they are; the feedback may disagree with the fixtures, or there is too little of it.'
        : 'The proposed weights score about the same on the labelled songs. Adopting them is optional.';
  const rows = FEATURE_KEYS.map((k) => `| ${k} | ${(opts.init.weights as Record<string, number>)[k]} | ${(o.proposed.weights as Record<string, number>)[k]} |`);
  return [
    '# Separation weight tuning report',
    '',
    `Run ${opts.date}. Live weights \`${opts.init.version}\` were **not** changed. Proposed weights: \`config/separation-weights.proposed.json\` (version \`${o.proposed.version}\`).`,
    '',
    `Feedback files: ${opts.feedbackFiles.length ? opts.feedbackFiles.map((f) => `\`${f}\``).join(', ') : 'none (fixtures only)'}; ${o.records} records.`,
    '',
    '## Result',
    '',
    `Mean macro F1 over the labelled songs: **${pct(o.f1Before)} → ${pct(o.f1After)}** (${d >= 0 ? '+' : ''}${(d * 100).toFixed(2)} points).`,
    '',
    verdict,
    '',
    o.feedback.before.samples
      ? `On the feedback labels themselves (in-sample, so optimistic): accuracy ${pct(o.feedback.before.accuracy)} → ${pct(o.feedback.after.accuracy)}, log loss ${o.feedback.before.logLoss.toFixed(3)} → ${o.feedback.after.logLoss.toFixed(3)}.`
      : 'No usable feedback labels: the fit used labelled songs only.',
    '',
    `Step toward the fitted weights: ${o.steps.map((x) => `${x.t === o.step ? '**' : ''}${x.t} → ${pct(x.f1)}${x.t === o.step ? '**' : ''}`).join(', ')}. The fit is per note, but the app labels whole lines, so the step that scores best end to end is proposed.`,
    '',
    '## Samples',
    '',
    '| Source | Notes | Weight each |',
    '| --- | ---: | ---: |',
    ...(Object.keys(o.counts) as (keyof typeof o.counts)[]).map((k) => `| ${k} | ${o.counts[k]} | ${opts.cfg.sampleWeights[k]} |`),
    '',
    'Corrections and listening labels count as per-note truth; good votes and A/B picks are weak labels; bad votes are not used as labels.',
    '',
    '## Weights',
    '',
    '| Feature | Live | Proposed |',
    '| --- | ---: | ---: |',
    ...rows,
    `| bias | ${opts.init.bias} | ${o.proposed.bias} |`,
    '',
    '## Per song (macro F1)',
    '',
    '| Song | Live | Proposed |',
    '| --- | ---: | ---: |',
    ...o.songs.map((s) => `| ${s.name} | ${pct(s.before)} | ${pct(s.after)} |`),
    '',
  ].join('\n');
}
