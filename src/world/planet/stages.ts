/**
 * Planet generation stages. Each stage reads earlier results from the context and writes its own
 * (the grid, or fields). Later tasks append stages: climate and biomes (M2-06).
 * Pure: no DOM, no three.js, no Math.random (seeded RNG forks only). See docs/ARCHITECTURE.md,
 * "Planet generation".
 */

import { type PlanetGrid, createPlanetGrid } from '../planetGrid';
import { createTerrain } from '../terrain';
import { runHydrology } from './hydrology';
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

/** The pipeline, in order. Append new stages here (and fields in `PLANET_FIELD_INFO`). */
export const PLANET_STAGES: readonly PlanetStage[] = [gridStage, elevationStage, hydrologyStage];
