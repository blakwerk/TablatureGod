// Benchmarks on the synthetic corpus: `npm run benchmark`. Writes docs/benchmarks.md.
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBenchmarks } from '../src/eval/benchmark';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const md = runBenchmarks();
writeFileSync(join(root, 'docs/benchmarks.md'), md);
console.log(md);
