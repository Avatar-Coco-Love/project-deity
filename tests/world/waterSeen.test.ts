import { describe, expect, it } from 'vitest';
import { chunkKey, chunkUvBounds, type ChunkId } from '../../src/shared/chunk';
import { sphereToFaceUv } from '../../src/shared/cubeSphere';
import type { Vec3 } from '../../src/shared/math';
import { createRng } from '../../src/shared/rng';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { placeQuality } from '../../src/render/wildlife/layer';
import {
  FIRST_SEASON,
  createSurfaceSample,
  drawnWaterKind,
  sampleChunkSurface,
} from '../../src/world/chunkSurface';
import type { ChunkMeshData } from '../../src/world/faceMesh';
import { inspectPoint } from '../../src/world/inspect';
import { createPlanetView } from '../../src/world/planet';
import {
  chunkVertexSpacing,
  createPlanetTerrain,
  planetDetailFor,
} from '../../src/world/planetTerrain';
import { DRAWN_MAX_LOD } from '../../src/world/quadtree';
import { RIVER_SEGMENT_STRIDE } from '../../src/world/riverNetwork';
import { createTerrain } from '../../src/world/terrain';
import { createTerrainChunkBuild } from '../../src/world/terrainChunk';
import type { WaterKind } from '../../src/world/waterFlow';
import { waterPointedAt } from '../../src/world/waterSeen';
import { createWorld } from '../../src/world/worldQuery';
import { sharedPlanet } from '../support/sharedPlanet';
import { fastExpect } from '../support/fastExpect';

const RES = 33;
const everywhere = (): boolean => true;
/**
 * How far (metres) the drawn edge of water may be from the game's, close up: half the vertex
 * spacing of the finest chunks. A narrow river needs a painted ribbon that wide to stay whole
 * between the vertices.
 */
const TOLERANCE_M = 0.5 * chunkVertexSpacing(DRAWN_MAX_LOD, RES) * PLANET_RADIUS_M;

const unit = (x: number, y: number, z: number): Vec3 => {
  const l = Math.hypot(x, y, z);
  return { x: x / l, y: y / l, z: z / l };
};
/** `p` moved by metres along two tangents. */
function moved(p: Vec3, a: number, b: number): Vec3 {
  const l = Math.hypot(p.x, p.z) || 1;
  const [ex, ez] = [p.z / l, -p.x / l];
  const [s, t] = [a / PLANET_RADIUS_M, b / PLANET_RADIUS_M];
  return unit(
    p.x + s * ex + t * p.y * ez,
    p.y + t * (p.z * ex - p.x * ez),
    p.z + s * ez - t * p.y * ex,
  );
}

function planetOf(seed: string) {
  const view = createPlanetView(sharedPlanet(seed, 128));
  const base = createTerrain(seed);
  const detail = planetDetailFor(view.grid, view.data.fields as never, base, seed);
  if (!detail) throw new Error('no detail');
  const terrain = createPlanetTerrain(base, detail);
  const build = createTerrainChunkBuild({ seed, radius: 1, resolution: RES }, base, {
    grid: view.grid,
    detail,
    fields: view.data.fields as never,
  });
  const chunks = new Map<string, ChunkMeshData>();
  const sample = createSurfaceSample();
  /** The chunk of `lod` at `p`, and the drawn surface at a point in it. */
  const chunkAt = (p: Vec3, lod: number) => {
    const { face, u, v } = sphereToFaceUv(p);
    const n = 2 ** lod;
    const at = (w: number): number => Math.min(n - 1, Math.floor(((w + 1) / 2) * n));
    const id: ChunkId = { face, lod, x: at(u), y: at(v) };
    const key = chunkKey(id);
    const mesh = chunks.get(key) ?? build(id);
    chunks.set(key, mesh);
    const b = chunkUvBounds(id);
    const sampleAt = (q: Vec3) => {
      const f = sphereToFaceUv(q);
      const fu = (f.u - b.uMin) / (b.uMax - b.uMin);
      const fv = (f.v - b.vMin) / (b.vMax - b.vMin);
      sampleChunkSurface(mesh, fu, fv, q.x, q.y, q.z, 1, FIRST_SEASON, 0, sample);
      return sample;
    };
    return { mesh, sampleAt };
  };
  const drawnAt = (p: Vec3, lod: number) => chunkAt(p, lod).sampleAt(p);

  const { segments: seg, segmentCount } = detail.rivers;
  const along = (g: number, t: number): Vec3 => {
    const at = (i: number): number => {
      const a = seg[g * RIVER_SEGMENT_STRIDE + i] as number;
      return a + ((seg[g * RIVER_SEGMENT_STRIDE + 3 + i] as number) - a) * t;
    };
    return unit(at(0), at(1), at(2));
  };
  const all = Array.from({ length: segmentCount }, (_, g) => g);
  // The last piece of a river: its water comes down to the sea's level.
  const mouths = all.filter((g) => seg[g * RIVER_SEGMENT_STRIDE + 15] === 0);
  const { lakeId } = view.data.fields;
  const { neighbours, centers } = view.grid;
  const shores: Vec3[] = [];
  for (let c = 0; c < view.grid.cellCount; c++) {
    const ring = Array.from(neighbours.subarray(8 * c, 8 * c + 8));
    if ((lakeId[c] as number) < 0 || ring.every((q) => q < 0 || (lakeId[q] as number) >= 0)) {
      continue;
    }
    const [x, y, z] = centers.subarray(3 * c, 3 * c + 3);
    shores.push(unit(x as number, y as number, z as number));
  }
  /** Random points around `places` places of a kind, within `reachM`. */
  const points = (
    kind: 'river' | 'mouth' | 'lake',
    places: number,
    each: number,
    reachM: number,
  ) => {
    const rng = createRng(`water seen ${kind}`);
    const near = (r: number): number => (2 * rng.next() - 1) * r;
    const out: Vec3[] = [];
    for (let i = 0; i < places; i++) {
      const from = kind === 'river' ? all : mouths;
      const g = from[Math.floor(rng.next() * from.length)] as number;
      const shore = shores[Math.floor(rng.next() * shores.length)] as Vec3;
      for (let k = 0; k < each; k++) {
        const p = kind === 'lake' ? shore : along(g, rng.next());
        const r = kind === 'lake' ? 70 : reachM;
        out.push(moved(p, near(r), near(r)));
      }
    }
    return out;
  };
  return {
    view,
    terrain,
    world: createWorld(view, { terrain }),
    chunkAt,
    drawnAt,
    points,
    mouths,
    shores,
  };
}

/** Whether `ok` holds at `p` or somewhere within `r` metres. */
function within(p: Vec3, r: number, ok: (q: Vec3) => boolean): boolean {
  if (ok(p)) return true;
  for (const rr of [r / 2, r]) {
    for (let k = 0; k < 16; k++) {
      if (ok(moved(p, rr * Math.cos((k * Math.PI) / 8), rr * Math.sin((k * Math.PI) / 8)))) {
        return true;
      }
    }
  }
  return false;
}

describe.each(['deity', 'atlas'])('the water seen is the water known (M3-30), seed %s', (seed) => {
  const planet = planetOf(seed);
  const { terrain, world, view, drawnAt } = planet;
  const known = (p: Vec3): WaterKind => world.standingWaterAt(p.x, p.y, p.z);
  const seen = (p: Vec3, lod = DRAWN_MAX_LOD): WaterKind => drawnWaterKind(drawnAt(p, lod));

  it.each(['river', 'mouth', 'lake'] as const)(
    'close up, along each %s: both agree within half a vertex spacing',
    (place) => {
      expect(planet.mouths.length).toBeGreaterThan(20);
      expect(planet.shores.length).toBeGreaterThan(20);
      let [wet, dry, other, seenDry, knownDry] = [0, 0, 0, 0, 0];
      for (const p of planet.points(place, 80, 50, 35)) {
        const [s, k] = [seen(p), known(p)];
        if (k === 'none') dry++;
        else wet++;
        if (s !== 'none' && k === 'none') {
          seenDry++;
          expect(within(p, TOLERANCE_M, (q) => known(q) !== 'none')).toBe(true);
        } else if (s === 'none' && k !== 'none') {
          knownDry++;
          expect(within(p, TOLERANCE_M, (q) => seen(q) !== 'none')).toBe(true);
        } else if (s !== k) other++;
        // An animal is drawn only where the ground is dry, by the same measure.
        if (placeQuality('land', drawnAt(p, DRAWN_MAX_LOD)) > 0.5 && k !== 'none') {
          expect(within(p, TOLERANCE_M, (q) => known(q) === 'none')).toBe(true);
        }
        // The place card reads the same rule.
        const { water, elevation } = inspectPoint(p.x, p.y, p.z, terrain, view, {});
        fastExpect(water?.kind ?? (elevation < 0 ? 'ocean' : 'none')).toBe(k);
      }
      expect(wet).toBeGreaterThan(500);
      expect(dry).toBeGreaterThan(500);
      // Up to the ribbon beside narrow rivers, which is within the tolerance.
      expect(seenDry / (wet + dry)).toBeLessThan(0.06);
      expect(knownDry / (wet + dry)).toBeLessThan(0.002);
      // Which water it is: a river turns into the sea or a lake over some metres.
      expect(other / wet).toBeLessThan(0.04);
    },
    30_000,
  );

  it('ground beside a channel is dry, however low it lies', () => {
    let low = 0;
    for (const p of planet.points('river', 200, 20, 35)) {
      const { x, y, z } = p;
      const edge = terrain.riverEdgeDistanceAt(x, y, z);
      if (!(edge < 0) || edge === -Infinity || terrain.elevationAt(x, y, z) < 0) continue;
      if (terrain.lakeShoreDistanceAt(x, y, z) > 0) continue;
      expect(known(p)).toBe('none');
      low++;
    }
    expect(low).toBeGreaterThan(500);
  });

  it.each([5, 6])('hardly any plant is drawn on water at lod %i', (lod) => {
    let [plants, onWater] = [0, 0];
    for (const { x, y, z } of planet.points('river', 150, 1, 0)) {
      const { mesh, sampleAt } = planet.chunkAt({ x, y, z }, lod);
      const at = mesh.plants?.positions ?? [];
      for (let k = 0; k < at.length; k += 3) {
        plants++;
        const p = unit(at[k] as number, at[k + 1] as number, at[k + 2] as number);
        if (drawnWaterKind(sampleAt(p)) !== 'none') onWater++;
      }
    }
    expect(plants).toBeGreaterThan(5000);
    expect(onWater / plants).toBeLessThan(0.001);
  });

  it.each([1, 2, 3, 4])('from afar (lod %i) a point on drawn water means the real water', (lod) => {
    let meant = 0;
    for (const place of ['river', 'mouth', 'lake'] as const) {
      for (const p of planet.points(place, 60, 8, 60)) {
        const drawn = seen(p, lod);
        const at = waterPointedAt(terrain, drawn, p, everywhere);
        if (drawn === 'none' || known(p) !== 'none') {
          expect(at).toBeNull();
          continue;
        }
        meant++;
        expect(at).not.toBeNull();
        if (!at?.place) throw new Error('no water near');
        expect(known(at.place)).not.toBe('none');
        // Fog over that place and its surroundings: another in sight, or none.
        const { place } = at;
        const inSight = (x: number, y: number, z: number): boolean =>
          Math.hypot(x - place.x, y - place.y, z - place.z) >
          0.9 * Math.hypot(p.x - place.x, p.y - place.y, p.z - place.z);
        const other = waterPointedAt(terrain, drawn, p, inSight);
        expect(other?.drawn).toBe(drawn);
        if (other?.place) {
          expect(inSight(other.place.x, other.place.y, other.place.z)).toBe(true);
          expect(known(other.place)).not.toBe('none');
        }
      }
    }
    expect(meant).toBeGreaterThan(20);
  });
});

describe('waterPointedAt', () => {
  const p = { x: 0, y: 0, z: 1 };
  it('leaves a point where it is when there is no water near', () => {
    const none = { waterKindAt: (): WaterKind => 'none', nearestRiver: () => null };
    expect(waterPointedAt(none, 'river', p, everywhere)).toEqual({ place: null, drawn: 'river' });
    expect(waterPointedAt(none, 'none', p, everywhere)).toBeNull();
  });
  it('finds the nearest shore', () => {
    const at = waterPointedAt(
      {
        waterKindAt: (x) => (x * PLANET_RADIUS_M > 50 ? 'lake' : 'none'),
        nearestRiver: () => null,
      },
      'lake',
      p,
      everywhere,
    )?.place;
    expect((at?.x ?? 0) * PLANET_RADIUS_M).toBeGreaterThan(50);
    expect((at?.x ?? 0) * PLANET_RADIUS_M).toBeLessThan(70);
  });
});
