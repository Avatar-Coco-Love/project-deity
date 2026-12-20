import { describe, expect, it } from 'vitest';
import { chunkKey, type ChunkId } from '../../src/shared/chunk';
import {
  createChunkWorkerHandler,
  meshTransferables,
  type ChunkWorkerResponse,
} from '../../src/world/chunkWorkerProtocol';
import { buildChunkMesh } from '../../src/world/faceMesh';
import { createTerrain } from '../../src/world/terrain';
import { createTerrainChunkBuild, skirtDepthForLod } from '../../src/world/terrainChunk';
import {
  RAMP_LUT_SIZE,
  TERRAIN_ELEVATION_OVERLAY,
  rampLinearLut,
  type OverlaySpec,
} from '../../src/world/overlay';
import { copySharedForTransfer, mergeChunkShared } from '../../src/world/chunkWorkerProtocol';

const config = { seed: 'deity', radius: 1, resolution: 9 };

function collect(): {
  out: { msg: ChunkWorkerResponse; transfer: ArrayBuffer[] }[];
  handle: ReturnType<typeof createChunkWorkerHandler>;
} {
  const out: { msg: ChunkWorkerResponse; transfer: ArrayBuffer[] }[] = [];
  const handle = createChunkWorkerHandler((msg, transfer) => out.push({ msg, transfer }));
  return { out, handle };
}

describe('createChunkWorkerHandler', () => {
  it('builds the same mesh as the main-thread build (determinism)', () => {
    const { out, handle } = collect();
    handle({ type: 'init', config });
    const ids: ChunkId[] = [
      { face: 0, lod: 0, x: 0, y: 0 },
      { face: 3, lod: 2, x: 1, y: 3 },
      { face: 5, lod: 6, x: 40, y: 17 },
    ];
    for (const id of ids) handle({ type: 'build', key: chunkKey(id), id });
    const sync = createTerrainChunkBuild(config);
    expect(out).toHaveLength(ids.length);
    out.forEach(({ msg }, i) => {
      const id = ids[i] as ChunkId;
      expect(msg.type).toBe('built');
      if (msg.type !== 'built') return;
      expect(msg.key).toBe(chunkKey(id));
      const ref = sync(id);
      expect(msg.mesh.id).toEqual(id);
      expect(msg.mesh.positions).toEqual(ref.positions);
      expect(msg.mesh.normals).toEqual(ref.normals);
      expect(msg.mesh.colors).toEqual(ref.colors);
      expect(msg.mesh.indices).toEqual(ref.indices);
    });
  });

  it('matches the planet scene build (radius * heightAt, colorAt, lod skirt)', () => {
    const { out, handle } = collect();
    const cfg = { seed: 42, radius: 2, resolution: 5 };
    handle({ type: 'init', config: cfg });
    const id: ChunkId = { face: 2, lod: 3, x: 5, y: 2 };
    handle({ type: 'build', key: chunkKey(id), id });
    const terrain = createTerrain(42);
    const ref = buildChunkMesh(id, {
      resolution: 5,
      radius: 2,
      skirtDepth: skirtDepthForLod(3, 5, 2),
      heightFn: (x, y, z) => 2 * terrain.heightAt(x, y, z),
      colorFn: terrain.colorAt,
    });
    const msg = out[0]?.msg;
    expect(msg?.type === 'built' && msg.mesh.positions).toEqual(ref.positions);
  });

  it('lists every mesh buffer as transferable, once', () => {
    const { out, handle } = collect();
    handle({ type: 'init', config });
    const id: ChunkId = { face: 1, lod: 1, x: 1, y: 0 };
    handle({ type: 'build', key: chunkKey(id), id });
    const { msg, transfer } = out[0] as { msg: ChunkWorkerResponse; transfer: ArrayBuffer[] };
    if (msg.type !== 'built') throw new Error('expected built');
    const m = msg.mesh;
    expect(transfer).toHaveLength(5);
    expect(new Set(transfer)).toEqual(
      new Set([
        m.positions.buffer,
        m.normals.buffer,
        m.colors?.buffer,
        m.temperatures?.buffer,
        m.indices.buffer,
      ]),
    );
    expect(meshTransferables(m)).toEqual(transfer);
  });

  it('reports errors instead of throwing', () => {
    const { out, handle } = collect();
    const id: ChunkId = { face: 0, lod: 0, x: 0, y: 0 };
    handle({ type: 'build', key: '0/0/0/0', id });
    expect(out[0]?.msg).toMatchObject({ type: 'error', key: '0/0/0/0' });
    handle({ type: 'init', config });
    const bad = { face: 0, lod: 1, x: 5, y: 0 } as ChunkId;
    handle({ type: 'build', key: 'bad', id: bad });
    expect(out[1]?.msg).toMatchObject({ type: 'error', key: 'bad' });
    expect(out[1]?.transfer).toEqual([]);
  });

  it('colors chunks by a terrain overlay from init.shared (same as the main-thread build)', () => {
    const { out, handle } = collect();
    handle({ type: 'init', config, shared: { overlay: TERRAIN_ELEVATION_OVERLAY } });
    const id: ChunkId = { face: 2, lod: 2, x: 1, y: 2 };
    handle({ type: 'build', key: chunkKey(id), id });
    const msg = out[0]?.msg;
    if (msg?.type !== 'built') throw new Error('expected built');
    const ref = createTerrainChunkBuild(config, createTerrain('deity'), {
      overlay: TERRAIN_ELEVATION_OVERLAY,
    })(id);
    expect(msg.mesh.colors).toEqual(ref.colors);
    expect(msg.mesh.colors).not.toEqual(createTerrainChunkBuild(config)(id).colors);
    // Heights never depend on the overlay.
    expect(msg.mesh.positions).toEqual(createTerrainChunkBuild(config)(id).positions);
  });

  it('configure: field overlay colors come from the planet field sampled in the worker', () => {
    const { out, handle } = collect();
    handle({ type: 'init', config });
    const n = 4;
    const field = new Float32Array(6 * n * n).fill(7.5);
    const spec: OverlaySpec = {
      id: 'field:t',
      label: 't',
      source: 'field',
      field: 't',
      ramp: 'viridis',
      scale: 'linear',
      min: 0,
      max: 10,
      units: 'u',
    };
    handle({ type: 'configure', epoch: 3, shared: { planetGridN: n, fields: { t: field } } });
    handle({ type: 'configure', epoch: 4, shared: { overlay: spec } }); // fields are kept
    const id: ChunkId = { face: 4, lod: 1, x: 0, y: 1 };
    handle({ type: 'build', key: chunkKey(id), id, epoch: 4 });
    const msg = out[0]?.msg;
    if (msg?.type !== 'built') throw new Error('expected built');
    expect(msg.epoch).toBe(4);
    const lut = rampLinearLut('viridis');
    const i = 3 * Math.round(0.75 * (RAMP_LUT_SIZE - 1));
    const colors = msg.mesh.colors as Float32Array;
    for (let v = 0; v < colors.length; v += 3) {
      expect([colors[v], colors[v + 1], colors[v + 2]]).toEqual([lut[i], lut[i + 1], lut[i + 2]]);
    }
    // Overlay off again: biome colors.
    handle({ type: 'configure', epoch: 5, shared: { overlay: null } });
    handle({ type: 'build', key: chunkKey(id), id, epoch: 5 });
    const again = out[1]?.msg;
    expect(again?.type === 'built' && again.mesh.colors).toEqual(
      createTerrainChunkBuild(config)(id).colors,
    );
  });

  it('field overlays without the field fall back to biome colors', () => {
    const { out, handle } = collect();
    const spec: OverlaySpec = { ...TERRAIN_ELEVATION_OVERLAY, source: 'field', field: 'nope' };
    handle({ type: 'init', config, shared: { planetGridN: 4, overlay: spec } });
    const id: ChunkId = { face: 0, lod: 0, x: 0, y: 0 };
    handle({ type: 'build', key: chunkKey(id), id });
    const msg = out[0]?.msg;
    expect(msg?.type === 'built' && msg.mesh.colors).toEqual(
      createTerrainChunkBuild(config)(id).colors,
    );
  });

  it('mergeChunkShared replaces present keys and merges fields by name', () => {
    const a = new Float32Array(1);
    const b = new Float32Array(2);
    const merged = mergeChunkShared(
      { planetGridN: 8, fields: { a }, overlay: TERRAIN_ELEVATION_OVERLAY },
      { fields: { b } },
    );
    expect(merged).toEqual({
      planetGridN: 8,
      fields: { a, b },
      overlay: TERRAIN_ELEVATION_OVERLAY,
    });
    expect(mergeChunkShared(merged, { overlay: null }).overlay).toBeNull();
    expect(mergeChunkShared(merged, {}).overlay).toBe(TERRAIN_ELEVATION_OVERLAY);
  });
});

describe('copySharedForTransfer', () => {
  it('copies each field array and lists the copies for transfer', () => {
    const a = new Float32Array([1, 2, 3]);
    const b = new Uint8Array([4, 5]);
    const shared = { planetGridN: 8, overlay: null, planetDetail: true, fields: { a, b } };
    const { shared: out, transfer } = copySharedForTransfer(shared);
    expect(out.planetGridN).toBe(8);
    expect(out.planetDetail).toBe(true);
    expect(out.fields?.a).toEqual(a);
    expect(out.fields?.a).not.toBe(a);
    expect(out.fields?.b).toEqual(b);
    expect(transfer).toEqual([out.fields?.a?.buffer, out.fields?.b?.buffer]);
    // Transferring the copies leaves the originals intact.
    structuredClone(out, { transfer });
    expect(Array.from(a)).toEqual([1, 2, 3]);
    expect(copySharedForTransfer({ overlay: null })).toEqual({
      shared: { overlay: null },
      transfer: [],
    });
  });
});
