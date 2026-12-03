// Corpus benchmarks (key, chords). Pure; produces a Markdown report.
import { allFixtures, NOISE_LEVELS, SONGS } from '../fixtures/synth';
import { runPipeline, defaultSettings } from '../analysis/pipeline';
import { keyName } from '../analysis/chords/names';
import { chordAccuracy } from './chordEval';
import { evaluateSeparation } from './separationEval';
import { defaults } from '../config';

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function chordAndKeySection(): string {
  const noises = NOISE_LEVELS.map((l) => l.name);
  const fixtures = allFixtures();
  const chordRows: string[] = [];
  const keyHits: Record<string, number> = {};
  const chordMean: Record<string, number> = {};
  for (const spec of SONGS) {
    const cells: string[] = [];
    for (const n of noises) {
      const f = fixtures.find((x) => x.name === spec.name && x.noise === n)!;
      const r = runPipeline(f.model, defaultSettings());
      const acc = chordAccuracy(r.chords, f.truth.chordsPerBeat);
      chordMean[n] = (chordMean[n] ?? 0) + acc / SONGS.length;
      if (keyName(r.key) === keyName(f.truth.key)) keyHits[n] = (keyHits[n] ?? 0) + 1;
      cells.push(pct(acc));
    }
    chordRows.push(`| ${spec.name} | ${cells.join(' | ')} |`);
  }
  return [
    '## Key detection',
    '',
    `| Noise | ${noises.join(' | ')} |`,
    `|---|${noises.map(() => '---').join('|')}|`,
    `| Correct keys | ${noises.map((n) => `${keyHits[n] ?? 0}/${SONGS.length}`).join(' | ')} |`,
    '',
    '## Chord recognition: beat accuracy versus noise',
    '',
    'Chords recognized on the whole (unseparated) track. Noise levels are defined in `src/fixtures/synth.ts` (`clean`, `low` = 15 ms jitter, `medium` = 25 ms, `high` = 40 ms, with spurious, octave-error and dropped notes scaled per level).',
    '',
    `| Fixture | ${noises.join(' | ')} |`,
    `|---|${noises.map(() => '---').join('|')}|`,
    ...chordRows,
    `| **Mean** | ${noises.map((n) => `**${pct(chordMean[n])}**`).join(' | ')} |`,
    '',
  ].join('\n');
}

export function separationSection(): { md: string; aggregate: number } {
  const { rows, aggregate } = evaluateSeparation();
  const f = (x: number) => x.toFixed(3);
  const md = [
    '## Rhythm/lead separation: note-level F1',
    '',
    `Weights version \`${defaults.separationWeights.version}\`. Notes removed by cleanup and spurious (noise) notes are not scored. Labelled Suno pairs are not available yet (owner task S3 deferred), so only synthetic fixtures are scored.`,
    '',
    '| Fixture | Rhythm F1 | Lead F1 | Macro F1 | Accuracy | Notes |',
    '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.name} | ${f(r.rhythm)} | ${f(r.lead)} | ${f(r.macro)} | ${f(r.accuracy)} | ${r.notes} |`),
    `| **Aggregate (mean macro F1)** | | | **${f(aggregate)}** | | |`,
    '',
  ].join('\n');
  return { md, aggregate };
}

export function denoiseSection(): string {
  const modes = [
    { name: 'no filter', set: () => {} },
    { name: 'self-similarity', set: (s: ReturnType<typeof defaultSettings>) => (s.denoise.stage2.selfSimilarity.enabled = true) },
    { name: 'SVD (rhythm only)', set: (s: ReturnType<typeof defaultSettings>) => (s.denoise.stage2.svd.enabled = true) },
    {
      name: 'SVD (rhythm + lead)',
      set: (s: ReturnType<typeof defaultSettings>) => {
        s.denoise.stage2.svd.enabled = true;
        s.denoise.stage2.svd.applyToLead = true;
      },
    },
  ];
  const fixtures = allFixtures(['low', 'medium', 'high']);
  const rows: string[] = [];
  for (const m of modes) {
    let noiseIn = 0;
    let noiseOut = 0;
    let real = 0;
    let realLost = 0;
    let f1 = 0;
    for (const f of fixtures) {
      const s = defaultSettings();
      m.set(s);
      const r = runPipeline(f.model, s);
      for (const n of r.notes) {
        const t = f.truth.notes[n.id].label;
        const stage2 = n.removedBy === 'repetition_outlier' || n.removedBy === 'svd_low_energy';
        const survivedStage1 = !n.removedBy || stage2;
        if (t === 'noise' && survivedStage1) {
          noiseIn++;
          if (stage2) noiseOut++;
        }
        if (t !== 'noise' && survivedStage1) {
          real++;
          if (stage2) realLost++;
        }
      }
      // separation F1 on notes kept after stage 2
      const kept = Object.fromEntries(Object.entries(r.separation.assignments).filter(([id]) => !r.notes.find((n) => n.id === id)!.removedBy?.match(/repetition_outlier|svd_low_energy/)));
      const tp = { rhythm: 0, lead: 0 };
      const fp = { rhythm: 0, lead: 0 };
      const fn = { rhythm: 0, lead: 0 };
      for (const [id, a] of Object.entries(kept)) {
        const t = f.truth.notes[id].label;
        if (t === 'noise') continue;
        if (a.label === t) tp[t]++;
        else {
          fp[a.label]++;
          fn[t]++;
        }
      }
      const F = (k: 'rhythm' | 'lead') => (tp[k] ? (2 * tp[k]) / (2 * tp[k] + fp[k] + fn[k]) : 0);
      f1 += (F('rhythm') + F('lead')) / 2 / fixtures.length;
    }
    rows.push(`| ${m.name} | ${pct(noiseIn ? noiseOut / noiseIn : 0)} | ${pct(real ? realLost / real : 0)} | ${f1.toFixed(3)} |`);
  }
  return [
    '## Denoise stage 2: self-similarity versus SVD',
    '',
    'Over the low, medium and high noise fixtures. "Noise removed" counts spurious notes that survived the stage-1 hard filters; "real notes lost" counts true rhythm/lead notes removed by stage 2. Separation F1 is computed on the notes kept.',
    '',
    '| Filter | Noise removed | Real notes lost | Separation macro F1 |',
    '|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

export function runBenchmarks(): string {
  return ['# Benchmarks', '', 'Generated by `npm run benchmark` on the synthetic corpus. Do not edit by hand.', '', chordAndKeySection(), separationSection().md, denoiseSection()].join('\n');
}
