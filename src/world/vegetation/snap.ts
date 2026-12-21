/**
 * Plants on the drawn mesh (M3-05): the chunk worker moves each plant of a chunk onto the chunk's
 * own flat triangles (the scatter places them on the true full-detail surface, which a coarse mesh
 * misses by up to a few metres, so trunks would float or sink) and attaches what the plant shader
 * needs per instance: the seasonal temperatures under the plant (interpolated from the triangle's
 * vertices, like the terrain shader's) and its foliage at the four season centres (M3-04
 * `foliage`: evergreen, deciduous, dry-season). Pure: no three.js, no DOM, no randomness. See
 * docs/ARCHITECTURE.md, "Vegetation rendering".
 */

import { chunkUvBounds } from '../../shared/chunk';
import { sphereToFaceUvInto } from '../../shared/cubeSphere';
import { TEMPERATURE_SCALE, type ChunkMeshData } from '../faceMesh';
import type { PlanetGrid } from '../planetGrid';
import { PLANT_TYPES, foliage } from './palette';
import type { PlantInstances } from './scatter';

/** Step of the encoded season rain: byte = round(mm per season / step), clamped to 255. */
export const SEASON_RAIN_STEP_MM = 4;

/**
 * Encodes the 4 seasonal precipitation fields (mm per season; Spring, Summer, Autumn, Winter) as
 * one byte per cell and season, season-planar (`4 * cellCount` bytes), in 4 mm steps up to
 * 1,020 mm (the dry-season foliage ramp is 30..120 mm; wetter seasons all read as wet). The chunk workers read it for the
 * dry-season foliage of plants (sent once per planet, like the vegetation fields).
 */
export function encodeSeasonRain(seasons: readonly Float32Array[]): Uint8Array {
  const n = (seasons[0] as Float32Array).length;
  const out = new Uint8Array(4 * n);
  const k = 1 / SEASON_RAIN_STEP_MM;
  for (let s = 0; s < 4; s++) {
    const f = seasons[s] as Float32Array;
    const o = s * n;
    // Clamp here; the typed-array store truncates, so the +0.5 rounds (NaN -> 0).
    for (let c = 0; c < n; c++) {
      const b = (f[c] as number) * k + 0.5;
      out[o + c] = b >= 255 ? 255 : b > 0 ? b : 0;
    }
  }
  return out;
}

/** Decodes one byte of {@link encodeSeasonRain} to mm per season. */
export function decodeSeasonRain(byte: number): number {
  return byte * SEASON_RAIN_STEP_MM;
}

/** Optional inputs of {@link snapPlantsToMesh}. */
export interface PlantSnapOptions {
  /** Season rain per cell ({@link encodeSeasonRain}) and its grid: dry-season foliage. */
  readonly seasonRain?: { readonly grid: PlanetGrid; readonly encoded: Uint8Array } | null;
  /** Temperature (C) for meshes without climate (`terrainChunk` `NO_CLIMATE_TEMPERATURE`). */
  readonly noClimateC?: number;
}

const UV = new Float64Array(2);
const T4 = [0, 0, 0, 0];

/**
 * `plants` moved onto the flat triangles of `mesh` (the chunk that carries them; the positions
 * keep their direction, the radius becomes the drawn surface's along it), with `climate` (4 Int16
 * per plant: the seasonal temperatures in hundredths of a degree, barycentric over the triangle's
 * vertices; the no-climate value without mesh temperatures) and `foliage` (4 bytes per plant,
 * 0..255 = the M3-04 foliage at each season centre). Cells and attributes are unchanged.
 */
export function snapPlantsToMesh(
  plants: PlantInstances,
  mesh: ChunkMeshData,
  options: PlantSnapOptions = {},
): PlantInstances {
  const { count } = plants;
  const res = mesh.resolution;
  const last = res - 1;
  const p = mesh.positions;
  const temps = mesh.temperatures;
  const { uMin, uMax, vMin, vMax } = chunkUvBounds(mesh.id);
  const positions = new Float32Array(3 * count);
  const climate = new Int16Array(4 * count);
  const foliageOut = new Uint8Array(4 * count);
  const rain = options.seasonRain ?? null;
  const noClimate = (options.noClimateC ?? 40) * TEMPERATURE_SCALE;
  const cells = rain ? rain.grid.cellCount : 0;
  const src = plants.positions;
  for (let k = 0; k < count; k++) {
    const px = src[3 * k] as number;
    const py = src[3 * k + 1] as number;
    const pz = src[3 * k + 2] as number;
    const len = Math.hypot(px, py, pz);
    const dx = px / len;
    const dy = py / len;
    const dz = pz / len;
    sphereToFaceUvInto(dx, dy, dz, UV);
    // Grid cell and the position inside it (the grid is linear in face uv).
    let fi = (((UV[0] as number) - uMin) / (uMax - uMin)) * last;
    let fj = (((UV[1] as number) - vMin) / (vMax - vMin)) * last;
    fi = fi < 0 ? 0 : fi > last ? last : fi;
    fj = fj < 0 ? 0 : fj > last ? last : fj;
    const i = fi >= last ? last - 1 : Math.floor(fi);
    const j = fj >= last ? last - 1 : Math.floor(fj);
    const fu = fi - i;
    const fv = fj - j;
    // The cell's two triangles (faceMesh): (a, b, e) where fu >= fv, else (a, e, c).
    const a = j * res + i;
    const e = a + res + 1;
    const upper = fu >= fv;
    const o = upper ? a + 1 : a + res;
    const wa = upper ? 1 - fu : 1 - fv;
    const wo = upper ? fu - fv : fv - fu;
    const we = upper ? fv : fu;
    // Radial ray through the plant against the triangle's plane: the drawn surface exactly.
    const ax = p[3 * a] as number;
    const ay = p[3 * a + 1] as number;
    const az = p[3 * a + 2] as number;
    const ux = (p[3 * o] as number) - ax;
    const uy = (p[3 * o + 1] as number) - ay;
    const uz = (p[3 * o + 2] as number) - az;
    const vx = (p[3 * e] as number) - ax;
    const vy = (p[3 * e + 1] as number) - ay;
    const vz = (p[3 * e + 2] as number) - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const den = nx * dx + ny * dy + nz * dz;
    let r = den !== 0 ? (nx * ax + ny * ay + nz * az) / den : len;
    if (!(r > 0) || !Number.isFinite(r)) r = len;
    positions[3 * k] = dx * r;
    positions[3 * k + 1] = dy * r;
    positions[3 * k + 2] = dz * r;
    for (let s = 0; s < 4; s++) {
      const t = temps
        ? wa * (temps[4 * a + s] as number) +
          wo * (temps[4 * o + s] as number) +
          we * (temps[4 * e + s] as number)
        : noClimate;
      const q = Math.round(t);
      climate[4 * k + s] = q;
      T4[s] = q / TEMPERATURE_SCALE;
    }
    const info = PLANT_TYPES[plants.attributes[4 * k] as number];
    const cell = rain ? rain.grid.cellOf(dx, dy, dz) : -1;
    for (let s = 0; s < 4; s++) {
      const mm =
        rain && cell >= 0
          ? decodeSeasonRain(rain.encoded[s * cells + cell] as number)
          : Number.POSITIVE_INFINITY;
      const f = info ? foliage(info.seasonality, T4[s] as number, mm) : 1;
      foliageOut[4 * k + s] = Math.round(255 * (f < 0 ? 0 : f > 1 ? 1 : f));
    }
  }
  return { ...plants, positions, climate, foliage: foliageOut };
}
