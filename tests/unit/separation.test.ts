import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { separate, separationF1, detectSections } from '../../src/analysis/separation/separate';
import { runPipeline, defaultSettings } from '../../src/analysis/pipeline';
import { defaults, clone } from '../../src/config';
import { buildFixture } from '../../src/fixtures/synth';
import { evaluateSeparation, truthLabels } from '../../src/eval/separationEval';
import { parseMidi } from '../../src/parser/parseMidi';
import { labelsByNoteId } from '../../src/fixtures/pairs';
import { FEATURE_KEYS } from '../../src/types';

const baseline = JSON.parse(readFileSync('docs/separation-baseline.json', 'utf8'));

function inputOf(name: string, noise = 'medium') {
  const f = buildFixture(name, noise);
  const r = runPipeline(f.model, defaultSettings());
  return { f, r, input: { notes: r.notes, events: r.events, bars: r.bars, ppq: r.ppq } };
}

describe('separation', () => {
  it('does not lower the recorded baseline aggregate F1 (see docs/separation-baseline.json)', () => {
    const { aggregate } = evaluateSeparation();
    expect(aggregate).toBeGreaterThanOrEqual(baseline.aggregateMacroF1 - 0.0005);
  });

  it('scores the labelled-pair fixtures by construction', () => {
    const dir = 'tests/fixtures/pairs/synthetic-pop-g-major';
    const parsed = parseMidi(readFileSync(`${dir}/merged.mid`));
    const labels = labelsByNoteId(parsed.notes, JSON.parse(readFileSync(`${dir}/labels.json`, 'utf8')));
    const r = runPipeline(parsed, defaultSettings());
    const m = separationF1(r.separation.assignments, labels);
    expect(m.total).toBeGreaterThan(400);
    expect(m.macro).toBeGreaterThan(0.85);
  });

  it('is deterministic and produces features in 0..1, confidence = |pLead - 0.5| * 2', () => {
    const { input } = inputOf('pop-g-major');
    const a = separate(input, defaults.separation, defaults.separationWeights);
    const b = separate(input, defaults.separation, defaults.separationWeights);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    for (const x of Object.values(a.assignments)) {
      for (const k of FEATURE_KEYS) {
        expect(x.features[k]).toBeGreaterThanOrEqual(0);
        expect(x.features[k]).toBeLessThanOrEqual(1);
      }
      expect(x.confidence).toBeCloseTo(Math.abs(x.pLead - 0.5) * 2, 10);
      expect(x.reasons.length).toBeGreaterThan(0);
    }
  });

  it('user corrections always override automatic labels', () => {
    const { input } = inputOf('pop-g-major');
    const auto = separate(input, defaults.separation, defaults.separationWeights);
    const ids = Object.keys(auto.assignments).slice(0, 20);
    const corrections = Object.fromEntries(ids.map((id) => [id, auto.assignments[id].label === 'lead' ? 'rhythm' : 'lead'])) as Record<string, 'rhythm' | 'lead'>;
    const fixed = separate(input, defaults.separation, defaults.separationWeights, corrections);
    for (const id of ids) {
      expect(fixed.assignments[id].label).toBe(corrections[id]);
      expect(fixed.assignments[id].source).toBe('user');
      expect(fixed.assignments[id].reasons).toEqual(['sep_user']);
    }
  });

  it('labels whole streams so melodies do not flicker between parts', () => {
    const { input } = inputOf('shuffle-e-major', 'clean');
    const s = separate(input, defaults.separation, defaults.separationWeights);
    let flips = 0;
    for (const st of s.streams) {
      const labels = st.noteIds.map((id) => s.assignments[id].label);
      for (let i = 1; i < labels.length; i++) if (labels[i] !== labels[i - 1]) flips++;
    }
    expect(flips / s.streams.length).toBeLessThan(0.2);
  });

  it('notes in power chords and 3+ note chords default to rhythm', () => {
    const { input, f } = inputOf('rock-a-minor', 'clean');
    const s = separate(input, defaults.separation, defaults.separationWeights);
    const power = Object.values(s.assignments).filter((a) => a.reasons.includes('sep_power_chord'));
    expect(power.length).toBeGreaterThan(100);
    const wrong = power.filter((a) => a.label === 'lead' && truthLabels(f)[a.noteId] === 'rhythm');
    expect(wrong.length).toBe(0);
  });

  it('aggregates confidence per bar and section; falls back to 4-bar sections', () => {
    const { input } = inputOf('ballad-e-minor-changes');
    const s = separate(input, defaults.separation, defaults.separationWeights);
    expect(s.barConfidence.length).toBe(input.bars.length);
    expect(s.sections[0].startBar).toBe(0);
    expect(s.sections[s.sections.length - 1].endBar).toBe(input.bars.length - 1);
    for (const sec of s.sections) expect(sec.lowestConfidence).toBeLessThanOrEqual(sec.confidence + 1e-9);
    const cfg = clone(defaults.separation);
    cfg.sections.noveltyThreshold = 2; // nothing can pass: fixed sections
    const { sections } = detectSections(input, cfg);
    expect(sections.map((x) => x.startBar)).toEqual([0, 4, 8, 12]);
  });
});
