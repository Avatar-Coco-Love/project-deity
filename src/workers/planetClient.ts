/**
 * Main-thread client for the planet worker: starts generation, forwards progress, resolves with
 * the transferred `PlanetData` and a ready-to-use `PlanetView`. The worker is terminated when the
 * request settles (generation is a one-off per world).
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
}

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
    const finish = (): void => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
    worker.onmessage = (e) => {
      const msg = e.data;
      if (msg.requestId !== requestId) return;
      if (msg.type === 'progress') {
        options.onProgress?.(msg.stage, msg.fraction, msg.overall);
      } else if (msg.type === 'done') {
        finish();
        try {
          const view = createPlanetView(msg.data);
          resolve({
            data: msg.data,
            view,
            workerMs: msg.ms,
            detail: msg.detail ?? null,
            detailMs: msg.detailMs ?? 0,
            totalMs: performance.now() - t0,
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
    const req: PlanetWorkerRequest =
      options.gridN === undefined
        ? { type: 'generate', requestId, seed }
        : { type: 'generate', requestId, seed, gridN: options.gridN };
    worker.postMessage(req);
  });
}
