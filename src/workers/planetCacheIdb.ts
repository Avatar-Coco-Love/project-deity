/**
 * IndexedDB implementation of {@link PlanetCacheStore} (M2-13), used inside the planet worker.
 * Database `deity-planet-cache`, object stores `planets` (records, out-of-line key), `meta`
 * (small LRU metadata, keyPath `key`) and, since version 2 (M3-14), `details` (terrain-detail
 * records, out-of-line key = the planet's key). Not unit-tested in node (no IndexedDB there); the cache logic
 * is tested through the store interface, and this adapter in the browser measurement.
 */

import type { PlanetCacheMeta, PlanetCacheRecord, PlanetCacheStore } from './planetCache';
import type { PlanetDetailCacheRecord } from './planetDetailCache';

export const PLANET_CACHE_DB = 'deity-planet-cache';
/** 2 since M3-14 (adds `details`; an upgrade from 1 keeps the stored planets). */
const DB_VERSION = 2;
const RECORDS = 'planets';
const META = 'meta';
const DETAILS = 'details';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Opens the cache database. Resolves to null when IndexedDB does not exist (node, some private
 * modes); rejects when opening fails or is blocked (the cache then treats it as unavailable).
 */
export function openPlanetCacheStore(
  factory?: IDBFactory | null,
): Promise<PlanetCacheStore | null> {
  return new Promise<IDBDatabase | null>((resolve, reject) => {
    // Reading `indexedDB` itself can throw (SecurityError in some sandboxed / private contexts).
    const idb = factory === undefined ? globalThis.indexedDB : factory;
    if (!idb) {
      resolve(null);
      return;
    }
    const open = idb.open(PLANET_CACHE_DB, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS);
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(DETAILS)) db.createObjectStore(DETAILS);
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('IndexedDB open failed'));
    open.onblocked = () => reject(new Error('IndexedDB open blocked'));
  }).then((db) => {
    if (!db) return null;
    // Another tab upgrading the schema: let it, this worker is short-lived.
    db.onversionchange = () => db.close();
    return createStore(db);
  });
}

function createStore(db: IDBDatabase): PlanetCacheStore {
  return {
    async get(key) {
      const tx = db.transaction(RECORDS, 'readonly');
      return (await request(tx.objectStore(RECORDS).get(key))) as PlanetCacheRecord | undefined;
    },
    async put(record, meta) {
      const tx = db.transaction([RECORDS, META], 'readwrite');
      tx.objectStore(RECORDS).put(record, record.key);
      tx.objectStore(META).put(meta);
      await done(tx);
    },
    async putMeta(meta) {
      const tx = db.transaction(META, 'readwrite');
      tx.objectStore(META).put(meta);
      await done(tx);
    },
    async delete(key) {
      const tx = db.transaction([RECORDS, META, DETAILS], 'readwrite');
      tx.objectStore(RECORDS).delete(key);
      tx.objectStore(META).delete(key);
      tx.objectStore(DETAILS).delete(key);
      await done(tx);
    },
    async listMeta() {
      const tx = db.transaction(META, 'readonly');
      return (await request(tx.objectStore(META).getAll())) as PlanetCacheMeta[];
    },
    async getDetail(key) {
      const tx = db.transaction(DETAILS, 'readonly');
      return (await request(tx.objectStore(DETAILS).get(key))) as
        PlanetDetailCacheRecord | undefined;
    },
    async putDetail(record) {
      // One transaction: the planet's metadata is checked and the detail written atomically.
      const tx = db.transaction([META, DETAILS], 'readwrite');
      const finished = done(tx);
      finished.catch(() => undefined); // still awaited below; avoids an unhandled rejection
      const meta: unknown = await request(tx.objectStore(META).get(record.key));
      if (meta !== undefined) tx.objectStore(DETAILS).put(record, record.key);
      await finished;
      return meta !== undefined;
    },
    async deleteDetail(key) {
      const tx = db.transaction(DETAILS, 'readwrite');
      tx.objectStore(DETAILS).delete(key);
      await done(tx);
    },
  };
}
