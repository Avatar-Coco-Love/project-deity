/**
 * Terrain-detail cache records (M3-14): the planet worker's `planetDetailDataFor` output, stored
 * next to the M2-13 planet record so a cache hit skips the derivation (~2/3 of a hit before).
 *
 * The detail is a function of the planet data **and of the terrain-detail code** (colours,
 * smoothing, coasts, the river network), which changes without a `PLANET_GEN_VERSION` bump. So a
 * record also carries a code version: the planet worker's own hashed bundle file name in
 * production builds (Vite changes the hash whenever anything bundled into the worker changes).
 * Without a hashed name (the dev server, tests) there is no code version and the detail is not
 * cached at all. See docs/ARCHITECTURE.md, "Planet cache".
 */

import type { PlanetData } from '../world/planet';
import type { PlanetDetailData } from '../world/planetTerrain';
import type { RiverNetwork } from '../world/riverNetwork';
import { RIVER_SEGMENT_STRIDE } from '../world/riverNetwork';
import {
  type PlanetCacheFieldEntry,
  type PlanetCacheStore,
  checksumWords,
  planetCacheKey,
} from './planetCache';

/** Detail record layout version (bump when {@link PlanetDetailCacheRecord} changes shape). */
export const PLANET_DETAIL_CACHE_FORMAT = 3;

/**
 * The code version of the terrain detail: the hashed file name of the planet worker bundle
 * (`import.meta.url` inside the worker, e.g. `planetWorker-DyIR8jJS.js`), or null where there is
 * none (the dev server serves `planetWorker.ts?worker_file...`; node tests have no bundle), which
 * turns detail caching off. `dev` (`import.meta.env.DEV`) forces null.
 */
export function planetDetailCodeVersion(url: string | undefined, dev = false): string | null {
  if (dev || !url) return null;
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const name = path.slice(path.lastIndexOf('/') + 1);
  // Vite / Rolldown content hashes: `-` + 8 url-safe base64 characters before the extension.
  return /-[\w-]{8,}\.m?js$/.test(name) ? name : null;
}

/** The cached detail without `biome` and `uplift`, which are planet fields (not stored twice). */
export type CachedPlanetDetail = Omit<PlanetDetailData, 'biome' | 'uplift'>;

/** One cached terrain detail, keyed like its planet ({@link planetCacheKey}). */
export interface PlanetDetailCacheRecord {
  readonly format: number;
  /** The planet's cache key (generation version, grid size, seed). */
  readonly key: string;
  /** {@link planetDetailCodeVersion} of the code that derived it. */
  readonly codeVersion: string;
  readonly cellCount: number;
  readonly nodeCount: number;
  readonly segmentCount: number;
  readonly bucketEntries: number;
  readonly seasons: boolean;
  readonly arrays: readonly PlanetCacheFieldEntry[];
  /** {@link checksumWords} of the whole buffer. */
  readonly checksum: number;
  readonly buffer: ArrayBuffer;
}

const CTORS = {
  f32: Float32Array,
  f64: Float64Array,
  i32: Int32Array,
  i8: Int8Array,
} as const;
type Kind = keyof typeof CTORS;
type Arr = Float32Array | Float64Array | Int32Array | Int8Array;

const CELL_ARRAYS = [
  'correction',
  'lakeWeight',
  'lakeShoreDist',
  'lakeSurface',
  'colorR',
  'colorG',
  'colorB',
  'rockable',
  'coastSand',
  'coastCliff',
  'coastRock',
  'coastMarsh',
  'coastReef',
  'coastSurf',
] as const;
type CellArrayName = (typeof CELL_ARRAYS)[number];
const RIVER_PREFIX = 'rivers.';

interface LayoutEntry {
  readonly name: string;
  readonly array: Kind;
  readonly length: number;
}

function detailLayout(
  cellCount: number,
  seasons: boolean,
  nodeCount: number,
  segmentCount: number,
  bucketEntries: number,
): LayoutEntry[] {
  const out: LayoutEntry[] = CELL_ARRAYS.map((name) => ({ name, array: 'f32', length: cellCount }));
  // M3-17: the four height fields' lattice slopes, 2 per cell each (format 2).
  out.push({ name: 'heightSlopes', array: 'f32', length: 8 * cellCount });
  if (seasons) out.push({ name: 'seasonTemperature', array: 'i8', length: 4 * cellCount });
  const r = (name: keyof RiverNetwork, array: Kind, length: number): void => {
    out.push({ name: RIVER_PREFIX + name, array, length });
  };
  r('nodeCell', 'i32', nodeCount);
  r('nodeNext', 'i32', nodeCount);
  r('nodePos', 'f64', 3 * nodeCount);
  r('nodeDischarge', 'f64', nodeCount);
  r('nodeBed', 'f64', nodeCount);
  r('nodeSurface', 'f64', nodeCount);
  r('segments', 'f64', RIVER_SEGMENT_STRIDE * segmentCount);
  r('bucketStart', 'i32', cellCount + 1);
  r('bucketSegs', 'i32', bucketEntries);
  return out;
}

function sourceOf(detail: PlanetDetailData, name: string): Arr | undefined {
  if (name.startsWith(RIVER_PREFIX)) {
    return detail.rivers[name.slice(RIVER_PREFIX.length) as keyof RiverNetwork] as Arr | undefined;
  }
  if (name === 'seasonTemperature') return detail.seasonTemperature;
  if (name === 'heightSlopes') return detail.heightSlopes;
  return detail[name as CellArrayName];
}

const align8 = (x: number): number => (x + 7) & ~7;

/**
 * A detail record for `detail` of `data`, with every derived array **copied** into one buffer
 * (so the detail can be transferred right after) and the checksum still 0
 * ({@link sealPlanetDetailRecord} fills it in, after the result has been posted). `codeVersion`
 * is stamped by the cache when it saves.
 */
export function packPlanetDetailRecord(
  detail: PlanetDetailData,
  data: Pick<PlanetData, 'seed' | 'gridN' | 'version' | 'cellCount'>,
): PlanetDetailCacheRecord {
  const r = detail.rivers;
  const seasons = detail.seasonTemperature !== undefined;
  const layout = detailLayout(
    data.cellCount,
    seasons,
    r.nodeCount,
    r.segmentCount,
    r.bucketSegs.length,
  );
  const arrays: PlanetCacheFieldEntry[] = [];
  let bytes = 0;
  for (const l of layout) {
    const src = sourceOf(detail, l.name);
    if (!src || src.length !== l.length || !(src instanceof CTORS[l.array])) {
      throw new RangeError(`detail array ${l.name} does not match the planet`);
    }
    arrays.push({ name: l.name, array: l.array, offset: bytes, length: l.length });
    bytes = align8(bytes + src.byteLength);
  }
  const buffer = new ArrayBuffer(bytes);
  const out = new Uint8Array(buffer);
  for (const [i, l] of layout.entries()) {
    const src = sourceOf(detail, l.name) as Arr;
    out.set(
      new Uint8Array(src.buffer, src.byteOffset, src.byteLength),
      (arrays[i] as PlanetCacheFieldEntry).offset,
    );
  }
  return {
    format: PLANET_DETAIL_CACHE_FORMAT,
    key: planetCacheKey(data.seed, data.gridN, data.version),
    codeVersion: '',
    cellCount: data.cellCount,
    nodeCount: r.nodeCount,
    segmentCount: r.segmentCount,
    bucketEntries: r.bucketSegs.length,
    seasons,
    arrays,
    checksum: 0,
    buffer,
  };
}

/** `record` stamped with `codeVersion` and its checksum. */
export function sealPlanetDetailRecord(
  record: PlanetDetailCacheRecord,
  codeVersion: string,
): PlanetDetailCacheRecord {
  return { ...record, codeVersion, checksum: checksumWords(record.buffer) };
}

const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;

/**
 * Validates `record` against the expected planet key, cell count and code version and returns
 * the cached detail (views into the record's buffer), or a reason string when anything does not
 * match (a different code version is a miss like any other mismatch).
 */
export function unpackPlanetDetailRecord(
  record: unknown,
  key: string,
  cellCount: number,
  codeVersion: string,
): CachedPlanetDetail | string {
  if (typeof record !== 'object' || record === null) return 'not an object';
  const r = record as Partial<PlanetDetailCacheRecord>;
  if (r.format !== PLANET_DETAIL_CACHE_FORMAT) return `format ${String(r.format)}`;
  if (r.key !== key) return 'key';
  if (r.codeVersion !== codeVersion) return `code version ${String(r.codeVersion)}`;
  if (r.cellCount !== cellCount) return 'cellCount';
  const { nodeCount, segmentCount, bucketEntries, buffer } = r;
  if (!isCount(nodeCount) || !isCount(segmentCount) || !isCount(bucketEntries)) return 'counts';
  if (typeof r.seasons !== 'boolean') return 'seasons';
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength % 4 !== 0) return 'buffer';
  const entries = r.arrays;
  if (!Array.isArray(entries)) return 'arrays';
  const layout = detailLayout(cellCount, r.seasons, nodeCount, segmentCount, bucketEntries);
  if (entries.length !== layout.length) return 'arrays';
  const views = new Map<string, Arr>();
  for (const [i, l] of layout.entries()) {
    const e = entries[i] as Partial<PlanetCacheFieldEntry> | undefined;
    if (!e || e.name !== l.name || e.array !== l.array || e.length !== l.length) {
      return `array ${l.name}`;
    }
    const Ctor = CTORS[l.array];
    const offset = e.offset;
    if (
      typeof offset !== 'number' ||
      offset % 8 !== 0 ||
      offset < 0 ||
      offset + l.length * Ctor.BYTES_PER_ELEMENT > buffer.byteLength
    ) {
      return `array ${l.name} range`;
    }
    views.set(l.name, new Ctor(buffer, offset, l.length));
  }
  if (r.checksum !== checksumWords(buffer)) return 'checksum';
  const bucketStart = views.get('rivers.bucketStart') as Int32Array;
  if (bucketStart[cellCount] !== bucketEntries) return 'river index';
  const river = (name: keyof RiverNetwork): Arr => views.get(RIVER_PREFIX + name) as Arr;
  const rivers: RiverNetwork = {
    nodeCount,
    nodeCell: river('nodeCell') as Int32Array,
    nodeNext: river('nodeNext') as Int32Array,
    nodePos: river('nodePos') as Float64Array,
    nodeDischarge: river('nodeDischarge') as Float64Array,
    nodeBed: river('nodeBed') as Float64Array,
    nodeSurface: river('nodeSurface') as Float64Array,
    segmentCount,
    segments: river('segments') as Float64Array,
    bucketStart,
    bucketSegs: river('bucketSegs') as Int32Array,
  };
  const cell = Object.fromEntries(CELL_ARRAYS.map((name) => [name, views.get(name)])) as Record<
    CellArrayName,
    Float32Array
  >;
  const season = views.get('seasonTemperature') as Int8Array | undefined;
  const heightSlopes = views.get('heightSlopes') as Float32Array;
  return { ...cell, rivers, heightSlopes, ...(season ? { seasonTemperature: season } : {}) };
}

/** The full detail for `data`: the cached part plus the planet's own `biome` and `uplift`. */
export function withPlanetFields(cached: CachedPlanetDetail, data: PlanetData): PlanetDetailData {
  return { ...cached, biome: data.fields.biome, uplift: data.fields.uplift };
}

/** The slice of {@link PlanetCacheStore} the detail cache uses. */
export type PlanetDetailStore = Pick<PlanetCacheStore, 'getDetail' | 'putDetail' | 'deleteDetail'>;

export interface PlanetDetailCacheOptions {
  /** Warning sink (default `console.warn`). */
  warn?: (message: string) => void;
  /** Diagnostics sink for hit / write timings (default: none; the worker logs them). */
  info?: (message: string) => void;
}

/**
 * Detail records over the planet cache's store. Like `PlanetCache` it never throws or rejects:
 * a failure is a miss (the worker derives the detail, as before M3-14) or a skipped write.
 */
export class PlanetDetailCache {
  private readonly store: Promise<PlanetDetailStore | null>;
  private readonly warn: (message: string) => void;
  private readonly info: (message: string) => void;

  constructor(
    store: PlanetDetailStore | null | Promise<PlanetDetailStore | null>,
    readonly codeVersion: string,
    options: PlanetDetailCacheOptions = {},
  ) {
    this.warn = options.warn ?? ((m) => console.warn(m));
    this.info = options.info ?? (() => undefined);
    // PlanetCache already warns when the store is unavailable.
    this.store = Promise.resolve(store).catch(() => null);
  }

  /** The cached detail of the planet `seed` / `gridN` for this code version, or null. */
  async load(seed: number | string, gridN: number): Promise<CachedPlanetDetail | null> {
    const key = planetCacheKey(seed, gridN);
    try {
      const store = await this.store;
      if (!store) return null;
      const t0 = performance.now();
      const record = await store.getDetail(key);
      if (record === undefined) return null;
      const t1 = performance.now();
      const detail = unpackPlanetDetailRecord(record, key, 6 * gridN * gridN, this.codeVersion);
      if (typeof detail === 'string') {
        this.info(`[planet cache] detail of ${key} not used: ${detail}`);
        await store.deleteDetail(key).catch(() => undefined);
        return null;
      }
      this.info(
        `[planet cache] detail hit ${key}: ${mib(record.buffer.byteLength)} read ${ms(t1 - t0)}, ` +
          `checked ${ms(performance.now() - t1)}`,
      );
      return detail;
    } catch (err) {
      this.warn(`[planet cache] detail read failed: ${describe(err)}`);
      return null;
    }
  }

  /**
   * Seals and stores `record` (from {@link packPlanetDetailRecord}). The store keeps it only while
   * its planet record exists (a detail is deleted with its planet).
   */
  async save(record: PlanetDetailCacheRecord): Promise<void> {
    try {
      const store = await this.store;
      if (!store) return;
      const t0 = performance.now();
      const sealed = sealPlanetDetailRecord(record, this.codeVersion);
      const stored = await store.putDetail(sealed);
      if (stored) {
        this.info(
          `[planet cache] stored detail ${sealed.key}: ${mib(sealed.buffer.byteLength)} in ` +
            ms(performance.now() - t0),
        );
      }
    } catch (err) {
      this.warn(`[planet cache] detail write failed: ${describe(err)}`);
    }
  }
}

const ms = (x: number): string => `${x.toFixed(0)} ms`;
const mib = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MiB`;

function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}
