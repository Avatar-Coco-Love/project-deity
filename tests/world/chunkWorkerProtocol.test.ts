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
    expect(transfer).toHaveLength(4);
    expect(new Set(transfer)).toEqual(
      new Set([m.positions.buffer, m.normals.buffer, m.colors?.buffer, m.indices.buffer]),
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
});
