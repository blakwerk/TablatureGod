// Separation F1 over the synthetic corpus and labelled pairs. Pure except for the pairs loader in scripts.
import { allFixtures, type Fixture } from '../fixtures/synth';
import { runPipeline, defaultSettings, type PipelineSettings } from '../analysis/pipeline';
import { separationF1 } from '../analysis/separation/separate';
import type { PartLabel } from '../types';

export interface SepRow {
  name: string;
  rhythm: number;
  lead: number;
  macro: number;
  accuracy: number;
  notes: number;
}

export function truthLabels(f: Fixture): Record<string, PartLabel | 'noise'> {
  return Object.fromEntries(Object.entries(f.truth.notes).map(([k, v]) => [k, v.label]));
}

export function evaluateSeparation(settingsFn: () => PipelineSettings = () => defaultSettings(), noises?: string[]): { rows: SepRow[]; aggregate: number } {
  const rows: SepRow[] = [];
  for (const f of allFixtures(noises)) {
    const r = runPipeline(f.model, settingsFn());
    const m = separationF1(r.separation.assignments, truthLabels(f));
    rows.push({ name: `${f.name}.${f.noise}`, rhythm: m.rhythm, lead: m.lead, macro: m.macro, accuracy: m.accuracy, notes: m.total });
  }
  const aggregate = rows.reduce((s, r) => s + r.macro, 0) / rows.length;
  return { rows, aggregate };
}
