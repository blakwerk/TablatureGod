// Regenerates synthetic fixtures (roadmap 7B): `npm run fixtures`.
// Output is deterministic: running it twice produces byte-identical files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allFixtures, fixtureTracks, PPQ } from '../src/fixtures/synth';
import { writeMidi } from '../src/parser/writeMidi';
import { simulateFeedback } from '../src/eval/simulateFeedback';
import { exportFeedback } from '../src/feedback/records';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'tests/fixtures/synthetic');
const samplesDir = join(root, 'public/samples');
const pairDir = join(root, 'tests/fixtures/pairs');
mkdirSync(outDir, { recursive: true });
mkdirSync(samplesDir, { recursive: true });

const samples: { file: string; title: string }[] = [];
for (const f of allFixtures()) {
  const base = `${f.name}.${f.noise}`;
  const bytes = writeMidi({
    ppq: PPQ,
    tempoMap: f.model.tempoMap,
    timeSigMap: f.model.timeSigMap,
    tracks: [
      {
        name: 'Guitar',
        notes: f.model.notes.map((n) => ({ pitch: n.pitch, onsetTicks: n.rawOnsetTicks, durationTicks: n.rawDurationTicks, velocity: n.velocity })),
      },
    ],
  });
  writeFileSync(join(outDir, `${base}.mid`), bytes);
  writeFileSync(join(outDir, `${base}.truth.json`), JSON.stringify({ name: f.name, noise: f.noise, ...f.truth }, null, 1));

  if (f.noise === 'clean') {
    // Multi-track version (rhythm and lead on separate tracks) for track-selection tests.
    const t = fixtureTracks(f);
    const multi = writeMidi({
      ppq: PPQ,
      tempoMap: f.model.tempoMap,
      timeSigMap: f.model.timeSigMap,
      tracks: [
        { name: 'Rhythm Guitar', notes: t.rhythm },
        { name: 'Lead Guitar', notes: t.lead.map((n) => ({ ...n, channel: 1 })) },
      ],
    });
    writeFileSync(join(outDir, `${f.name}.multitrack.mid`), multi);
  }
  if (f.noise === 'medium') {
    writeFileSync(join(samplesDir, `${f.name}.mid`), bytes);
    samples.push({ file: `${f.name}.mid`, title: f.name.replace(/-/g, ' ') });
  }
  if (f.name === 'pop-g-major' && f.noise === 'low') {
    // A synthetic stand-in for a Suno labelled pair, so the merge script has something to run on.
    const t = fixtureTracks(f);
    const dir = join(pairDir, 'synthetic-pop-g-major');
    mkdirSync(dir, { recursive: true });
    const one = (name: string, notes: typeof t.rhythm) =>
      writeMidi({ ppq: PPQ, tempoMap: f.model.tempoMap, timeSigMap: f.model.timeSigMap, tracks: [{ name, notes }] });
    writeFileSync(join(dir, 'rhythm.mid'), one('Rhythm', t.rhythm));
    writeFileSync(join(dir, 'lead.mid'), one('Lead', t.lead));
  }
}
writeFileSync(join(samplesDir, 'index.json'), JSON.stringify(samples, null, 1));
// Simulated feedback (not real listening): exercises the tuning script end to end (roadmap 5.10 acceptance).
const fbDir = join(root, 'tests/fixtures/feedback');
mkdirSync(fbDir, { recursive: true });
const sim = simulateFeedback(allFixtures(['medium', 'high']));
writeFileSync(join(fbDir, 'simulated.json'), exportFeedback(sim, '2026-01-01T00:00:00.000Z'));
console.log(`Wrote ${sim.length} simulated feedback records`);
console.log(`Wrote fixtures to ${outDir} and ${samples.length} samples to ${samplesDir}`);
