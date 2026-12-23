import { describe, expect, it } from 'vitest';
import { chunkKey, type ChunkId } from '../../src/shared/chunk';
import { createSyncChunkBuilder } from '../../src/world/chunkBuilder';
import { ChunkLod } from '../../src/world/chunkLod';
import {
  createChunkWorkerHandler,
  type ChunkWorkerRequest,
  type ChunkWorkerResponse,
} from '../../src/world/chunkWorkerProtocol';
import type { ChunkMeshData } from '../../src/world/faceMesh';
import { packTerrainEdits } from '../../src/world/terrainEdits';
import { TERRAIN_ELEVATION_OVERLAY } from '../../src/world/overlay';
import { LodSelector } from '../../src/world/quadtree';
import { createTerrainChunkBuild } from '../../src/world/terrainChunk';
import {
  chunkWorkerCount,
  createWorkerChunkBuilder,
  type ChunkWorkerTransport,
} from '../../src/world/workerChunkBuilder';

const config = { seed: 'deity', radius: 1, resolution: 5 };

/**
 * In-process fake worker: requests queue up and are only handled when the test calls `step()`,
 * which runs the real worker handler and delivers its response.
 */
class FakeWorker implements ChunkWorkerTransport {
  readonly inbox: ChunkWorkerRequest[] = [];
  readonly built: string[] = [];
  terminated = false;
  #onMessage: ((m: ChunkWorkerResponse) => void) | null = null;
  #onFatal: ((r: string) => void) | null = null;
  readonly #handle = createChunkWorkerHandler((msg) => this.#onMessage?.(msg));

  post(msg: ChunkWorkerRequest): void {
    if (this.terminated) throw new Error('post after terminate');
    this.inbox.push(msg);
  }
  listen(onMessage: (m: ChunkWorkerResponse) => void, onFatal: (r: string) => void): void {
    this.#onMessage = onMessage;
    this.#onFatal = onFatal;
  }
  terminate(): void {
    this.terminated = true;
    this.inbox.length = 0;
  }
  /** Pending build keys (in arrival order). */
  get jobs(): string[] {
    return this.inbox.flatMap((m) => (m.type === 'build' ? [m.key] : []));
  }
  /** Handles the next queued message (init is handled silently). Returns false if idle. */
  step(): boolean {
    const msg = this.inbox.shift();
    if (!msg || this.terminated) return false;
    if (msg.type === 'build') this.built.push(msg.key);
    this.#handle(msg);
    return true;
  }
  /** Handles everything queued, including jobs dispatched while handling. */
  drain(): void {
    while (this.step());
  }
  crash(reason: string): void {
    this.#onFatal?.(reason);
  }
}

const ids = (n: number, lod = 4): ChunkId[] =>
  Array.from({ length: n }, (_, i) => ({ face: 0, lod, x: i, y: 0 }) as ChunkId);
const keys = (list: readonly { id: ChunkId }[]): string[] => list.map((m) => chunkKey(m.id));

function pool(n: number, opts: { maxInFlightPerWorker?: number; maxResultsPerPoll?: number } = {}) {
  const workers = Array.from({ length: n }, () => new FakeWorker());
  const errors: string[] = [];
  const builder = createWorkerChunkBuilder({
    transports: workers,
    init: { type: 'init', config },
    onError: (m) => errors.push(m),
    ...opts,
  });
  // Process the init message.
  for (const w of workers) w.step();
  return { workers, builder, errors };
}

describe('chunkWorkerCount', () => {
  it('uses hardwareConcurrency - 1 clamped to [1, 4]', () => {
    expect(chunkWorkerCount(undefined)).toBe(1);
    expect(chunkWorkerCount(1)).toBe(1);
    expect(chunkWorkerCount(2)).toBe(1);
    expect(chunkWorkerCount(4)).toBe(3);
    expect(chunkWorkerCount(8)).toBe(4);
    expect(chunkWorkerCount(64)).toBe(4);
    expect(chunkWorkerCount(8, 2)).toBe(2);
    expect(chunkWorkerCount(Number.NaN)).toBe(1);
  });
});

describe('createWorkerChunkBuilder', () => {
  it('sends init first to every worker', () => {
    const workers = [new FakeWorker(), new FakeWorker()];
    createWorkerChunkBuilder({ transports: workers, init: { type: 'init', config } });
    for (const w of workers) expect(w.inbox).toEqual([{ type: 'init', config }]);
    expect(() =>
      createWorkerChunkBuilder({ transports: [], init: { type: 'init', config } }),
    ).toThrow();
  });

  it('dispatches in wanted order, limited in flight per worker, spread across workers', () => {
    const { workers, builder } = pool(2, { maxInFlightPerWorker: 2 });
    builder.setWanted(ids(10));
    const [a, b] = workers as [FakeWorker, FakeWorker];
    // Least-busy first: 0 -> a, 1 -> b, 2 -> a, 3 -> b.
    expect(a.jobs).toEqual(['0/4/0/0', '0/4/2/0']);
    expect(b.jobs).toEqual(['0/4/1/0', '0/4/3/0']);
    expect(builder.stats).toMatchObject({ workers: 2, inFlight: 4, queued: 6, ready: 0 });
    // Finishing a job frees a slot, filled at once with the next most urgent id.
    a.step();
    expect(a.jobs).toEqual(['0/4/2/0', '0/4/4/0']);
    expect(builder.stats).toMatchObject({ inFlight: 4, ready: 1, queued: 5 });
  });

  it('re-prioritises on setWanted and never dispatches dropped ids (cancellation)', () => {
    const { workers, builder } = pool(1, { maxInFlightPerWorker: 1 });
    const w = workers[0] as FakeWorker;
    builder.setWanted(ids(5));
    expect(w.jobs).toEqual(['0/4/0/0']);
    // The camera moved: only 3 and 4 are wanted now, 4 most urgent.
    const list = ids(5);
    builder.setWanted([list[4] as ChunkId, list[3] as ChunkId]);
    expect(builder.stats.queued).toBe(2);
    w.drain();
    // 0 was already in flight; it finished, then the new order was followed. 1 and 2 never started.
    expect(w.built).toEqual(['0/4/0/0', '0/4/4/0', '0/4/3/0']);
    const out = builder.poll();
    expect(keys(out)).toEqual(['0/4/4/0', '0/4/3/0']);
    // The stale result (0) was discarded, not returned.
    expect(builder.stats).toMatchObject({ discarded: 1, ready: 0, inFlight: 0, queued: 0 });
  });

  it('returns results through poll() in priority order, capped per poll', () => {
    const { workers, builder } = pool(3, { maxInFlightPerWorker: 2, maxResultsPerPoll: 3 });
    builder.setWanted(ids(8));
    // Workers finish in reverse order.
    for (const w of [...workers].reverse()) w.drain();
    for (const w of workers) w.drain();
    expect(builder.stats.ready).toBe(8);
    expect(keys(builder.poll())).toEqual(['0/4/0/0', '0/4/1/0', '0/4/2/0']);
    expect(keys(builder.poll())).toEqual(['0/4/3/0', '0/4/4/0', '0/4/5/0']);
    expect(keys(builder.poll())).toEqual(['0/4/6/0', '0/4/7/0']);
    expect(builder.poll()).toEqual([]);
    // Perf HUD counters (M1-08): every returned mesh, with the workers' build times.
    expect(builder.stats.built).toBe(8);
    expect(builder.stats.meanBuildMs).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(builder.stats.meanBuildMs)).toBe(true);
  });

  it('does not build an id twice while it is in flight or ready', () => {
    const { workers, builder } = pool(2);
    builder.setWanted(ids(2));
    builder.setWanted(ids(2));
    builder.setWanted([...ids(2), ...ids(2)]);
    for (const w of workers) w.drain();
    builder.setWanted(ids(2));
    expect(workers.flatMap((w) => w.built).sort()).toEqual(['0/4/0/0', '0/4/1/0']);
    expect(builder.poll()).toHaveLength(2);
  });

  it('keeps a result that becomes wanted again before the next poll', () => {
    const { workers, builder } = pool(1, { maxInFlightPerWorker: 1 });
    const [a, b] = ids(2) as [ChunkId, ChunkId];
    builder.setWanted([a]);
    builder.setWanted([b]);
    builder.setWanted([a]);
    (workers[0] as FakeWorker).drain();
    expect(keys(builder.poll())).toEqual([chunkKey(a)]);
  });

  it('marks failed chunks, reports them and does not retry', () => {
    const { workers, builder, errors } = pool(1);
    const bad = { face: 0, lod: 1, x: 9, y: 0 } as ChunkId;
    // chunkKey throws on invalid ids, so craft a valid-looking id that fails inside the worker.
    const w = workers[0] as FakeWorker;
    builder.setWanted(ids(1));
    w.inbox[0] = { type: 'build', key: '0/4/0/0', id: bad };
    w.drain();
    expect(errors).toHaveLength(1);
    expect(builder.stats.failed).toBe(1);
    builder.setWanted(ids(1));
    expect(w.jobs).toEqual([]);
    expect(builder.poll()).toEqual([]);
  });

  it('re-dispatches the jobs of a dead worker, and falls back when all die', () => {
    const workers = [new FakeWorker(), new FakeWorker()];
    const errors: string[] = [];
    let fellBack = 0;
    const build = createTerrainChunkBuild(config);
    const builder = createWorkerChunkBuilder({
      transports: workers,
      init: { type: 'init', config },
      maxInFlightPerWorker: 1,
      onError: (m) => errors.push(m),
      fallback: () => {
        fellBack++;
        return createSyncChunkBuilder(build, { budgetMs: 1e9, maxPerPoll: 10 });
      },
    });
    const [a, b] = workers as [FakeWorker, FakeWorker];
    a.step();
    b.step();
    builder.setWanted(ids(3));
    expect(a.jobs).toEqual(['0/4/0/0']);
    a.crash('boom');
    expect(a.terminated).toBe(true);
    // b finishes its job and then picks up the dead worker's job (more urgent than 2).
    b.step();
    expect(b.jobs).toEqual(['0/4/0/0']);
    b.crash('boom');
    expect(fellBack).toBe(1);
    expect(builder.stats).toMatchObject({ workers: 0, usingFallback: true });
    expect(keys(builder.poll())).toEqual(['0/4/1/0', '0/4/0/0', '0/4/2/0']);
    expect(errors).toHaveLength(2);
  });

  it('dispose terminates workers, drops pending work and ignores late results', () => {
    const { workers, builder } = pool(2);
    builder.setWanted(ids(6));
    const w = workers[0] as FakeWorker;
    const late = w.inbox.slice();
    builder.dispose();
    for (const x of workers) expect(x.terminated).toBe(true);
    expect(w.inbox).toEqual([]);
    expect(builder.stats).toMatchObject({ inFlight: 0, ready: 0, queued: 0, workers: 0 });
    // A message already in transit when terminate() was called is ignored.
    w.terminated = false;
    w.inbox.push(...late);
    w.drain();
    expect(builder.poll()).toEqual([]);
    builder.setWanted(ids(2));
    expect(builder.poll()).toEqual([]);
  });

  it('drives ChunkLod to the same drawn set as the sync builder', () => {
    const lodOptions = {
      radius: 1,
      maxHeight: 0.04,
      resolution: 5,
      maxLod: 4,
      splitErrorPx: 10,
      mergeErrorPx: 7,
      maxLeaves: 32,
    };
    const view = {
      x: 0,
      y: 0.4,
      z: 1.3,
      fovY: 0.9,
      aspect: 0.5,
      viewportHeight: 800,
    };
    const hooks = {
      create: (d: ChunkMeshData) => d,
      setVisible: () => {},
      dispose: () => {},
    };
    const sync = new ChunkLod<ChunkMeshData>({
      selector: new LodSelector(lodOptions),
      builder: createSyncChunkBuilder(createTerrainChunkBuild(config), { budgetMs: 1e9 }),
      hooks,
      cacheCapacity: 256,
    });
    const { workers, builder } = pool(3);
    const viaWorkers = new ChunkLod<ChunkMeshData>({
      selector: new LodSelector(lodOptions),
      builder,
      hooks,
      cacheCapacity: 256,
    });
    for (let frame = 0; frame < 200; frame++) {
      sync.update(view);
      viaWorkers.update(view);
      for (const w of workers) w.step(); // one job per worker per frame
    }
    expect(sync.stats.pending).toBe(0);
    expect(viaWorkers.stats.pending).toBe(0);
    expect([...viaWorkers.drawnKeys].sort()).toEqual([...sync.drawnKeys].sort());
    expect(viaWorkers.stats.drawn).toBeGreaterThan(6);
  });

  it('configure: posts the update, drops results of older epochs, rebuilds with the new data', () => {
    const { workers, builder } = pool(1, { maxInFlightPerWorker: 2 });
    const w = workers[0] as FakeWorker;
    builder.setWanted(ids(3));
    expect(w.jobs).toEqual(['0/4/0/0', '0/4/1/0']);
    builder.configure({ overlay: TERRAIN_ELEVATION_OVERLAY });
    expect(w.inbox.map((m) => m.type)).toEqual(['build', 'build', 'configure']);
    // The two old jobs still occupy the worker: nothing new is dispatched until they answer.
    expect(builder.stats.inFlight).toBe(0);
    w.step();
    w.step(); // old results arrive and are discarded; their slots free up
    expect(builder.stats.discarded).toBe(2);
    w.step(); // configure
    builder.setWanted(ids(3));
    const builds = w.inbox.filter((m) => m.type === 'build');
    expect(builds.map((m) => (m.type === 'build' ? m.epoch : -1))).toEqual([1, 1]);
    w.drain();
    builder.setWanted(ids(3));
    w.drain();
    const meshes = builder.poll();
    expect(keys(meshes)).toEqual(['0/4/0/0', '0/4/1/0', '0/4/2/0']);
    const ref = createTerrainChunkBuild(config, undefined, { overlay: TERRAIN_ELEVATION_OVERLAY });
    for (const m of meshes) expect(m.colors).toEqual(ref(m.id).colors);
  });

  it('configure clears ready results and recreates the fallback with the merged shared data', () => {
    const workers = [new FakeWorker()];
    const seen: unknown[] = [];
    const builder = createWorkerChunkBuilder({
      transports: workers,
      init: { type: 'init', config, shared: { planetGridN: 4 } },
      onError: () => {},
      fallback: (shared) => {
        seen.push(shared);
        return createSyncChunkBuilder(createTerrainChunkBuild(config), { budgetMs: 1e9 });
      },
    });
    const w = workers[0] as FakeWorker;
    w.step();
    builder.setWanted(ids(1));
    w.drain();
    expect(builder.stats.ready).toBe(1);
    builder.configure({ overlay: null });
    expect(builder.stats.ready).toBe(0);
    w.crash('gone');
    expect(seen).toEqual([{ planetGridN: 4, overlay: null }]);
    builder.configure({ overlay: TERRAIN_ELEVATION_OVERLAY });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ planetGridN: 4, overlay: TERRAIN_ELEVATION_OVERLAY });
    // The new fallback keeps the wanted list.
    expect(keys(builder.poll())).toEqual(['0/4/0/0']);
  });

  it('setTerrainEdits drops only the affected work; the rest stays valid in its older epoch', () => {
    const { workers, builder } = pool(1, { maxInFlightPerWorker: 2 });
    const w = workers[0] as FakeWorker;
    const affects = (id: ChunkId): boolean => id.x === 1 || id.x === 2;
    builder.setWanted(ids(4));
    w.step();
    w.step(); // 0 and 1 are ready, 2 and 3 in flight
    expect(builder.stats).toMatchObject({ ready: 2, inFlight: 2 });
    const packed = packTerrainEdits([{ center: { x: 1, y: 0, z: 0 }, radius: 0.01, metres: 8 }]);
    builder.setTerrainEdits(packed, affects);
    expect(builder.stats).toMatchObject({ ready: 1, inFlight: 1 });
    expect(w.inbox.at(-1)).toEqual({ type: 'edits', terrainEdits: packed });
    w.step(); // 2 comes back from the old ground: too late
    expect(builder.stats).toMatchObject({ discarded: 1, ready: 1 });
    w.step(); // 3 comes back: as good as new
    expect(builder.stats).toMatchObject({ discarded: 1, ready: 2 });
    expect(keys(builder.poll())).toEqual(['0/4/0/0', '0/4/3/0']);
    builder.setWanted(ids(4).slice(1, 3));
    w.drain();
    expect(keys(builder.poll())).toEqual(['0/4/1/0', '0/4/2/0']);
    expect(w.built.filter((k) => k === '0/4/3/0')).toHaveLength(1);
  });

  it('a second edit outdates the rebuild of the first; the fallback starts with the edits', () => {
    const workers = [new FakeWorker()];
    const seen: unknown[] = [];
    const passed: Float64Array[] = [];
    const builder = createWorkerChunkBuilder({
      transports: workers,
      init: { type: 'init', config },
      onError: () => {},
      fallback: (shared) => {
        seen.push(shared);
        return {
          ...createSyncChunkBuilder(createTerrainChunkBuild(config), { budgetMs: 1e9 }),
          setTerrainEdits: (packed: Float64Array) => passed.push(packed),
        };
      },
    });
    const w = workers[0] as FakeWorker;
    const [a, b, c] = [new Float64Array(0), new Float64Array(0), new Float64Array(0)];
    builder.setTerrainEdits(a, () => true);
    builder.setWanted(ids(1));
    builder.setTerrainEdits(b, () => true);
    builder.setWanted(ids(1));
    w.drain();
    expect(builder.stats.discarded).toBe(1);
    expect(builder.poll()).toHaveLength(1);
    w.crash('gone');
    expect((seen[0] as { terrainEdits: unknown }).terrainEdits).toBe(b);
    builder.setTerrainEdits(c, () => true);
    expect(passed).toEqual([c]);
    expect(seen).toHaveLength(1);
  });
});
