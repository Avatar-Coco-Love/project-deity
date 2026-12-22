/**
 * Wildlife habitat (M3-07): how good each region is for each species in each season, from data the
 * planet already has (vegetation, climate, lakes, rivers, coasts, sea depth and currents). Pure
 * functions per planet cell, summed once at start-up onto the region grid. No randomness.
 * See docs/ARCHITECTURE.md, "Wildlife".
 */

import { SIM_TICKS_PER_SECOND } from '../../shared/constants';
import { clamp, smoothstep } from '../../shared/math';
import { PLANET_RADIUS_M, elevationToMetres } from '../../shared/scale';
import { BIOME_COUNT, Biome } from '../../world/biomes';
import {
  SEASONAL_PRECIPITATION_FIELDS,
  SEASONAL_TEMPERATURE_FIELDS,
  type PlanetFieldName,
  type PlanetFields,
} from '../../world/planet/planetData';
import { NO_NEIGHBOUR, type PlanetGrid } from '../../world/planetGrid';
import { smoothVegetated } from '../../world/vegetation/cover';
import { forageIndex, paletteFor } from '../../world/vegetation/palette';
import { TICKS_PER_YEAR } from '../clock';
import { parentCells } from '../weather/climate';
import { MAX_ROAM_M, type SpeciesInfo } from './species';

/** Four season-centre fields in `Season` order. */
export type SeasonArrays = readonly [Float32Array, Float32Array, Float32Array, Float32Array];

/** The planet-grid fields wildlife reads (`PlanetData.fields` entries, never written). */
export interface WildlifePlanetInputs {
  readonly gridN: number;
  readonly elevation: Float32Array;
  readonly lakeId: Int32Array;
  readonly river: Uint8Array;
  readonly biome: Uint8Array;
  readonly coast: Uint8Array;
  readonly vegetationCover: Float32Array;
  readonly treeCover: Float32Array;
  readonly sstAnomaly: Float32Array;
  readonly temperature: SeasonArrays;
  readonly precipitation: SeasonArrays;
}

/** Trapezoid in [0, 1]: 0 outside (a, d), 1 on [b, c]. */
export function comfort(band: readonly [number, number, number, number], tempC: number): number {
  const [a, b, c, d] = band;
  if (!(tempC > a && tempC < d)) return 0;
  if (tempC < b) return (tempC - a) / (b - a);
  return tempC > c ? (d - tempC) / (d - c) : 1;
}

/**
 * Sea productivity in [0, 1]: rich shallow shelves, poor open ocean, better where cold water wells
 * up (a negative sea-surface temperature anomaly from the currents).
 */
export function seaProductivity(depthM: number, sstAnomalyC: number): number {
  const shelf = 1 - smoothstep(20, 60, depthM);
  return clamp(0.15 + 0.6 * shelf + 0.35 * clamp(-sstAnomalyC / 4, 0, 1), 0, 1);
}

/** Preference for a depth range, fading out over half the bound on either side. */
export function depthFactor(range: readonly [number, number], depthM: number): number {
  const [lo, hi] = range;
  return smoothstep(0.5 * lo, lo, depthM) * (1 - smoothstep(hi, 1.5 * hi, depthM));
}

/**
 * Drinking water in [0, 1] in one season: rivers and lakes in the region count fully, those next
 * to it 0.7; elsewhere water holes follow the season's rain (20-150 mm).
 */
export function drinkingWater(access: number, precipMm: number): number {
  return Math.max(access, smoothstep(20, 150, precipMm));
}

/** One planet cell in one season, as {@link habitatQuality} sees it. */
export interface HabitatCell {
  water: 'none' | 'sea' | 'lake';
  river: boolean;
  shore: boolean;
  biome: number;
  depthM: number;
  sstAnomalyC: number;
  treeCover: number;
  /** `forageIndex` of the season. */
  forage: number;
  tempC: number;
  precipMm: number;
  /** Fresh water in or next to the region (see {@link drinkingWater}). */
  waterAccess: number;
}

/**
 * The lasting part of the habitat quality of a cell for a species, in [0, 1]: the right surface,
 * biome affinity, and food that does not follow the seasons (canopy, sea, lakes).
 */
export function siteQuality(s: SpeciesInfo, c: HabitatCell): number {
  if (s.food === 'freshwater') return c.water === 'lake' ? 1 : c.river ? 0.25 : 0;
  if (c.water === 'lake') return 0;
  if (s.medium === 'land' && c.water !== 'none') return 0;
  if (s.medium === 'sea' && c.water !== 'sea') return 0;
  if (s.shoreOnly && !c.shore) return 0;
  let q = s.biomes[c.biome as Biome] ?? 0;
  if (s.food === 'canopy') q *= c.treeCover;
  else if (s.food === 'sea') q *= seaProductivity(Math.max(0, c.depthM), c.sstAnomalyC);
  return s.depthM && q > 0 ? q * depthFactor(s.depthM, c.depthM) : q;
}

/** The season's part, in [0, 1]: temperature comfort, drinking water and forage. */
export function seasonQuality(s: SpeciesInfo, c: HabitatCell): number {
  const ease = comfort(s.comfortC, c.tempC);
  if (!(ease > 0)) return 0;
  const thirst =
    s.waterNeed > 0 ? 1 - s.waterNeed * (1 - drinkingWater(c.waterAccess, c.precipMm)) : 1;
  return ease * thirst * (s.food === 'forage' ? c.forage : 1);
}

/**
 * Habitat quality in [0, 1] of a cell for a species in one season. For `prey` species food is left
 * out: their capacity follows the living prey (`populations.ts`).
 */
export function habitatQuality(s: SpeciesInfo, c: HabitatCell): number {
  const site = siteQuality(s, c);
  return site > 0 ? site * seasonQuality(s, c) : 0;
}

/**
 * One species' habitat on the regions where it can live ("active" regions, compact arrays indexed
 * 0..count-1 in region order).
 */
export interface SpeciesHabitat {
  readonly count: number;
  /** Region cell of each active region. */
  readonly regions: Int32Array;
  /** Active index per region cell, -1 elsewhere. */
  readonly indexOf: Int32Array;
  /** Active index of the 8 neighbours (`PlanetGrid` slots), -1 where none. */
  readonly neighbours: Int32Array;
  /**
   * Season-centre capacity in animals (for `prey` species the mean affinity x comfort of the
   * region, 0..1).
   */
  readonly capacity: SeasonArrays;
  /**
   * Season-centre attraction (> 0): animals settle in proportion to it. The same all year for
   * residents (`SpeciesInfo.migratory`); unused for `prey`.
   */
  readonly attraction: SeasonArrays;
}

export interface WildlifeHabitat {
  /** Mean region side, m. */
  readonly regionM: number;
  readonly species: readonly SpeciesInfo[];
  readonly bySpecies: readonly SpeciesHabitat[];
}

/** Attraction floor, so animals in barren regions still drift out instead of freezing in place. */
const ATTRACTION_FLOOR = 0.01;

/** Mean side (m) of a region on a grid of `n` per cube face. */
export function regionSizeM(n: number): number {
  return PLANET_RADIUS_M * Math.sqrt((4 * Math.PI) / (6 * n * n));
}

function checkSpecies(s: SpeciesInfo, all: readonly SpeciesInfo[]): void {
  const bad = (why: string): never => {
    throw new RangeError(`wildlife species '${s.key}': ${why}`);
  };
  if (!(s.roamM > 0 && s.roamM <= MAX_ROAM_M)) bad(`roamM not in (0, ${MAX_ROAM_M}]`);
  if (!(s.roamM <= (s.speedMps * TICKS_PER_YEAR) / 4 / SIM_TICKS_PER_SECOND)) {
    bad('roamM is farther than its speed allows in a season');
  }
  if (!(s.startShare > 0 && s.startShare <= 1)) bad('startShare not in (0, 1]');
  if (!(s.group[0] > 0 && s.group[1] >= 2 * s.group[0])) bad('group max must be >= 2 x min');
  if (s.food === 'prey') {
    if (!s.prey?.length || !(s.preyKg !== undefined && s.preyKg > 0)) bad('needs prey and preyKg');
    for (const key of s.prey ?? []) {
      const p = all.find((o) => o.key === key);
      if (!p || p.food === 'prey') bad(`prey '${key}' is unknown or itself a predator`);
    }
  }
}

/** Sums {@link habitatQuality} over the planet cells of every region, per species and season. */
export function buildHabitat(
  inputs: WildlifePlanetInputs,
  grid: PlanetGrid,
  species: readonly SpeciesInfo[],
): WildlifeHabitat {
  for (const s of species) checkSpecies(s, species);
  const cells = grid.cellCount;
  const parents = parentCells(inputs.gridN, grid.n);
  const perRegion = (inputs.gridN / grid.n) ** 2;
  const { neighbours } = grid;

  const own = new Uint8Array(cells);
  for (let c = 0; c < parents.length; c++) {
    if (inputs.river[c] === 1 || (inputs.lakeId[c] as number) >= 0) own[parents[c] as number] = 1;
  }
  // Regions at least half dry land off the ice caps.
  const dryCells = new Uint16Array(cells);
  for (let c = 0; c < parents.length; c++) {
    const dry =
      (inputs.elevation[c] as number) > 0 &&
      (inputs.lakeId[c] as number) < 0 &&
      inputs.biome[c] !== Biome.Snow;
    if (dry) dryCells[parents[c] as number] = (dryCells[parents[c] as number] as number) + 1;
  }
  const dry = Uint8Array.from(dryCells, (k) => (2 * k >= perRegion ? 1 : 0));
  const access = new Float32Array(cells);
  for (let r = 0; r < cells; r++) {
    let a: number = own[r] as number;
    for (let k = 0; k < 8 && a < 0.7; k++) {
      const m = neighbours[8 * r + k] as number;
      if (m !== NO_NEIGHBOUR && own[m] === 1) a = 0.7;
    }
    access[r] = a;
  }

  // Species of one guild eating the same food share it where their affinities overlap.
  const share = species.map((s) => {
    const out: Partial<Record<number, number>> = {};
    for (const key of Object.keys(s.biomes)) {
      const b = Number(key) as Biome;
      let sum = 0;
      for (const o of species) {
        if (o.guild === s.guild && o.food === s.food && s.food !== 'prey') sum += o.biomes[b] ?? 0;
      }
      out[b] = 1 / Math.max(1, sum);
    }
    return out;
  });

  // Species worth testing per kind of cell (most cells are habitat for a few only).
  const inBiome = Array.from({ length: BIOME_COUNT }, (_, b) =>
    species.flatMap((s, id) =>
      s.food !== 'freshwater' && (s.biomes[b as Biome] ?? 0) > 0 ? [id] : [],
    ),
  );
  const inFreshWater = species.flatMap((s, id) => (s.food === 'freshwater' ? [id] : []));

  const sums = species.map(() => [0, 1, 2, 3].map(() => new Float32Array(cells)));
  const here = new Int32Array(species.length);
  const site = new Float64Array(species.length);
  const cell: HabitatCell = {
    water: 'none',
    river: false,
    shore: false,
    biome: 0,
    depthM: 0,
    sstAnomalyC: 0,
    treeCover: 0,
    forage: 0,
    tempC: 0,
    precipMm: 0,
    waterAccess: 0,
  };
  for (let c = 0; c < parents.length; c++) {
    const r = parents[c] as number;
    const e = inputs.elevation[c] as number;
    cell.water = (inputs.lakeId[c] as number) >= 0 ? 'lake' : e < 0 ? 'sea' : 'none';
    cell.river = inputs.river[c] === 1;
    cell.shore = inputs.coast[c] !== 0;
    cell.biome = inputs.biome[c] as number;
    cell.depthM = -elevationToMetres(e);
    cell.sstAnomalyC = inputs.sstAnomaly[c] as number;
    cell.waterAccess = access[r] as number;
    const cover = inputs.vegetationCover[c] as number;
    const tree = Math.min(cover, inputs.treeCover[c] as number);
    cell.treeCover = tree;
    let candidates = 0;
    const test = (list: readonly number[]): void => {
      for (const id of list) {
        const q = siteQuality(species[id] as SpeciesInfo, cell) * (share[id]?.[cell.biome] ?? 1);
        if (!(q > 0)) continue;
        here[candidates] = id;
        site[candidates++] = q / perRegion;
      }
    };
    if (cell.water !== 'lake') test(inBiome[cell.biome] ?? []);
    if (cell.water === 'lake' || cell.river) test(inFreshWater);
    if (candidates === 0) continue;
    const p = paletteFor(cell.biome);
    const shrub = (cover - tree) * p.shrubShare;
    const grass = cover - tree - shrub;
    let meanC = 0;
    for (const t of inputs.temperature) meanC += 0.25 * (t[c] as number);
    for (let season = 0; season < 4; season++) {
      cell.tempC = (inputs.temperature[season] as Float32Array)[c] as number;
      cell.precipMm = (inputs.precipitation[season] as Float32Array)[c] as number;
      cell.forage =
        cover > 0 ? forageIndex(p, tree, shrub, grass, meanC, cell.tempC, cell.precipMm) : 0;
      for (let i = 0; i < candidates; i++) {
        const id = here[i] as number;
        const q = seasonQuality(species[id] as SpeciesInfo, cell);
        if (!(q > 0)) continue;
        const a = (sums[id] as Float32Array[])[season] as Float32Array;
        a[r] = (a[r] as number) + q * (site[i] as number);
      }
    }
  }

  const km2 = (PLANET_RADIUS_M / 1000) ** 2;
  const bySpecies = species.map((s, id): SpeciesHabitat => {
    const quality = sums[id] as Float32Array[];
    const usable = new Uint8Array(cells);
    for (let r = 0; r < cells; r++) if (quality.some((q) => (q[r] as number) > 1e-4)) usable[r] = 1;
    // Animals sense better habitat a few regions away. Fliers cross unusable regions to reach it,
    // and land migrants cross any dry land.
    const sensed = quality.map((q) => q.slice());
    const crosses = s.medium === 'air' || (s.medium === 'land' && s.migratory);
    const mask = s.medium === 'air' ? new Uint8Array(cells).fill(1) : usable.slice();
    if (crosses) for (let r = 0; r < cells; r++) if (dry[r] === 1) mask[r] = 1;
    smoothVegetated(neighbours, sensed, Math.round((s.senseM / regionSizeM(grid.n)) ** 2), mask);
    const regions: number[] = [];
    const indexOf = new Int32Array(cells).fill(-1);
    let top = 0;
    for (let r = 0; r < cells; r++) {
      let m = 0;
      for (const q of sensed) m = Math.max(m, q[r] as number);
      top = Math.max(top, m);
      if (usable[r] === 1 || (crosses && m > 1e-3)) {
        indexOf[r] = regions.length;
        regions.push(r);
      }
    }
    const count = regions.length;
    const nbr = new Int32Array(8 * count).fill(-1);
    regions.forEach((r, i) => {
      for (let k = 0; k < 8; k++) {
        const m = neighbours[8 * r + k] as number;
        if (m !== NO_NEIGHBOUR) nbr[8 * i + k] = indexOf[m] as number;
      }
    });
    const draw = (r: number, season: number): number =>
      (((sensed[season] as Float32Array)[r] as number) / (top || 1) + ATTRACTION_FLOOR) **
      s.gathering;
    const compact = (f: (r: number, season: number) => number): SeasonArrays =>
      [0, 1, 2, 3].map((season) =>
        Float32Array.from(regions, (r) => f(r, season)),
      ) as unknown as SeasonArrays;
    return {
      count,
      regions: Int32Array.from(regions),
      indexOf,
      neighbours: nbr,
      capacity: compact((r, season) => {
        const q = (quality[season] as Float32Array)[r] as number;
        return s.food === 'prey' ? q : q * s.densityPerKm2 * (grid.areas[r] as number) * km2;
      }),
      attraction: compact(
        s.migratory ? draw : (r) => 0.25 * (draw(r, 0) + draw(r, 1) + draw(r, 2) + draw(r, 3)),
      ),
    };
  });
  return { regionM: regionSizeM(grid.n), species, bySpecies };
}

/** The planet fields wildlife reads. */
export const WILDLIFE_PLANET_FIELDS = [
  'elevation',
  'lakeId',
  'river',
  'biome',
  'coast',
  'vegetationCover',
  'treeCover',
  'sstAnomaly',
  ...SEASONAL_TEMPERATURE_FIELDS,
  ...SEASONAL_PRECIPITATION_FIELDS,
] as const satisfies readonly PlanetFieldName[];

/** The part of `PlanetFields` in {@link WILDLIFE_PLANET_FIELDS}. */
export type WildlifePlanetFields = Pick<PlanetFields, (typeof WILDLIFE_PLANET_FIELDS)[number]>;

/** Wildlife inputs from planet fields (shared, not copied). */
export function wildlifePlanetInputs(gridN: number, f: WildlifePlanetFields): WildlifePlanetInputs {
  const seasons = (names: readonly (keyof WildlifePlanetFields)[]): SeasonArrays =>
    names.map((name) => f[name]) as unknown as SeasonArrays;
  return {
    gridN,
    elevation: f.elevation,
    lakeId: f.lakeId,
    river: f.river,
    biome: f.biome,
    coast: f.coast,
    vegetationCover: f.vegetationCover,
    treeCover: f.treeCover,
    sstAnomaly: f.sstAnomaly,
    temperature: seasons(SEASONAL_TEMPERATURE_FIELDS),
    precipitation: seasons(SEASONAL_PRECIPITATION_FIELDS),
  };
}
