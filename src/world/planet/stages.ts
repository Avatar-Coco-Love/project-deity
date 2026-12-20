/**
 * Planet generation stages. Each stage reads earlier results from the context and writes its own
 * (the grid, or fields). Order: grid, elevation, hydrology, climate, biomes, discharge.
 * Pure: no DOM, no three.js, no Math.random (seeded RNG forks only). See docs/ARCHITECTURE.md,
 * "Planet generation".
 */

import { type PlanetGrid, createPlanetGrid } from '../planetGrid';
import { createTerrain } from '../terrain';
import { classifyRivers, computeDischarge, runHydrology } from './hydrology';
import {
  CLIMATE_RIVER_MIN_DISCHARGE,
  computeBiomes,
  computeClimate,
  precipitationWeights,
} from './climate';
import type { PlanetFields } from './planetData';

/** Mutable state passed through the stages. */
export interface PlanetBuildContext {
  readonly seed: number | string;
  readonly gridN: number;
  /** Set by the `grid` stage. */
  grid: PlanetGrid | null;
  /** Fields written so far. */
  readonly fields: Partial<PlanetFields>;
}

/** One named generation step. */
export interface PlanetStage {
  /** Stable id, reported via `onProgress` (e.g. `'grid'`, `'elevation'`). */
  readonly name: string;
  /** Relative cost, for the overall progress fraction (roughly: milliseconds at n = 128). */
  readonly weight: number;
  /**
   * Runs the stage. Call `report(fraction)` with fraction in [0, 1] as work proceeds (cheap;
   * `generatePlanet` reports 0 and 1 itself).
   */
  run(ctx: PlanetBuildContext, report: (fraction: number) => void): void;
}

/** The grid of `ctx`, or throws if the `grid` stage has not run. */
export function requireGrid(ctx: PlanetBuildContext): PlanetGrid {
  if (!ctx.grid) throw new Error('planet stage needs the grid stage to run first');
  return ctx.grid;
}

/** Builds the planet grid (cell centers, areas, neighbours). */
export const gridStage: PlanetStage = {
  name: 'grid',
  weight: 60,
  run(ctx) {
    ctx.grid = createPlanetGrid(ctx.gridN);
  },
};

/** Rows of cells between progress reports in per-cell loops. */
const REPORT_EVERY_CELLS = 4096;

/** Samples the M1-04 terrain elevation at every cell center. */
export const elevationStage: PlanetStage = {
  name: 'elevation',
  weight: 140,
  run(ctx, report) {
    const grid = requireGrid(ctx);
    const terrain = createTerrain(ctx.seed);
    const { cellCount, centers } = grid;
    const elevation = new Float32Array(cellCount);
    for (let c = 0; c < cellCount; c++) {
      elevation[c] = terrain.elevationAt(
        centers[3 * c] as number,
        centers[3 * c + 1] as number,
        centers[3 * c + 2] as number,
      );
      if (c % REPORT_EVERY_CELLS === REPORT_EVERY_CELLS - 1) report((c + 1) / cellCount);
    }
    ctx.fields.elevation = elevation;
  },
};

/**
 * Lakes, flow routing, discharge, rivers and stream-power erosion (`hydrology/`). Erodes
 * `elevation` in place and keeps the pre-erosion copy in `elevationBase`. Deterministic, no RNG.
 */
export const hydrologyStage: PlanetStage = {
  name: 'hydrology',
  weight: 150,
  run(ctx, report) {
    const grid = requireGrid(ctx);
    const elevation = ctx.fields.elevation;
    if (!elevation) throw new Error('hydrology stage needs the elevation stage to run first');
    const h = runHydrology(grid, elevation, undefined, report);
    ctx.fields.elevationBase = h.elevationBase;
    ctx.fields.lakeId = h.lakeId;
    ctx.fields.lakeLevel = h.lakeLevel;
    ctx.fields.flowTo = h.flowTo;
    ctx.fields.discharge = h.discharge;
    ctx.fields.river = h.river;
  },
};

/** The `elevation` field of `ctx`, or throws if no stage has written it. */
function requireElevation(ctx: PlanetBuildContext): Float32Array {
  const e = ctx.fields.elevation;
  if (!e) throw new Error('planet stage needs the elevation field');
  return e;
}

/**
 * Climate (M2-06): seasonal temperature, prevailing wind and seasonal precipitation from the
 * (possibly eroded) `elevation`; elevation < 0 is ocean. See docs/ARCHITECTURE.md, "Climate".
 */
export const climateStage: PlanetStage = {
  name: 'climate',
  weight: 120,
  run(ctx, report) {
    const climate = computeClimate(requireGrid(ctx), requireElevation(ctx), undefined, report);
    const f = ctx.fields;
    [f.temperatureSpring, f.temperatureSummer, f.temperatureAutumn, f.temperatureWinter] =
      climate.temperature;
    f.temperatureMean = climate.temperatureMean;
    f.windEast = climate.windEast;
    f.windNorth = climate.windNorth;
    [f.precipitationSpring, f.precipitationSummer, f.precipitationAutumn, f.precipitationWinter] =
      climate.precipitation;
    f.precipitationAnnual = climate.precipitationAnnual;
  },
};

/** Biomes (M2-06) from annual temperature and precipitation. */
export const biomeStage: PlanetStage = {
  name: 'biomes',
  weight: 10,
  run(ctx) {
    const f = ctx.fields;
    const seasons = [
      f.temperatureSpring,
      f.temperatureSummer,
      f.temperatureAutumn,
      f.temperatureWinter,
    ];
    if (!f.temperatureMean || !f.precipitationAnnual || seasons.some((t) => !t)) {
      throw new Error('biome stage needs the climate stage to run first');
    }
    f.biome = computeBiomes(
      requireGrid(ctx),
      requireElevation(ctx),
      f.temperatureMean,
      seasons as Float32Array[],
      f.precipitationAnnual,
    );
  },
};

/**
 * Discharge with real rain (M2-06): recomputes `discharge` along the hydrology `flowTo` with
 * per-cell weights `precipitationAnnual / land mean` (km^2 at land-mean rain), then `river`
 * (threshold `CLIMATE_RIVER_MIN_DISCHARGE`).
 * Flow routing, lakes and erosion are not redone (they used uniform rain).
 */
export const dischargeStage: PlanetStage = {
  name: 'discharge',
  weight: 15,
  run(ctx) {
    const grid = requireGrid(ctx);
    const f = ctx.fields;
    const elevation = requireElevation(ctx);
    if (!f.flowTo || !f.lakeId || !f.precipitationAnnual) {
      throw new Error('discharge stage needs the hydrology and climate stages to run first');
    }
    const weights = precipitationWeights(grid, elevation, f.precipitationAnnual);
    f.discharge = computeDischarge(grid, f.flowTo, elevation, weights);
    f.river = classifyRivers(f.discharge, elevation, f.lakeId, CLIMATE_RIVER_MIN_DISCHARGE);
  },
};

/** The pipeline, in order. Append new stages here (and fields in `PLANET_FIELD_INFO`). */
export const PLANET_STAGES: readonly PlanetStage[] = [
  gridStage,
  elevationStage,
  hydrologyStage,
  climateStage,
  biomeStage,
  dischargeStage,
];
