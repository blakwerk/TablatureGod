// Local feedback storage (roadmap 5.10): IndexedDB in the browser, an in-memory store where it is missing.
// Two stores: `feedback` (the append-mostly log the tuner reads) and `sessions` (per-song state restored on reopen).
import type { PartLabel } from '../types';
import type { FeedbackRecord } from './records';

export interface SongSession {
  songHash: string;
  fileName: string;
  corrections: Record<string, PartLabel>;
  restored: string[];
  /** Current vote per key ("section:<id>" or "part:<label>"), mirrors the vote records. */
  votes: Record<string, 'good' | 'bad'>;
  updated: string;
}

export interface FeedbackBackend {
  put(r: FeedbackRecord): Promise<void>;
  putMany(rs: FeedbackRecord[]): Promise<void>;
  delete(id: string): Promise<void>;
  all(): Promise<FeedbackRecord[]>;
  clear(): Promise<void>;
  getSession(hash: string): Promise<SongSession | undefined>;
  putSession(s: SongSession): Promise<void>;
}

const DB_NAME = 'tabforge';
const DB_VERSION = 1;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class IdbBackend implements FeedbackBackend {
  private db: Promise<IDBDatabase>;
  constructor(factory: IDBFactory = indexedDB, name = DB_NAME) {
    this.db = new Promise((resolve, reject) => {
      const open = factory.open(name, DB_VERSION);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('feedback')) db.createObjectStore('feedback', { keyPath: 'id' }).createIndex('songHash', 'songHash');
        if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'songHash' });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }
  private async tx(store: string, mode: IDBTransactionMode) {
    return (await this.db).transaction(store, mode).objectStore(store);
  }
  private done(s: IDBObjectStore): Promise<void> {
    return new Promise((resolve, reject) => {
      s.transaction.oncomplete = () => resolve();
      s.transaction.onerror = () => reject(s.transaction.error);
      s.transaction.onabort = () => reject(s.transaction.error);
    });
  }
  async put(r: FeedbackRecord) {
    const s = await this.tx('feedback', 'readwrite');
    s.put(r);
    await this.done(s);
  }
  async putMany(rs: FeedbackRecord[]) {
    const s = await this.tx('feedback', 'readwrite');
    for (const r of rs) s.put(r);
    await this.done(s);
  }
  async delete(id: string) {
    const s = await this.tx('feedback', 'readwrite');
    s.delete(id);
    await this.done(s);
  }
  async all() {
    return req((await this.tx('feedback', 'readonly')).getAll() as IDBRequest<FeedbackRecord[]>);
  }
  async clear() {
    for (const name of ['feedback', 'sessions']) {
      const s = await this.tx(name, 'readwrite');
      s.clear();
      await this.done(s);
    }
  }
  async getSession(hash: string) {
    return req((await this.tx('sessions', 'readonly')).get(hash) as IDBRequest<SongSession | undefined>);
  }
  async putSession(sess: SongSession) {
    const s = await this.tx('sessions', 'readwrite');
    s.put(sess);
    await this.done(s);
  }
}

export class MemoryBackend implements FeedbackBackend {
  private records = new Map<string, FeedbackRecord>();
  private sessions = new Map<string, SongSession>();
  async put(r: FeedbackRecord) {
    this.records.set(r.id, structuredClone(r));
  }
  async putMany(rs: FeedbackRecord[]) {
    for (const r of rs) await this.put(r);
  }
  async delete(id: string) {
    this.records.delete(id);
  }
  async all() {
    return [...this.records.values()].map((r) => structuredClone(r));
  }
  async clear() {
    this.records.clear();
    this.sessions.clear();
  }
  async getSession(hash: string) {
    const s = this.sessions.get(hash);
    return s && structuredClone(s);
  }
  async putSession(s: SongSession) {
    this.sessions.set(s.songHash, structuredClone(s));
  }
}

/** Feedback store with import de-duplication by record id. */
export class FeedbackStore {
  constructor(readonly backend: FeedbackBackend) {}

  static open(): FeedbackStore {
    try {
      if (typeof indexedDB !== 'undefined') return new FeedbackStore(new IdbBackend());
    } catch {
      /* private mode etc. */
    }
    return new FeedbackStore(new MemoryBackend());
  }

  add(r: FeedbackRecord) {
    return this.backend.put(r);
  }
  remove(id: string) {
    return this.backend.delete(id);
  }
  all() {
    return this.backend.all();
  }
  async forSong(hash: string) {
    return (await this.backend.all()).filter((r) => r.songHash === hash);
  }
  clear() {
    return this.backend.clear();
  }
  getSession(hash: string) {
    return this.backend.getSession(hash);
  }
  putSession(s: SongSession) {
    return this.backend.putSession(s);
  }
  /** Adds records whose id is not stored yet. Returns how many were added. */
  async importRecords(rs: FeedbackRecord[]): Promise<number> {
    const have = new Set((await this.backend.all()).map((r) => r.id));
    const fresh = rs.filter((r) => !have.has(r.id));
    await this.backend.putMany(fresh);
    return fresh.length;
  }
}
