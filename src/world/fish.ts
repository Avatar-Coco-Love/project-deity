/**
 * How much fish the waters can hold (M5-01), read off the planet: the feeding grounds of the fish
 * of the wildlife (M3-07), whose species (`sim/wildlife/species.ts`) take these figures from here,
 * so both always agree. Pure, no randomness. What is left after fishing is sim state (M5-06). See
 * docs/ARCHITECTURE.md, "Deposits and fish".
 */

import { clamp, smoothstep } from '../shared/math';
import { PLANET_RADIUS_M, elevationToMetres } from '../shared/scale';
import { BIOME_COUNT, Biome } from './biomes';
import { SEASONAL_TEMPERATURE_FIELDS, type PlanetFields } from './planet/planetData';
import { NO_NEIGHBOUR, type PlanetGrid, REGION_GRID_N, parentCell } from './planetGrid';

/** The habitat of a fish. */
export interface FishHabitat {
  readonly food: 'sea' | 'freshwater';
  /** Affinity in (0, 1] per sea biome (none for fresh water). */
  readonly biomes: Readonly<Partial<Record<Biome, number>>>;
  /** Preferred depth of the sea, m (soft edges, see {@link depthFactor}). */
  readonly depthM?: readonly [number, number];
  /** Season temperatures (C): 0 at or below [0], full from [1] to [2], 0 at or above [3]. */
  readonly comfortC: readonly [number, number, number, number];
  /** Fish per km2 of perfect habitat, and what one weighs, kg. */
  readonly densityPerKm2: number;
  readonly bodyKg: number;
}

export const FISH = {
  herring: {
    food: 'sea',
    biomes: { [Biome.Ocean]: 1, [Biome.DeepOcean]: 0.3 },
    depthM: [4, 60],
    comfortC: [-5, 1, 14, 20],
    densityPerKm2: 700,
    bodyKg: 0.3,
  },
  tuna: {
    food: 'sea',
    biomes: { [Biome.DeepOcean]: 1, [Biome.Ocean]: 0.8 },
    depthM: [25, 300],
    comfortC: [12, 18, 29, 36],
    densityPerKm2: 60,
    bodyKg: 60,
  },
  reefFish: {
    food: 'sea',
    biomes: { [Biome.Ocean]: 1 },
    depthM: [2, 16],
    comfortC: [17, 21, 32, 38],
    densityPerKm2: 600,
    bodyKg: 0.5,
  },
  trout: {
    food: 'freshwater',
    biomes: {},
    comfortC: [-12, 3, 20, 30],
    densityPerKm2: 600,
    bodyKg: 1,
  },
} as const satisfies Record<string, FishHabitat>;

/** Rivers hold this share of what a lake of the same area does. */
export const RIVER_FISH_SHARE = 0.25;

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

/** The planet fields the fish read. */
export type FishInputs = Pick<
  PlanetFields,
  | 'elevation'
  | 'lakeId'
  | 'river'
  | 'biome'
  | 'sstAnomaly'
  | (typeof SEASONAL_TEMPERATURE_FIELDS)[number]
>;

/** The fish of one water. */
export interface WaterStock {
  readonly stockKg: number;
  readonly areaKm2: number;
}

/** What the waters hold when nobody fishes, as the mean of the year. */
export interface FishStocks {
  /** Kg per km2 in a planet cell; 0 on dry land and where no fish lives. */
  kgPerKm2(cell: number): number;
  /**
   * The water a cell belongs to: a whole lake, or the sea or the rivers of one region
   * (`REGION_GRID_N`); -1 on dry land. Stable for a planet.
   */
  waterOf(cell: number): number;
  /** All the fish of the water a cell belongs to; nothing on dry land. */
  stockOf(cell: number): WaterStock;
}

/** Nothing is computed until it is asked for: one place costs microseconds, not a planet. */
export function createFishStocks(grid: PlanetGrid, f: FishInputs): FishStocks {
  const { n, cellCount, areas } = grid;
  const ratio = n / REGION_GRID_N;
  const regions = 6 * REGION_GRID_N * REGION_GRID_N;
  const temperatures = SEASONAL_TEMPERATURE_FIELDS.map((name) => f[name]);
  const all: readonly FishHabitat[] = Object.values(FISH);
  const seaFish = all.filter((s) => s.food === 'sea');
  const lakeFish = all.filter((s) => s.food === 'freshwater');
  // Fish that eat the same share it where they overlap, as in the wildlife habitat.
  const crowd = Array.from({ length: BIOME_COUNT }, (_, b) =>
    Math.max(
      1,
      seaFish.reduce((sum, s) => sum + (s.biomes[b as Biome] ?? 0), 0),
    ),
  );
  const waterOf = (c: number): number => {
    const lake = f.lakeId[c] as number;
    if (lake >= 0) return 2 * regions + lake;
    const sea = (f.elevation[c] as number) < 0;
    if (!sea && f.river[c] !== 1) return -1;
    return (sea ? 0 : regions) + parentCell(n, ratio, c);
  };

  const kgPerKm2 = (c: number): number => {
    const lake = (f.lakeId[c] as number) >= 0;
    const sea = !lake && (f.elevation[c] as number) < 0;
    if (!sea && !lake && f.river[c] !== 1) return 0;
    const biome = f.biome[c] as Biome;
    const depthM = -elevationToMetres(f.elevation[c] as number);
    const food = sea
      ? seaProductivity(depthM, f.sstAnomaly[c] as number) / (crowd[biome] as number)
      : lake
        ? 1
        : RIVER_FISH_SHARE;
    let kg = 0;
    for (const s of sea ? seaFish : lakeFish) {
      const site = sea
        ? (s.biomes[biome] ?? 0) * (s.depthM ? depthFactor(s.depthM, depthM) : 1)
        : 1;
      if (!(site > 0)) continue;
      let ease = 0;
      for (const t of temperatures) ease += comfort(s.comfortC, t[c] as number);
      kg += (ease / 4) * site * food * s.densityPerKm2 * s.bodyKg;
    }
    return kg;
  };

  const KM2 = (PLANET_RADIUS_M / 1000) ** 2;
  const sumOf = (water: number, cells: Iterable<number>): WaterStock => {
    let stockKg = 0;
    let areaKm2 = 0;
    for (const c of cells) {
      if (waterOf(c) !== water) continue;
      const area = (areas[c] as number) * KM2;
      stockKg += kgPerKm2(c) * area;
      areaKm2 += area;
    }
    return { stockKg, areaKm2 };
  };
  /** The planet cells of the region a cell lies in. */
  function* regionCells(cell: number): Iterable<number> {
    const face = Math.floor(cell / (n * n));
    const start = (k: number): number => Math.ceil(Math.floor(k / ratio) * ratio);
    const j0 = start(Math.floor(cell / n) % n);
    const i0 = start(cell % n);
    const size = Math.max(1, Math.ceil(ratio));
    for (let j = j0; j < Math.min(n, j0 + size); j++) {
      for (let i = i0; i < Math.min(n, i0 + size); i++) yield (face * n + j) * n + i;
    }
  }
  const lakes = new Map<number, WaterStock>();
  const stockOf = (cell: number): WaterStock => {
    const water = waterOf(cell);
    if (water < 2 * regions) return sumOf(water, water < 0 ? [] : regionCells(cell));
    const known = lakes.get(water);
    if (known) return known;
    const cells: number[] = [];
    for (let c = 0; c < cellCount; c++) if (f.lakeId[c] === f.lakeId[cell]) cells.push(c);
    const stock = sumOf(water, cells);
    lakes.set(water, stock);
    return stock;
  };
  return { kgPerKm2, waterOf, stockOf };
}

/**
 * {@link FishStocks.kgPerKm2} of every cell, for the map overlay (~20 ms). Dry cells within two of
 * the water take the mean of their wet neighbours, so the colours reach the drawn shore, which is
 * finer than the cells.
 */
export function fishOverlayField(grid: PlanetGrid, stocks: FishStocks): Float32Array {
  const out = new Float32Array(grid.cellCount);
  const known = new Uint8Array(grid.cellCount);
  for (let c = 0; c < out.length; c++) {
    if (stocks.waterOf(c) < 0) continue;
    out[c] = stocks.kgPerKm2(c);
    known[c] = 1;
  }
  for (let pass = 0; pass < 2; pass++) {
    const before = known.slice();
    for (let c = 0; c < out.length; c++) {
      if (before[c] === 1) continue;
      let sum = 0;
      let count = 0;
      for (let k = 0; k < 8; k++) {
        const m = grid.neighbours[8 * c + k] as number;
        if (m === NO_NEIGHBOUR || before[m] === 0) continue;
        sum += out[m] as number;
        count++;
      }
      if (count === 0) continue;
      out[c] = sum / count;
      known[c] = 1;
    }
  }
  return out;
}
