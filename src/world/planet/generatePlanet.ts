/**
 * `generatePlanet(seed)`: runs the planet stages and returns `PlanetData`. Pure, deterministic and
 * synchronous: call it in a worker (`workers/planetWorker.ts`) or directly in tests.
 */

import { DEFAULT_PLANET_GRID_N } from '../planetGrid';
import {
  PLANET_FIELD_NAMES,
  PLANET_GEN_VERSION,
  type PlanetData,
  type PlanetFields,
} from './planetData';
import { PLANET_STAGES, type PlanetBuildContext, type PlanetStage, requireGrid } from './stages';

/**
 * Progress callback: `stage` is the stage name, `fraction` its own progress in [0, 1], `overall`
 * the whole pipeline's progress in [0, 1] (weighted by stage cost). Called at least with 0 and 1
 * for each stage, in order; `overall` never decreases.
 */
export type PlanetProgressFn = (stage: string, fraction: number, overall: number) => void;

export interface GeneratePlanetOptions {
  onProgress?: PlanetProgressFn;
  /** Planet-grid cells per face side (default `DEFAULT_PLANET_GRID_N` = 128). */
  gridN?: number;
  /** Stage list override (tests). Default `PLANET_STAGES`. */
  stages?: readonly PlanetStage[];
}

/** Generates the planet data for `seed`. Same seed + options + version -> identical output. */
export function generatePlanet(
  seed: number | string,
  options: GeneratePlanetOptions = {},
): PlanetData {
  const gridN = options.gridN ?? DEFAULT_PLANET_GRID_N;
  const stages = options.stages ?? PLANET_STAGES;
  const onProgress = options.onProgress;
  const ctx: PlanetBuildContext = { seed, gridN, grid: null, fields: {} };

  const totalWeight = stages.reduce((sum, s) => sum + s.weight, 0) || 1;
  let done = 0;
  for (const stage of stages) {
    const base = done;
    let last = 0;
    const report = (fraction: number): void => {
      if (!onProgress) return;
      const f = Math.min(1, Math.max(last, fraction));
      last = f;
      onProgress(stage.name, f, (base + f * stage.weight) / totalWeight);
    };
    onProgress?.(stage.name, 0, base / totalWeight);
    stage.run(ctx, report);
    done += stage.weight;
    onProgress?.(stage.name, 1, done / totalWeight);
  }

  const grid = requireGrid(ctx);
  for (const name of PLANET_FIELD_NAMES) {
    const field = ctx.fields[name];
    if (!field) throw new Error(`planet field '${name}' was not produced by any stage`);
    if (field.length !== grid.cellCount) {
      throw new Error(
        `planet field '${name}' has length ${field.length}, expected ${grid.cellCount}`,
      );
    }
  }
  return {
    version: PLANET_GEN_VERSION,
    seed,
    gridN,
    cellCount: grid.cellCount,
    grid: grid.toBuffers(),
    fields: ctx.fields as PlanetFields,
  };
}
