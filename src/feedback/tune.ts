// Weight tuning from feedback (roadmap 5.10). Pure: turns records and labelled fixtures into weighted samples
// and fits the separation weights by L2-regularised logistic regression, pulled toward the current weights.
import type { FeatureVector, PartLabel } from '../types';
import { FEATURE_KEYS } from '../types';
import type { SeparationWeights } from '../config';
import { chronological, type FeedbackRecord } from './records';

export type SampleSource = 'correction' | 'listen' | 'goodVote' | 'ab' | 'fixture' | 'pair';

export interface Sample {
  f: FeatureVector;
  y: 0 | 1; // 1 = lead
  w: number;
  source: SampleSource;
}

export interface TuningConfig {
  l2: number;
  learningRate: number;
  iterations: number;
  sampleWeights: Record<SampleSource, number>;
}

const yOf = (l: PartLabel): 0 | 1 => (l === 'lead' ? 1 : 0);

/**
 * Replays records in time order. Corrections and listening labels are per-note truth; good votes and A/B picks are
 * weak labels used only where no strong label exists; bad votes are not labels (they only mark trouble spots).
 */
export function samplesFromFeedback(records: FeedbackRecord[], cfg: TuningConfig): Sample[] {
  const strong = new Map<string, Sample>();
  const weak = new Map<string, Sample>();
  const key = (r: FeedbackRecord, id: string) => `${r.songHash}:${id}`;
  for (const r of chronological(records)) {
    const nf = r.noteFeatures ?? {};
    if (r.kind === 'revert') {
      for (const id of r.reverted ?? []) strong.delete(key(r, id));
      continue;
    }
    if (r.verdict === 'corrected') {
      const source: SampleSource = r.kind === 'listen' ? 'listen' : 'correction';
      for (const c of r.corrected ?? []) {
        const f = nf[c.noteId];
        if (f) strong.set(key(r, c.noteId), { f, y: yOf(c.label), w: cfg.sampleWeights[source], source });
      }
      continue;
    }
    if (r.verdict === 'good' || r.verdict === 'preferred_A' || r.verdict === 'preferred_B') {
      const source: SampleSource = r.verdict === 'good' ? 'goodVote' : 'ab';
      for (const l of r.labels ?? []) {
        const f = nf[l.noteId];
        if (f) weak.set(key(r, l.noteId), { f, y: yOf(l.label), w: cfg.sampleWeights[source], source });
      }
    }
  }
  const out = [...strong.values()];
  for (const [k, s] of weak) if (!strong.has(k)) out.push(s);
  return out;
}

/** Labelled notes (fixtures or merged pairs) as samples. Noise and unlabelled notes are skipped. */
export function samplesFromLabels(features: Record<string, FeatureVector>, labels: Record<string, PartLabel | 'noise'>, source: 'fixture' | 'pair', cfg: TuningConfig): Sample[] {
  const out: Sample[] = [];
  for (const [id, f] of Object.entries(features)) {
    const l = labels[id];
    if (l === 'rhythm' || l === 'lead') out.push({ f, y: yOf(l), w: cfg.sampleWeights[source], source });
  }
  return out;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

function vec(w: SeparationWeights): number[] {
  return [...FEATURE_KEYS.map((k) => (w.weights as Record<string, number>)[k]), w.bias];
}

function predict(theta: number[], f: FeatureVector) {
  let z = theta[theta.length - 1];
  FEATURE_KEYS.forEach((k, i) => (z += theta[i] * f[k]));
  return sigmoid(z);
}

export interface FitMetrics {
  logLoss: number;
  accuracy: number;
  samples: number;
}

/** Weighted log loss and accuracy of a weight set on samples. */
export function evaluateSamples(w: SeparationWeights, samples: Sample[]): FitMetrics {
  const theta = vec(w);
  let loss = 0;
  let acc = 0;
  let tw = 0;
  for (const s of samples) {
    const p = Math.min(1 - 1e-9, Math.max(1e-9, predict(theta, s.f)));
    loss += -s.w * (s.y ? Math.log(p) : Math.log(1 - p));
    acc += s.w * ((p >= 0.5 ? 1 : 0) === s.y ? 1 : 0);
    tw += s.w;
  }
  return { logLoss: tw ? loss / tw : 0, accuracy: tw ? acc / tw : 0, samples: samples.length };
}

/** Batch gradient descent on weighted log loss + l2 * |theta - theta0|^2 (bias not regularised). Deterministic. */
export function fitWeights(samples: Sample[], init: SeparationWeights, cfg: TuningConfig, version: string): SeparationWeights {
  const theta0 = vec(init);
  const theta = [...theta0];
  const tw = samples.reduce((s, x) => s + x.w, 0);
  if (!samples.length || tw === 0) return { ...init, version, weights: { ...init.weights } };
  const d = theta.length;
  for (let it = 0; it < cfg.iterations; it++) {
    const g = new Array<number>(d).fill(0);
    for (const s of samples) {
      const err = (predict(theta, s.f) - s.y) * s.w;
      FEATURE_KEYS.forEach((k, i) => (g[i] += err * s.f[k]));
      g[d - 1] += err;
    }
    for (let i = 0; i < d; i++) {
      let gi = g[i] / tw;
      if (i < d - 1) gi += 2 * cfg.l2 * (theta[i] - theta0[i]);
      theta[i] -= cfg.learningRate * gi;
    }
  }
  const round = (x: number) => Number(x.toFixed(3));
  const weights = Object.fromEntries(FEATURE_KEYS.map((k, i) => [k, round(theta[i])])) as SeparationWeights['weights'];
  return { version, weights, bias: round(theta[d - 1]) };
}

/** Summary of the samples by source, for the report. */
export function sampleCounts(samples: Sample[]): Record<SampleSource, number> {
  const out: Record<SampleSource, number> = { correction: 0, listen: 0, goodVote: 0, ab: 0, fixture: 0, pair: 0 };
  for (const s of samples) out[s.source]++;
  return out;
}
