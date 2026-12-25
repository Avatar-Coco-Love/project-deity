/**
 * Plant scatter (M3-04): the individual trees, shrubs and grass clumps of a chunk, as plain typed
 * arrays built in the chunk worker. Every plant belongs to one cell of a fixed jittered lattice in
 * face space ({@link PLANT_LATTICE_N} cells per face side, ~10 m), and whether a cell holds a
 * plant, where and which, is a pure function of the seed, the lattice cell and the planet data
 * (hash of the cell, not a stream in build order). A chunk emits exactly the lattice cells inside
 * its uv bounds, so chunks of every lod agree, rebuilds are identical and chunk and cube-face
 * borders have no duplicated or missing plants. Pure: no three.js, no DOM, no `Math.random()`.
 * See docs/ARCHITECTURE.md, "Vegetation".
 */

import { isValidChunkId, type ChunkId } from '../../shared/chunk';
import { faceUvToSphere, type Face } from '../../shared/cubeSphere';
import { smoothstep } from '../../shared/math';
import { createRng, hash32 } from '../../shared/rng';
import type { TemperatureFn } from '../faceMesh';
import type { PlanetGrid } from '../planetGrid';
import type { Terrain } from '../terrain';
import { isBarrenBiome, shrubShareOf } from './cover';
import {
  PlantKind,
  PlantType,
  paletteEntries,
  paletteFor,
  pickPlantType,
  type BiomePalette,
} from './palette';

/** Lattice cells per cube-face side: 64 lod-6 chunks x 16, ~9.8 m at the face centre. */
export const PLANT_LATTICE_N = 1024;
/** A plant sits within the middle `PLANT_JITTER` of its lattice cell on each axis (min gap 0.2 cell). */
const PLANT_JITTER = 0.8;
/** Chunks at this lod or finer carry trees (lod 5: ~312 m chunks, up to 1,024 lattice cells). */
const PLANT_TREE_LOD = 5;
/** Chunks at this lod or finer carry every kind (trees, shrubs, grass clumps). */
const PLANT_ALL_LOD = 6;
/** Local ground slope (rise over run, over ~20 m) ramp at a plant: kept below `start`, none above `end`. */
const PLANT_SLOPE_START = 0.7;
const PLANT_SLOPE_END = 1.3;
/** Slope blocks: the local slope at a plant is taken over this many lattice cells (~20 m). */
const PLANT_SLOPE_CELLS = 2;
/** Per-plant tree line (warmest season at the plant's own altitude, C): sub-cell timberlines. */
const PLANT_TREE_WARM_BARE = 3;
const PLANT_TREE_WARM_FULL = 7;
/**
 * Lake beaches stay bare (M3-05): no plant within this many metres of a lake shoreline on the dry
 * side (the smooth signed shore distance of M3-11; equals its exact beach ramp,
 * `LAKE_SHORE_EXACT_M`), nor in the water.
 */
export const PLANT_LAKE_BEACH_M = 8;
/**
 * Plants keep this far (metres) from a river's edge: up to half a lod-6 vertex spacing beside a
 * narrow river its painted ribbon still shows as water (M3-30).
 */
export const PLANT_RIVER_BANK_M = 2.5;
/**
 * The same for trees, which are drawn on lod-5 chunks too, with a ribbon up to 6.7 m wider than a
 * narrow river. Shrubs and grass still grow on the strip.
 */
export const TREE_RIVER_BANK_M = 6.5;

/**
 * The plants of one chunk. `count` instances, in lattice order (v rows, then u):
 * - `positions`: xyz per plant (world units, planet-centred) on the true terrain surface (full
 *   detail `heightAt`, not the chunk's coarser mesh);
 * - `attributes`: 4 bytes per plant: `PlantType` id, size (0..255 across the type's height range),
 *   tint (0..255 across its colour range), rotation (0..255 = 0..2 pi about the local up);
 * - `cells`: the lattice cell `(face * N + j) * N + i` (N = {@link PLANT_LATTICE_N}), a stable plant
 *   id (identical in every chunk and lod that holds the plant; later: felled-tree edits).
 */
export interface PlantInstances {
  readonly count: number;
  readonly positions: Float32Array;
  readonly attributes: Uint8Array;
  readonly cells: Uint32Array;
  /**
   * Render data (M3-05, `snapPlantsToMesh` in the chunk worker; then `positions` are on the
   * chunk's drawn mesh): seasonal temperatures under the plant (4 Int16 per plant, hundredths of a
   * degree C, Spring..Winter like the mesh's) and foliage at the 4 season centres (4 bytes,
   * 0..255). +12 bytes per plant.
   */
  readonly climate?: Int16Array;
  readonly foliage?: Uint8Array;
}

/** Inputs of {@link createPlantScatter}. */
export interface PlantScatterInputs {
  readonly seed: number | string;
  /** Planet radius in world units (positions scale with it). */
  readonly radius: number;
  /**
   * The planet-aware terrain (heights, `biomeAt`) with `waterLevelAt` (M2-09) and, optionally, the
   * signed distances to the lake shore (M3-11; plants keep off lake beaches, M3-05) and to the
   * river's edge (M3-30).
   */
  readonly terrain: Terrain & {
    waterLevelAt(x: number, y: number, z: number): number;
    lakeShoreDistanceAt?(x: number, y: number, z: number): number;
    riverEdgeDistanceAt?(x: number, y: number, z: number): number;
  };
  readonly grid: PlanetGrid;
  /** The `vegetationCover` and `treeCover` planet fields. */
  readonly vegetationCover: Float32Array;
  readonly treeCover: Float32Array;
  /** Seasonal temperatures at the plant's altitude (tree line, palm condition); optional. */
  readonly temperatureFn?: TemperatureFn | null;
}

/** One plant decision (scratch, reused). */
export interface PlantDecision {
  kind: PlantKind;
  type: number;
  /** Unit direction. */
  x: number;
  y: number;
  z: number;
  /** `terrain.heightAt` (radius-1 units). */
  height: number;
  size: number;
  tint: number;
  rotation: number;
}

/** The scatter for one planet. */
export interface PlantScatter {
  /**
   * The plant of lattice cell (face, i, j), written to `out`; false if the cell is empty. With
   * `treesOnly` non-tree plants are reported as empty (same decision, filtered).
   */
  plantAt(face: Face, i: number, j: number, out: PlantDecision, treesOnly?: boolean): boolean;
  /** The plants of a chunk, or null below {@link PLANT_TREE_LOD}. */
  chunk(id: ChunkId): PlantInstances | null;
}

/** Plant kinds a chunk at `lod` carries: 'all', 'trees' or 'none'. */
export function plantKindsForLod(lod: number): 'all' | 'trees' | 'none' {
  return lod >= PLANT_ALL_LOD ? 'all' : lod >= PLANT_TREE_LOD ? 'trees' : 'none';
}

/** Lattice cell key of (face, i, j). */
export function plantCellKey(face: number, i: number, j: number): number {
  return (face * PLANT_LATTICE_N + j) * PLANT_LATTICE_N + i;
}

const UINT32 = 4294967296;
const T4 = new Float32Array(4);

/** Lazily computed lattice-corner heights of one chunk (a pure function of the corner). */
interface CornerCache {
  at(ci: number, cj: number): number;
}

/** The k-th uniform draw in [0, 1) of a lattice cell with hash `h` (murmur3 finalizer). */
function draw(h: number, k: number): number {
  let x = (h ^ Math.imul(k, 0x9e3779b9)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / UINT32;
}

/** True if any entry of `kind` in the palette has a temperature condition. */
function hasConditions(p: BiomePalette, kind: PlantKind): boolean {
  for (const en of paletteEntries(p, kind)) if (en.minMeanC !== undefined) return true;
  return false;
}

/** Creates the scatter. Cheap: no precomputation beyond the seed. */
export function createPlantScatter(inputs: PlantScatterInputs): PlantScatter {
  const { radius, terrain, grid, vegetationCover, treeCover } = inputs;
  const temperatureFn = inputs.temperatureFn ?? null;
  const seed = createRng(inputs.seed).fork('vegetation').seed;
  const N = PLANT_LATTICE_N;
  const cellUv = 2 / N;
  const S = PLANT_SLOPE_CELLS;

  /** Ground height (radius-1 units) at lattice corner (ci, cj) of `face`, ci, cj in [0, N]. */
  const cornerHeight = (face: Face, ci: number, cj: number): number => {
    const d = faceUvToSphere(face, -1 + ci * cellUv, -1 + cj * cellUv);
    return terrain.heightAt(d.x, d.y, d.z);
  };

  const plantAt = (
    face: Face,
    i: number,
    j: number,
    out: PlantDecision,
    treesOnly = false,
    corners: CornerCache | null = null,
  ): boolean => {
    const h0 = hash32(seed, face, i, j);
    const r = h0 / UINT32;
    const ju = 0.5 + PLANT_JITTER * (draw(h0, 1) - 0.5);
    const jv = 0.5 + PLANT_JITTER * (draw(h0, 2) - 0.5);
    const u = -1 + (i + ju) * cellUv;
    const v = -1 + (j + jv) * cellUv;
    const d = faceUvToSphere(face, u, v);
    const { x, y, z } = d;
    const tree = grid.sampleField(treeCover, x, y, z);
    if (treesOnly && !(r < tree)) return false;
    const cover = grid.sampleField(vegetationCover, x, y, z);
    if (!(r < cover)) return false;
    const biome = terrain.biomeAt(x, y, z);
    if (isBarrenBiome(biome)) return false;
    const kind: PlantKind =
      r < tree
        ? PlantKind.Tree
        : r < tree + (cover - tree) * shrubShareOf(biome)
          ? PlantKind.Shrub
          : PlantKind.Grass;
    // Water and sea: never under the drawn sea, lakes or rivers.
    const height = terrain.heightAt(x, y, z);
    if (!(terrain.elevationAt(x, y, z) > 0)) return false;
    if (Number.isFinite(terrain.waterLevelAt(x, y, z))) return false;
    // Lake beaches (M3-05): the smooth shore distance, > 0 in the lake (free away from lakes).
    if (terrain.lakeShoreDistanceAt && terrain.lakeShoreDistanceAt(x, y, z) > -PLANT_LAKE_BEACH_M) {
      return false;
    }
    const bank = kind === PlantKind.Tree ? TREE_RIVER_BANK_M : PLANT_RIVER_BANK_M;
    if (terrain.riverEdgeDistanceAt && terrain.riverEdgeDistanceAt(x, y, z) > -bank) return false;
    const palette = paletteFor(biome);
    let meanC = NaN;
    if (temperatureFn && (kind === PlantKind.Tree || hasConditions(palette, kind))) {
      temperatureFn(x, y, z, T4, 0);
      const warmest = Math.max(T4[0] as number, T4[1] as number, T4[2] as number, T4[3] as number);
      meanC = ((T4[0] as number) + (T4[1] as number) + (T4[2] as number) + (T4[3] as number)) / 4;
      if (
        kind === PlantKind.Tree &&
        !(draw(h0, 9) < smoothstep(PLANT_TREE_WARM_BARE, PLANT_TREE_WARM_FULL, warmest))
      ) {
        return false;
      }
    }
    // Local slope (cliffs, gorge walls stay bare): gradient of the bilinear patch through the
    // heights at the corners of the plant's slope block (S x S lattice cells; corners shared by
    // neighbouring blocks and chunks, so a pure function of the lattice).
    const bi = i - (i % S);
    const bj = j - (j % S);
    const fu = (i - bi + ju) / S;
    const fv = (j - bj + jv) / S;
    const h00 = corners ? corners.at(bi, bj) : cornerHeight(face, bi, bj);
    const h10 = corners ? corners.at(bi + S, bj) : cornerHeight(face, bi + S, bj);
    const h01 = corners ? corners.at(bi, bj + S) : cornerHeight(face, bi, bj + S);
    const h11 = corners ? corners.at(bi + S, bj + S) : cornerHeight(face, bi + S, bj + S);
    const span = S * cellUv;
    const pu = faceUvToSphere(face, u + (u + span <= 1 ? span : -span), v);
    const pv = faceUvToSphere(face, u, v + (v + span <= 1 ? span : -span));
    const lu = Math.hypot(pu.x - x, pu.y - y, pu.z - z);
    const lv = Math.hypot(pv.x - x, pv.y - y, pv.z - z);
    const gu = ((1 - fv) * (h10 - h00) + fv * (h11 - h01)) / lu;
    const gv = ((1 - fu) * (h01 - h00) + fu * (h11 - h10)) / lv;
    const slope = Math.sqrt(gu * gu + gv * gv);
    if (!(draw(h0, 3) < 1 - smoothstep(PLANT_SLOPE_START, PLANT_SLOPE_END, slope))) return false;
    const type = pickPlantType(palette, kind, meanC, draw(h0, 4));
    if (type === PlantType.None) return false;
    out.kind = kind;
    out.type = type;
    out.x = x;
    out.y = y;
    out.z = z;
    out.height = height;
    out.size = Math.floor(draw(h0, 5) * 256);
    out.tint = Math.floor(draw(h0, 6) * 256);
    out.rotation = Math.floor(draw(h0, 7) * 256);
    return true;
  };

  const scratch: PlantDecision = {
    kind: PlantKind.Grass,
    type: 0,
    x: 0,
    y: 0,
    z: 0,
    height: 0,
    size: 0,
    tint: 0,
    rotation: 0,
  };

  const chunk = (id: ChunkId): PlantInstances | null => {
    const kinds = plantKindsForLod(id.lod);
    if (!isValidChunkId(id)) throw new RangeError(`Invalid ChunkId: ${JSON.stringify(id)}`);
    if (kinds === 'none') return null;
    if (2 ** id.lod > N) throw new RangeError(`lod ${id.lod} is finer than the plant lattice`);
    const per = N >> id.lod;
    const treesOnly = kinds === 'trees';
    const cap = per * per;
    const positions = new Float32Array(cap * 3);
    const attributes = new Uint8Array(cap * 4);
    const cells = new Uint32Array(cap);
    let count = 0;
    const i0 = id.x * per;
    const j0 = id.y * per;
    const side = per / PLANT_SLOPE_CELLS + 1;
    const heights = new Float64Array(side * side).fill(NaN);
    const corners: CornerCache = {
      at(ci, cj) {
        const k = ((cj - j0) / PLANT_SLOPE_CELLS) * side + (ci - i0) / PLANT_SLOPE_CELLS;
        let h = heights[k] as number;
        if (h !== h) {
          h = cornerHeight(id.face, ci, cj);
          heights[k] = h;
        }
        return h;
      },
    };
    for (let j = j0; j < j0 + per; j++) {
      for (let i = i0; i < i0 + per; i++) {
        if (!plantAt(id.face, i, j, scratch, treesOnly, corners)) continue;
        const s = scratch;
        const r = radius + radius * s.height;
        positions[3 * count] = s.x * r;
        positions[3 * count + 1] = s.y * r;
        positions[3 * count + 2] = s.z * r;
        attributes[4 * count] = s.type;
        attributes[4 * count + 1] = s.size;
        attributes[4 * count + 2] = s.tint;
        attributes[4 * count + 3] = s.rotation;
        cells[count] = plantCellKey(id.face, i, j);
        count++;
      }
    }
    return {
      count,
      positions: positions.slice(0, 3 * count),
      attributes: attributes.slice(0, 4 * count),
      cells: cells.slice(0, count),
    };
  };

  return { plantAt, chunk };
}
