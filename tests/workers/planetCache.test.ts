import { describe, expect, it, vi } from 'vitest';
import {
  PLANET_CACHE_MAX_PLANETS,
  PLANET_CACHE_STORES_GRID,
  PlanetCache,
  type PlanetCacheMeta,
  type PlanetCacheRecord,
  type PlanetCacheStore,
  checksumWords,
  packPlanetCacheRecord,
  planetCacheKey,
  sealPlanetCacheRecord,
  unpackPlanetCacheRecord,
} from '../../src/workers/planetCache';
import { openPlanetCacheStore } from '../../src/workers/planetCacheIdb';
import { BACKGROUND_TIMEOUT_MS, requestPlanet } from '../../src/workers/planetClient';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from '../../src/workers/planetProtocol';
import {
  CACHE_LOAD_STAGE,
  CACHE_LOOKUP_TIMEOUT_MS,
  type PlanetHandlerDeps,
  handlePlanetRequest,
} from '../../src/workers/planetWorkerHandler';
import {
  PLANET_FIELD_NAMES,
  PLANET_GEN_VERSION,
  type PlanetData,
  createPlanetView,
  generatePlanet,
  hashPlanetField,
  planetTransferables,
} from '../../src/world/planet';
import { PlanetGrid } from '../../src/world/planetGrid';

/** In-memory {@link PlanetCacheStore}; clones on the way in and out, like IndexedDB. */
class MemoryStore implements PlanetCacheStore {
  readonly records = new Map<string, PlanetCacheRecord>();
  readonly meta = new Map<string, PlanetCacheMeta>();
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
    return Promise.resolve();
  }
  listMeta(): Promise<PlanetCacheMeta[]> {
    return Promise.resolve([...this.meta.values()].map((m) => ({ ...m })));
  }
}

const N = 16;
const planets = new Map<string, PlanetData>();
function planet(seed: number | string = 'deity', gridN = N): PlanetData {
  const k = `${typeof seed}:${String(seed)}:${gridN}`;
  let p = planets.get(k);
  if (!p) {
    p = generatePlanet(seed, { gridN });
    planets.set(k, p);
  }
  return p;
}

function fieldHashes(data: PlanetData): number[] {
  return PLANET_FIELD_NAMES.map((name) => hashPlanetField(data.fields[name]));
}

function quiet(): { warn: (m: string) => void; warnings: string[] } {
  const warnings: string[] = [];
  return { warn: (m) => warnings.push(m), warnings };
}

describe('planet cache record', () => {
  it.each([true, false])(
    'round trips bit-identically to freshly generated data (grid stored: %s)',
    (withGrid) => {
      expect(PLANET_CACHE_STORES_GRID).toBe(true);
      const fresh = planet();
      const record = sealPlanetCacheRecord(packPlanetCacheRecord(fresh, withGrid));
      const back = unpackPlanetCacheRecord(structuredClone(record), 'deity', N);
      if (typeof back === 'string') throw new Error(back);
      expect(fieldHashes(back)).toEqual(fieldHashes(fresh));
      expect(back.version).toBe(PLANET_GEN_VERSION);
      expect(back.cellCount).toBe(fresh.cellCount);
      // Stored, or rebuilt deterministically from gridN: identical either way.
      for (const k of ['centers', 'areas', 'neighbours', 'edgeTau'] as const) {
        expect(back.grid[k]).toEqual(fresh.grid[k]);
      }
      expect(() => PlanetGrid.fromBuffers(back.grid)).not.toThrow();
      // The planet view accepts it as current data.
      expect(createPlanetView(back).data.version).toBe(PLANET_GEN_VERSION);
    },
  );

  it('copies the fields, so the source may be transferred afterwards', () => {
    const fresh = generatePlanet('copy', { gridN: 4 });
    const before = fieldHashes(fresh);
    const record = sealPlanetCacheRecord(packPlanetCacheRecord(fresh));
    structuredClone(fresh, { transfer: planetTransferables(fresh) }); // detaches `fresh`
    const back = unpackPlanetCacheRecord(record, 'copy', 4);
    if (typeof back === 'string') throw new Error(back);
    expect(fieldHashes(back)).toEqual(before);
  });

  it('keys by version, grid size and seed (number vs string seeds differ)', () => {
    const keys = new Set([
      planetCacheKey('deity', 128),
      planetCacheKey('deity', 64),
      planetCacheKey('deity', 128, PLANET_GEN_VERSION + 1),
      planetCacheKey(1, 128),
      planetCacheKey('1', 128),
    ]);
    expect(keys.size).toBe(5);
  });

  it('rejects mismatched or corrupt records with a reason', () => {
    const good = sealPlanetCacheRecord(packPlanetCacheRecord(planet()));
    const bad = (patch: Partial<PlanetCacheRecord>): unknown => ({ ...good, ...patch });
    const flipped = good.buffer.slice(0);
    const bytes = new Uint8Array(flipped);
    bytes[1234] = (bytes[1234] as number) ^ 1;
    const cases: unknown[] = [
      null,
      'x',
      bad({ format: 99 }),
      bad({ version: PLANET_GEN_VERSION - 1 }),
      bad({ seed: 'other' }),
      bad({ gridN: 8 }),
      bad({ cellCount: 7 }),
      bad({ buffer: flipped }),
      bad({ buffer: good.buffer.slice(0, 1024) }),
      bad({ checksum: (good.checksum + 1) >>> 0 }),
      bad({ fields: good.fields.slice(1) }),
      bad({ fields: good.fields.map((f, i) => (i === 0 ? { ...f, name: 'nope' } : f)) }),
      bad({ fields: good.fields.map((f, i) => (i === 0 ? { ...f, array: 'u8' } : f)) }),
      bad({ fields: good.fields.map((f, i) => (i === 2 ? { ...f, offset: 3 } : f)) }),
      bad({
        fields: good.fields.map((f) => (f.name === 'grid.neighbours' ? { ...f, length: 5 } : f)),
      }),
      bad({ fields: good.fields.slice(0, -1) }),
    ];
    for (const c of cases) expect(typeof unpackPlanetCacheRecord(c, 'deity', N)).toBe('string');
    expect(typeof unpackPlanetCacheRecord(good, 'deity', N)).toBe('object');
  });

  it('checksum sees every word', () => {
    const a = new Uint32Array([1, 2, 3, 4]);
    const b = new Uint32Array([1, 2, 3, 5]);
    const c = new Uint32Array([2, 1, 3, 4]);
    expect(checksumWords(a.buffer)).not.toBe(checksumWords(b.buffer));
    expect(checksumWords(a.buffer)).not.toBe(checksumWords(c.buffer));
  });
});

describe('PlanetCache', () => {
  it('misses, then hits after a save with identical data', async () => {
    const store = new MemoryStore();
    const cache = new PlanetCache(store, quiet());
    expect(await cache.load('deity', N)).toBeNull();
    await cache.save(packPlanetCacheRecord(planet()));
    const hit = await cache.load('deity', N);
    expect(hit).not.toBeNull();
    expect(fieldHashes(hit as PlanetData)).toEqual(fieldHashes(planet()));
    expect(await cache.load('deity', N * 2)).toBeNull();
    expect(await cache.load('other', N)).toBeNull();
  });

  it('treats a stale generation version as a miss and cleans old versions up on save', async () => {
    const store = new MemoryStore();
    const q = quiet();
    const cache = new PlanetCache(store, q);
    const old = { ...packPlanetCacheRecord(planet()), version: PLANET_GEN_VERSION - 1 };
    const oldKey = planetCacheKey('deity', N, PLANET_GEN_VERSION - 1);
    await store.put(sealPlanetCacheRecord({ ...old, key: oldKey }), {
      key: oldKey,
      version: PLANET_GEN_VERSION - 1,
      lastUsed: 1,
      bytes: 1,
    });
    // A record of the old version under the current key (e.g. a format bug) is a miss too.
    const key = planetCacheKey('deity', N);
    await store.put(sealPlanetCacheRecord({ ...old, key }), {
      key,
      version: PLANET_GEN_VERSION,
      lastUsed: 1,
      bytes: 1,
    });
    expect(await cache.load('deity', N)).toBeNull();
    expect(store.records.has(key)).toBe(false);
    await cache.save(packPlanetCacheRecord(planet()));
    expect([...store.meta.keys()]).toEqual([key]);
    expect([...store.records.keys()]).toEqual([key]);
    expect(q.warnings.some((w) => w.includes('version'))).toBe(true);
  });

  it('discards a corrupt record and regenerates (miss), without throwing', async () => {
    const store = new MemoryStore();
    const q = quiet();
    const cache = new PlanetCache(store, q);
    await cache.save(packPlanetCacheRecord(planet()));
    const key = planetCacheKey('deity', N);
    const rec = store.records.get(key) as PlanetCacheRecord;
    new Float32Array(rec.buffer)[10] = 12345;
    expect(await cache.load('deity', N)).toBeNull();
    expect(store.records.has(key)).toBe(false);
    expect(store.meta.has(key)).toBe(false);
    expect(q.warnings.join()).toContain('checksum');
    // Garbage under the key.
    store.records.set(key, { nonsense: true } as unknown as PlanetCacheRecord);
    expect(await cache.load('deity', N)).toBeNull();
  });

  it('keeps at most maxPlanets, evicting the least recently used', async () => {
    const store = new MemoryStore();
    let t = 0;
    const cache = new PlanetCache(store, { ...quiet(), now: () => ++t });
    expect(PLANET_CACHE_MAX_PLANETS).toBe(3);
    const seeds = ['a', 'b', 'c', 'd'];
    const recs = seeds.map((s) => packPlanetCacheRecord(generatePlanet(s, { gridN: 4 })));
    for (const r of recs.slice(0, 3)) await cache.save(r);
    await cache.touch('a', 4); // order now b, c, a
    await cache.save(recs[3] as PlanetCacheRecord); // evicts b
    const kept = (k: string): boolean => store.records.has(planetCacheKey(k, 4));
    expect(seeds.map(kept)).toEqual([true, false, true, true]);
    expect(store.meta.size).toBe(3);
    // Re-saving an existing key does not evict anything else.
    await cache.save(recs[2] as PlanetCacheRecord);
    expect(store.records.size).toBe(3);
    expect(await cache.load('a', 4)).not.toBeNull();
  });

  it('falls back silently when the store fails or is unavailable', async () => {
    const fail = (): Promise<never> => Promise.reject(new Error('QuotaExceededError'));
    const broken: PlanetCacheStore = {
      get: fail,
      put: fail,
      putMeta: fail,
      delete: fail,
      listMeta: fail,
    };
    const rec = packPlanetCacheRecord(planet());
    for (const store of [
      broken,
      null,
      Promise.reject(new Error('blocked')),
      Promise.resolve(null),
    ]) {
      const q = quiet();
      const cache = new PlanetCache(store, q);
      expect(await cache.load('deity', N)).toBeNull();
      await expect(cache.save(rec)).resolves.toBeUndefined();
      await expect(cache.touch('deity', N)).resolves.toBeUndefined();
      expect(q.warnings.length).toBeLessThanOrEqual(3);
    }
    // put failing after the eviction step (quota): nothing stored, no throw.
    const store = new MemoryStore();
    store.put = fail;
    const cache = new PlanetCache(store, quiet());
    await cache.save(rec);
    expect(store.records.size).toBe(0);
  });

  it('IndexedDB adapter reports no store where IndexedDB does not exist (node)', async () => {
    expect(await openPlanetCacheStore()).toBeNull();
    expect(await openPlanetCacheStore(null)).toBeNull();
  });
});

describe('planet worker handler with the cache', () => {
  function run(
    req: PlanetWorkerRequest,
    deps: PlanetHandlerDeps,
  ): Promise<{ msgs: PlanetWorkerResponse[]; done: Promise<void> }> {
    const msgs: PlanetWorkerResponse[] = [];
    const done = handlePlanetRequest(req, (m) => msgs.push(m), deps);
    return Promise.resolve({ msgs, done });
  }

  function cacheDeps(store: MemoryStore): PlanetHandlerDeps & { calls: number } {
    const d = {
      calls: 0,
      generate: (seed: number | string, o: Parameters<typeof generatePlanet>[1]) => {
        d.calls++;
        return generatePlanet(seed, o);
      },
      transferables: planetTransferables,
      now: () => 0,
      cache: new PlanetCache(store, quiet()),
      pack: packPlanetCacheRecord,
    };
    return d;
  }

  it('generates and stores on a miss, then a hit skips generation', async () => {
    const store = new MemoryStore();
    const deps = cacheDeps(store);
    const req = { type: 'generate', requestId: 1, seed: 'deity', gridN: N } as const;
    const first = await run(req, deps);
    await first.done;
    expect(deps.calls).toBe(1);
    const done1 = first.msgs.find((m) => m.type === 'done');
    expect(done1).toMatchObject({ background: true });
    expect(done1 && 'fromCache' in done1).toBe(false);
    expect(first.msgs.at(-1)).toEqual({ type: 'idle', requestId: 1 });
    expect(store.records.has(planetCacheKey('deity', N))).toBe(true);

    const second = await run({ ...req, requestId: 2 }, deps);
    await second.done;
    expect(deps.calls).toBe(1);
    expect(second.msgs.map((m) => m.type)).toEqual(['progress', 'done', 'idle']);
    expect(second.msgs[0]).toMatchObject({ stage: CACHE_LOAD_STAGE, overall: 1 });
    const done2 = second.msgs[1];
    if (done2?.type !== 'done') throw new Error('no done');
    expect(done2).toMatchObject({ fromCache: true, background: true, requestId: 2 });
    expect(fieldHashes(done2.data)).toEqual(fieldHashes(planet()));
  });

  it('`cache: false` neither reads nor writes the cache', async () => {
    const store = new MemoryStore();
    const deps = cacheDeps(store);
    await deps.cache?.save(packPlanetCacheRecord(planet()));
    const { msgs, done } = await run(
      { type: 'generate', requestId: 3, seed: 'other', gridN: 4, cache: false },
      deps,
    );
    await done;
    expect(deps.calls).toBe(1);
    expect(msgs.at(-1)?.type).toBe('done');
    expect(msgs.at(-1)).not.toHaveProperty('background');
    expect(store.records.size).toBe(1);
  });

  it('generates when the cache lookup hangs', async () => {
    vi.useFakeTimers();
    try {
      const deps = cacheDeps(new MemoryStore());
      deps.cache = {
        load: () => new Promise(() => undefined),
        save: () => Promise.resolve(),
        touch: () => Promise.resolve(),
      };
      const { msgs, done } = await run(
        { type: 'generate', requestId: 4, seed: 'x', gridN: 4 },
        deps,
      );
      await vi.advanceTimersByTimeAsync(CACHE_LOOKUP_TIMEOUT_MS + 1);
      await done;
      expect(deps.calls).toBe(1);
      expect(msgs.some((m) => m.type === 'done')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('client resolves on done and terminates the worker once it is idle', async () => {
    const store = new MemoryStore();
    const deps = cacheDeps(store);
    let terminated = false;
    let resolveIdle: () => void = () => undefined;
    const idle = new Promise<void>((r) => (resolveIdle = r));
    const worker = {
      onmessage: null as ((e: MessageEvent<PlanetWorkerResponse>) => void) | null,
      onerror: null,
      postMessage(req: PlanetWorkerRequest) {
        void handlePlanetRequest(
          req,
          (msg, transfer) => {
            const cloned = structuredClone(msg, { transfer: (transfer ?? []) as Transferable[] });
            worker.onmessage?.({ data: cloned } as MessageEvent<PlanetWorkerResponse>);
            if (msg.type === 'idle') resolveIdle();
          },
          deps,
        );
      },
      terminate() {
        terminated = true;
      },
    };
    expect(BACKGROUND_TIMEOUT_MS).toBeGreaterThan(CACHE_LOOKUP_TIMEOUT_MS);
    const result = await requestPlanet('deity', { gridN: N, createWorker: () => worker });
    expect(result.fromCache).toBe(false);
    await idle;
    expect(terminated).toBe(true);
    const again = await requestPlanet('deity', { gridN: N, createWorker: () => worker });
    expect(again.fromCache).toBe(true);
    expect(fieldHashes(again.data)).toEqual(fieldHashes(planet()));
  });
});
