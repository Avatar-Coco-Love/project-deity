import { describe, expect, it } from 'vitest';
import { PlanetCache, packPlanetCacheRecord, planetCacheKey } from '../../src/workers/planetCache';
import {
  PLANET_DETAIL_CACHE_FORMAT,
  type PlanetDetailCacheRecord,
  PlanetDetailCache,
  packPlanetDetailRecord,
  planetDetailCodeVersion,
  sealPlanetDetailRecord,
  unpackPlanetDetailRecord,
  withPlanetFields,
} from '../../src/workers/planetDetailCache';
import { requestPlanet } from '../../src/workers/planetClient';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from '../../src/workers/planetProtocol';
import { type PlanetHandlerDeps, handlePlanetRequest } from '../../src/workers/planetWorkerHandler';
import { type PlanetData, generatePlanet, planetTransferables } from '../../src/world/planet';
import {
  type PlanetDetailData,
  planetDetailDataFor,
  planetDetailTransferables,
} from '../../src/world/planetTerrain';
import { MemoryStore } from './memoryStore';

const N = 16;
const V1 = 'planetWorker-AbCd1234.js';
const V2 = 'planetWorker-ZyXw9876.js';
let cachedPlanet: PlanetData | null = null;
const planet = (): PlanetData => (cachedPlanet ??= generatePlanet('deity', { gridN: N }));
const detailOf = (data: PlanetData): PlanetDetailData => {
  const d = planetDetailDataFor(data);
  if (!d) throw new Error('no detail');
  return d;
};

/** Every typed array of a detail as bytes, by name (rivers flattened), for exact comparisons. */
function detailBytes(d: PlanetDetailData): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  const add = (name: string, a: ArrayBufferView): void => {
    out[name] = [...new Uint8Array(a.buffer, a.byteOffset, a.byteLength)];
  };
  for (const [k, v] of Object.entries(d)) if (ArrayBuffer.isView(v)) add(k, v);
  for (const [k, v] of Object.entries(d.rivers)) {
    if (ArrayBuffer.isView(v)) add(`rivers.${k}`, v);
    else out[`rivers.${k}`] = [v as number];
  }
  return out;
}

function quiet(): { warn: (m: string) => void; info: (m: string) => void; logs: string[] } {
  const logs: string[] = [];
  return { warn: (m) => logs.push(m), info: (m) => logs.push(m), logs };
}

describe('terrain-detail code version (M3-14)', () => {
  it('is the hashed worker bundle name in production builds', () => {
    const v = planetDetailCodeVersion(`https://x.github.io/project-deity/assets/${V1}`);
    expect(v).toBe(V1);
    expect(planetDetailCodeVersion(`https://x.github.io/project-deity/assets/${V2}`)).not.toBe(v);
  });

  it('is null (no detail caching) on the dev server, in tests and for unhashed names', () => {
    expect(planetDetailCodeVersion(`https://x.io/assets/${V1}`, true)).toBeNull();
    expect(
      planetDetailCodeVersion(
        'http://localhost:5173/project-deity/src/workers/planetWorker.ts?worker_file&type=module',
      ),
    ).toBeNull();
    expect(planetDetailCodeVersion('http://localhost/assets/planetWorker.js')).toBeNull();
    expect(planetDetailCodeVersion(undefined)).toBeNull();
    expect(planetDetailCodeVersion('not a url')).toBeNull();
  });
});

describe('terrain-detail cache record', () => {
  it('round trips bit-identically, with biome and uplift from the planet', () => {
    const data = planet();
    const detail = detailOf(data);
    const record = sealPlanetDetailRecord(packPlanetDetailRecord(detail, data), V1);
    expect(record.format).toBe(PLANET_DETAIL_CACHE_FORMAT);
    const back = unpackPlanetDetailRecord(
      structuredClone(record),
      planetCacheKey('deity', N),
      data.cellCount,
      V1,
    );
    if (typeof back === 'string') throw new Error(back);
    const full = withPlanetFields(back, data);
    expect(detailBytes(full)).toEqual(detailBytes(detail));
    expect(full.biome).toBe(data.fields.biome);
    expect(full.uplift).toBe(data.fields.uplift);
    // Views into the record's one buffer: a single transferable besides the planet's fields.
    expect(back.correction.buffer).toBe(back.rivers.bucketSegs.buffer);
    expect(planetDetailTransferables(full)).toContain(back.correction.buffer);
  });

  it('copies the arrays, so the detail may be transferred afterwards', () => {
    const data = generatePlanet('copy', { gridN: 8 });
    const detail = detailOf(data);
    const before = detailBytes(detail);
    const record = sealPlanetDetailRecord(packPlanetDetailRecord(detail, data), V1);
    structuredClone(detail, { transfer: planetDetailTransferables(detail) }); // detaches `detail`
    const back = unpackPlanetDetailRecord(record, planetCacheKey('copy', 8), data.cellCount, V1);
    if (typeof back === 'string') throw new Error(back);
    // `data`'s biome and uplift went with the transfer: attach a regenerated planet's.
    expect(detailBytes(withPlanetFields(back, generatePlanet('copy', { gridN: 8 })))).toEqual(
      before,
    );
  });

  it('rejects another code version, key or a corrupt record with a reason', () => {
    const data = planet();
    const key = planetCacheKey('deity', N);
    const good = sealPlanetDetailRecord(packPlanetDetailRecord(detailOf(data), data), V1);
    const bad = (patch: Partial<PlanetDetailCacheRecord>): unknown => ({ ...good, ...patch });
    const flipped = good.buffer.slice(0);
    const bytes = new Uint8Array(flipped);
    bytes[777] = (bytes[777] as number) ^ 1;
    const cases: unknown[] = [
      null,
      bad({ format: 99 }),
      bad({ codeVersion: V2 }),
      bad({ codeVersion: '' }),
      bad({ key: planetCacheKey('deity', N, 1) }),
      bad({ cellCount: 7 }),
      bad({ nodeCount: good.nodeCount + 1 }),
      bad({ segmentCount: -1 }),
      bad({ bucketEntries: good.bucketEntries + 1 }),
      bad({ seasons: !good.seasons }),
      bad({ buffer: flipped }),
      bad({ buffer: good.buffer.slice(0, 4096) }),
      bad({ checksum: (good.checksum + 1) >>> 0 }),
      bad({ arrays: good.arrays.slice(1) }),
      bad({ arrays: good.arrays.map((a, i) => (i === 3 ? { ...a, name: 'x' } : a)) }),
      bad({ arrays: good.arrays.map((a, i) => (i === 3 ? { ...a, array: 'f64' } : a)) }),
      bad({ arrays: good.arrays.map((a, i) => (i === 3 ? { ...a, offset: 4 } : a)) }),
    ];
    for (const c of cases) {
      expect(typeof unpackPlanetDetailRecord(c, key, data.cellCount, V1)).toBe('string');
    }
    expect(typeof unpackPlanetDetailRecord(good, key, data.cellCount, V2)).toBe('string');
    expect(typeof unpackPlanetDetailRecord(good, key, data.cellCount, V1)).toBe('object');
  });
});

describe('PlanetDetailCache', () => {
  it('stores a detail only with its planet, hits, and invalidates on a new code version', async () => {
    const store = new MemoryStore();
    const data = planet();
    const detail = detailOf(data);
    const key = planetCacheKey('deity', N);
    const q = quiet();
    const v1 = new PlanetDetailCache(store, V1, q);
    expect(await v1.load('deity', N)).toBeNull();
    // No planet record yet: the detail is not kept (no orphans).
    await v1.save(packPlanetDetailRecord(detail, data));
    expect(store.details.size).toBe(0);
    await new PlanetCache(store, q).save(packPlanetCacheRecord(data));
    await v1.save(packPlanetDetailRecord(detail, data));
    expect(store.details.get(key)?.codeVersion).toBe(V1);
    const hit = await v1.load('deity', N);
    if (!hit) throw new Error('miss');
    expect(detailBytes(withPlanetFields(hit, data))).toEqual(detailBytes(detail));

    // New code (another bundle hash): a miss, and the stale record is dropped.
    const v2 = new PlanetDetailCache(store, V2, q);
    expect(await v2.load('deity', N)).toBeNull();
    expect(store.details.has(key)).toBe(false);
    await v2.save(packPlanetDetailRecord(detail, data));
    expect(await v2.load('deity', N)).not.toBeNull();
    expect(await v1.load('deity', N)).toBeNull();
  });

  it('goes with its planet (deleted, evicted or a stale generation version)', async () => {
    const store = new MemoryStore();
    const q = quiet();
    let t = 0;
    const cache = new PlanetCache(store, { ...q, now: () => ++t, maxPlanets: 1 });
    const details = new PlanetDetailCache(store, V1, q);
    const a = generatePlanet('a', { gridN: 4 });
    const b = generatePlanet('b', { gridN: 4 });
    await cache.save(packPlanetCacheRecord(a));
    await details.save(packPlanetDetailRecord(detailOf(a), a));
    expect(store.details.has(planetCacheKey('a', 4))).toBe(true);
    await cache.save(packPlanetCacheRecord(b)); // evicts a
    expect(store.details.has(planetCacheKey('a', 4))).toBe(false);
    expect(await details.load('a', 4)).toBeNull();
  });

  it('falls back silently when the store fails or is unavailable', async () => {
    const fail = (): Promise<never> => Promise.reject(new Error('QuotaExceededError'));
    const store = new MemoryStore();
    store.getDetail = fail;
    store.putDetail = fail;
    const rec = packPlanetDetailRecord(detailOf(planet()), planet());
    for (const s of [store, null, Promise.reject(new Error('blocked')), Promise.resolve(null)]) {
      const q = quiet();
      const cache = new PlanetDetailCache(s, V1, q);
      expect(await cache.load('deity', N)).toBeNull();
      await expect(cache.save(rec)).resolves.toBeUndefined();
      expect(q.logs.length).toBeLessThanOrEqual(2);
    }
  });
});

describe('planet worker handler with the detail cache', () => {
  function deps(
    store: MemoryStore,
    version: string | null,
  ): PlanetHandlerDeps & { derived: number } {
    const d = {
      derived: 0,
      generate: generatePlanet,
      transferables: planetTransferables,
      detailTransferables: planetDetailTransferables,
      now: () => 0,
      detail: (data: PlanetData) => {
        d.derived++;
        return planetDetailDataFor(data);
      },
      cache: new PlanetCache(store, quiet()),
      pack: packPlanetCacheRecord,
      ...(version
        ? {
            detailCache: new PlanetDetailCache(store, version, quiet()),
            packDetail: packPlanetDetailRecord,
          }
        : {}),
    };
    return d;
  }

  async function run(
    req: PlanetWorkerRequest,
    d: PlanetHandlerDeps,
  ): Promise<PlanetWorkerResponse[]> {
    const msgs: PlanetWorkerResponse[] = [];
    // Deliver like postMessage: transfer (detaches the worker's copies) and clone.
    await handlePlanetRequest(
      req,
      (m, transfer) =>
        msgs.push(structuredClone(m, { transfer: (transfer ?? []) as Transferable[] })),
      d,
    );
    return msgs;
  }
  const doneOf = (msgs: PlanetWorkerResponse[]) => {
    const m = msgs.find((x) => x.type === 'done');
    if (m?.type !== 'done' || !m.detail) throw new Error('no done with detail');
    return m;
  };
  const req = { type: 'generate', requestId: 1, seed: 'deity', gridN: N } as const;

  it('stores the detail on a miss and skips the derivation on a hit (identical detail)', async () => {
    const store = new MemoryStore();
    const d = deps(store, V1);
    const ref = detailBytes(detailOf(planet()));
    const first = doneOf(await run(req, d));
    expect(d.derived).toBe(1);
    expect(first.detailFromCache).toBeUndefined();
    expect(store.details.get(planetCacheKey('deity', N))?.codeVersion).toBe(V1);
    const second = doneOf(await run({ ...req, requestId: 2 }, d));
    expect(d.derived).toBe(1);
    expect(second).toMatchObject({ fromCache: true, detailFromCache: true });
    expect(detailBytes(second.detail as PlanetDetailData)).toEqual(ref);
    expect(detailBytes(first.detail as PlanetDetailData)).toEqual(ref);
  });

  it('re-derives and re-stores the detail after a code change, keeping the planet', async () => {
    const store = new MemoryStore();
    await run(req, deps(store, V1));
    const d2 = deps(store, V2);
    let generated = 0;
    d2.generate = (s, o) => {
      generated++;
      return generatePlanet(s, o);
    };
    const hit = doneOf(await run({ ...req, requestId: 2 }, d2));
    expect(generated).toBe(0);
    expect(hit.fromCache).toBe(true);
    expect(hit.detailFromCache).toBeUndefined();
    expect(d2.derived).toBe(1);
    expect(store.details.get(planetCacheKey('deity', N))?.codeVersion).toBe(V2);
    const again = doneOf(await run({ ...req, requestId: 3 }, d2));
    expect(again.detailFromCache).toBe(true);
    expect(d2.derived).toBe(1);
    expect(detailBytes(again.detail as PlanetDetailData)).toEqual(detailBytes(detailOf(planet())));
  });

  it('derives every time without a code version (dev server), as before', async () => {
    const store = new MemoryStore();
    const d = deps(store, null);
    await run(req, d);
    const hit = doneOf(await run({ ...req, requestId: 2 }, d));
    expect(hit.fromCache).toBe(true);
    expect(hit.detailFromCache).toBeUndefined();
    expect(d.derived).toBe(2);
    expect(store.details.size).toBe(0);
  });

  it('client reports detailFromCache', async () => {
    const store = new MemoryStore();
    const d = deps(store, V1);
    const worker = {
      onmessage: null as ((e: MessageEvent<PlanetWorkerResponse>) => void) | null,
      onerror: null,
      postMessage(r: PlanetWorkerRequest) {
        void handlePlanetRequest(
          r,
          (msg, transfer) => {
            const data = structuredClone(msg, { transfer: (transfer ?? []) as Transferable[] });
            worker.onmessage?.({ data } as MessageEvent<PlanetWorkerResponse>);
          },
          d,
        );
      },
      terminate: () => undefined,
    };
    const first = await requestPlanet('deity', { gridN: N, createWorker: () => worker });
    expect(first.detailFromCache).toBe(false);
    // Let the background writes finish.
    await new Promise((r) => setTimeout(r, 50));
    const second = await requestPlanet('deity', { gridN: N, createWorker: () => worker });
    expect(second).toMatchObject({ fromCache: true, detailFromCache: true });
    expect(second.detail).not.toBeNull();
  });
});
