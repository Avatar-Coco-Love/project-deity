/**
 * The planet worker's message handling, separated from the `self` binding so it is testable in
 * node. Looks the planet (M2-13) and its terrain detail (M3-14) up in the cache or runs
 * `generatePlanet` / the detail derivation, posts throttled progress, then the result with its
 * buffers transferred; cache writes happen after the post.
 */

import { DEFAULT_PLANET_GRID_N } from '../world/planetGrid';
import type { GeneratePlanetOptions, PlanetData } from '../world/planet';
import type { PlanetDetailData } from '../world/planetTerrain';
import type { PlanetCacheRecord } from './planetCache';
import {
  type CachedPlanetDetail,
  type PlanetDetailCacheRecord,
  withPlanetFields,
} from './planetDetailCache';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from './planetProtocol';

/** Minimum overall-progress step between progress messages (stage changes always post). */
export const PROGRESS_STEP = 0.01;
/** Progress stage posted on a cache hit (the overlay shows "Loading world..."). */
export const CACHE_LOAD_STAGE = 'load';
/** A cache lookup slower than this is abandoned and the planet generated instead (ms). */
export const CACHE_LOOKUP_TIMEOUT_MS = 2000;

/** The slice of `PlanetCache` the handler uses. */
export interface PlanetCacheLike {
  load(seed: number | string, gridN: number): Promise<PlanetData | null>;
  save(record: PlanetCacheRecord): Promise<void>;
  touch(seed: number | string, gridN: number): Promise<void>;
}

/** The slice of `PlanetDetailCache` the handler uses (M3-14). */
export interface PlanetDetailCacheLike {
  load(seed: number | string, gridN: number): Promise<CachedPlanetDetail | null>;
  save(record: PlanetDetailCacheRecord): Promise<void>;
}

export interface PlanetHandlerDeps {
  generate(seed: number | string, options: GeneratePlanetOptions): PlanetData;
  transferables(data: PlanetData): ArrayBuffer[];
  now(): number;
  /** Optional M2-07 step: terrain detail for the generated data (null = none). */
  detail?(data: PlanetData): PlanetDetailData | null;
  detailTransferables?(detail: PlanetDetailData): ArrayBuffer[];
  /** Optional M2-13 planet cache; without it (or with `cache: false`) every request generates. */
  cache?: PlanetCacheLike;
  /** Copies `data` into a cache record before its buffers are transferred (with `cache`). */
  pack?(data: PlanetData): PlanetCacheRecord;
  /**
   * Optional M3-14 terrain-detail cache (with `cache`; absent where the detail code has no
   * version, e.g. the dev server): a hit skips `detail`.
   */
  detailCache?: PlanetDetailCacheLike;
  /** Copies a derived detail into a record before it is transferred (with `detailCache`). */
  packDetail?(detail: PlanetDetailData, data: PlanetData): PlanetDetailCacheRecord;
}

export type PostFn = (message: PlanetWorkerResponse, transfer?: Transferable[]) => void;

/**
 * Handles one request. Synchronous (returns a settled promise) without a cache; with one, resolves
 * once the background cache work is done and `idle` has been posted.
 */
export function handlePlanetRequest(
  req: PlanetWorkerRequest,
  post: PostFn,
  deps: PlanetHandlerDeps,
): Promise<void> {
  if (req.type !== 'generate') return Promise.resolve();
  const cache = req.cache === false ? undefined : deps.cache;
  if (!cache) {
    try {
      const t0 = deps.now();
      const data = generate(req, post, deps);
      const t1 = deps.now();
      postDone(req, post, deps, data, t0, false, false, deriveDetail(deps, data), t1, false);
    } catch (err) {
      postError(req, post, err);
    }
    return Promise.resolve();
  }
  return handleCached(req, post, deps, cache);
}

async function handleCached(
  req: PlanetWorkerRequest,
  post: PostFn,
  deps: PlanetHandlerDeps,
  cache: PlanetCacheLike,
): Promise<void> {
  const { requestId, seed } = req;
  const gridN = req.gridN ?? DEFAULT_PLANET_GRID_N;
  const detailCache = deps.detailCache;
  let background: Promise<void> | null = null;
  try {
    const t0 = deps.now();
    // Both reads at once (M3-14); the detail is only used with its planet.
    const [cached, cachedDetail] = (await withTimeout(
      Promise.all([cache.load(seed, gridN), detailCache?.load(seed, gridN) ?? null]),
      CACHE_LOOKUP_TIMEOUT_MS,
    )) ?? [null, null];
    if (cached) {
      post({ type: 'progress', requestId, stage: CACHE_LOAD_STAGE, fraction: 1, overall: 1 });
      const t1 = deps.now();
      const fromCache = cachedDetail ? withPlanetFields(cachedDetail, cached) : null;
      const detail = fromCache ?? deriveDetail(deps, cached);
      // A detail derived now (new code version, or none stored yet) is stored for next time.
      const detailRecord = fromCache ? null : packDetail(deps, detail, cached);
      postDone(req, post, deps, cached, t0, true, true, detail, t1, fromCache !== null);
      const touched = cache.touch(seed, gridN);
      background =
        detailRecord && detailCache ? touched.then(() => detailCache.save(detailRecord)) : touched;
    } else {
      const data = generate(req, post, deps);
      // Copy before the buffers are transferred; seal and write after the post.
      const record = deps.pack ? safePack(deps.pack, data) : null;
      const t1 = deps.now();
      const detail = deriveDetail(deps, data);
      const detailRecord = record ? packDetail(deps, detail, data) : null;
      postDone(req, post, deps, data, t0, false, record !== null, detail, t1, false);
      if (record) {
        const saved = cache.save(record);
        background =
          detailRecord && detailCache ? saved.then(() => detailCache.save(detailRecord)) : saved;
      }
    }
  } catch (err) {
    postError(req, post, err);
  }
  if (background) {
    await background.catch(() => undefined);
    post({ type: 'idle', requestId });
  }
}

/** The terrain detail for `data` (null without a detail step or if it fails). */
function deriveDetail(deps: PlanetHandlerDeps, data: PlanetData): PlanetDetailData | null {
  try {
    return deps.detail?.(data) ?? null;
  } catch {
    // The main thread falls back to deriving the detail itself.
    return null;
  }
}

/** A detail cache record copied from `detail`, or null (no detail cache, or packing failed). */
function packDetail(
  deps: PlanetHandlerDeps,
  detail: PlanetDetailData | null,
  data: PlanetData,
): PlanetDetailCacheRecord | null {
  if (!detail || !deps.detailCache || !deps.packDetail) return null;
  try {
    return deps.packDetail(detail, data);
  } catch {
    return null;
  }
}

function generate(req: PlanetWorkerRequest, post: PostFn, deps: PlanetHandlerDeps): PlanetData {
  const { requestId } = req;
  let lastStage = '';
  let lastOverall = -1;
  const options: GeneratePlanetOptions = {
    onProgress(stage, fraction, overall) {
      if (stage === lastStage && fraction < 1 && overall - lastOverall < PROGRESS_STEP) return;
      lastStage = stage;
      lastOverall = overall;
      post({ type: 'progress', requestId, stage, fraction, overall });
    },
  };
  if (req.gridN !== undefined) options.gridN = req.gridN;
  return deps.generate(req.seed, options);
}

function postDone(
  req: PlanetWorkerRequest,
  post: PostFn,
  deps: PlanetHandlerDeps,
  data: PlanetData,
  t0: number,
  fromCache: boolean,
  background: boolean,
  detail: PlanetDetailData | null,
  t1: number,
  detailFromCache: boolean,
): void {
  const { requestId } = req;
  const ms = deps.now() - t0;
  const transfer = deps.transferables(data);
  const extra = {
    ...(fromCache ? { fromCache: true } : {}),
    ...(background ? { background: true } : {}),
    ...(detail && detailFromCache ? { detailFromCache: true } : {}),
  };
  if (detail) {
    for (const b of deps.detailTransferables?.(detail) ?? []) {
      if (!transfer.includes(b)) transfer.push(b);
    }
    post(
      { type: 'done', requestId, data, ms, detail, detailMs: deps.now() - t1, ...extra },
      transfer,
    );
  } else {
    post({ type: 'done', requestId, data, ms, ...extra }, transfer);
  }
}

function postError(req: PlanetWorkerRequest, post: PostFn, err: unknown): void {
  post({
    type: 'error',
    requestId: req.requestId,
    message: err instanceof Error ? err.message : String(err),
  });
}

function safePack(
  pack: (data: PlanetData) => PlanetCacheRecord,
  data: PlanetData,
): PlanetCacheRecord | null {
  try {
    return pack(data);
  } catch {
    return null;
  }
}

/** `p`, or null once `ms` have passed (the late result is ignored). */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}
