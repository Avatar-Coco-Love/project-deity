/**
 * Web worker entry: generates `PlanetData` off the main thread. Protocol in `planetProtocol.ts`.
 * Bundled by Vite via `new Worker(new URL('./planetWorker.ts', import.meta.url), { type: 'module' })`.
 */

import { generatePlanet, planetTransferables } from '../world/planet';
import { planetDetailDataFor, planetDetailTransferables } from '../world/planetTerrain';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from './planetProtocol';
import { handlePlanetRequest } from './planetWorkerHandler';

interface WorkerScope {
  onmessage: ((e: MessageEvent<PlanetWorkerRequest>) => void) | null;
  postMessage(message: PlanetWorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
scope.onmessage = (e) => {
  handlePlanetRequest(e.data, (msg, transfer) => scope.postMessage(msg, transfer), {
    generate: generatePlanet,
    transferables: planetTransferables,
    now: () => performance.now(),
    detail: planetDetailDataFor,
    detailTransferables: planetDetailTransferables,
  });
};
