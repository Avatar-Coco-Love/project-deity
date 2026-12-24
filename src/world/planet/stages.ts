/**
 * Planet generation stages. Each stage reads earlier results from the context and writes its own
 * (the grid, or fields). Order: grid, tectonics, hydrology, shelf, winds, currents, climate,
 * biomes, discharge, coasts, vegetation, deposits.
 * Pure: no DOM, no three.js, no Math.random (seeded RNG forks only). See docs/ARCHITECTURE.md,
 * "Planet generation".
 */

import { createRng } from '../../shared/rng';
import { type PlanetGrid, createPlanetGrid } from '../planetGrid';
import { type TerrainNoiseSample, createTerrainNoise } from '../terrain';
import { classifyRivers, computeDischarge, floodFromOcean, runHydrology } from './hydrology';
import {
  CLIMATE_RIVER_MIN_DISCHARGE,
  computeBiomes,
  computeClimate,
  precipitationWeights,
} from './climate';
import { computeCoasts, shapeShelf } from './coasts';
import { computeCurrents } from './currents';
import { type DepositInputs, computeDeposits } from './deposits';
import type { PlanetFields } from './planetData';
import { type WindsResult, computeWinds } from './winds';
import { computeTectonics, noiseDetail } from './tectonics';
import { computeVegetation } from '../vegetation/cover';

/** Mutable state passed through the stages. */
export interface PlanetBuildContext {
  readonly seed: number | string;
  readonly gridN: number;
  /** Set by the `grid` stage. */
  grid: PlanetGrid | null;
  /** Fields written so far. */
  readonly fields: Partial<PlanetFields>;
  /**
   * Intermediate results later stages read but `PlanetData` does not store (M3-15: the `winds`
   * stage's coarse winds for the currents and its per-season pressure anomaly for the climate).
   * Optional, so hand-built contexts work; stages without it fall back to the M2-06 bands.
   */
  transient?: { winds?: WindsResult };
}

/** One named generation step. */
export interface PlanetStage {
  /** Stable id, reported via `onProgress` (e.g. `'grid'`, `'tectonics'`). */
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

/** Share of a closed land depression's depth filled by sediment (M3-01, tectonics stage). */
const SEDIMENT_FILL = 0.8;

/**
 * Tectonics + elevation (M3-01): samples the M1-04 noise at every cell centre, runs the tectonics
 * model (`tectonics/`, see docs/ARCHITECTURE.md, "Tectonics") with the M1-04 continent noise as
 * its crust noise, and writes `elevation` = tectonic base + noise detail (`noiseDetail`), clamped
 * to [-1, 1], plus the tectonic fields.
 */
const tectonicsStage: PlanetStage = {
  name: 'tectonics',
  weight: 260,
  run(ctx, report) {
    const grid = requireGrid(ctx);
    const { cellCount: n, centers } = grid;
    const noise = createTerrainNoise(ctx.seed);
    const s: TerrainNoiseSample = { continent: 0, ridge: 0, detail: 0 };
    const continent = new Float32Array(n);
    const detail = new Float32Array(n);
    // Warped points, so the ridges (needed only where uplift > 0, known after the tectonics) are
    // evaluated without redoing the warp, continents and detail (M3-01a).
    const warped = new Float64Array(3 * n);
    for (let c = 0; c < n; c++) {
      noise.sample(
        centers[3 * c] as number,
        centers[3 * c + 1] as number,
        centers[3 * c + 2] as number,
        s,
        false,
        warped,
        3 * c,
      );
      continent[c] = s.continent;
      detail[c] = s.detail;
      if (c % REPORT_EVERY_CELLS === REPORT_EVERY_CELLS - 1) report((0.3 * (c + 1)) / n);
    }
    const t = computeTectonics(grid, ctx.seed, undefined, (f) => report(0.3 + 0.6 * f), continent);
    const f = ctx.fields;
    f.plateId = t.plateId;
    f.crust = t.crust;
    f.boundary = t.boundary;
    f.boundarySpeed = t.boundarySpeed;
    f.landform = t.landform;
    f.tectonicElevation = t.elevation;
    f.uplift = t.uplift;
    const elevation = new Float32Array(n);
    for (let c = 0; c < n; c++) {
      const up = t.uplift[c] as number;
      const ridge =
        up > 0
          ? noise.ridgeAt(
              warped[3 * c] as number,
              warped[3 * c + 1] as number,
              warped[3 * c + 2] as number,
            )
          : 0;
      const e =
        (t.elevation[c] as number) +
        noiseDetail(continent[c] as number, ridge, detail[c] as number, up);
      elevation[c] = e < -1 ? -1 : e > 1 ? 1 : e;
    }
    // Sedimentary basins: closed land depressions fill up to SEDIMENT_FILL of their depth (the
    // flat floors of interior basins), so only the deepest keep lakes. The fill is part of the
    // tectonic base, so `elevationBase - tectonicElevation` stays the noise detail (M2-07).
    const flood = floodFromOcean(grid, elevation);
    const tect = t.elevation;
    for (let c = 0; c < n; c++) {
      const e = elevation[c] as number;
      const spill = flood.filled[c] as number;
      if (e < 0 || !(spill > e)) continue;
      const raised = Math.fround(e + SEDIMENT_FILL * (spill - e));
      tect[c] = (tect[c] as number) + (raised - e);
      elevation[c] = raised;
    }
    f.elevation = elevation;
  },
};

/**
 * Lakes, flow routing, discharge, rivers and stream-power erosion (`hydrology/`). Erodes
 * `elevation` in place and keeps the pre-erosion copy in `elevationBase`. Deterministic, no RNG.
 */
const hydrologyStage: PlanetStage = {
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

/**
 * Continental shelf (M3-02): ocean cells near the coast get a shelf depth profile (shallow,
 * light water near shore; narrow on active margins), in place in `elevation`. Only ocean depths
 * change, so hydrology and climate (which read `< 0` = ocean) are unaffected. See
 * docs/ARCHITECTURE.md, "Coasts".
 */
const shelfStage: PlanetStage = {
  name: 'shelf',
  weight: 25,
  run(ctx) {
    const f = ctx.fields;
    if (!f.elevation || !f.lakeId) throw new Error('shelf stage needs the hydrology stage first');
    shapeShelf(requireGrid(ctx), f.elevation, f.lakeId, f.boundary ?? null);
  },
};

/** The `elevation` field of `ctx`, or throws if no stage has written it. */
function requireElevation(ctx: PlanetBuildContext): Float32Array {
  const e = ctx.fields.elevation;
  if (!e) throw new Error('planet stage needs the elevation field');
  return e;
}

/**
 * Pressure-driven winds (M3-15): a coarse seasonal sea-level pressure field from the zonal bands
 * and the land-sea thermal contrast, and the seasonal surface winds from it (M2-06 bands plus the
 * frictional geostrophic wind of the anomaly). Writes the seasonal and annual-mean wind fields
 * and the summer / winter pressure; keeps the full result in `ctx.transient` for the currents and
 * the climate. See docs/ARCHITECTURE.md, "Winds".
 */
const windsStage: PlanetStage = {
  name: 'winds',
  weight: 30,
  run(ctx, report) {
    const r = computeWinds(requireGrid(ctx), requireElevation(ctx), undefined, report);
    const f = ctx.fields;
    [f.windEastSpring, f.windEastSummer, f.windEastAutumn, f.windEastWinter] = r.east;
    [f.windNorthSpring, f.windNorthSummer, f.windNorthAutumn, f.windNorthWinter] = r.north;
    f.windEast = r.meanEast;
    f.windNorth = r.meanNorth;
    f.pressureSummer = r.pressure[1];
    f.pressureWinter = r.pressure[3];
    (ctx.transient ??= {}).winds = r;
  },
};

/**
 * Ocean currents (M3-03): wind-driven surface currents on a coarse latitude-longitude grid and
 * the sea-surface temperature anomaly they and coastal upwelling cause, interpolated to the
 * planet cells. See docs/ARCHITECTURE.md, "Ocean currents".
 */
const currentsStage: PlanetStage = {
  name: 'currents',
  weight: 30,
  run(ctx, report) {
    const winds = ctx.transient?.winds?.coarse ?? null;
    const r = computeCurrents(
      requireGrid(ctx),
      requireElevation(ctx),
      undefined,
      report,
      undefined,
      winds,
    );
    ctx.fields.currentEast = r.currentEast;
    ctx.fields.currentNorth = r.currentNorth;
    ctx.fields.sstAnomaly = r.sstAnomaly;
  },
};

/**
 * Climate (M2-06): seasonal temperature, prevailing wind and seasonal precipitation from the
 * (possibly eroded) `elevation`; elevation < 0 is ocean. M3-03: coupled to the ocean currents
 * through `sstAnomaly` when the currents stage ran. See docs/ARCHITECTURE.md, "Climate".
 */
const climateStage: PlanetStage = {
  name: 'climate',
  weight: 120,
  run(ctx, report) {
    const climate = computeClimate(
      requireGrid(ctx),
      requireElevation(ctx),
      undefined,
      report,
      ctx.fields.sstAnomaly ?? null,
      ctx.transient?.winds ?? null,
    );
    const f = ctx.fields;
    [f.temperatureSpring, f.temperatureSummer, f.temperatureAutumn, f.temperatureWinter] =
      climate.temperature;
    f.temperatureMean = climate.temperatureMean;
    // Without the winds stage the climate's band winds are the wind fields (M2-06 behaviour).
    f.windEast ??= climate.windEast;
    f.windNorth ??= climate.windNorth;
    [f.precipitationSpring, f.precipitationSummer, f.precipitationAutumn, f.precipitationWinter] =
      climate.precipitation;
    f.precipitationAnnual = climate.precipitationAnnual;
  },
};

/** Biomes (M2-06) from annual temperature and precipitation. */
const biomeStage: PlanetStage = {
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
const dischargeStage: PlanetStage = {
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

/** The four seasonal wind fields (M3-15) of `f`, or undefined if the winds stage did not run. */
function seasonalWinds(
  f: Partial<PlanetFields>,
): { east: Float32Array[]; north: Float32Array[] } | undefined {
  const east = [f.windEastSpring, f.windEastSummer, f.windEastAutumn, f.windEastWinter];
  const north = [f.windNorthSpring, f.windNorthSummer, f.windNorthAutumn, f.windNorthWinter];
  if (east.some((a) => !a) || north.some((a) => !a)) return undefined;
  return { east: east as Float32Array[], north: north as Float32Array[] };
}

/**
 * Coast classification (M3-02): `coast` (beach, cliff, rocky, marsh / delta, coral shallows) and
 * `coastExposure` of shore cells from slope, wave exposure (fetch along the prevailing wind),
 * temperature and river mouths. See docs/ARCHITECTURE.md, "Coasts".
 */
const coastStage: PlanetStage = {
  name: 'coasts',
  weight: 40,
  run(ctx, report) {
    const f = ctx.fields;
    const seasons = [
      f.temperatureSpring,
      f.temperatureSummer,
      f.temperatureAutumn,
      f.temperatureWinter,
    ];
    if (
      !f.lakeId ||
      !f.river ||
      !f.flowTo ||
      !f.discharge ||
      !f.windEast ||
      !f.windNorth ||
      !f.temperatureMean ||
      seasons.some((t) => !t)
    ) {
      throw new Error('coast stage needs the hydrology, climate and discharge stages first');
    }
    const r = computeCoasts(
      requireGrid(ctx),
      {
        elevation: requireElevation(ctx),
        lakeId: f.lakeId,
        river: f.river,
        flowTo: f.flowTo,
        discharge: f.discharge,
        windEast: f.windEast,
        windNorth: f.windNorth,
        windSeasons: seasonalWinds(f),
        temperatureMean: f.temperatureMean,
        temperatureSeasons: seasons as Float32Array[],
      },
      undefined,
      report,
    );
    f.coast = r.coast;
    f.coastExposure = r.coastExposure;
  },
};

/**
 * Vegetation (M3-04): per-cell plant cover, tree cover and dominant plant type from the biome
 * palettes, climate fertility (with irrigation from rivers and lakes), slope and altitude. See
 * docs/ARCHITECTURE.md, "Vegetation".
 */
const vegetationStage: PlanetStage = {
  name: 'vegetation',
  weight: 40,
  run(ctx) {
    const f = ctx.fields;
    const seasons = [
      f.temperatureSpring,
      f.temperatureSummer,
      f.temperatureAutumn,
      f.temperatureWinter,
    ];
    if (
      !f.lakeId ||
      !f.river ||
      !f.biome ||
      !f.temperatureMean ||
      !f.precipitationAnnual ||
      seasons.some((t) => !t)
    ) {
      throw new Error('vegetation stage needs the hydrology, climate and biome stages first');
    }
    const r = computeVegetation(requireGrid(ctx), {
      elevation: requireElevation(ctx),
      lakeId: f.lakeId,
      river: f.river,
      biome: f.biome,
      temperatureMean: f.temperatureMean,
      temperatureSeasons: seasons as Float32Array[],
      precipitationAnnual: f.precipitationAnnual,
    });
    f.vegetationCover = r.vegetationCover;
    f.treeCover = r.treeCover;
    f.vegetationType = r.vegetationType;
  },
};

/**
 * Mineral deposits (M5-01): what each land cell holds, read off the finished planet, which it does
 * not change. See docs/ARCHITECTURE.md, "Deposits and fish".
 */
const depositStage: PlanetStage = {
  name: 'deposits',
  weight: 50,
  run(ctx) {
    const f = ctx.fields;
    const temperatureSeasons = [
      f.temperatureSpring,
      f.temperatureSummer,
      f.temperatureAutumn,
      f.temperatureWinter,
    ] as Float32Array[];
    if (!f.elevationBase || !f.coast || !f.biome || !f.uplift || !f.landform) {
      throw new Error('deposit stage needs the tectonics, hydrology and coast stages first');
    }
    const r = computeDeposits(
      requireGrid(ctx),
      { ...(f as PlanetFields), temperatureSeasons } satisfies DepositInputs,
      createRng(ctx.seed).fork('deposits'),
    );
    f.deposit = r.deposit;
    f.depositRichness = r.depositRichness;
  },
};

/** The pipeline, in order. Append new stages here (and fields in `PLANET_FIELD_INFO`). */
export const PLANET_STAGES: readonly PlanetStage[] = [
  gridStage,
  tectonicsStage,
  hydrologyStage,
  shelfStage,
  windsStage,
  currentsStage,
  climateStage,
  biomeStage,
  dischargeStage,
  coastStage,
  vegetationStage,
  depositStage,
];
