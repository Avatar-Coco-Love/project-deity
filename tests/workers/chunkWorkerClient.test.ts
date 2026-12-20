import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunkKey, type ChunkId } from '../../src/shared/chunk';
import { createTerrainChunkBuilder, parseChunkWorkers } from '../../src/workers/chunkWorkerClient';
import { createTerrainChunkBuild } from '../../src/world/terrainChunk';
import { TERRAIN_ELEVATION_OVERLAY, type OverlaySpec } from '../../src/world/overlay';
import { createPlanetGrid } from '../../src/world/planetGrid';

const config = { seed: 'deity', radius: 1, resolution: 5 };
const root: ChunkId = { face: 0, lod: 0, x: 0, y: 0 };

describe('parseChunkWorkers', () => {
  it('reads ?workers=N', () => {
    expect(parseChunkWorkers('')).toBeUndefined();
    expect(parseChunkWorkers('?workers=0')).toBe(0);
    expect(parseChunkWorkers('?seed=4&workers=3')).toBe(3);
    expect(parseChunkWorkers('?workers=-1')).toBeUndefined();
    expect(parseChunkWorkers('?workers=abc')).toBeUndefined();
    expect(parseChunkWorkers('?workers=999')).toBeUndefined();
  });
});

describe('createTerrainChunkBuilder', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('falls back to the synchronous builder without Worker (node)', () => {
    expect(typeof Worker).toBe('undefined');
    const b = createTerrainChunkBuilder(config);
    b.setWanted([root]);
    const [mesh] = b.poll();
    expect(mesh && chunkKey(mesh.id)).toBe(chunkKey(root));
    expect(mesh?.positions).toEqual(createTerrainChunkBuild(config)(root).positions);
    b.dispose();
  });

  it('uses the synchronous builder when asked for 0 workers', () => {
    const ctor = vi.fn();
    vi.stubGlobal('Worker', ctor);
    const b = createTerrainChunkBuilder(config, { workers: 0 });
    b.setWanted([root]);
    expect(b.poll()).toHaveLength(1);
    expect(ctor).not.toHaveBeenCalled();
  });

  it('falls back when workers cannot be constructed', () => {
    vi.stubGlobal(
      'Worker',
      vi.fn(() => {
        throw new Error('blocked');
      }),
    );
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const b = createTerrainChunkBuilder(config, { workers: 2 });
    b.setWanted([root]);
    expect(b.poll()).toHaveLength(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('the synchronous builder is configurable (overlay colors, planet grid from the caller)', () => {
    const grid = createPlanetGrid(4);
    const b = createTerrainChunkBuilder(config, { workers: 0, planetGrid: () => grid });
    b.configure({ overlay: TERRAIN_ELEVATION_OVERLAY });
    b.setWanted([root]);
    const [mesh] = b.poll();
    expect(mesh?.colors).toEqual(
      createTerrainChunkBuild(config, undefined, { overlay: TERRAIN_ELEVATION_OVERLAY })(root)
        .colors,
    );
    const spec: OverlaySpec = {
      ...TERRAIN_ELEVATION_OVERLAY,
      id: 'field:t',
      source: 'field',
      field: 't',
    };
    b.configure({ fields: { t: new Float32Array(grid.cellCount) }, overlay: spec });
    b.setWanted([root]);
    const [m2] = b.poll();
    expect(m2?.colors).toEqual(
      createTerrainChunkBuild(config, undefined, {
        overlay: spec,
        grid,
        fields: { t: new Float32Array(grid.cellCount) },
      })(root).colors,
    );
    b.dispose();
  });
});
