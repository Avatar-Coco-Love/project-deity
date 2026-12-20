/**
 * Web worker entry: generates (or loads from the M2-13 cache) `PlanetData` off the main thread. Protocol in `planetProtocol.ts`.
 * Bundled by Vite via `new Worker(new URL('./planetWorker.ts', import.meta.url), { type: 'module' })`.
 */

import { generatePlanet, planetTransferables } from '../world/planet';
import { planetDetailDataFor, planetDetailTransferables } from '../world/planetTerrain';
import { PlanetCache, packPlanetCacheRecord } from './planetCache';
import { openPlanetCacheStore } from './planetCacheIdb';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from './planetProtocol';
import { handlePlanetRequest } from './planetWorkerHandler';

interface WorkerScope {
  onmessage: ((e: MessageEvent<PlanetWorkerRequest>) => void) | null;
  postMessage(message: PlanetWorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
// Opened on the first request that wants it (M2-13); a request with `cache: false` never opens it.
let cache: PlanetCache | null = null;
scope.onmessage = (e) => {
  if (e.data.cache !== false)
    cache ??= new PlanetCache(openPlanetCacheStore(), {
      info: (m) => console.info(m),
    });
  void handlePlanetRequest(e.data, (msg, transfer) => scope.postMessage(msg, transfer), {
    generate: generatePlanet,
    transferables: planetTransferables,
    now: () => performance.now(),
    detail: planetDetailDataFor,
    detailTransferables: planetDetailTransferables,
    ...(cache ? { cache, pack: packPlanetCacheRecord } : {}),
  });
};
