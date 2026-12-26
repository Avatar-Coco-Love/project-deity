import { beforeAll, describe, expect, it } from 'vitest';
import type { ChunkId } from '../../src/shared/chunk';
import { chunkUvBounds } from '../../src/shared/chunk';
import {
  faceBasis,
  faceUvToSphere,
  sphereToFaceUvInto,
  type Face,
} from '../../src/shared/cubeSphere';
import { Biome, BIOME_COUNT } from '../../src/world/biomes';
import { meshTransferables } from '../../src/world/chunkWorkerProtocol';
import { TERRAIN_ELEVATION_OVERLAY } from '../../src/world/overlay';
import { createPlanetView, type PlanetData } from '../../src/world/planet';
import { PlanetGrid } from '../../src/world/planetGrid';
import {
  createPlanetDetail,
  createPlanetTerrain,
  planetDetailDataFor,
  planetDetailFields,
  type PlanetTerrain,
} from '../../src/world/planetTerrain';
import { createTemperatureFn } from '../../src/world/seasonalTemperature';
import { createTerrain } from '../../src/world/terrain';
import { CHUNK_SEASON_RAIN_FIELD, createTerrainChunkBuild } from '../../src/world/terrainChunk';
import type { ChunkMeshData } from '../../src/world/faceMesh';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import {
  BIOME_PALETTES,
  PLANT_LAKE_BEACH_M,
  PLANT_RIVER_BANK_M,
  TREE_RIVER_BANK_M,
  PLANT_LATTICE_N,
  PLANT_TYPE_COUNT,
  PLANT_TYPES,
  PlantKind,
  PlantType,
  createPlantScatter,
  decodeSeasonRain,
  encodeSeasonRain,
  foliage,
  forageIndex,
  paletteEntries,
  paletteFor,
  pickPlantType,
  plantCellKey,
  plantKindsForLod,
  vegetationCover,
  type PlantDecision,
  type PlantInstances,
  type PlantScatter,
  type VegetationInputs,
} from '../../src/world/vegetation';
import { createWorld, fertility } from '../../src/world/worldQuery';
import { sharedPlanet } from '../support/sharedPlanet';
import { fastExpect } from '../support/fastExpect';

const SEED = 'deity';
const N = 32;
let data: PlanetData;
let grid: PlanetGrid;
let terrain: PlanetTerrain;
let scatter: PlantScatter;
let seasonTemperature: Int8Array;

beforeAll(() => {
  data = sharedPlanet(SEED, N);
  grid = PlanetGrid.fromBuffers(data.grid);
  const base = createTerrain(SEED);
  const fields = planetDetailFields(data.fields as never, data.cellCount);
  if (!fields) throw new Error('missing detail fields');
  terrain = createPlanetTerrain(
    base,
    createPlanetDetail(grid, fields, base, SEED),
  ) as PlanetTerrain;
  seasonTemperature = planetDetailDataFor(data)?.seasonTemperature as Int8Array;
  scatter = makeScatter();
}, 30_000);

function makeScatter(): PlantScatter {
  return createPlantScatter({
    seed: SEED,
    radius: 1,
    terrain,
    grid,
    vegetationCover: data.fields.vegetationCover,
    treeCover: data.fields.treeCover,
    temperatureFn: createTemperatureFn(grid, seasonTemperature, terrain),
  });
}

const UV = new Float64Array(2);
/** The lod chunk containing a direction. */
function chunkAt(x: number, y: number, z: number, lod: number): ChunkId {
  const face = sphereToFaceUvInto(x, y, z, UV);
  const s = 1 << lod;
  const cx = Math.min(s - 1, Math.floor((((UV[0] as number) + 1) / 2) * s));
  const cy = Math.min(s - 1, Math.floor((((UV[1] as number) + 1) / 2) * s));
  return { face, lod, x: cx, y: cy } as ChunkId;
}
const centre = (c: number): [number, number, number] => [
  grid.centers[3 * c] as number,
  grid.centers[3 * c + 1] as number,
  grid.centers[3 * c + 2] as number,
];
/** Lod-6 chunks at the centres of up to `max` cells matching `pred` (strided over the planet). */
function chunksWhere(pred: (c: number) => boolean, max: number, lod = 6): ChunkId[] {
  const out: ChunkId[] = [];
  const seen = new Set<string>();
  for (let c = 0; c < data.cellCount && out.length < max; c += 7) {
    if (!pred(c)) continue;
    const id = chunkAt(...centre(c), lod);
    const k = `${id.face}/${id.x}/${id.y}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(id);
  }
  return out;
}
const children = (id: ChunkId): ChunkId[] =>
  [0, 1, 2, 3].map(
    (k) =>
      ({
        face: id.face,
        lod: id.lod + 1,
        x: 2 * id.x + (k & 1),
        y: 2 * id.y + (k >> 1),
      }) as ChunkId,
  );
const plants = (id: ChunkId): PlantInstances => {
  const p = scatter.chunk(id);
  if (!p) throw new Error('no plants at this lod');
  return p;
};
const kindOf = (type: number): PlantKind => (PLANT_TYPES[type] as { kind: PlantKind }).kind;

describe('plant palettes', () => {
  it('lists every plant type once with consistent kinds and ranges', () => {
    expect(PLANT_TYPES).toHaveLength(PLANT_TYPE_COUNT);
    for (let t = 1; t < PLANT_TYPE_COUNT; t++) {
      const info = PLANT_TYPES[t] as (typeof PLANT_TYPES)[number];
      expect(info.heightM[0]).toBeGreaterThan(0);
      expect(info.heightM[1]).toBeGreaterThanOrEqual(info.heightM[0]);
      expect(['evergreen', 'deciduous', 'dry-season']).toContain(info.seasonality);
    }
    expect(BIOME_PALETTES).toHaveLength(BIOME_COUNT);
    for (const p of BIOME_PALETTES) {
      for (const kind of [PlantKind.Tree, PlantKind.Shrub, PlantKind.Grass]) {
        for (const en of paletteEntries(p, kind)) expect(kindOf(en.type)).toBe(kind);
      }
      expect(p.maxCover).toBeLessThanOrEqual(1);
    }
    for (const b of [Biome.DeepOcean, Biome.Ocean, Biome.SeaIce, Biome.Snow]) {
      expect(paletteFor(b).maxCover).toBe(0);
    }
  });

  it('picks species by weight and drops entries whose temperature condition fails', () => {
    const beach = paletteFor(Biome.Beach);
    expect(pickPlantType(beach, PlantKind.Tree, 25, 0.1)).toBe(PlantType.Palm);
    for (let r = 0; r < 1; r += 0.05) {
      expect(pickPlantType(beach, PlantKind.Tree, 12, r)).toBe(PlantType.Conifer);
    }
    const counts = new Map<number, number>();
    const forest = paletteFor(Biome.Forest);
    for (let k = 0; k < 500; k++) {
      const t = pickPlantType(forest, PlantKind.Tree, 10, (k + 0.5) / 500);
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    expect(counts.get(PlantType.BroadleafTree)).toBe(300); // weight 3 of 5
    expect(counts.get(PlantType.Conifer)).toBe(100);
  });

  it('models evergreen, deciduous and dry-season foliage', () => {
    expect(foliage('evergreen', -15, 0)).toBeCloseTo(0.6, 6);
    expect(foliage('evergreen', 20, 0)).toBe(1);
    expect(foliage('deciduous', -5, 300)).toBe(0);
    expect(foliage('deciduous', 15, 300)).toBe(1);
    expect(foliage('dry-season', 25, 10)).toBe(0);
    expect(foliage('dry-season', 25, 200)).toBe(1);
    // Forage: a temperate meadow is green in summer and dormant in winter.
    const g = paletteFor(Biome.Grassland);
    const summer = forageIndex(g, 0, 0, 0.8, 10, 18, 150);
    const winter = forageIndex(g, 0, 0, 0.8, 10, -6, 150);
    expect(summer).toBeCloseTo(0.8, 6);
    expect(winter).toBe(0);
  });
});

describe('vegetation cover', () => {
  const base: VegetationInputs = {
    water: 'none',
    biome: Biome.Forest,
    warmestC: 20,
    meanC: 10,
    precipitationAnnualMm: 800,
    freshWaterDistanceM: 2000,
    slope: 0.05,
    elevation: 0.2,
  };

  it('is zero on water, sea ice and ice caps', () => {
    for (const water of ['ocean', 'lake'] as const) {
      expect(vegetationCover({ ...base, water }).cover).toBe(0);
    }
    for (const biome of [Biome.SeaIce, Biome.Snow, Biome.Ocean, Biome.DeepOcean]) {
      const v = vegetationCover({ ...base, biome });
      expect(v.cover).toBe(0);
      expect(v.dominant).toBe(PlantType.None);
    }
  });

  it('splits the cover into trees, shrubs and grass and names the dominant species', () => {
    for (let b = 0; b < BIOME_COUNT; b++) {
      const v = vegetationCover({ ...base, biome: b });
      expect(v.treeCover + v.shrubCover + v.grassCover).toBeCloseTo(v.cover, 12);
      for (const c of [v.treeCover, v.shrubCover, v.grassCover])
        expect(c).toBeGreaterThanOrEqual(0);
      expect(v.cover).toBeLessThanOrEqual(1);
    }
    expect(vegetationCover(base).dominant).toBe(PlantType.BroadleafTree);
    expect(vegetationCover({ ...base, biome: Biome.Taiga, warmestC: 14 }).dominant).toBe(
      PlantType.Conifer,
    );
    expect(vegetationCover({ ...base, biome: Biome.Savanna, warmestC: 30 }).dominant).toBe(
      PlantType.TallGrass,
    );
    // Above the tree line only shrubs and grass grow.
    expect(vegetationCover({ ...base, biome: Biome.Tundra, warmestC: 4 }).treeCover).toBe(0);
  });

  it('ranks by fertility in every biome, and thins on steep slopes and high up', () => {
    const variations: Partial<VegetationInputs>[] = [];
    for (const rain of [50, 150, 300, 500, 700, 1200]) {
      for (const warm of [2, 6, 10, 14, 18, 30, 40]) {
        for (const d of [0, 150, 600, 2000]) {
          variations.push({ precipitationAnnualMm: rain, warmestC: warm, freshWaterDistanceM: d });
        }
      }
    }
    for (let b = 0; b < BIOME_COUNT; b++) {
      const rows = variations.map((v) => {
        const i = { ...base, ...v, biome: b };
        return { f: fertility({ ...i, slope: 0 }), cover: vegetationCover(i).cover };
      });
      rows.sort((a, c) => a.f - c.f);
      for (let k = 1; k < rows.length; k++) {
        const prev = rows[k - 1] as { f: number; cover: number };
        const cur = rows[k] as { f: number; cover: number };
        if (cur.f > prev.f) expect(cur.cover).toBeGreaterThanOrEqual(prev.cover);
        else expect(cur.cover).toBeCloseTo(prev.cover, 12);
      }
    }
    const flat = vegetationCover(base).cover;
    expect(vegetationCover({ ...base, slope: 1 }).cover).toBeLessThan(flat);
    expect(vegetationCover({ ...base, slope: 2 }).cover).toBe(0);
    expect(vegetationCover({ ...base, elevation: 0.9 }).cover).toBeLessThan(flat);
  });

  it('per cell: zero on water and ice, and cover rises with fertility across the planet', () => {
    const f = data.fields;
    for (let c = 0; c < data.cellCount; c++) {
      const v = f.vegetationCover[c] as number;
      const t = f.treeCover[c] as number;
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      expect(t).toBeLessThanOrEqual(v);
      const barren =
        (f.elevation[c] as number) < 0 ||
        (f.lakeId[c] as number) >= 0 ||
        f.biome[c] === Biome.Snow ||
        f.biome[c] === Biome.SeaIce;
      if (barren) {
        expect(v).toBe(0);
        expect(f.vegetationType[c]).toBe(PlantType.None);
      }
    }
    // Mean cover of land cells by fertility tercile (World fertility at the cell centres).
    const world = createWorld(createPlanetView(data));
    const rows: { fert: number; cover: number }[] = [];
    for (let c = 0; c < data.cellCount; c++) {
      if ((f.elevation[c] as number) < 0 || (f.lakeId[c] as number) >= 0) continue;
      rows.push({ fert: world.fertilityAt(...centre(c)), cover: f.vegetationCover[c] as number });
    }
    rows.sort((a, b) => a.fert - b.fert);
    const third = Math.floor(rows.length / 3);
    const mean = (a: { cover: number }[]): number =>
      a.reduce((s, r) => s + r.cover, 0) / Math.max(1, a.length);
    const low = mean(rows.slice(0, third));
    const mid = mean(rows.slice(third, 2 * third));
    const high = mean(rows.slice(2 * third));
    expect(low).toBeLessThan(mid);
    expect(mid).toBeLessThan(high);
  });
});

describe('plant scatter', () => {
  const forestChunks = (): ChunkId[] =>
    chunksWhere((c) => (data.fields.treeCover[c] as number) > 0.3, 3, 5);

  it('carries trees from lod 5 and every kind from lod 6', () => {
    expect(plantKindsForLod(4)).toBe('none');
    expect(plantKindsForLod(5)).toBe('trees');
    expect(plantKindsForLod(6)).toBe('all');
    expect(scatter.chunk({ face: 0, lod: 4, x: 3, y: 3 } as ChunkId)).toBeNull();
  });

  it('is deterministic: rebuilds and a fresh scatter give identical plants', () => {
    const ids = forestChunks().flatMap((id) => [id, ...children(id)]);
    expect(ids.length).toBeGreaterThan(4);
    const other = makeScatter();
    let total = 0;
    for (const id of ids) {
      const a = plants(id);
      total += a.count;
      expect(plants(id)).toEqual(a);
      expect(other.chunk(id)).toEqual(a);
    }
    expect(total).toBeGreaterThan(100);
  });

  it('lod 5 holds exactly the trees of its four lod-6 children (identical across lod)', () => {
    for (const id of forestChunks()) {
      const parent = plants(id);
      const fromChildren = new Map<number, string>();
      for (const ch of children(id)) {
        const p = plants(ch);
        for (let k = 0; k < p.count; k++) {
          const type = p.attributes[4 * k] as number;
          if (kindOf(type) !== PlantKind.Tree) continue;
          fromChildren.set(
            p.cells[k] as number,
            `${p.positions.slice(3 * k, 3 * k + 3).join()}|${p.attributes.slice(4 * k, 4 * k + 4).join()}`,
          );
        }
      }
      expect(parent.count).toBe(fromChildren.size);
      expect(parent.count).toBeGreaterThan(20);
      for (let k = 0; k < parent.count; k++) {
        expect(kindOf(parent.attributes[4 * k] as number)).toBe(PlantKind.Tree);
        expect(fromChildren.get(parent.cells[k] as number)).toBe(
          `${parent.positions.slice(3 * k, 3 * k + 3).join()}|${parent.attributes.slice(4 * k, 4 * k + 4).join()}`,
        );
      }
    }
  });

  it('has no duplicated or missing plants at chunk borders (lattice enumeration)', () => {
    const [id] = forestChunks() as [ChunkId];
    // The 2 x 2 lod-6 block of the forest chunk's first child, against a direct enumeration of
    // every lattice cell of the block.
    const block = children(id);
    const seen = new Set<number>();
    for (const ch of block) {
      const p = plants(ch);
      const b = chunkUvBounds(ch);
      for (let k = 0; k < p.count; k++) {
        const cell = p.cells[k] as number;
        expect(seen.has(cell)).toBe(false);
        seen.add(cell);
        // Each plant lies inside its own chunk's uv bounds.
        const px = p.positions[3 * k] as number;
        const py = p.positions[3 * k + 1] as number;
        const pz = p.positions[3 * k + 2] as number;
        const l = Math.hypot(px, py, pz);
        const face = sphereToFaceUvInto(px / l, py / l, pz / l, UV);
        expect(face).toBe(ch.face);
        expect(UV[0]).toBeGreaterThan(b.uMin);
        expect(UV[0]).toBeLessThan(b.uMax);
        expect(UV[1]).toBeGreaterThan(b.vMin);
        expect(UV[1]).toBeLessThan(b.vMax);
      }
    }
    const per = PLANT_LATTICE_N >> 5;
    const out: PlantDecision = {
      kind: 0,
      type: 0,
      x: 0,
      y: 0,
      z: 0,
      height: 0,
      size: 0,
      tint: 0,
      rotation: 0,
    };
    let expected = 0;
    for (let j = id.y * per; j < (id.y + 1) * per; j++) {
      for (let i = id.x * per; i < (id.x + 1) * per; i++) {
        if (!scatter.plantAt(id.face as Face, i, j, out)) continue;
        expected++;
        expect(seen.has(plantCellKey(id.face, i, j))).toBe(true);
      }
    }
    expect(seen.size).toBe(expected);
  });

  it('keeps the lattice spacing across a cube-face edge (no gap, no overlap)', () => {
    // Lod-6 chunks along the top (v = +1) edge of every face and their neighbours across it:
    // the pair with the most plants.
    const s = 64;
    let best: [ChunkId, ChunkId] | null = null;
    let bestCount = -1;
    for (let fa = 0; fa < 6; fa++) {
      const vAxis = faceBasis(fa as Face).vAxis;
      for (let k = 0; k < s; k += 2) {
        const a = { face: fa, lod: 6, x: k, y: s - 1 } as ChunkId;
        const b0 = chunkUvBounds(a);
        const [x, y, z] = dirOf(fa, (b0.uMin + b0.uMax) / 2, 1);
        const qx = x + 1e-4 * vAxis.x;
        const qy = y + 1e-4 * vAxis.y;
        const qz = z + 1e-4 * vAxis.z;
        const l = Math.hypot(qx, qy, qz);
        const b = chunkAt(qx / l, qy / l, qz / l, 6);
        expect(b.face).not.toBe(fa);
        const n = plants(a).count + plants(b).count;
        if (n > bestCount) {
          bestCount = n;
          best = [a, b];
        }
      }
    }
    expect(best).not.toBeNull();
    const [a, b] = best as [ChunkId, ChunkId];
    const pa = plants(a);
    const pb = plants(b);
    // Lattice keys never collide across faces, and the closest pair across the edge is at least
    // the jitter's minimum gap apart (0.2 cell ~ 2 m, in unit-sphere units ~3e-4).
    const keys = new Set<number>();
    for (const p of [pa, pb]) for (const c of p.cells) keys.add(c);
    expect(keys.size).toBe(pa.count + pb.count);
    const minGap = (0.2 * 2) / PLANT_LATTICE_N / 1.5;
    for (let i = 0; i < pa.count; i++) {
      for (let j = 0; j < pb.count; j++) {
        const d = Math.hypot(
          (pa.positions[3 * i] as number) - (pb.positions[3 * j] as number),
          (pa.positions[3 * i + 1] as number) - (pb.positions[3 * j + 1] as number),
          (pa.positions[3 * i + 2] as number) - (pb.positions[3 * j + 2] as number),
        );
        fastExpect(d).toBeGreaterThan(minGap);
      }
    }
  });

  it('never places plants in water (sea, lakes, rivers) or on ice', () => {
    const f = data.fields;
    const near = (c: number, pred: (n: number) => boolean): boolean => {
      for (let k = 0; k < 8; k++) {
        const n = grid.neighbours[8 * c + k] as number;
        if (n >= 0 && pred(n)) return true;
      }
      return false;
    };
    const ids = [
      // Coasts, rivers, lake shores and ice-cap edges with plants nearby.
      ...chunksWhere(
        (c) =>
          (f.vegetationCover[c] as number) > 0.2 && near(c, (n) => (f.elevation[n] as number) < 0),
        8,
      ),
      ...chunksWhere((c) => f.river[c] === 1 && (f.vegetationCover[c] as number) > 0.2, 8),
      ...chunksWhere(
        (c) =>
          (f.vegetationCover[c] as number) > 0.05 && near(c, (n) => (f.lakeId[n] as number) >= 0),
        8,
      ),
      ...chunksWhere(
        (c) => (f.vegetationCover[c] as number) > 0.05 && near(c, (n) => f.biome[n] === Biome.Snow),
        8,
      ),
    ];
    let checked = 0;
    for (const id of ids) {
      const p = plants(id);
      for (let k = 0; k < p.count; k++) {
        const x = p.positions[3 * k] as number;
        const y = p.positions[3 * k + 1] as number;
        const z = p.positions[3 * k + 2] as number;
        const l = Math.hypot(x, y, z);
        const [dx, dy, dz] = [x / l, y / l, z / l];
        expect(terrain.elevationAt(dx, dy, dz)).toBeGreaterThan(0);
        expect(terrain.waterLevelAt(dx, dy, dz)).toBeNaN();
        const biome = terrain.biomeAt(dx, dy, dz);
        expect(biome).not.toBe(Biome.Snow);
        expect(biome).not.toBe(Biome.SeaIce);
        // On the surface: radius 1 + height.
        expect(l).toBeCloseTo(1 + terrain.heightAt(dx, dy, dz), 6);
        // Off lake beaches (M3-05): at least PLANT_LAKE_BEACH_M from the smooth shoreline.
        const shore = terrain.lakeShoreDistanceAt(dx, dy, dz);
        expect(shore).toBeLessThanOrEqual(-PLANT_LAKE_BEACH_M);
        // And off the edge of rivers, where a narrow one is painted a little wider (M3-30).
        const bank =
          kindOf(p.attributes[4 * k] as number) === PlantKind.Tree
            ? TREE_RIVER_BANK_M
            : PLANT_RIVER_BANK_M;
        expect(terrain.riverEdgeDistanceAt(dx, dy, dz)).toBeLessThanOrEqual(-bank);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it('keeps lake beaches bare: no plant where the shore distance is above -PLANT_LAKE_BEACH_M', () => {
    const ids = forestChunks().slice(0, 1);
    const with8 = (d: number): PlantScatter =>
      createPlantScatter({
        seed: SEED,
        radius: 1,
        terrain: Object.assign(Object.create(terrain) as PlanetTerrain, {
          lakeShoreDistanceAt: () => d,
        }),
        grid,
        vegetationCover: data.fields.vegetationCover,
        treeCover: data.fields.treeCover,
        temperatureFn: createTemperatureFn(grid, seasonTemperature, terrain),
      });
    for (const id of ids) {
      expect(plants(id).count).toBeGreaterThan(0);
      expect(with8(-PLANT_LAKE_BEACH_M + 0.01).chunk(id)?.count).toBe(0);
      expect(with8(-PLANT_LAKE_BEACH_M - 0.01).chunk(id)).toEqual(plants(id));
    }
  });

  it('density ranks by fertility: plants per lod-6 chunk rise with fertility', () => {
    const world = createWorld(createPlanetView(data));
    const f = data.fields;
    const rows: { fert: number; count: number }[] = [];
    for (const id of chunksWhere(
      (c) => (f.elevation[c] as number) > 0.02 && (f.lakeId[c] as number) < 0,
      90,
    )) {
      const b = chunkUvBounds(id);
      const [x, y, z] = dirOf(id.face, (b.uMin + b.uMax) / 2, (b.vMin + b.vMax) / 2);
      rows.push({ fert: world.fertilityAt(x, y, z), count: plants(id).count });
    }
    rows.sort((a, b) => a.fert - b.fert);
    const third = Math.floor(rows.length / 3);
    const mean = (a: { count: number }[]): number =>
      a.reduce((s, r) => s + r.count, 0) / Math.max(1, a.length);
    const low = mean(rows.slice(0, third));
    const mid = mean(rows.slice(third, 2 * third));
    const high = mean(rows.slice(2 * third));
    expect(low).toBeLessThan(mid);
    expect(mid).toBeLessThan(high);
  });
});

/** Unit direction of face uv. */
function dirOf(face: number, u: number, v: number): [number, number, number] {
  // Same mapping as the scatter (shared/cubeSphere).
  const d = faceUvToSphere(face as Face, u, v);
  return [d.x, d.y, d.z];
}

describe('chunk vegetation', () => {
  const config = { seed: SEED, radius: 1, resolution: 33 };
  const fieldsFor = () => ({
    vegetationCover: data.fields.vegetationCover,
    treeCover: data.fields.treeCover,
  });

  it('adds per-vertex cover at every lod and plants at the finest lods only', () => {
    const detail = createPlanetDetail(
      grid,
      planetDetailFields(data.fields as never, data.cellCount) as never,
      createTerrain(SEED),
      SEED,
    );
    const build = createTerrainChunkBuild(config, createTerrain(SEED), {
      detail,
      grid,
      seasonTemperature,
      fields: fieldsFor(),
    });
    const [forest] = chunksWhere((c) => (data.fields.treeCover[c] as number) > 0.3, 1, 6) as [
      ChunkId,
    ];
    const coarse = build({ ...forest, lod: 2, x: forest.x >> 4, y: forest.y >> 4 } as ChunkId);
    expect(coarse.plants).toBeUndefined();
    expect(coarse.vegetation).toHaveLength((33 * 33 + 4 * 33) * 2);
    const fine = build(forest);
    expect(fine.plants?.count).toBeGreaterThan(0);
    // The scatter's plants, moved onto the chunk's drawn mesh with their climate (M3-05).
    const raw = plants(forest);
    expect(fine.plants?.cells).toEqual(raw.cells);
    expect(fine.plants?.attributes).toEqual(raw.attributes);
    expect(fine.plants?.climate).toHaveLength(4 * raw.count);
    expect(fine.plants?.foliage).toHaveLength(4 * raw.count);
    // The transfer list carries the plant and vegetation buffers.
    const buffers = meshTransferables(fine);
    for (const a of [
      fine.vegetation,
      fine.plants?.positions,
      fine.plants?.attributes,
      fine.plants?.cells,
      fine.plants?.climate,
      fine.plants?.foliage,
    ]) {
      expect(buffers).toContain((a as Uint8Array).buffer);
    }
    // Seam: the shared edge of two neighbouring chunks has identical vegetation bytes.
    const right = build({ ...forest, x: forest.x + 1 } as ChunkId);
    const res = 33;
    for (let k = 0; k < res; k++) {
      for (let i = 0; i < 2; i++) {
        expect((fine.vegetation as Uint8Array)[2 * (k * res + res - 1) + i]).toBe(
          (right.vegetation as Uint8Array)[2 * (k * res) + i],
        );
      }
    }
    // No vegetation under an overlay or without the fields.
    const overlay = createTerrainChunkBuild(config, createTerrain(SEED), {
      detail,
      grid,
      fields: fieldsFor(),
      overlay: TERRAIN_ELEVATION_OVERLAY,
    })(forest);
    expect(overlay.plants).toBeUndefined();
    expect(overlay.vegetation).toBeUndefined();
    const none = createTerrainChunkBuild(config, createTerrain(SEED), { detail, grid })(forest);
    expect(none.plants).toBeUndefined();
    expect(none.positions).toEqual(fine.positions);
    expect(none.colors).toEqual(fine.colors);
  });
});

describe('plants on the drawn mesh (M3-05)', () => {
  type V3 = readonly [number, number, number];
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const at = (arr: Float32Array, k: number): V3 => [
    arr[3 * k] as number,
    arr[3 * k + 1] as number,
    arr[3 * k + 2] as number,
  ];
  /** Radius where the ray along unit `d` hits a grid triangle of `mesh` (Moller-Trumbore), or NaN. */
  function hitRadius(mesh: ChunkMeshData, d: V3): number {
    const p = mesh.positions;
    const gridIndices = (mesh.resolution - 1) * (mesh.resolution - 1) * 6;
    let best = NaN;
    for (let t = 0; t < gridIndices; t += 3) {
      const A = at(p, mesh.indices[t] as number);
      const e1 = sub(at(p, mesh.indices[t + 1] as number), A);
      const e2 = sub(at(p, mesh.indices[t + 2] as number), A);
      const h = cross(d, e2);
      const det = dot(e1, h);
      if (Math.abs(det) < 1e-18) continue;
      const s: V3 = [-A[0], -A[1], -A[2]];
      const u = dot(s, h) / det;
      if (u < -1e-6 || u > 1 + 1e-6) continue;
      const q = cross(s, e1);
      const w = dot(d, q) / det;
      if (w < -1e-6 || u + w > 1 + 1e-6) continue;
      const r = dot(e2, q) / det;
      if (r > 0 && !(r < best)) best = r;
    }
    return best;
  }

  it("moves each plant onto its chunk's flat triangles and attaches climate and foliage", () => {
    const detail = createPlanetDetail(
      grid,
      planetDetailFields(data.fields as never, data.cellCount) as never,
      createTerrain(SEED),
      SEED,
    );
    const f = data.fields;
    const rain = encodeSeasonRain([
      f.precipitationSpring,
      f.precipitationSummer,
      f.precipitationAutumn,
      f.precipitationWinter,
    ]);
    expect(rain).toHaveLength(4 * data.cellCount);
    const c0 = 17;
    expect(decodeSeasonRain(rain[c0] as number)).toBeCloseTo(
      f.precipitationSpring[c0] as number,
      -1,
    );
    const build = createTerrainChunkBuild(
      { seed: SEED, radius: 1, resolution: 33 },
      createTerrain(SEED),
      {
        detail,
        grid,
        seasonTemperature,
        fields: {
          vegetationCover: f.vegetationCover,
          treeCover: f.treeCover,
          [CHUNK_SEASON_RAIN_FIELD]: rain,
        },
      },
    );
    const [forest] = chunksWhere((c) => (f.treeCover[c] as number) > 0.3, 1, 6) as [ChunkId];
    let moved = 0;
    let checked = 0;
    for (const id of [
      forest,
      { ...forest, lod: 5, x: forest.x >> 1, y: forest.y >> 1 } as ChunkId,
    ]) {
      const mesh = build(id);
      const p = mesh.plants as PlantInstances;
      const raw = plants(id);
      expect(p.count).toBe(raw.count);
      const temps = mesh.temperatures as Int16Array;
      let tMin = Infinity;
      let tMax = -Infinity;
      for (let v = 0; v < 33 * 33; v++) {
        tMin = Math.min(tMin, temps[4 * v + 1] as number);
        tMax = Math.max(tMax, temps[4 * v + 1] as number);
      }
      for (let k = 0; k < p.count; k += 3) {
        const q = at(p.positions, k);
        const o = at(raw.positions, k);
        const lq = Math.hypot(...q);
        const lo = Math.hypot(...o);
        // Same direction, radius of the drawn surface along it (within float precision).
        for (let i = 0; i < 3; i++)
          expect((q[i] as number) / lq).toBeCloseTo((o[i] as number) / lo, 6);
        const d: V3 = [o[0] / lo, o[1] / lo, o[2] / lo];
        expect(Math.abs(lq - hitRadius(mesh, d)) * PLANET_RADIUS_M).toBeLessThan(0.01);
        if (Math.abs(lq - lo) * PLANET_RADIUS_M > 0.002) moved++;
        // Summer temperature within the chunk's vertex range; foliage = M3-04 foliage per season.
        const ts = p.climate?.[4 * k + 1] as number;
        expect(ts).toBeGreaterThanOrEqual(tMin - 1);
        expect(ts).toBeLessThanOrEqual(tMax + 1);
        const info = PLANT_TYPES[p.attributes[4 * k] as number] as (typeof PLANT_TYPES)[number];
        const cell = grid.cellOf(...d);
        for (let s = 0; s < 4; s++) {
          const want = foliage(
            info.seasonality,
            (p.climate?.[4 * k + s] as number) / 100,
            decodeSeasonRain(rain[s * data.cellCount + cell] as number),
          );
          expect(Math.abs((p.foliage?.[4 * k + s] as number) - 255 * want)).toBeLessThanOrEqual(
            0.5,
          );
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
    // The full-detail surface and the drawn mesh differ by more than float noise somewhere.
    expect(moved).toBeGreaterThan(0);
  });
});

describe('World.vegetationAt', () => {
  it('reads the cover fields, splits them by the palette and estimates wood and forage', () => {
    const world = createWorld(createPlanetView(data));
    const f = data.fields;
    let checked = 0;
    for (let c = 0; c < data.cellCount; c += 5) {
      const [x, y, z] = centre(c);
      const v = world.vegetationAt(x, y, z);
      const water = world.waterAt(x, y, z);
      if (water === 'ocean' || water === 'lake') {
        expect(v.cover).toBe(0);
        expect(v.forage).toBe(0);
        continue;
      }
      expect(v.cover).toBeCloseTo(grid.sampleField(f.vegetationCover, x, y, z), 6);
      expect(v.treeCover + v.shrubCover + v.grassCover).toBeCloseTo(v.cover, 9);
      expect(v.woodTPerHa).toBeCloseTo(
        v.treeCover * paletteFor(f.biome[c] as number).woodTPerHa,
        9,
      );
      expect(v.forage).toBeGreaterThanOrEqual(0);
      expect(v.forage).toBeLessThanOrEqual(1);
      if (v.cover > 0) expect(v.dominant).toBe(f.vegetationType[c]);
      // The annual forage is the mean of the seasons.
      const seasons = ([0, 1, 2, 3] as const).map((s) => world.vegetationAt(x, y, z, s).forage);
      expect(v.forage).toBeCloseTo(seasons.reduce((a, b) => a + b, 0) / 4, 9);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
    // Northern temperate grassland: more forage in summer than in winter.
    let found = false;
    for (let c = 0; c < data.cellCount && !found; c++) {
      if (f.biome[c] !== Biome.Grassland || (f.temperatureWinter[c] as number) > -2) continue;
      if ((f.temperatureSummer[c] as number) < 12 || (f.vegetationCover[c] as number) < 0.3)
        continue;
      const [x, y, z] = centre(c);
      expect(world.vegetationAt(x, y, z, 1).forage).toBeGreaterThan(
        world.vegetationAt(x, y, z, 3).forage,
      );
      found = true;
    }
    expect(found).toBe(true);
    // Allocation-free form writes into `out`.
    const out = world.vegetationAt(0, 1, 0);
    expect(world.vegetationAt(...centre(10), undefined, out)).toBe(out);
    expect(world.sample(...centre(10)).vegetation).toEqual(world.vegetationAt(...centre(10)));
  });
});
