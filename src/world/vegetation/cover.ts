/**
 * Vegetation cover (M3-04): how much of the ground plants cover and in what mix, per planet cell
 * (the `vegetation` planet stage) and per point (`World.vegetationAt`). Pure, deterministic, no
 * randomness; typed arrays only in the per-cell pass. See docs/ARCHITECTURE.md, "Vegetation".
 */

import { smoothstep } from '../../shared/math';
import { PLANET_RADIUS_M, elevationToMetres } from '../../shared/scale';
import { Biome } from '../biomes';
import type { PlanetGrid } from '../planetGrid';
import {
  fertilityMoisture,
  fertilityTemperature,
  freshWaterDistanceCells,
  type WaterKind,
} from '../worldQuery';
import {
  PlantKind,
  PlantType,
  dominantPlantType,
  paletteEntries,
  paletteFor,
  type BiomePalette,
} from './palette';

/** Cover formula constants (documented in ARCHITECTURE.md, "Vegetation"). */
export const VEGETATION_PARAMS = {
  /** Cell slope (rise over run) ramp: full cover below `slopeStart`, bare rock at `slopeEnd`. */
  slopeStart: 0.6,
  slopeEnd: 1.5,
  /** Thin soils high up: cover loses up to `altitudeLoss` between these normalized elevations. */
  altitudeStart: 0.55,
  altitudeEnd: 0.95,
  altitudeLoss: 0.5,
  /** Tree share scales with moisture: `treeShare * (treeMoistureFloor + (1 - floor) * moisture)`. */
  treeMoistureFloor: 0.4,
  /** Tree line: warmest-season temperature (C) ramp below which trees give way to shrubs. */
  treeWarmBare: 5,
  treeWarmFull: 9,
  /** Below this cover a cell's dominant type is `None` (bare ground). */
  bareCover: 0.05,
  /** Fresh-water distance cap (m) of the stage (irrigation is ~0.5% at 1 km). */
  freshWaterMaxM: 1000,
  /**
   * Passes of the 3 x 3 binomial kernel over the cover fields, among vegetated cells only (water,
   * sea ice and ice caps stay 0): biome changes become ~2-cell ramps instead of cell steps.
   */
  smoothPasses: 2,
} as const;

/** Inputs of {@link vegetationCover} at one point or cell. */
export interface VegetationInputs {
  readonly water: WaterKind;
  readonly biome: number;
  /** Warmest season temperature, C. */
  readonly warmestC: number;
  /** Annual mean temperature, C (palette conditions such as palms). */
  readonly meanC: number;
  /** Annual precipitation, mm/yr. */
  readonly precipitationAnnualMm: number;
  /** Distance to the nearest lake or river cell, metres. */
  readonly freshWaterDistanceM: number;
  /** Ground slope, rise over run. */
  readonly slope: number;
  /** Normalized elevation (sea level 0). */
  readonly elevation: number;
}

/** Cover and composition at one point. Fractions of the ground, `tree + shrub + grass = cover`. */
export interface VegetationCover {
  /** Total plant cover in [0, 1]. */
  cover: number;
  treeCover: number;
  shrubCover: number;
  grassCover: number;
  /** Dominant plant type (`PlantType`), `None` on bare ground. */
  dominant: number;
}

/** A zeroed {@link VegetationCover}. */
export function emptyVegetationCover(): VegetationCover {
  return { cover: 0, treeCover: 0, shrubCover: 0, grassCover: 0, dominant: PlantType.None };
}

/** True for biomes where nothing grows (water, sea ice, ice caps). */
export function isBarrenBiome(biome: number): boolean {
  return paletteFor(biome).maxCover <= 0 || biome === Biome.SeaIce || biome === Biome.Snow;
}

/**
 * Cover and composition from climate, water, slope and altitude, written to `out`:
 * - 0 on the ocean and lakes, sea ice and ice caps;
 * - `growth` = {@link fertility} without its slope term (warm-season temperature x moisture, with
 *   irrigation from rivers and lakes);
 * - `cover = maxCover * (floor + (1 - floor) * growth) * slopeFactor * altitudeFactor`
 *   (`slopeFactor = 1 - smoothstep(0.6, 1.5, slope)`, `altitudeFactor = 1 - 0.5 smoothstep(0.55,
 *   0.95, elevation)`), so cover rises monotonically with fertility at a fixed biome;
 * - trees `cover * treeShare * (0.4 + 0.6 moisture) * smoothstep(5, 9, warmest)` (tree line),
 *   shrubs `shrubShare` of the rest, grass the remainder; the dominant type is the palette species
 *   with the largest share.
 */
export function vegetationCover(
  i: VegetationInputs,
  out: VegetationCover = emptyVegetationCover(),
): VegetationCover {
  out.cover = 0;
  out.treeCover = 0;
  out.shrubCover = 0;
  out.grassCover = 0;
  out.dominant = PlantType.None;
  if (i.water === 'ocean' || i.water === 'lake' || isBarrenBiome(i.biome)) return out;
  const p = paletteFor(i.biome);
  const v = VEGETATION_PARAMS;
  // = fertility(i with slope 0), from its two terms (the moisture is reused for the trees).
  const moisture = fertilityMoisture(i.precipitationAnnualMm, i.freshWaterDistanceM);
  const g = fertilityTemperature(i.warmestC) * moisture;
  const growth = g > 0 ? (g < 1 ? g : 1) : 0;
  const slopeF = 1 - smoothstep(v.slopeStart, v.slopeEnd, i.slope);
  const altF = 1 - v.altitudeLoss * smoothstep(v.altitudeStart, v.altitudeEnd, i.elevation);
  const cover = p.maxCover * (p.floor + (1 - p.floor) * growth) * slopeF * altF;
  if (!(cover > 0)) return out;
  const treeLine = smoothstep(v.treeWarmBare, v.treeWarmFull, i.warmestC);
  const treeShare = Math.min(
    1,
    p.treeShare * (v.treeMoistureFloor + (1 - v.treeMoistureFloor) * moisture) * treeLine,
  );
  out.cover = cover;
  out.treeCover = cover * treeShare;
  out.shrubCover = (cover - out.treeCover) * p.shrubShare;
  out.grassCover = cover - out.treeCover - out.shrubCover;
  out.dominant = cover < v.bareCover ? PlantType.None : dominantOf(p, out, i.meanC);
  return out;
}

/** Shrub share of the non-tree cover for a biome (the chunk scatter splits the cover with it). */
export function shrubShareOf(biome: number): number {
  return paletteFor(biome).shrubShare;
}

/** The species with the largest share of the cover (kind cover x weight share). */
function dominantOf(p: BiomePalette, c: VegetationCover, meanC: number): number {
  let best: number = PlantType.None;
  let bestShare = 0;
  for (let kind = 0 as PlantKind; kind <= PlantKind.Grass; kind++) {
    const list = paletteEntries(p, kind);
    if (list.length === 0) continue;
    let total = 0;
    let top = 0;
    for (const en of list) {
      if (en.minMeanC !== undefined && meanC < en.minMeanC) continue;
      total += en.weight;
      if (en.weight > top) top = en.weight;
    }
    const kc =
      kind === PlantKind.Tree
        ? c.treeCover
        : kind === PlantKind.Shrub
          ? c.shrubCover
          : c.grassCover;
    const share = kc * (total > 0 ? top / total : 1);
    if (share > bestShare) {
      bestShare = share;
      best = dominantPlantType(p, kind, meanC);
    }
  }
  return best;
}

/** Inputs of {@link computeVegetation}: planet fields after the climate and biome stages. */
export interface VegetationFieldInputs {
  readonly elevation: Float32Array;
  readonly lakeId: Int32Array;
  readonly river: Uint8Array;
  readonly biome: Uint8Array;
  readonly temperatureMean: Float32Array;
  /** Spring, Summer, Autumn, Winter (C). */
  readonly temperatureSeasons: readonly Float32Array[];
  readonly precipitationAnnual: Float32Array;
}

/** Per-cell vegetation fields. */
export interface VegetationFields {
  readonly vegetationCover: Float32Array;
  readonly treeCover: Float32Array;
  readonly vegetationType: Uint8Array;
}

/**
 * Per-cell cover, tree cover and dominant plant type ({@link vegetationCover} at each cell
 * centre; the covers then smoothed among vegetated cells, {@link smoothVegetated}, and the
 * dominant type taken from the smoothed covers). The slope is the central-difference gradient over the E/W and N/S neighbours (ground
 * at sea level where a neighbour is sea), in metres per metre; the fresh-water distance comes
 * from a multi-source Dijkstra capped at 1 km.
 */
export function computeVegetation(grid: PlanetGrid, f: VegetationFieldInputs): VegetationFields {
  const n = grid.cellCount;
  const { centers, neighbours } = grid;
  const fresh = freshWaterDistanceCells(grid, f.lakeId, f.river, VEGETATION_PARAMS.freshWaterMaxM);
  const cover = new Float32Array(n);
  const tree = new Float32Array(n);
  const type = new Uint8Array(n);
  const vegetated = new Uint8Array(n);
  const out = emptyVegetationCover();
  const seasons = f.temperatureSeasons;
  // Ground in metres (sea level where the cell is sea).
  const ground = new Float32Array(n);
  for (let c = 0; c < n; c++) ground[c] = elevationToMetres(Math.max(0, f.elevation[c] as number));
  const chord = (a: number, b: number): number => {
    const dx = (centers[3 * a] as number) - (centers[3 * b] as number);
    const dy = (centers[3 * a + 1] as number) - (centers[3 * b + 1] as number);
    const dz = (centers[3 * a + 2] as number) - (centers[3 * b + 2] as number);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };
  // Central difference over neighbour slots a and b (E/W: 0/4, N/S: 2/6), rise over run.
  const axis = (c: number, a: number, b: number): number => {
    const na = neighbours[8 * c + a] as number;
    const nb = neighbours[8 * c + b] as number;
    if (na < 0 || nb < 0) return 0;
    const run = (chord(na, c) + chord(nb, c)) * PLANET_RADIUS_M;
    return ((ground[na] as number) - (ground[nb] as number)) / run;
  };
  const inp: { -readonly [K in keyof VegetationInputs]: VegetationInputs[K] } = {
    water: 'none',
    biome: 0,
    warmestC: 0,
    meanC: 0,
    precipitationAnnualMm: 0,
    freshWaterDistanceM: 0,
    slope: 0,
    elevation: 0,
  };
  for (let c = 0; c < n; c++) {
    const e = f.elevation[c] as number;
    if (e < 0 || (f.lakeId[c] as number) >= 0) continue;
    const biome = f.biome[c] as number;
    if (isBarrenBiome(biome)) continue;
    vegetated[c] = 1;
    let warm = -Infinity;
    for (const s of seasons) warm = Math.max(warm, s[c] as number);
    inp.water = f.river[c] === 1 ? 'river' : 'none';
    inp.biome = biome;
    inp.warmestC = warm;
    inp.meanC = f.temperatureMean[c] as number;
    inp.precipitationAnnualMm = f.precipitationAnnual[c] as number;
    inp.freshWaterDistanceM = fresh[c] as number;
    inp.slope = Math.hypot(axis(c, 0, 4), axis(c, 2, 6));
    inp.elevation = e;
    vegetationCover(inp, out);
    cover[c] = out.cover;
    tree[c] = out.treeCover;
  }
  smoothVegetated(neighbours, [cover, tree], VEGETATION_PARAMS.smoothPasses, vegetated);
  // Dominant type from the smoothed covers, so it changes where the drawn cover does (fewer
  // isolated single-cell types).
  for (let c = 0; c < n; c++) {
    if (vegetated[c] !== 1) continue;
    const cv = cover[c] as number;
    if (cv < VEGETATION_PARAMS.bareCover) continue;
    const p = paletteFor(f.biome[c] as number);
    out.cover = cv;
    out.treeCover = tree[c] as number;
    out.shrubCover = (cv - out.treeCover) * p.shrubShare;
    out.grassCover = cv - out.treeCover - out.shrubCover;
    type[c] = dominantOf(p, out, f.temperatureMean[c] as number);
  }
  return { vegetationCover: cover, treeCover: tree, vegetationType: type };
}

/**
 * Smooths fields in place with `passes` of the 3 x 3 binomial kernel (centre 4, orthogonal 2,
 * diagonal 1), mixing only cells with `mask = 1` and renormalizing over them; other cells keep
 * their value. Linear with the same weights for every field, so `treeCover <= cover` holds.
 */
export function smoothVegetated(
  neighbours: Int32Array,
  fields: readonly Float32Array[],
  passes: number,
  mask: Uint8Array,
): void {
  const n = mask.length;
  const tmp = new Float32Array(n);
  for (const field of fields) {
    for (let p = 0; p < passes; p++) {
      for (let c = 0; c < n; c++) {
        if (mask[c] !== 1) {
          tmp[c] = field[c] as number;
          continue;
        }
        let sum = 4 * (field[c] as number);
        let w = 4;
        for (let k = 0; k < 8; k++) {
          const cc = neighbours[c * 8 + k] as number;
          if (cc < 0 || mask[cc] !== 1) continue;
          const wk = (k & 1) === 0 ? 2 : 1;
          sum += wk * (field[cc] as number);
          w += wk;
        }
        tmp[c] = sum / w;
      }
      field.set(tmp);
    }
  }
}
