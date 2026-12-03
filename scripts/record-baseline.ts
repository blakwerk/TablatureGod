// Records the separation baseline (aggregate macro F1) into docs/separation-baseline.json.
// Run only when a change to weights or heuristics is intended and noted in docs/decisions.md.
import { writeFileSync } from 'node:fs';
import { evaluateSeparation } from '../src/eval/separationEval';
import { defaults } from '../src/config';

const { rows, aggregate } = evaluateSeparation();
const out = { weightsVersion: defaults.separationWeights.version, aggregateMacroF1: Number(aggregate.toFixed(4)), recorded: new Date().toISOString().slice(0, 10), rows };
writeFileSync('docs/separation-baseline.json', JSON.stringify(out, null, 1));
console.log(`Baseline aggregate macro F1: ${aggregate.toFixed(4)}`);
