/**
 * Main-thread client for the planet worker: starts generation, forwards progress, resolves with
 * the transferred `PlanetData` and a ready-to-use `PlanetView`. The worker is terminated when the
 * request settles (generation is a one-off per world), or, when it still writes the planet cache
 * (M2-13), once it reports `idle` (at most {@link BACKGROUND_TIMEOUT_MS} later).
 */

import { type PlanetData, type PlanetView, createPlanetView } from '../world/planet';
import type { PlanetDetailData } from '../world/planetTerrain';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from './planetProtocol';

/** The slice of `Worker` the client uses (lets tests pass a fake). */
export interface PlanetWorkerLike {
  onmessage: ((e: MessageEvent<PlanetWorkerResponse>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  postMessage(message: PlanetWorkerRequest): void;
  terminate(): void;
}

export interface RequestPlanetOptions {
  gridN?: number;
  /** Called on each progress message (stage name, stage fraction, overall fraction). */
  onProgress?: (stage: string, fraction: number, overall: number) => void;
  /** Worker factory; default spawns `planetWorker.ts` as a module worker. */
  createWorker?: () => PlanetWorkerLike;
  /** `false` bypasses the planet cache (M2-13; `?cache=0`). Default true. */
  cache?: boolean;
}

/** Longest the worker is kept alive after the result for its cache write (ms). */
export const BACKGROUND_TIMEOUT_MS = 30_000;

export interface PlanetResult {
  readonly data: PlanetData;
  readonly view: PlanetView;
  /** Generation time inside the worker (ms), including the detail. */
  readonly workerMs: number;
  /** Terrain detail derived in the worker (M2-07), or null if it was not sent. */
  readonly detail: PlanetDetailData | null;
  /** Detail derivation time inside the worker (ms; 0 without detail). */
  readonly detailMs: number;
  /** Request-to-result wall time on the main thread (ms), including worker start-up. */
  readonly totalMs: number;
  /** True when the worker loaded the planet from its cache (M2-13) instead of generating it. */
  readonly fromCache: boolean;
  /** True when the terrain detail came from the cache too (M3-14) instead of being derived. */
  readonly detailFromCache: boolean;
}

function defaultWorker(): PlanetWorkerLike {
  return new Worker(new URL('./planetWorker.ts', import.meta.url), {
    type: 'module',
    name: 'planet',
  }) as PlanetWorkerLike;
}

let nextRequestId = 1;

/** Generates the planet for `seed` in a worker. */
export function requestPlanet(
  seed: number | string,
  options: RequestPlanetOptions = {},
): Promise<PlanetResult> {
  const worker = (options.createWorker ?? defaultWorker)();
  const requestId = nextRequestId++;
  const t0 = performance.now();
  return new Promise<PlanetResult>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (): void => {
      if (timer !== null) clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
    worker.onmessage = (e) => {
      const msg = e.data;
      if (msg.requestId !== requestId) return;
      if (msg.type === 'progress') {
        options.onProgress?.(msg.stage, msg.fraction, msg.overall);
      } else if (msg.type === 'idle') {
        finish();
      } else if (msg.type === 'done') {
        if (msg.background) {
          // Keep the worker for its cache write; errors no longer matter to this request.
          worker.onerror = null;
          timer = setTimeout(finish, BACKGROUND_TIMEOUT_MS);
        } else {
          finish();
        }
        try {
          const view = createPlanetView(msg.data);
          resolve({
            data: msg.data,
            view,
            workerMs: msg.ms,
            detail: msg.detail ?? null,
            detailMs: msg.detailMs ?? 0,
            totalMs: performance.now() - t0,
            fromCache: msg.fromCache === true,
            detailFromCache: msg.detailFromCache === true,
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      } else {
        finish();
        reject(new Error(`planet generation failed: ${msg.message}`));
      }
    };
    worker.onerror = (e) => {
      finish();
      reject(new Error(`planet worker error: ${e.message}`));
    };
    const req: PlanetWorkerRequest = {
      type: 'generate',
      requestId,
      seed,
      ...(options.gridN === undefined ? {} : { gridN: options.gridN }),
      ...(options.cache === false ? { cache: false } : {}),
    };
    worker.postMessage(req);
  });
}
