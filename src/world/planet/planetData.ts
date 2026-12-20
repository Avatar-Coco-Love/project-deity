/**
 * `PlanetData`: the planet's coarse, per-seed data on the planet grid, as plain transferable data
 * (typed arrays + small metadata). Built by `generatePlanet` (usually in a worker), sent to the
 * main thread with {@link planetTransferables}, and read there through `createPlanetView`.
 * See docs/ARCHITECTURE.md, "Planet generation".
 */

import { hash32 } from '../../shared/rng';
import type { PlanetGridBuffers } from '../planetGrid';

/**
 * Version of the generation output. **Bump whenever `generatePlanet` output changes for any seed**
 * (new or changed stage, field, parameter or terrain tweak), so caches and saves can tell stale
 * data from current data.
 */
export const PLANET_GEN_VERSION = 2;

/** Typed arrays a field may use (all transferable). */
export type PlanetFieldArray = Float32Array | Int32Array | Uint16Array | Uint8Array;

/**
 * Per-cell fields, each of length `cellCount` (= 6 * gridN^2) indexed by planet-grid cell index.
 * Later stages add fields here **and** in {@link PLANET_FIELD_INFO} (the compiler enforces the
 * registry is complete). Planned: seasonal `temperature` / `precipitation`, `biome` (M2-06).
 */
export interface PlanetFields {
  /**
   * Normalized elevation at the cell center, sea level = 0, in [-1, 1]: the M1-04 terrain after
   * hydrology (small pits filled, stream-power erosion, diffusion).
   */
  elevation: Float32Array;
  /** `elevation` before hydrology (M1-04 terrain at the cell center). */
  elevationBase: Float32Array;
  /** Lake index (0..lakeCount-1) of lake cells, -1 elsewhere. */
  lakeId: Int32Array;
  /** Water surface (normalized elevation) of lake cells, NaN elsewhere. */
  lakeLevel: Float32Array;
  /** Receiver cell of the cell's runoff; -1 for ocean cells. */
  flowTo: Int32Array;
  /** Precipitation-weighted drainage area, km^2 (uniform precipitation 1 until M2-06). */
  discharge: Float32Array;
  /** 1 where a river flows (land outside lakes with discharge >= `RIVER_MIN_DISCHARGE`). */
  river: Uint8Array;
}

/** Name of a per-cell field. */
export type PlanetFieldName = keyof PlanetFields;

/** Names of the Float32 fields (the ones `PlanetView.sample` can interpolate). */
export type PlanetFloatFieldName = {
  [K in PlanetFieldName]: PlanetFields[K] extends Float32Array ? K : never;
}[PlanetFieldName];

/** Registry entry describing a field. */
export interface PlanetFieldInfo {
  /** Stage that writes the field. */
  readonly stage: string;
  /** Array type. */
  readonly array: 'f32' | 'i32' | 'u16' | 'u8';
  /** Units / encoding. */
  readonly units: string;
  readonly description: string;
}

/** Field registry: one entry per {@link PlanetFields} key. */
export const PLANET_FIELD_INFO: { readonly [K in PlanetFieldName]: PlanetFieldInfo } = {
  elevation: {
    stage: 'elevation',
    array: 'f32',
    units: 'normalized elevation, sea level 0, [-1, 1] (metres: shared/scale elevationToMetres)',
    description: 'M1-04 terrain at the cell center after hydrology (pit filling, erosion)',
  },
  elevationBase: {
    stage: 'hydrology',
    array: 'f32',
    units: 'normalized elevation, sea level 0',
    description: 'elevation before hydrology (M1-04 terrain); M2-07 correction = elevation - this',
  },
  lakeId: {
    stage: 'hydrology',
    array: 'i32',
    units: 'lake index, -1 = no lake',
    description: 'lake the cell belongs to (numbered in flood order)',
  },
  lakeLevel: {
    stage: 'hydrology',
    array: 'f32',
    units: 'normalized elevation of the water surface, NaN = no lake',
    description: 'flat water level of the cell lake (its outlet spill level)',
  },
  flowTo: {
    stage: 'hydrology',
    array: 'i32',
    units: 'cell index, -1 = ocean (no receiver)',
    description: 'D8 steepest-descent receiver; lake cells route to the lake outlet',
  },
  discharge: {
    stage: 'hydrology',
    array: 'f32',
    units: 'km^2 x precipitation (uniform 1: upstream drainage area in km^2); 0 on ocean',
    description: 'flow accumulation including the cell itself (computeDischarge)',
  },
  river: {
    stage: 'hydrology',
    array: 'u8',
    units: '0/1',
    description: 'land outside lakes with discharge >= RIVER_MIN_DISCHARGE (0.25 km^2)',
  },
};

/** Field names in registry order. */
export const PLANET_FIELD_NAMES = Object.keys(PLANET_FIELD_INFO) as readonly PlanetFieldName[];

/** The generated planet: plain data, safe to `postMessage` (use {@link planetTransferables}). */
export interface PlanetData {
  /** {@link PLANET_GEN_VERSION} that produced this data. */
  readonly version: number;
  /** World seed as given to `generatePlanet`. */
  readonly seed: number | string;
  /** Planet-grid cells per face side. */
  readonly gridN: number;
  /** 6 * gridN^2. */
  readonly cellCount: number;
  /**
   * The grid geometry the fields live on (`PlanetGrid.toBuffers()`), so the receiver can rebuild
   * the grid without recomputing it. Derivable from `gridN`: caches and saves may drop it.
   */
  readonly grid: PlanetGridBuffers;
  readonly fields: PlanetFields;
}

/**
 * Every `ArrayBuffer` in `data` (grid geometry and fields), deduplicated, for the transfer list of
 * `postMessage(data, transferables)`. The sender's arrays are detached afterwards.
 */
export function planetTransferables(data: PlanetData): ArrayBuffer[] {
  const views: ArrayBufferView[] = [
    data.grid.centers,
    data.grid.areas,
    data.grid.neighbours,
    data.grid.edgeTau,
  ];
  for (const name of PLANET_FIELD_NAMES) views.push(data.fields[name]);
  const out = new Set<ArrayBuffer>();
  for (const v of views) {
    if (v.buffer instanceof ArrayBuffer) out.add(v.buffer);
  }
  return [...out];
}

/**
 * Deterministic uint32 hash of a field's exact bytes (as 32-bit words, or zero-padded bytes for
 * narrower arrays). For snapshot tests and cache keys.
 */
export function hashPlanetField(field: PlanetFieldArray): number {
  let h = hash32(field.length, field.BYTES_PER_ELEMENT);
  if (field.BYTES_PER_ELEMENT === 4) {
    const words = new Uint32Array(field.buffer, field.byteOffset, field.length);
    for (let i = 0; i < words.length; i++) h = hash32(h, words[i] as number);
  } else {
    for (let i = 0; i < field.length; i++) h = hash32(h, field[i] as number);
  }
  return h;
}
