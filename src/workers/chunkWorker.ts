/**
 * Chunk worker entry point (M1-07): builds terrain chunk meshes off the main thread. All logic is
 * in `world/chunkWorkerProtocol.ts` (`createChunkWorkerHandler`); this file only wires it to the
 * worker global. Loaded by `chunkWorkerClient.ts` as a module worker.
 */

import { createChunkWorkerHandler, type ChunkWorkerRequest } from '../world/chunkWorkerProtocol';

const handle = createChunkWorkerHandler((msg, transfer) => self.postMessage(msg, { transfer }));

self.onmessage = (e: MessageEvent<ChunkWorkerRequest>) => handle(e.data);
