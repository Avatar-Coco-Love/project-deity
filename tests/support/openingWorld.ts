import {
  DEFAULT_START_TICK,
  type OpeningPlan,
  type Sim,
  createFogGrid,
  createSim,
  planOpening,
} from '../../src/sim';
import type { WeatherSystem } from '../../src/sim/weather';
import { createPlanetView } from '../../src/world/planet';
import { createPlanetTerrain, planetDetailFor } from '../../src/world/planetTerrain';
import { createTerrain } from '../../src/world/terrain';
import { type World, createWorld } from '../../src/world/worldQuery';
import { sharedPlanet } from './sharedPlanet';

/** The world as the game has it, with the detailed ground. */
export function worldOf(seed: number | string, gridN: number): World {
  const view = createPlanetView(sharedPlanet(seed, gridN));
  const base = createTerrain(seed);
  const detail = planetDetailFor(view.grid, view.data.fields as never, base, seed);
  if (!detail) throw new Error('no detail');
  return createWorld(view, { terrain: createPlanetTerrain(base, detail) });
}

export function planOf(world: World, seed: number | string): OpeningPlan {
  const plan = planOpening({ world, seed, tick: DEFAULT_START_TICK });
  if (!plan) throw new Error(`no opening for seed ${seed}`);
  return plan;
}

/** A new game as `openGame` in main.ts begins it. */
export function begun(
  world: World,
  seed: number | string,
  plan = planOf(world, seed),
  weather?: WeatherSystem,
): Sim {
  const sim = createSim({ seed, fog: createFogGrid(), ...(weather && { weather }) });
  sim.setWorld(world);
  sim.begin(plan);
  return sim;
}
