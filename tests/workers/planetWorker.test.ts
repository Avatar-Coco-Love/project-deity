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
import { PlanetGrid } from '../../src/world/planetGrid';
import {
  createPlanetDetail,
  planetDetailDataFor,
  planetDetailFields,
  planetDetailTransferables,
} from '../../src/world/planetTerrain';
import { createTerrain } from '../../src/world/terrain';

const deps = { generate: generatePlanet, transferables: planetTransferables, now: () => 0 };
const detailDeps = {
  ...deps,
  detail: planetDetailDataFor,
  detailTransferables: planetDetailTransferables,
};

/** In-process fake worker: runs the real handler and delivers via a transferring structured clone. */
function fakeWorker(
  handler = handlePlanetRequest,
  handlerDeps: Parameters<typeof handlePlanetRequest>[2] = deps,
): PlanetWorkerLike & { terminated: boolean } {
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
          handlerDeps,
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

  it('derives the terrain detail (M2-07) and transfers it with the data', () => {
    let posted: { msg: PlanetWorkerResponse; transfer: Transferable[] | undefined } | null = null;
    handlePlanetRequest(
      { type: 'generate', requestId: 3, seed: 'deity', gridN: 32 },
      (msg, transfer) => {
        if (msg.type === 'done') posted = { msg, transfer };
      },
      detailDeps,
    );
    const done = posted as { msg: PlanetWorkerResponse; transfer: Transferable[] } | null;
    if (!done || done.msg.type !== 'done') throw new Error('no result');
    const { data, detail } = done.msg;
    expect(detail).toBeDefined();
    // Same as deriving it on another thread from the same data.
    const grid = PlanetGrid.fromBuffers(data.grid);
    const fields = planetDetailFields(data.fields as never, data.cellCount);
    if (!fields || !detail) throw new Error('missing');
    const ref = createPlanetDetail(grid, fields, createTerrain('deity'), 'deity');
    expect(detail.correction).toEqual(ref.correction);
    expect(detail.rivers.segments).toEqual(ref.rivers.segments);
    expect(detail.rivers.bucketSegs).toEqual(ref.rivers.bucketSegs);
    // Every buffer once; the shared biome array is not listed twice.
    const transfer = done.transfer;
    expect(new Set(transfer).size).toBe(transfer.length);
    for (const b of planetDetailTransferables(detail)) expect(transfer).toContain(b);
    expect(detail.biome).toBe(data.fields.biome);
  });

  it('still posts the data when the detail step fails', () => {
    const out: PlanetWorkerResponse[] = [];
    handlePlanetRequest(
      { type: 'generate', requestId: 4, seed: 'deity', gridN: 16 },
      (msg) => out.push(msg),
      {
        ...deps,
        detail: () => {
          throw new Error('boom');
        },
      },
    );
    const last = out.at(-1);
    expect(last?.type).toBe('done');
    if (last?.type === 'done') expect(last.detail).toBeUndefined();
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

  it('passes the worker-derived detail through (identity-preserving clone)', async () => {
    const result = await requestPlanet('deity', {
      gridN: 16,
      createWorker: () => fakeWorker(handlePlanetRequest, detailDeps),
    });
    expect(result.detail).not.toBeNull();
    expect(result.detail?.biome).toBe(result.data.fields.biome);
    expect(result.detail?.correction.length).toBe(result.data.cellCount);
  });

  it('rejects on a worker error message', async () => {
    const worker = fakeWorker();
    await expect(requestPlanet('deity', { gridN: 1, createWorker: () => worker })).rejects.toThrow(
      /planet generation failed/,
    );
    expect(worker.terminated).toBe(true);
  });
});
