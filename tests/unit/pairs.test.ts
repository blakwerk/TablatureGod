import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { mergePair, labelsByNoteId } from '../../src/fixtures/pairs';
import { parseMidi } from '../../src/parser/parseMidi';

describe('merge-labelled-pair', () => {
  it('labels every merged note by construction', () => {
    const dir = 'tests/fixtures/pairs/synthetic-pop-g-major';
    const r = readFileSync(`${dir}/rhythm.mid`);
    const l = readFileSync(`${dir}/lead.mid`);
    const { merged, labels } = mergePair(new Uint8Array(r), new Uint8Array(l));
    const parsed = parseMidi(merged);
    const map = labelsByNoteId(parsed.notes, labels);
    expect(Object.keys(map).length).toBe(parsed.notes.length);
    const rCount = parseMidi(r).notes.length;
    expect(Object.values(map).filter((x) => x === 'rhythm').length).toBe(rCount);
  });
});
