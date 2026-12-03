// Feedback records (roadmap 5.10): what the user's votes, corrections, A/B picks and listening labels look like
// when stored, exported and imported. Pure: ids and timestamps are passed in.
import type { Assignment, FeatureVector, PartLabel } from '../types';
import { FEATURE_KEYS } from '../types';

export type FeedbackScope = 'note' | 'section' | 'part';
export type Verdict = 'good' | 'bad' | 'corrected' | 'preferred_A' | 'preferred_B';
export type FeedbackKind = 'vote' | 'correction' | 'revert' | 'ab' | 'listen';

export interface LabelledNote {
  noteId: string;
  label: PartLabel;
}

export interface FeedbackRecord {
  id: string;
  songHash: string;
  scope: FeedbackScope;
  barRange?: [number, number];
  verdict: Verdict;
  predicted: PartLabel | null;
  corrected?: LabelledNote[];
  meanFeatures: FeatureVector;
  weightsVersion: string;
  timestamp: string;
  // Extensions (docs/decisions.md A28): what the tuner needs to turn a record into per-note labels.
  kind: FeedbackKind;
  /** Features of each note the record speaks about, so the tuner can learn without the MIDI file. */
  noteFeatures?: Record<string, FeatureVector>;
  /** Weak labels: the split the user approved (good vote) or preferred (A/B). */
  labels?: LabelledNote[];
  /** Note ids whose earlier corrections the user undid. */
  reverted?: string[];
  /** Note ids the user called neither part (noise) while listening. Not used as labels. */
  noise?: string[];
  sectionId?: string;
  alternatives?: { A: string; B: string };
}

export interface RecordMeta {
  id: string;
  songHash: string;
  weightsVersion: string;
  timestamp: string;
}

export const EXPORT_FORMAT = 'tabforge-feedback';
export const EXPORT_VERSION = 1;

export interface FeedbackExport {
  format: typeof EXPORT_FORMAT;
  version: number;
  exported: string;
  records: FeedbackRecord[];
}

/** FNV-1a (32-bit) over the file bytes plus the byte length: a stable id for "the same MIDI file". */
export function songHash(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, '0')}-${bytes.length.toString(16)}`;
}

export function zeroFeatures(): FeatureVector {
  return Object.fromEntries(FEATURE_KEYS.map((k) => [k, 0])) as unknown as FeatureVector;
}

export function meanFeatures(fs: FeatureVector[]): FeatureVector {
  const out = zeroFeatures();
  if (!fs.length) return out;
  for (const f of fs) for (const k of FEATURE_KEYS) out[k] += f[k];
  for (const k of FEATURE_KEYS) out[k] = Number((out[k] / fs.length).toFixed(4));
  return out;
}

function featuresOf(ids: string[], assignments: Record<string, Assignment>): Record<string, FeatureVector> {
  const out: Record<string, FeatureVector> = {};
  for (const id of ids) {
    const a = assignments[id];
    if (a) out[id] = { ...a.features };
  }
  return out;
}

const base = (meta: RecordMeta) => ({ id: meta.id, songHash: meta.songHash, weightsVersion: meta.weightsVersion, timestamp: meta.timestamp });

/** A thumbs up/down on a section (both parts) or on a whole part. Good votes carry the approved labels as weak labels. */
export function voteRecord(
  meta: RecordMeta,
  opts: { scope: 'section' | 'part'; verdict: 'good' | 'bad'; noteIds: string[]; assignments: Record<string, Assignment>; part?: PartLabel; barRange?: [number, number]; sectionId?: string },
): FeedbackRecord {
  const nf = featuresOf(opts.noteIds, opts.assignments);
  const ids = Object.keys(nf);
  return {
    ...base(meta),
    kind: 'vote',
    scope: opts.scope,
    barRange: opts.barRange,
    sectionId: opts.sectionId,
    verdict: opts.verdict,
    predicted: opts.part ?? null,
    meanFeatures: meanFeatures(Object.values(nf)),
    noteFeatures: nf,
    labels: opts.verdict === 'good' ? ids.map((id) => ({ noteId: id, label: opts.assignments[id].label })) : undefined,
  };
}

/** Notes the user moved to another part (the strongest signal). `predicted` is the label they had before. */
export function correctionRecord(
  meta: RecordMeta,
  opts: { corrected: LabelledNote[]; assignments: Record<string, Assignment>; barRange?: [number, number]; kind?: 'correction' | 'listen'; noise?: string[] },
): FeedbackRecord {
  const ids = opts.corrected.map((c) => c.noteId);
  const nf = featuresOf([...ids, ...(opts.noise ?? [])], opts.assignments);
  const before = new Set(ids.map((id) => opts.assignments[id]?.label).filter(Boolean));
  return {
    ...base(meta),
    kind: opts.kind ?? 'correction',
    scope: 'note',
    barRange: opts.barRange,
    verdict: 'corrected',
    predicted: before.size === 1 ? [...before][0]! : null,
    corrected: opts.corrected,
    meanFeatures: meanFeatures(ids.map((id) => nf[id]).filter(Boolean)),
    noteFeatures: nf,
    noise: opts.noise?.length ? opts.noise : undefined,
  };
}

/** The user undid corrections for these notes; the tuner drops their earlier labels. */
export function revertRecord(meta: RecordMeta, noteIds: string[], assignments: Record<string, Assignment>): FeedbackRecord {
  const nf = featuresOf(noteIds, assignments);
  return {
    ...base(meta),
    kind: 'revert',
    scope: 'note',
    verdict: 'bad',
    predicted: null,
    meanFeatures: meanFeatures(Object.values(nf)),
    reverted: noteIds,
  };
}

/** The user listened to two splits of a section and preferred one. The preferred split's labels are weak labels. */
export function abRecord(
  meta: RecordMeta,
  opts: { choice: 'A' | 'B'; a: Record<string, PartLabel>; b: Record<string, PartLabel>; assignments: Record<string, Assignment>; barRange: [number, number]; sectionId?: string; alternatives: { A: string; B: string } },
): FeedbackRecord {
  const chosen = opts.choice === 'A' ? opts.a : opts.b;
  const ids = Object.keys(chosen);
  const nf = featuresOf(ids, opts.assignments);
  return {
    ...base(meta),
    kind: 'ab',
    scope: 'section',
    barRange: opts.barRange,
    sectionId: opts.sectionId,
    verdict: opts.choice === 'A' ? 'preferred_A' : 'preferred_B',
    predicted: null,
    meanFeatures: meanFeatures(Object.values(nf)),
    noteFeatures: nf,
    labels: ids.filter((id) => nf[id]).map((id) => ({ noteId: id, label: chosen[id] })),
    alternatives: opts.alternatives,
  };
}

// ------------------------------------------------------------------ export / import

export function exportFeedback(records: FeedbackRecord[], exported: string): string {
  const out: FeedbackExport = { format: EXPORT_FORMAT, version: EXPORT_VERSION, exported, records };
  return JSON.stringify(out, null, 1);
}

const VERDICTS: Verdict[] = ['good', 'bad', 'corrected', 'preferred_A', 'preferred_B'];
const SCOPES: FeedbackScope[] = ['note', 'section', 'part'];

function isRecord(r: unknown): r is FeedbackRecord {
  if (!r || typeof r !== 'object') return false;
  const x = r as Record<string, unknown>;
  return (
    typeof x.id === 'string' &&
    typeof x.songHash === 'string' &&
    SCOPES.includes(x.scope as FeedbackScope) &&
    VERDICTS.includes(x.verdict as Verdict) &&
    typeof x.timestamp === 'string' &&
    typeof x.weightsVersion === 'string' &&
    !!x.meanFeatures &&
    typeof x.meanFeatures === 'object'
  );
}

/** Parses an exported file. Throws on the wrong format; skips malformed records and reports how many. */
export function parseFeedback(text: string): { records: FeedbackRecord[]; skipped: number } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Not a JSON file');
  }
  const d = data as Partial<FeedbackExport>;
  if (!d || d.format !== EXPORT_FORMAT || !Array.isArray(d.records)) throw new Error('Not a Tab Forge feedback file');
  if ((d.version ?? 0) > EXPORT_VERSION) throw new Error(`Feedback file version ${d.version} is newer than this app understands`);
  const records: FeedbackRecord[] = [];
  let skipped = 0;
  for (const r of d.records) {
    if (isRecord(r)) records.push({ ...r, kind: r.kind ?? inferKind(r) });
    else skipped++;
  }
  return { records, skipped };
}

function inferKind(r: FeedbackRecord): FeedbackKind {
  if (r.verdict === 'corrected') return 'correction';
  if (r.verdict === 'preferred_A' || r.verdict === 'preferred_B') return 'ab';
  return 'vote';
}

/** Records in chronological order (ties broken by id) so replays are deterministic. */
export function chronological(records: FeedbackRecord[]): FeedbackRecord[] {
  return [...records].sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
