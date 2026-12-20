/**
 * Planet cache (M2-13): keeps generated `PlanetData` between visits so returning to a seed skips
 * generation. Generation stays the source of truth: a record is only used when its version, seed,
 * grid size, field layout and checksum all match; anything else is discarded and regenerated.
 *
 * Storage goes through {@link PlanetCacheStore} (IndexedDB in the planet worker,
 * `planetCacheIdb.ts`; an in-memory fake in tests). Every store failure falls back to plain
 * generation (`console.warn` at most). See docs/ARCHITECTURE.md, "Planet generation", "Planet cache".
 */

import {
  PLANET_FIELD_INFO,
  PLANET_FIELD_NAMES,
  PLANET_GEN_VERSION,
  type PlanetData,
  type PlanetFieldName,
  type PlanetFields,
} from '../world/planet';
import { createPlanetGrid } from '../world/planetGrid';
import type { PlanetDetailCacheRecord } from './planetDetailCache';

/** Record layout version (bump when {@link PlanetCacheRecord} changes shape). */
export const PLANET_CACHE_FORMAT = 1;
/** Planets kept at most (least recently used evicted first). */
export const PLANET_CACHE_MAX_PLANETS = 3;

/** Small per-planet metadata, listed without reading the (large) records. */
export interface PlanetCacheMeta {
  readonly key: string;
  readonly version: number;
  /** `Date.now()` of the last save or hit (LRU order). */
  readonly lastUsed: number;
  /** Bytes of the record's buffer. */
  readonly bytes: number;
}

/** Where one field lives in {@link PlanetCacheRecord.buffer}. */
export interface PlanetCacheFieldEntry {
  readonly name: string;
  readonly array: string;
  /** Byte offset (a multiple of 8). */
  readonly offset: number;
  /** Element count (= cellCount). */
  readonly length: number;
}

/** One cached planet: metadata plus every field packed into one buffer. */
export interface PlanetCacheRecord {
  readonly format: number;
  readonly key: string;
  readonly version: number;
  readonly seed: number | string;
  readonly gridN: number;
  readonly cellCount: number;
  readonly fields: readonly PlanetCacheFieldEntry[];
  /** Checksum ({@link checksumWords}) of the whole buffer. */
  readonly checksum: number;
  readonly buffer: ArrayBuffer;
}

/** Storage behind the cache. Every method may reject; the cache treats that as "no cache". */
export interface PlanetCacheStore {
  get(key: string): Promise<PlanetCacheRecord | undefined>;
  /** Writes the record and its metadata together. */
  put(record: PlanetCacheRecord, meta: PlanetCacheMeta): Promise<void>;
  /** Updates the metadata only (LRU touch). */
  putMeta(meta: PlanetCacheMeta): Promise<void>;
  /** Removes the record, its metadata and its terrain detail (no-op if absent). */
  delete(key: string): Promise<void>;
  listMeta(): Promise<PlanetCacheMeta[]>;
  /** The terrain-detail record (M3-14, `planetDetailCache.ts`) of planet `key`, if any. */
  getDetail(key: string): Promise<PlanetDetailCacheRecord | undefined>;
  /**
   * Writes a detail record (replacing the planet's previous one) **only if** its planet's
   * metadata is still stored, checked in the same transaction, so no detail outlives its planet.
   * Resolves whether it was written.
   */
  putDetail(record: PlanetDetailCacheRecord): Promise<boolean>;
  /** Removes the detail record of planet `key` only (no-op if absent). */
  deleteDetail(key: string): Promise<void>;
}

/** Cache key: generation version, grid size and the seed (with its type: 1 and '1' differ). */
export function planetCacheKey(
  seed: number | string,
  gridN: number,
  version: number = PLANET_GEN_VERSION,
): string {
  return `v${version}|n${gridN}|${typeof seed === 'number' ? 'num' : 'str'}:${String(seed)}`;
}

/**
 * FNV-1a style checksum over the 32-bit words of `buffer` (whose length must be a multiple of 4):
 * ~2 ms for a 9 MB planet, enough to catch truncated or corrupted records (not a security hash).
 */
export function checksumWords(buffer: ArrayBuffer): number {
  const words = new Int32Array(buffer, 0, buffer.byteLength >>> 2);
  let h = 0x811c9dc5 ^ words.length;
  for (let i = 0; i < words.length; i++) h = Math.imul(h ^ (words[i] as number), 0x01000193);
  return h >>> 0;
}

const ARRAY_CTORS = {
  f32: Float32Array,
  f64: Float64Array,
  i32: Int32Array,
  u16: Uint16Array,
  u8: Uint8Array,
} as const;
type ArrayKind = keyof typeof ARRAY_CTORS;
type PackedArray = InstanceType<(typeof ARRAY_CTORS)[ArrayKind]>;

const GRID_ARRAYS = ['centers', 'areas', 'neighbours', 'edgeTau'] as const;
type GridArrayName = (typeof GRID_ARRAYS)[number];
const GRID_PREFIX = 'grid.';

/**
 * Expected record layout for `gridN`: every registry field (in registry order), then (with
 * `withGrid`) the four `PlanetGridBuffers` arrays as `grid.<name>`.
 */
function planetCacheLayout(
  gridN: number,
  withGrid: boolean,
): { name: string; array: ArrayKind; length: number }[] {
  const c = 6 * gridN * gridN;
  const out: { name: string; array: ArrayKind; length: number }[] = PLANET_FIELD_NAMES.map(
    (name) => ({ name, array: PLANET_FIELD_INFO[name].array, length: c }),
  );
  if (withGrid) {
    const lengths: Record<GridArrayName, number> = {
      centers: 3 * c,
      areas: c,
      neighbours: 8 * c,
      edgeTau: 24 * gridN,
    };
    for (const g of GRID_ARRAYS) {
      out.push({
        name: GRID_PREFIX + g,
        array: g === 'neighbours' ? 'i32' : 'f64',
        length: lengths[g],
      });
    }
  }
  return out;
}

const align8 = (x: number): number => (x + 7) & ~7;

/**
 * Whether records carry the grid buffers (M2-13 decision: yes. Reading 6 MiB more costs ~10 ms in
 * Chromium; rebuilding the grid costs ~60-110 ms there, 3-5x that on a phone).
 */
export const PLANET_CACHE_STORES_GRID = true;

/**
 * A cache record for `data`, with the fields (and grid) **copied** into one packed buffer, so
 * `data` can be transferred right after. Cheap (a memcpy, a few ms at n = 128); the checksum is
 * computed later by {@link sealPlanetCacheRecord}, after the result has been posted.
 */
export function packPlanetCacheRecord(
  data: PlanetData,
  withGrid: boolean = PLANET_CACHE_STORES_GRID,
): PlanetCacheRecord {
  const layout = planetCacheLayout(data.gridN, withGrid);
  const sources: ArrayBufferView[] = layout.map(({ name }) =>
    name.startsWith(GRID_PREFIX)
      ? data.grid[name.slice(GRID_PREFIX.length) as GridArrayName]
      : data.fields[name as PlanetFieldName],
  );
  const entries: PlanetCacheFieldEntry[] = [];
  let bytes = 0;
  for (const [i, l] of layout.entries()) {
    const src = sources[i] as ArrayBufferView;
    entries.push({ name: l.name, array: l.array, offset: bytes, length: l.length });
    bytes = align8(bytes + src.byteLength);
  }
  const buffer = new ArrayBuffer(bytes);
  const out = new Uint8Array(buffer);
  for (const [i, src] of sources.entries()) {
    out.set(
      new Uint8Array(src.buffer, src.byteOffset, src.byteLength),
      (entries[i] as PlanetCacheFieldEntry).offset,
    );
  }
  return {
    format: PLANET_CACHE_FORMAT,
    key: planetCacheKey(data.seed, data.gridN, data.version),
    version: data.version,
    seed: data.seed,
    gridN: data.gridN,
    cellCount: data.cellCount,
    fields: entries,
    checksum: 0,
    buffer,
  };
}

/** `record` with its checksum filled in. */
export function sealPlanetCacheRecord(record: PlanetCacheRecord): PlanetCacheRecord {
  return { ...record, checksum: checksumWords(record.buffer) };
}

/**
 * Validates `record` against the expected key and the current field registry and returns the
 * planet (the grid from the record, or rebuilt from `gridN` if the record has none), or a reason
 * string when anything does not match.
 */
export function unpackPlanetCacheRecord(
  record: unknown,
  seed: number | string,
  gridN: number,
): PlanetData | string {
  if (typeof record !== 'object' || record === null) return 'not an object';
  const r = record as Partial<PlanetCacheRecord>;
  if (r.format !== PLANET_CACHE_FORMAT) return `format ${String(r.format)}`;
  if (r.version !== PLANET_GEN_VERSION) return `version ${String(r.version)}`;
  if (r.key !== planetCacheKey(seed, gridN) || r.seed !== seed || r.gridN !== gridN) return 'key';
  const cellCount = 6 * gridN * gridN;
  if (r.cellCount !== cellCount) return 'cellCount';
  const buffer = r.buffer;
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength % 4 !== 0) return 'buffer';
  const entries = r.fields;
  if (!Array.isArray(entries)) return 'fields';
  const withGrid = entries.length > PLANET_FIELD_NAMES.length;
  const layout = planetCacheLayout(gridN, withGrid);
  if (entries.length !== layout.length) return 'fields';
  const arrays = new Map<string, PackedArray>();
  for (const [i, l] of layout.entries()) {
    const e = entries[i] as Partial<PlanetCacheFieldEntry> | undefined;
    if (!e || e.name !== l.name || e.array !== l.array || e.length !== l.length) {
      return `field ${l.name}`;
    }
    const Ctor = ARRAY_CTORS[l.array];
    const offset = e.offset;
    if (
      typeof offset !== 'number' ||
      offset % 8 !== 0 ||
      offset < 0 ||
      offset + l.length * Ctor.BYTES_PER_ELEMENT > buffer.byteLength
    ) {
      return `field ${l.name} range`;
    }
    arrays.set(l.name, new Ctor(buffer, offset, l.length));
  }
  if (r.checksum !== checksumWords(buffer)) return 'checksum';
  const fields = Object.fromEntries(PLANET_FIELD_NAMES.map((name) => [name, arrays.get(name)]));
  const grid = withGrid
    ? {
        n: gridN,
        centers: arrays.get('grid.centers') as Float64Array,
        areas: arrays.get('grid.areas') as Float64Array,
        neighbours: arrays.get('grid.neighbours') as Int32Array,
        edgeTau: arrays.get('grid.edgeTau') as Float64Array,
      }
    : createPlanetGrid(gridN).toBuffers();
  return {
    version: PLANET_GEN_VERSION,
    seed,
    gridN,
    cellCount,
    grid,
    fields: fields as unknown as PlanetFields,
  };
}

export interface PlanetCacheOptions {
  /** Planets kept (default {@link PLANET_CACHE_MAX_PLANETS}). */
  maxPlanets?: number;
  /** Clock for the LRU order (default `Date.now`). */
  now?: () => number;
  /** Warning sink (default `console.warn`). */
  warn?: (message: string) => void;
  /** Diagnostics sink for hit / write timings (default: none; the worker logs them). */
  info?: (message: string) => void;
}

/**
 * The cache logic over a {@link PlanetCacheStore}. `store` may be a promise (IndexedDB opens
 * asynchronously) resolving to null when no storage is available. Never throws or rejects: a
 * failure is a miss (load) or a skipped write (save, touch).
 */
export class PlanetCache {
  private readonly store: Promise<PlanetCacheStore | null>;
  private readonly maxPlanets: number;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private readonly info: (message: string) => void;

  constructor(
    store: PlanetCacheStore | null | Promise<PlanetCacheStore | null>,
    options: PlanetCacheOptions = {},
  ) {
    this.warn = options.warn ?? ((m) => console.warn(m));
    this.info = options.info ?? (() => undefined);
    this.maxPlanets = Math.max(1, options.maxPlanets ?? PLANET_CACHE_MAX_PLANETS);
    this.now = options.now ?? Date.now;
    this.store = Promise.resolve(store).catch((err: unknown) => {
      this.warn(`[planet cache] unavailable: ${describe(err)}`);
      return null;
    });
  }

  /** The cached planet for `seed` / `gridN` at the current version, or null (miss or failure). */
  async load(seed: number | string, gridN: number): Promise<PlanetData | null> {
    const key = planetCacheKey(seed, gridN);
    try {
      const store = await this.store;
      if (!store) return null;
      const t0 = performance.now();
      const record = await store.get(key);
      if (record === undefined) return null;
      const t1 = performance.now();
      const data = unpackPlanetCacheRecord(record, seed, gridN);
      if (typeof data === 'string') {
        this.warn(`[planet cache] discarding ${key}: ${data}`);
        await store.delete(key).catch(() => undefined);
        return null;
      }
      this.info(
        `[planet cache] hit ${key}: ${mib(record.buffer.byteLength)} read ${ms(t1 - t0)}, ` +
          `checked + grid rebuilt ${ms(performance.now() - t1)}`,
      );
      return data;
    } catch (err) {
      this.warn(`[planet cache] read failed: ${describe(err)}`);
      return null;
    }
  }

  /**
   * Seals and stores `record` (from {@link packPlanetCacheRecord}), drops entries of other
   * generation versions and evicts the least recently used beyond `maxPlanets`.
   */
  async save(record: PlanetCacheRecord): Promise<void> {
    try {
      const store = await this.store;
      if (!store) return;
      const t0 = performance.now();
      const sealed = sealPlanetCacheRecord(record);
      const metas = await store.listMeta();
      // Make room first (stale versions, then LRU), so the new record fits a tight quota.
      const current = metas.filter((m) => m.version === PLANET_GEN_VERSION && m.key !== record.key);
      const drop = metas.filter((m) => m.version !== PLANET_GEN_VERSION);
      current.sort((a, b) => b.lastUsed - a.lastUsed);
      drop.push(...current.slice(this.maxPlanets - 1));
      for (const m of drop) await store.delete(m.key);
      const meta: PlanetCacheMeta = {
        key: sealed.key,
        version: sealed.version,
        lastUsed: this.now(),
        bytes: sealed.buffer.byteLength,
      };
      await store.put(sealed, meta);
      this.info(
        `[planet cache] stored ${sealed.key}: ${mib(meta.bytes)} in ${ms(performance.now() - t0)}` +
          (drop.length > 0 ? `, evicted ${drop.length}` : ''),
      );
    } catch (err) {
      this.warn(`[planet cache] write failed: ${describe(err)}`);
    }
  }

  /** Marks `seed` / `gridN` as just used (LRU). */
  async touch(seed: number | string, gridN: number): Promise<void> {
    try {
      const store = await this.store;
      if (!store) return;
      const key = planetCacheKey(seed, gridN);
      const meta = (await store.listMeta()).find((m) => m.key === key);
      if (meta) await store.putMeta({ ...meta, lastUsed: this.now() });
    } catch (err) {
      this.warn(`[planet cache] touch failed: ${describe(err)}`);
    }
  }
}

const ms = (x: number): string => `${x.toFixed(0)} ms`;
const mib = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MiB`;

function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}
