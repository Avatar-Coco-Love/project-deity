import { describe, expect, it } from 'vitest';
import type { ChunkId } from '../../src/shared/chunk';
import { sphereToFaceUv } from '../../src/shared/cubeSphere';
import type { Vec3 } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { createPlanetView } from '../../src/world/planet';
import { createPlanetTerrain, planetDetailFor } from '../../src/world/planetTerrain';
import { createTerrain } from '../../src/world/terrain';
import { createTerrainChunkBuild } from '../../src/world/terrainChunk';
import { PLANT_TYPES, PlantKind } from '../../src/world/vegetation/palette';
import { encodeSeaLevelTemperatures } from '../../src/world/seasonalTemperature';
import { createWorld } from '../../src/world/worldQuery';
import { planOf } from '../support/openingWorld';
import { sharedPlanet } from '../support/sharedPlanet';

const SEED = 1;
const view = createPlanetView(sharedPlanet(SEED, 64));
const base = createTerrain(SEED);
const detail = planetDetailFor(view.grid, view.data.fields as never, base, SEED);
if (!detail) throw new Error('no detail');
const world = createWorld(view, { terrain: createPlanetTerrain(base, detail) });
const SEASONS = [
  'temperatureSpring',
  'temperatureSummer',
  'temperatureAutumn',
  'temperatureWinter',
] as const;
/** As the chunk workers build it. */
const build = createTerrainChunkBuild({ seed: SEED, radius: 1, resolution: 9 }, base, {
  grid: view.grid,
  detail,
  fields: view.data.fields as never,
  seasonTemperature: encodeSeaLevelTemperatures(
    view.data.fields.elevation as Float32Array,
    SEASONS.map((s) => view.data.fields[s] as Float32Array),
  ),
});
const { home } = planOf(world, SEED).place;
const chunkAt = (p: Vec3, lod: number): ChunkId => {
  const { face, u, v } = sphereToFaceUv(p);
  const at = (t: number) => Math.min(2 ** lod - 1, Math.floor(((t + 1) / 2) * 2 ** lod));
  return { face, lod, x: at(u), y: at(v) };
};

describe('the trees of the world (M5-59)', () => {
  it('are those of the chunks, under the same key in every lod', () => {
    let trees = 0;
    for (const lod of [5, 6]) {
      const plants = build(chunkAt(home, lod)).plants;
      if (!plants) throw new Error('no plants');
      for (let k = 0; k < plants.count; k++) {
        const [type = 0, size, tint, rotation] = plants.attributes.subarray(4 * k, 4 * k + 4);
        const tree = world.treeAt(plants.cells[k] as number);
        if (PLANT_TYPES[type]?.kind !== PlantKind.Tree) {
          expect(tree).toBeNull();
          continue;
        }
        trees++;
        expect(tree).toMatchObject({ cell: plants.cells[k], type, size, tint, rotation });
        const [x = 0, y = 0, z = 0] = plants.positions.subarray(3 * k, 3 * k + 3);
        const l = Math.hypot(x, y, z);
        const at = tree?.at as Vec3;
        const off = Math.hypot(at.x - x / l, at.y - y / l, at.z - z / l) * PLANET_RADIUS_M;
        expect(off).toBeLessThan(0.01);
      }
    }
    expect(trees).toBeGreaterThan(100);
  });

  it('stay the same trees when the ground beside them is shaped', () => {
    const [tree] = world.treesNear(home, 200);
    if (!tree) throw new Error('no tree');
    world.setTerrainEdits([{ center: tree.at, radius: 60 / PLANET_RADIUS_M, metres: 5 }]);
    const after = world.treeAt(tree.cell);
    world.setTerrainEdits([]);
    if (after) expect(after).toMatchObject({ cell: tree.cell, type: tree.type, size: tree.size });
    expect(world.treeAt(tree.cell)).toEqual(tree);
  });

  it('near a place are all of them, the nearest first', () => {
    const near = world.treesNear(home, 120);
    const away = near.map(
      ({ at }) => Math.hypot(at.x - home.x, at.y - home.y, at.z - home.z) * PLANET_RADIUS_M,
    );
    expect(near.length).toBeGreaterThan(5);
    expect(away).toEqual([...away].sort((a, b) => a - b));
    expect(away.at(-1)).toBeLessThanOrEqual(120);
    const cells = new Set(near.map((t) => t.cell));
    expect(cells.size).toBe(near.length);
    const { plants } = build(chunkAt(home, 6));
    for (let k = 0; k < (plants?.count ?? 0); k++) {
      const tree = world.treeAt(plants?.cells[k] as number);
      if (!tree) continue;
      const { x, y, z } = tree.at;
      const d = Math.hypot(x - home.x, y - home.y, z - home.z) * PLANET_RADIUS_M;
      if (d < 119) expect(cells.has(tree.cell)).toBe(true);
    }
  });
});
