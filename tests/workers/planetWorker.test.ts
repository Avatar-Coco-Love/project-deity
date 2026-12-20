import { describe, expect, it } from 'vitest';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from '../../src/workers/planetProtocol';
import { type PlanetWorkerLike, requestPlanet } from '../../src/workers/planetClient';
import { handlePlanetRequest } from '../../src/workers/planetWorkerHandler';
import {
  PLANET_STAGES,
  generatePlanet,
  hashPlanetField,
  planetTransferables,
} from '../../src/world/planet';

const deps = { generate: generatePlanet, transferables: planetTransferables, now: () => 0 };

/** In-process fake worker: runs the real handler and delivers via a transferring structured clone. */
function fakeWorker(handler = handlePlanetRequest): PlanetWorkerLike & { terminated: boolean } {
  const w = {
    onmessage: null as PlanetWorkerLike['onmessage'],
    onerror: null as PlanetWorkerLike['onerror'],
    terminated: false,
    postMessage(req: PlanetWorkerRequest) {
      queueMicrotask(() =>
        handler(
          req,
          (msg, transfer) => {
            const cloned = structuredClone(msg, { transfer: (transfer ?? []) as Transferable[] });
            w.onmessage?.({ data: cloned } as MessageEvent<PlanetWorkerResponse>);
          },
          deps,
        ),
      );
    },
    terminate() {
      w.terminated = true;
    },
  };
  return w;
}

describe('planet worker handler', () => {
  it('posts throttled progress then the result with its buffers transferred', () => {
    const out: { msg: PlanetWorkerResponse; transfer: Transferable[] | undefined }[] = [];
    handlePlanetRequest(
      { type: 'generate', requestId: 7, seed: 'deity', gridN: 32 },
      (msg, transfer) => out.push({ msg, transfer }),
      deps,
    );
    const progress = out.filter((o) => o.msg.type === 'progress');
    expect(progress.length).toBeGreaterThan(2);
    expect(progress.length).toBeLessThan(150);
    const last = out.at(-1);
    if (!last) throw new Error('no messages');
    expect(last.msg.type).toBe('done');
    if (last.msg.type !== 'done') return;
    expect(last.msg.requestId).toBe(7);
    expect(last.msg.data.gridN).toBe(32);
    expect(last.transfer).toEqual(planetTransferables(last.msg.data));
  });

  it('reports errors instead of throwing', () => {
    const out: PlanetWorkerResponse[] = [];
    handlePlanetRequest(
      { type: 'generate', requestId: 1, seed: 'deity', gridN: 1 },
      (msg) => out.push(msg),
      deps,
    );
    expect(out.at(-1)?.type).toBe('error');
    expect(out.some((m) => m.type === 'done')).toBe(false);
  });
});

describe('requestPlanet (client)', () => {
  it('resolves with transferred data and a view, forwards progress, terminates the worker', async () => {
    const worker = fakeWorker();
    const stages: string[] = [];
    const result = await requestPlanet('deity', {
      gridN: 16,
      createWorker: () => worker,
      onProgress: (stage) => stages.push(stage),
    });
    expect(worker.terminated).toBe(true);
    expect(new Set(stages)).toEqual(new Set(PLANET_STAGES.map((s) => s.name)));
    expect(result.view.grid.n).toBe(16);
    expect(hashPlanetField(result.data.fields.elevation)).toBe(
      hashPlanetField(generatePlanet('deity', { gridN: 16 }).fields.elevation),
    );
  });

  it('rejects on a worker error message', async () => {
    const worker = fakeWorker();
    await expect(requestPlanet('deity', { gridN: 1, createWorker: () => worker })).rejects.toThrow(
      /planet generation failed/,
    );
    expect(worker.terminated).toBe(true);
  });
});
