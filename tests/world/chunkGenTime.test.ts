import { describe, expect, it } from 'vitest';
import {
  LOD_CHUNK_RESOLUTION,
  LOD_MAX_LEVEL,
  LOD_TRIANGLES_PER_CHUNK,
} from '../../src/render/planetLod';
import type { ChunkId } from '../../src/shared/chunk';
import { createSyncChunkBuilder } from '../../src/world/chunkBuilder';
import type { ChunkMeshData } from '../../src/world/faceMesh';
import { createPlanetGrid } from '../../src/world/planetGrid';
import { planetDetailFor } from '../../src/world/planetTerrain';
import { createTerrain } from '../../src/world/terrain';
import { type TerrainChunkExtras, createTerrainChunkBuild } from '../../src/world/terrainChunk';
import { sharedPlanet } from '../support/sharedPlanet';

/**
 * CI smoke check for chunk generation time (M1-08, docs/ARCHITECTURE.md "Performance budgets"):
 * the production chunk build (terrain heights, biome colors, skirt, 33 x 33) through the
 * synchronous builder, at every lod. Workers run the same build function, so this bounds what a
 * worker spends per chunk. ~3-5 ms per chunk locally; the limit is generous for slow CI runners.
 */
const MEAN_CHUNK_MS_LIMIT = 25;
const CHUNKS_PER_LOD = 4;

describe('chunk generation time (smoke)', () => {
  const config = { seed: 'deity', radius: 1, resolution: LOD_CHUNK_RESOLUTION };
  /** On the planet's data, with rivers, plants and the ambient occlusion (M3-32). */
  const onPlanet = (): ReturnType<typeof createTerrainChunkBuild> => {
    const base = createTerrain(config.seed);
    const grid = createPlanetGrid(128);
    const fields = sharedPlanet(config.seed, 128).fields as never;
    const detail = planetDetailFor(grid, fields, base, config.seed);
    return createTerrainChunkBuild(config, base, { grid, detail, fields } as TerrainChunkExtras);
  };

  it.each([
    ['of the first terrain', () => createTerrainChunkBuild(config)],
    ['of the whole planet', onPlanet],
  ])(
    `builds chunks %s at every lod in under ${MEAN_CHUNK_MS_LIMIT} ms each on average`,
    (what, make) => {
      const build = make();
      const ids: ChunkId[] = [];
      for (let lod = 0; lod <= LOD_MAX_LEVEL; lod++) {
        const side = 1 << lod;
        for (let i = 0; i < CHUNKS_PER_LOD; i++) {
          // Spread over faces and across each face (deterministic).
          const face = (lod + i) % 6;
          const x = Math.floor(((i + 0.5) / CHUNKS_PER_LOD) * side);
          const y = Math.floor(((CHUNKS_PER_LOD - i - 0.5) / CHUNKS_PER_LOD) * side);
          ids.push({ face, lod, x, y } as ChunkId);
        }
      }
      build(ids[0] as ChunkId); // warm-up (JIT), not timed

      const builder = createSyncChunkBuilder(build, { maxPerPoll: Infinity, budgetMs: Infinity });
      builder.setWanted(ids);
      const t0 = performance.now();
      const meshes: ChunkMeshData[] = builder.poll();
      const ms = performance.now() - t0;

      expect(meshes).toHaveLength(ids.length);
      for (const m of meshes) expect(m.indices.length / 3).toBe(LOD_TRIANGLES_PER_CHUNK);
      const mean = ms / ids.length;
      console.info(`[chunk gen] ${ids.length} chunks ${what}, mean ${mean.toFixed(2)} ms`);
      expect(mean).toBeLessThan(MEAN_CHUNK_MS_LIMIT);
    },
  );
});
