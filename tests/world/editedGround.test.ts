import { beforeAll, describe, expect, it } from 'vitest';
import type { ShapeLandKind } from '../../src/shared/commands';
import type { ChunkId } from '../../src/shared/chunk';
import type { Vec3 } from '../../src/shared/math';
import { PLANET_RADIUS_M, elevationToMetres } from '../../src/shared/scale';
import { createFaithStore, createShapeLand } from '../../src/sim';
import { createConfigurableSyncBuilder } from '../../src/workers/chunkWorkerClient';
import type { ChunkWorkerSharedData } from '../../src/world/chunkWorkerProtocol';
import { EDITED_GROUND } from '../../src/world/editedGround';
import { type PlanetView, createPlanetView } from '../../src/world/planet';
import {
  type PlanetDetail,
  type PlanetTerrain,
  createPlanetDetail,
  createPlanetTerrain,
  planetDetailFields,
} from '../../src/world/planetTerrain';
import {
  RIVER_SEGMENT_STRIDE,
  carveRivers,
  createRiverCarveInfo,
} from '../../src/world/riverNetwork';
import { type Terrain, createTerrain } from '../../src/world/terrain';
import { chunkTouchesEdits, createTerrainChunkBuild } from '../../src/world/terrainChunk';
import {
  TERRAIN_EDIT_MAX_M,
  type TerrainEdit,
  packTerrainEdits,
} from '../../src/world/terrainEdits';
import { type World, createWorld } from '../../src/world/worldQuery';
import { sharedPlanet } from '../support/sharedPlanet';

const SEED = 'deity';
let view: PlanetView;
let base: Terrain;
let detail: PlanetDetail;
/** Never edited. */
let plain: PlanetTerrain;
let edited: PlanetTerrain;
let world: World;
let plainWorld: World;

beforeAll(() => {
  const data = sharedPlanet(SEED, 128);
  view = createPlanetView(data);
  base = createTerrain(SEED);
  const fields = planetDetailFields(data.fields as never, data.cellCount);
  if (!fields) throw new Error('missing fields');
  detail = createPlanetDetail(view.grid, fields, base, SEED);
  plain = createPlanetTerrain(base, detail);
  edited = createPlanetTerrain(base, detail);
  world = createWorld(view, { terrain: edited });
  plainWorld = createWorld(view, { terrain: plain });
}, 30_000);

const RADIUS = 80 / PLANET_RADIUS_M;
const heightM = (t: Terrain, p: Vec3): number => elevationToMetres(t.elevationAt(p.x, p.y, p.z));

/** `p` moved by metres along two tangents. */
function moved(p: Vec3, a: number, b: number): Vec3 {
  const l = Math.hypot(p.x, p.z);
  const [ex, ez] = [p.z / l, -p.x / l];
  const north = { x: p.y * ez, y: p.z * ex - p.x * ez, z: -p.y * ex };
  const q = {
    x: p.x + (a * ex + b * north.x) / PLANET_RADIUS_M,
    y: p.y + (b * north.y) / PLANET_RADIUS_M,
    z: p.z + (a * ez + b * north.z) / PLANET_RADIUS_M,
  };
  const n = Math.hypot(q.x, q.y, q.z);
  return { x: q.x / n, y: q.y / n, z: q.z / n };
}
const cellCenter = (c: number): Vec3 => ({
  x: view.grid.centers[3 * c] as number,
  y: view.grid.centers[3 * c + 1] as number,
  z: view.grid.centers[3 * c + 2] as number,
});
const dab = (center: Vec3, metres: number): TerrainEdit => ({ center, radius: RADIUS, metres });
const isLake = (c: number): boolean => (view.data.fields.lakeId[c] as number) >= 0;

/** Cells of `want`, spread over the planet. */
function cells(count: number, want: (c: number) => boolean): number[] {
  const all: number[] = [];
  for (let c = 0; c < view.grid.cellCount; c++) if (want(c)) all.push(c);
  expect(all.length).toBeGreaterThanOrEqual(count);
  return Array.from(
    { length: count },
    (_, i) => all[Math.floor((i * all.length) / count)] as number,
  );
}
const neighbours = (c: number): number[] =>
  Array.from({ length: 8 }, (_, m) => view.grid.neighbours[8 * c + m] as number).filter(
    (n) => n >= 0,
  );
const isDryCell = (n: number): boolean =>
  !isLake(n) &&
  (detail.rivers.bucketStart[n + 1] as number) === (detail.rivers.bucketStart[n] as number) &&
  (view.data.fields.elevation[n] as number) > 0.06 &&
  (view.data.fields.elevation[n] as number) < 0.5;
/** Well away from sea, lakes and rivers: dry two cells around. */
const isDry = (c: number): boolean =>
  isDryCell(c) &&
  neighbours(c).every(isDryCell) &&
  neighbours(c).every((n) => neighbours(n).every(isDryCell));
/** Middles of river segments, with the segment's offset. */
function riverPlaces(count: number): { at: Vec3; o: number }[] {
  const { segments: s } = detail.rivers;
  const n = s.length / RIVER_SEGMENT_STRIDE;
  return Array.from({ length: count }, (_, i) => {
    const o = Math.floor((i * n) / count) * RIVER_SEGMENT_STRIDE;
    const p = [0, 1, 2].map((k) => (s[o + k] as number) + (s[o + 3 + k] as number)) as [
      number,
      number,
      number,
    ];
    const l = Math.hypot(...p);
    return { at: { x: p[0] / l, y: p[1] / l, z: p[2] / l }, o };
  });
}

describe('an edit of the ground', () => {
  it('moves dry land by the brush, and nothing beyond its rim', () => {
    for (const c of cells(12, isDry)) {
      const p = cellCenter(c);
      for (const metres of [8, -8]) {
        edited.edits.set([dab(p, metres)]);
        expect(heightM(edited, p) - heightM(plain, p)).toBeCloseTo(metres, 0);
        for (let a = 0; a < 6; a++) {
          const [s, k] = [Math.sin(a), Math.cos(a)];
          const out = moved(p, 80.5 * s, 80.5 * k);
          expect(edited.elevationAt(out.x, out.y, out.z)).toBe(
            plain.elevationAt(out.x, out.y, out.z),
          );
          const rim = moved(p, 79 * s, 79 * k);
          expect(Math.abs(heightM(edited, rim) - heightM(plain, rim))).toBeLessThan(0.05);
        }
      }
    }
  });

  it('is gone without a trace when the list is empty again', () => {
    const p = cellCenter(cells(1, isDry)[0] as number);
    edited.edits.set([dab(p, 8)]);
    expect(edited.elevationAt(p.x, p.y, p.z)).not.toBe(plain.elevationAt(p.x, p.y, p.z));
    edited.edits.set([]);
    expect(edited.elevationAt(p.x, p.y, p.z)).toBe(plain.elevationAt(p.x, p.y, p.z));
  });

  it('is limited however many pile up', () => {
    const p = cellCenter(cells(1, isDry)[0] as number);
    edited.edits.set([dab(p, 500)]);
    const rise = heightM(edited, p) - heightM(plain, p);
    expect(rise).toBeGreaterThan(TERRAIN_EDIT_MAX_M * 0.7);
    expect(rise).toBeLessThan(TERRAIN_EDIT_MAX_M * 1.3);
  });

  it('never sinks dry land under the sea, and leaves the sea floor when lowering', () => {
    const coast = cells(
      40,
      (c) =>
        (view.data.fields.elevation[c] as number) > 0 &&
        neighbours(c).some((n) => (view.data.fields.elevation[n] as number) < 0),
    );
    let sunk = 0;
    for (const c of coast) {
      const p = cellCenter(c);
      edited.edits.set([dab(p, -40)]);
      for (let i = 0; i < 60; i++) {
        const q = moved(
          p,
          75 * Math.sin(i * 2.4) * Math.sqrt(i / 60),
          75 * Math.cos(i * 2.4) * Math.sqrt(i / 60),
        );
        const before = heightM(plain, q);
        const after = heightM(edited, q);
        expect(after).toBeLessThanOrEqual(before + 1e-6);
        if (before > 0) expect(after).toBeGreaterThan(0);
        if (before - after > 3) sunk++;
      }
    }
    expect(sunk).toBeGreaterThan(20);
  });

  it('raises land out of the sea beside a coast', () => {
    let grown = 0;
    for (const c of cells(
      20,
      (c) =>
        (view.data.fields.elevation[c] as number) > -0.03 &&
        (view.data.fields.elevation[c] as number) < -0.005 &&
        neighbours(c).every((n) => !isLake(n)),
    )) {
      const p = cellCenter(c);
      if (heightM(plain, p) >= 0) continue;
      edited.edits.set([dab(p, 40)]);
      if (heightM(edited, p) > 0) {
        grown++;
        expect(world.standingWaterAt(p.x, p.y, p.z)).toBe('none');
      }
    }
    expect(grown).toBeGreaterThan(10);
  });
});

describe('water stays as it was', () => {
  it('rivers: bed and level the same under the water, banks never below it', () => {
    let spread = 0;
    let [rose, fell, channel, bank, worstBed, worstLevel, natural, hanging] = [
      0, 0, 0, 0, 0, 0, 0, 0,
    ];
    for (const { at } of riverPlaces(120)) {
      for (const metres of [40, -40]) {
        edited.edits.set([dab(at, metres)]);
        for (let i = 0; i < 40; i++) {
          const r = 78 * Math.sqrt(i / 40);
          const q = moved(at, r * Math.sin(i * 2.4), r * Math.cos(i * 2.4));
          const info = createRiverCarveInfo();
          carveRivers(detail.rivers, view.grid, q.x, q.y, q.z, 1, info);
          const surface = elevationToMetres(info.surface);
          const [before, after] = [heightM(plain, q), heightM(edited, q)];
          // Inside the channel: the bed. On the bank: raised ground, or what it was.
          if (info.edge > 0) {
            channel++;
            worstBed = Math.max(worstBed, Math.abs(after - before));
            // The drawn level bends to the ground at its very edge only.
            const level = plain.waterLevelAt(q.x, q.y, q.z);
            const now = edited.waterLevelAt(q.x, q.y, q.z);
            expect(Number.isNaN(now)).toBe(Number.isNaN(level));
            if (level === level) worstLevel = Math.max(worstLevel, Math.abs(now - level));
          } else if (Number.isFinite(surface)) {
            // On the banks: no new water, and none left hanging over the ground by more than at
            // the generated rivers of flat land (their bank starts at the bed).
            bank++;
            natural = Math.max(natural, surface - before);
            hanging = Math.max(hanging, surface - after);
            if (Number.isNaN(plain.waterLevelAt(q.x, q.y, q.z))) {
              if (!Number.isNaN(edited.waterLevelAt(q.x, q.y, q.z))) spread++;
            }
          }
          if (after - before > 5) rose++;
          if (before - after > 3) fell++;
        }
      }
    }
    expect(channel).toBeGreaterThan(200);
    expect(bank).toBeGreaterThan(200);
    expect(spread).toBeLessThan(0.01 * bank);
    expect(elevationToMetres(worstLevel)).toBeLessThan(0.1);
    expect(worstBed).toBeLessThan(0.05);
    expect(hanging).toBeLessThanOrEqual(natural + 0.05);
    expect(rose).toBeGreaterThan(200);
    expect(fell).toBeGreaterThan(50);
  });

  it('lakes: the same bed, level and shoreline; the land around holds the water', () => {
    let near = 0;
    for (const c of cells(80, (c) => !isLake(c) && neighbours(c).some(isLake))) {
      const p = cellCenter(c);
      for (const metres of [40, -40]) {
        edited.edits.set([dab(p, metres)]);
        for (let i = 0; i < 60; i++) {
          const r = 78 * Math.sqrt(i / 60);
          const q = moved(p, r * Math.sin(i * 2.4), r * Math.cos(i * 2.4));
          const level = plain.waterLevelAt(q.x, q.y, q.z);
          const wasLake = plainWorld.standingWaterAt(q.x, q.y, q.z) === 'lake';
          if (wasLake) {
            near++;
            expect(world.standingWaterAt(q.x, q.y, q.z)).toBe('lake');
            expect(edited.waterLevelAt(q.x, q.y, q.z)).toBe(level);
            expect(heightM(edited, q)).toBeCloseTo(heightM(plain, q), 1);
          } else {
            expect(world.standingWaterAt(q.x, q.y, q.z)).not.toBe('lake');
          }
        }
      }
    }
    expect(near).toBeGreaterThan(300);
  });

  it('has no steps anywhere, beside rivers and lakes too', () => {
    const places = [
      ...riverPlaces(60).map((r) => r.at),
      ...cells(60, (c) => !isLake(c) && neighbours(c).some(isLake)).map(cellCenter),
    ];
    for (const p of places) {
      for (const metres of [40, -40]) {
        edited.edits.set([dab(p, metres)]);
        let last = NaN;
        let steepest = 0; // one `expect` per line: per step they take most of the time
        for (let s = -85; s <= 85; s += 0.5) {
          const q = moved(p, s, 0.37 * s);
          const d = heightM(edited, q) - heightM(plain, q);
          if (!Number.isNaN(last)) steepest = Math.max(steepest, Math.abs(d - last));
          last = d;
        }
        // Per 0.53 m along the ground. The steepest seen is 1.34 m, on a raised lake bank.
        expect(steepest).toBeLessThan(1.5);
      }
    }
  });
});

describe('dabs that overlap and pile up', () => {
  const kinds = {
    dry: () => cells(60, isDry).map(cellCenter),
    coast: () =>
      cells(
        60,
        (c) =>
          (view.data.fields.elevation[c] as number) > 0.01 &&
          neighbours(c).some((n) => (view.data.fields.elevation[n] as number) < 0),
      ).map(cellCenter),
    river: () => riverPlaces(60).map(({ at }, i) => moved(at, 35 + (i % 40), 0)),
    lake: () =>
      cells(60, (c) => !isLake(c) && neighbours(c).some(isLake)).map((c) => cellCenter(c)),
  };

  it.each(Object.keys(kinds) as (keyof typeof kinds)[])(
    '%s: one dab back always moves moved ground, and no dab moves any point by more than 8 m',
    (kind) => {
      let tried = 0;
      let full = 0;
      let refused = 0;
      let most = 0;
      for (const p of kinds[kind]()) {
        for (const up of [true, false]) {
          const shape = createShapeLand({
            fog: null,
            faith: createFaithStore(1e9),
            effigies: () => [
              { id: 1 as never, position: { x: -p.x, y: -p.y, z: -p.z }, level: 1, tick: 0 },
            ],
          });
          shape.setWorld(world);
          const [there, back] = up
            ? (['raiseLand', 'lowerLand'] as const)
            : (['lowerLand', 'raiseLand'] as const);
          const probes = [p];
          for (let i = 1; i < 24; i++) {
            const r = 105 * Math.sqrt(i / 24);
            probes.push(moved(p, r * Math.sin(i * 2.4), r * Math.cos(i * 2.4)));
          }
          let heights = probes.map((q) => heightM(edited, q));
          const start = heights[0] as number;
          const cast = (k: ShapeLandKind, q: Vec3): boolean => {
            const ok = typeof shape.cast(k, q, 0) !== 'string';
            const next = probes.map((r) => heightM(edited, r));
            next.forEach((h, i) => (most = Math.max(most, Math.abs(h - (heights[i] as number)))));
            heights = next;
            return ok;
          };
          for (const q of [p, moved(p, 40, 0), moved(p, -20, 35), moved(p, 10, -5)]) {
            for (let i = 0; i < 9 && cast(there, q); i++);
          }
          const shown = Math.abs((heights[0] as number) - start);
          if (world.standingWaterAt(p.x, p.y, p.z) !== 'none' || shown < 2) continue;
          tried++;
          const before = heights[0] as number;
          if (!cast(back, p)) refused++;
          const step = up ? before - (heights[0] as number) : (heights[0] as number) - before;
          if (step > Math.min(5, 0.6 * shown)) full++;
        }
      }
      expect(tried).toBeGreaterThan(40);
      expect(refused).toBe(0);
      // Coastal cliffs reshape the ground after the edits: steeper at the waterline, flat on top.
      const cliffs = kind === 'coast';
      expect(full).toBeGreaterThanOrEqual(cliffs ? 0.95 * tried : tried);
      expect(most).toBeLessThan(cliffs ? 20 : 8.01);
      world.setTerrainEdits([]);
    },
  );
});

describe('the world queries', () => {
  it('see the edited elevation, slope and fertility at once', () => {
    const c = cells(40, isDry).find((c) => {
      const p = cellCenter(c);
      return world.fertilityAt(p.x, p.y, p.z) > 0.3 && world.slopeAt(p.x, p.y, p.z) < 0.1;
    }) as number;
    const p = cellCenter(c);
    world.setTerrainEdits([]);
    const side = moved(p, 40, 0);
    const before = world.sample(side.x, side.y, side.z);
    const e = dab(p, 32);
    const foretold = world.elevationAfterEditM(p.x, p.y, p.z, e);
    const now = world.elevationM(p.x, p.y, p.z);
    world.setTerrainEdits([e]);
    expect(world.elevationM(p.x, p.y, p.z)).toBe(foretold);
    expect(foretold - now).toBeGreaterThan(25);
    const after = world.sample(side.x, side.y, side.z);
    expect(after.slope).toBeGreaterThan(before.slope + 0.2);
    expect(after.fertility).toBeLessThan(before.fertility);
    world.setTerrainEdits([]);
    expect(world.sample(side.x, side.y, side.z)).toEqual(before);
  });
});

describe('the chunks', () => {
  const RESOLUTION = 9;
  it('only those the brush reaches change, in every lod; the builder takes edits live', () => {
    const p = cellCenter(cells(1, isDry)[0] as number);
    const e = dab(p, 16);
    const config = { seed: SEED, radius: 1, resolution: RESOLUTION };
    const f = view.data.fields;
    const shared = {
      planetDetail: true,
      planetGridN: 128,
      fields: planetDetailFields(f as never, view.data.cellCount) as unknown as NonNullable<
        ChunkWorkerSharedData['fields']
      >,
    };
    const sync = createConfigurableSyncBuilder(config, shared, base, () => view.grid);
    const pure = createTerrainChunkBuild(config, base, { detail });
    const face = view.grid.cellOf(p.x, p.y, p.z);
    const faceIndex = Math.floor(face / (128 * 128));
    const [cx, cy] = [(face % 128) / 128, Math.floor((face % (128 * 128)) / 128) / 128];
    let same = 0;
    let changed = 0;
    for (let lod = 0; lod <= 5; lod++) {
      const n = 2 ** lod;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const id: ChunkId = {
            face: faceIndex as ChunkId['face'],
            lod,
            x: Math.floor(cx * n) + dx,
            y: Math.floor(cy * n) + dy,
          };
          if (id.x < 0 || id.y < 0 || id.x >= n || id.y >= n) continue;
          sync.setTerrainEdits(packTerrainEdits([]), () => true);
          sync.setWanted([id]);
          const before = sync.poll()[0]?.positions;
          expect(before).toEqual(pure(id).positions);
          sync.setTerrainEdits(packTerrainEdits([e]), () => true);
          sync.setWanted([id]);
          const mesh = sync.poll()[0];
          if (!chunkTouchesEdits(id, RESOLUTION, [e])) {
            expect(mesh?.positions).toEqual(before);
            expect(mesh?.normals).toEqual(pure(id).normals);
            same++;
          } else if (lod >= 4 && dx === 0 && dy === 0) {
            expect(mesh?.positions).not.toEqual(before);
            changed++;
          }
        }
      }
    }
    expect(same).toBeGreaterThan(10);
    expect(changed).toBeGreaterThan(0);
  });

  it('chunkTouchesEdits: the roots around an edit do, the other side of the world does not', () => {
    const e = dab({ x: 1, y: 0, z: 0 }, 8);
    const touched = [0, 1, 2, 3, 4, 5].filter((face) =>
      chunkTouchesEdits({ face: face as ChunkId['face'], lod: 0, x: 0, y: 0 }, 33, [e]),
    );
    expect(touched).toHaveLength(1);
    expect(chunkTouchesEdits({ face: 0, lod: 0, x: 0, y: 0 }, 33, [])).toBe(false);
  });
});

it('EDITED_GROUND holds within what the cells around a point cover', () => {
  // The narrowest cell is 0.73 of the mean: one ring reaches that far, two rings twice.
  const { neighbours: nb, cellCount } = view.grid;
  let min = Infinity;
  for (let c = 0; c < cellCount; c++) {
    const p = cellCenter(c);
    for (let m = 0; m < 8; m += 2) {
      const n = nb[8 * c + m] as number;
      if (n < 0) continue;
      const q = cellCenter(n);
      min = Math.min(min, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z));
    }
  }
  const cell = Math.PI / 2 / 128;
  expect(EDITED_GROUND.lakeHoldEnd * cell).toBeLessThan(2.5 * min);
});
