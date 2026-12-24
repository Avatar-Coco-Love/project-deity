/** Wildlife rates and constants (M3-07). See docs/ARCHITECTURE.md, "Wildlife". */

import { REGION_GRID_N } from '../../world/planetGrid';
import { TICKS_PER_YEAR } from '../clock';

export interface WildlifeParams {
  /** Region grid cells per face side; must divide the planet grid's n. */
  readonly regionN: number;
  /** Ticks per herd movement step (100 = 10 sim seconds). */
  readonly stepTicks: number;
  /** Movement steps per population step (6 = one sim minute, 128 per year). */
  readonly populationEvery: number;
  /** Most a population can shrink from hunger, per year (exponential rate). */
  readonly starvationPerYear: number;
  /** Prey killed per year by a predator population at its carrying capacity (share of prey). */
  readonly predationPerYear: number;
  /** Prey biomass (kg per region) at which hunting success is halved: a refuge for rare prey. */
  readonly preyRefugeKg: number;
}

export const DEFAULT_WILDLIFE_PARAMS: WildlifeParams = Object.freeze({
  regionN: REGION_GRID_N,
  stepTicks: 100,
  populationEvery: 6,
  starvationPerYear: 2,
  predationPerYear: 0.35,
  preyRefugeKg: 250,
});

/** Years per population step. */
export function populationStepYears(p: WildlifeParams): number {
  return (p.stepTicks * p.populationEvery) / TICKS_PER_YEAR;
}
