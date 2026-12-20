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
export const PLANET_GEN_VERSION = 1;

/** Typed arrays a field may use (all transferable). */
export type PlanetFieldArray = Float32Array | Int32Array | Uint16Array | Uint8Array;

/**
 * Per-cell fields, each of length `cellCount` (= 6 * gridN^2) indexed by planet-grid cell index.
 * Later stages add fields here **and** in {@link PLANET_FIELD_INFO} (the compiler enforces the
 * registry is complete). Planned: `lakeLevel`, `flowTo`, `discharge` (M2-05); seasonal
 * `temperature` / `precipitation`, `biome` (M2-06).
 */
export interface PlanetFields {
  /** Normalized elevation at the cell center (M1-04 terrain), sea level = 0, in [-1, 1]. */
  elevation: Float32Array;
}

/** Name of a per-cell field. */
export type PlanetFieldName = keyof PlanetFields;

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
    description: 'M1-04 terrain elevationAt sampled at the cell center',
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
