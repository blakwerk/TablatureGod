// A simulated listener for testing the feedback loop without real users: it corrects the separation's mistakes on
// fixtures (per bar, like a range reassignment) and votes on sections. Deterministic. Not real feedback.
import { runPipeline, defaultSettings } from '../analysis/pipeline';
import type { Fixture } from '../fixtures/synth';
import type { PartLabel } from '../types';
import { correctionRecord, songHash, voteRecord, type FeedbackRecord, type LabelledNote } from '../feedback/records';
import { truthLabels } from './separationEval';

export function simulateFeedback(fixtures: Fixture[], opts: { correctFraction: number } = { correctFraction: 0.5 }): FeedbackRecord[] {
  const out: FeedbackRecord[] = [];
  let t = Date.UTC(2026, 0, 1);
  const meta = (hash: string, version: string) => ({ id: `sim-${out.length}`, songHash: hash, weightsVersion: version, timestamp: new Date((t += 1000)).toISOString() });
  for (const f of fixtures) {
    const settings = defaultSettings();
    const r = runPipeline(f.model, settings);
    const truth = truthLabels(f);
    const hash = songHash(new TextEncoder().encode(`fixture:${f.name}.${f.noise}`));
    const a = r.separation.assignments;
    const version = settings.weights.version;
    // Corrections: the listener fixes a share of the bars that contain mistakes (every other one, deterministic).
    const wrongByBar = new Map<number, LabelledNote[]>();
    for (const n of r.notes) {
      const tl = truth[n.id];
      if (!a[n.id] || (tl !== 'rhythm' && tl !== 'lead') || a[n.id].label === tl) continue;
      const bar = r.bars.findIndex((b) => b.startTick <= n.onsetTicks && b.endTick > n.onsetTicks);
      if (!wrongByBar.has(bar)) wrongByBar.set(bar, []);
      wrongByBar.get(bar)!.push({ noteId: n.id, label: tl as PartLabel });
    }
    const bars = [...wrongByBar.keys()].sort((x, y) => x - y);
    const take = Math.round(bars.length * opts.correctFraction);
    const step = take ? bars.length / take : Infinity;
    for (let i = 0; i < take; i++) {
      const bar = bars[Math.floor(i * step)];
      out.push(correctionRecord(meta(hash, version), { corrected: wrongByBar.get(bar)!, assignments: a, barRange: [bar, bar] }));
    }
    // Votes: good where the section is (almost) right, bad otherwise.
    for (const sec of r.separation.sections) {
      const start = r.bars[sec.startBar].startTick;
      const end = r.bars[sec.endBar].endTick;
      const ids = r.notes.filter((n) => a[n.id] && n.onsetTicks >= start && n.onsetTicks < end).map((n) => n.id);
      const scored = ids.filter((id) => truth[id] === 'rhythm' || truth[id] === 'lead');
      if (!scored.length) continue;
      const right = scored.filter((id) => a[id].label === truth[id]).length / scored.length;
      out.push(voteRecord(meta(hash, version), { scope: 'section', verdict: right >= 0.97 ? 'good' : 'bad', noteIds: ids, assignments: a, barRange: [sec.startBar, sec.endBar], sectionId: sec.id }));
    }
  }
  return out;
}
