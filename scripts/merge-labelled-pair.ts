// Merges a labelled pair (rhythm.mid + lead.mid) into merged.mid + labels.json (roadmap 7A).
// Usage: npm exec tsx scripts/merge-labelled-pair.ts tests/fixtures/pairs/<name>
// Every note in merged.mid gets a label by construction, keyed by "<onsetTicks>:<pitch>".
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { mergePair } from '../src/fixtures/pairs';

function run(dir: string) {
  const rhythm = new Uint8Array(readFileSync(join(dir, 'rhythm.mid')));
  const lead = new Uint8Array(readFileSync(join(dir, 'lead.mid')));
  const { merged, labels, warnings } = mergePair(rhythm, lead);
  writeFileSync(join(dir, 'merged.mid'), merged);
  writeFileSync(join(dir, 'labels.json'), JSON.stringify(labels, null, 1));
  for (const w of warnings) console.warn(`${dir}: ${w}`);
  console.log(`${dir}: merged ${labels.notes.length} notes`);
}

const arg = process.argv[2];
if (arg) run(arg);
else {
  const base = 'tests/fixtures/pairs';
  for (const d of readdirSync(base, { withFileTypes: true })) {
    const dir = join(base, d.name);
    if (d.isDirectory() && existsSync(join(dir, 'rhythm.mid')) && existsSync(join(dir, 'lead.mid'))) run(dir);
  }
}
