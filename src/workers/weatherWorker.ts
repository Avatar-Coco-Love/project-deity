/**
 * Web worker entry for the weather (M2-10). Protocol in `weatherProtocol.ts`, logic in
 * `weatherWorkerHandler.ts`. Bundled by Vite via
 * `new Worker(new URL('./weatherWorker.ts', import.meta.url), { type: 'module' })`.
 */

import type { WeatherWorkerRequest, WeatherWorkerResponse } from './weatherProtocol';
import { createWeatherWorkerHandler } from './weatherWorkerHandler';

interface WorkerScope {
  onmessage: ((e: MessageEvent<WeatherWorkerRequest>) => void) | null;
  postMessage(message: WeatherWorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const handle = createWeatherWorkerHandler(
  (msg, transfer) => scope.postMessage(msg, transfer ?? []),
  {
    now: () => performance.now(),
    schedule: (fn, ms) => {
      setTimeout(fn, Math.max(0, ms));
    },
  },
);
scope.onmessage = (e) => handle(e.data);
