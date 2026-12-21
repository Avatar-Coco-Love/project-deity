import type {
  PlanetCacheMeta,
  PlanetCacheRecord,
  PlanetCacheStore,
} from '../../src/workers/planetCache';
import type { PlanetDetailCacheRecord } from '../../src/workers/planetDetailCache';

/**
 * In-memory {@link PlanetCacheStore} (the tests' fake IndexedDB); clones on the way in and out,
 * like IndexedDB, and keeps a detail only while its planet's metadata exists (like the adapter's
 * one-transaction `putDetail`).
 */
export class MemoryStore implements PlanetCacheStore {
  readonly records = new Map<string, PlanetCacheRecord>();
  readonly meta = new Map<string, PlanetCacheMeta>();
  readonly details = new Map<string, PlanetDetailCacheRecord>();
  get(key: string): Promise<PlanetCacheRecord | undefined> {
    const r = this.records.get(key);
    return Promise.resolve(r === undefined ? undefined : structuredClone(r));
  }
  put(record: PlanetCacheRecord, meta: PlanetCacheMeta): Promise<void> {
    this.records.set(record.key, structuredClone(record));
    this.meta.set(meta.key, { ...meta });
    return Promise.resolve();
  }
  putMeta(meta: PlanetCacheMeta): Promise<void> {
    this.meta.set(meta.key, { ...meta });
    return Promise.resolve();
  }
  delete(key: string): Promise<void> {
    this.records.delete(key);
    this.meta.delete(key);
    this.details.delete(key);
    return Promise.resolve();
  }
  listMeta(): Promise<PlanetCacheMeta[]> {
    return Promise.resolve([...this.meta.values()].map((m) => ({ ...m })));
  }
  getDetail(key: string): Promise<PlanetDetailCacheRecord | undefined> {
    const r = this.details.get(key);
    return Promise.resolve(r === undefined ? undefined : structuredClone(r));
  }
  putDetail(record: PlanetDetailCacheRecord): Promise<boolean> {
    if (!this.meta.has(record.key)) return Promise.resolve(false);
    this.details.set(record.key, structuredClone(record));
    return Promise.resolve(true);
  }
  deleteDetail(key: string): Promise<void> {
    this.details.delete(key);
    return Promise.resolve();
  }
}
