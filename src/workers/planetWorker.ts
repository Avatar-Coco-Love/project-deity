/**
 * Web worker entry: generates (or loads from the M2-13 cache) `PlanetData` off the main thread. Protocol in `planetProtocol.ts`.
 * Bundled by Vite via `new Worker(new URL('./planetWorker.ts', import.meta.url), { type: 'module' })`.
 */

import { generatePlanet, planetTransferables } from '../world/planet';
import { planetDetailDataFor, planetDetailTransferables } from '../world/planetTerrain';
import { PlanetCache, packPlanetCacheRecord } from './planetCache';
import { openPlanetCacheStore } from './planetCacheIdb';
import {
  PlanetDetailCache,
  packPlanetDetailRecord,
  planetDetailCodeVersion,
} from './planetDetailCache';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from './planetProtocol';
import { handlePlanetRequest } from './planetWorkerHandler';

interface WorkerScope {
  onmessage: ((e: MessageEvent<PlanetWorkerRequest>) => void) | null;
  postMessage(message: PlanetWorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
// The terrain-detail code version (M3-14): this bundle's hashed file name in production builds;
// null on the dev server (unhashed), which leaves the detail uncached.
const detailVersion = planetDetailCodeVersion(import.meta.url, import.meta.env.DEV);
// Opened on the first request that wants it (M2-13); a request with `cache: false` never opens it.
let cache: PlanetCache | null = null;
let detailCache: PlanetDetailCache | null = null;
scope.onmessage = (e) => {
  if (e.data.cache !== false && !cache) {
    const store = openPlanetCacheStore();
    const info = (m: string): void => console.info(m);
    cache = new PlanetCache(store, { info });
    if (detailVersion) detailCache = new PlanetDetailCache(store, detailVersion, { info });
  }
  const useCache = e.data.cache !== false;
  void handlePlanetRequest(e.data, (msg, transfer) => scope.postMessage(msg, transfer), {
    generate: generatePlanet,
    transferables: planetTransferables,
    now: () => performance.now(),
    detail: planetDetailDataFor,
    detailTransferables: planetDetailTransferables,
    ...(useCache && cache ? { cache, pack: packPlanetCacheRecord } : {}),
    ...(useCache && detailCache ? { detailCache, packDetail: packPlanetDetailRecord } : {}),
  });
};
