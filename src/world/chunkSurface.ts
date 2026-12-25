/**
 * The surface of a built chunk mesh at a direction (M3-08): height, slope and water of the flat
 * triangle under a point, as the terrain shader draws it (the same tests as `drawnLocalWaterAt`).
 * Reads the mesh buffers, so it costs no noise evaluation, follows the lod on screen and includes
 * the LOD edge morph. Pure and allocation-free. See docs/ARCHITECTURE.md, "Wildlife rendering".
 */

import { PLANET_RADIUS_M } from '../shared/scale';
import { TEMPERATURE_SCALE } from './faceMesh';
import { type WaterKind, riverShare, waterKindOfFlow } from './waterFlow';
import { RIBBON_EDGE_END, RIBBON_EDGE_START, riverCover } from './planetTerrain';

/** The vertex buffers of one chunk (`ChunkMeshData`, or the uploaded geometry's arrays). */
export interface ChunkSurfaceBuffers {
  readonly resolution: number;
  readonly positions: ArrayLike<number>;
  readonly water?: ArrayLike<number> | undefined;
  readonly ribbon?: ArrayLike<number> | undefined;
  readonly temperatures?: ArrayLike<number> | undefined;
}

/** What {@link sampleChunkSurface} writes. */
export interface SurfaceSample {
  /** Radius of the drawn ground (or sea / lake floor), world units. */
  r: number;
  /** Outward unit normal of the triangle. */
  nx: number;
  ny: number;
  nz: number;
  /** Depth of the ground below sea level, metres (< 0 on land). */
  seaDepthM: number;
  /** Depth of drawn lake or river water, metres; <= 0 where none is drawn. */
  localDepthM: number;
  /** Vertex flow there, on the scale of waterFlow.ts: 0 lake, 1 river, 2 sea. */
  flow: number;
  /** Opacity of a painted river ribbon, 0..1. */
  ribbon: number;
  /** Temperature with the given season weights, C (NaN without climate). */
  tempC: number;
}

export function createSurfaceSample(): SurfaceSample {
  return {
    r: 1,
    nx: 0,
    ny: 1,
    nz: 0,
    seaDepthM: 0,
    localDepthM: 0,
    flow: 0,
    ribbon: 0,
    tempC: NaN,
  };
}

/** River cover (0..1, `riverCover`) from which a player sees a river: on land, and in the sea. */
const RIVER_SEEN = 0.25;
const RIVER_SEEN_AT_SEA = 0.5;

/**
 * The water a player sees at a sample, whatever its lod (M3-30). Close up it is the water of
 * `PlanetTerrain.waterKindAt`; from afar rivers are painted wider than they are.
 */
export function drawnWaterKind(s: SurfaceSample): WaterKind {
  if (s.localDepthM > 0) return waterKindOfFlow(s.flow);
  const sea = s.seaDepthM > 0;
  const cover = riverCover(s.ribbon, 0, s.flow, s.seaDepthM);
  if (cover >= (sea ? RIVER_SEEN_AT_SEA : RIVER_SEEN)) return 'river';
  return sea ? 'ocean' : 'none';
}

/** Season weights as the terrain shader's `uSeasonW` (already divided by the storage scale). */
export interface SeasonWeights {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** Weights that read the first season only (tests, meshes without a season). */
export const FIRST_SEASON: SeasonWeights = { x: 1 / TEMPERATURE_SCALE, y: 0, z: 0, w: 0 };

/**
 * Samples the triangle at (`fu`, `fv`), the position inside the chunk in [0, 1] along u and v, for
 * the unit direction (dx, dy, dz). `riverRise` as the shader's `uRiverRise` (world units).
 */
export function sampleChunkSurface(
  mesh: ChunkSurfaceBuffers,
  fu: number,
  fv: number,
  dx: number,
  dy: number,
  dz: number,
  radius: number,
  season: SeasonWeights,
  riverRise: number,
  out: SurfaceSample,
): void {
  const res = mesh.resolution;
  const last = res - 1;
  const p = mesh.positions;
  const gi = Math.min(last, Math.max(0, fu * last));
  const gj = Math.min(last, Math.max(0, fv * last));
  const i = Math.min(last - 1, Math.floor(gi));
  const j = Math.min(last - 1, Math.floor(gj));
  const su = gi - i;
  const sv = gj - j;
  // The cell's two triangles (faceMesh): (a, b, e) where su >= sv, else (a, e, c).
  const a = j * res + i;
  const e = a + res + 1;
  const upper = su >= sv;
  const o = upper ? a + 1 : a + res;
  const wa = upper ? 1 - su : 1 - sv;
  const wo = upper ? su - sv : sv - su;
  const we = upper ? sv : su;
  const ax = p[3 * a] as number;
  const ay = p[3 * a + 1] as number;
  const az = p[3 * a + 2] as number;
  const ox = p[3 * o] as number;
  const oy = p[3 * o + 1] as number;
  const oz = p[3 * o + 2] as number;
  const ex = p[3 * e] as number;
  const ey = p[3 * e + 1] as number;
  const ez = p[3 * e + 2] as number;
  let nx = (oy - ay) * (ez - az) - (oz - az) * (ey - ay);
  let ny = (oz - az) * (ex - ax) - (ox - ax) * (ez - az);
  let nz = (ox - ax) * (ey - ay) - (oy - ay) * (ex - ax);
  let den = nx * dx + ny * dy + nz * dz;
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz) * (den < 0 ? -1 : 1) || 1;
  nx /= l;
  ny /= l;
  nz /= l;
  den = Math.abs(den / l);
  const ra = Math.sqrt(ax * ax + ay * ay + az * az);
  const r = den > 1e-6 ? (nx * ax + ny * ay + nz * az) / den : ra;
  out.r = r;
  out.nx = nx;
  out.ny = ny;
  out.nz = nz;
  const metres = PLANET_RADIUS_M / radius;
  out.seaDepthM = (radius - r) * metres;
  out.localDepthM = 0;
  out.flow = 0;
  const w = mesh.water;
  if (w) {
    const flow =
      wa * (w[2 * a + 1] as number) + wo * (w[2 * o + 1] as number) + we * (w[2 * e + 1] as number);
    const level =
      wa * (w[2 * a] as number) +
      wo * (w[2 * o] as number) +
      we * (w[2 * e] as number) +
      riverRise *
        (wa * riverShare(w[2 * a + 1] as number) +
          wo * riverShare(w[2 * o + 1] as number) +
          we * riverShare(w[2 * e + 1] as number));
    out.flow = flow;
    if (level > 0) {
      const ro = Math.sqrt(ox * ox + oy * oy + oz * oz);
      const re = Math.sqrt(ex * ex + ey * ey + ez * ez);
      out.localDepthM = (radius + level - (wa * ra + wo * ro + we * re)) * metres;
    }
  }
  out.ribbon = 0;
  const rb = mesh.ribbon;
  if (rb) {
    const weight =
      (wa * (rb[2 * a] as number) + wo * (rb[2 * o] as number) + we * (rb[2 * e] as number)) / 255;
    if (weight > RIBBON_EDGE_START) {
      const alpha =
        (wa * (rb[2 * a + 1] as number) +
          wo * (rb[2 * o + 1] as number) +
          we * (rb[2 * e + 1] as number)) /
        255;
      const t = Math.min(1, (weight - RIBBON_EDGE_START) / (RIBBON_EDGE_END - RIBBON_EDGE_START));
      out.ribbon = t * t * (3 - 2 * t) * alpha;
    }
  }
  const s = mesh.temperatures;
  if (s) {
    let t = 0;
    for (let k = 0; k < 3; k++) {
      const v = 4 * (k === 0 ? a : k === 1 ? o : e);
      t +=
        (k === 0 ? wa : k === 1 ? wo : we) *
        ((s[v] as number) * season.x +
          (s[v + 1] as number) * season.y +
          (s[v + 2] as number) * season.z +
          (s[v + 3] as number) * season.w);
    }
    out.tempC = t;
  } else out.tempC = NaN;
}
