/**
 * Web worker entry for the wildlife (M3-07). Protocol in `wildlifeProtocol.ts`, logic in
 * `wildlifeWorkerHandler.ts`.
 */

import type { WildlifeWorkerRequest, WildlifeWorkerResponse } from './wildlifeProtocol';
import { createWildlifeWorkerHandler } from './wildlifeWorkerHandler';

interface WorkerScope {
  onmessage: ((e: MessageEvent<WildlifeWorkerRequest>) => void) | null;
  postMessage(message: WildlifeWorkerResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const handle = createWildlifeWorkerHandler(
  (msg, transfer) => scope.postMessage(msg, transfer ?? []),
  {
    now: () => performance.now(),
    schedule: (fn, ms) => {
      setTimeout(fn, Math.max(0, ms));
    },
  },
);
scope.onmessage = (e) => handle(e.data);
