import { describe, expect, it } from 'vitest';
import { DEFAULT_START_TICK } from '../../../src/sim';
import {
  DEFAULT_WEATHER_PARAMS,
  createInProcessWeather,
  createWeatherModel,
  resampleClimate,
} from '../../../src/sim/weather';
import { weatherPlanetInputs } from '../../../src/workers/weatherClient';
import { createPlanetGrid } from '../../../src/world/planetGrid';
import type { World } from '../../../src/world/worldQuery';
import { begun, planOf, worldOf } from '../../support/openingWorld';
import { PLAYERS, type Played, play } from '../../support/winVillage';

const run = (seed: number, player: keyof typeof PLAYERS, world: World, real = false): Played => {
  const plan = planOf(world, seed);
  const weather = real ? weatherOf(world, seed) : undefined;
  return play(begun(world, seed, plan, weather), plan, PLAYERS[player](), 120);
};

function weatherOf(world: World, seed: number) {
  const { gridN, stepTicks } = DEFAULT_WEATHER_PARAMS;
  const planet = weatherPlanetInputs(world.view.data);
  const model = createWeatherModel({
    ...{ seed, planet, params: DEFAULT_WEATHER_PARAMS, cells: null },
    grid: createPlanetGrid(gridN),
    climate: resampleClimate(planet, gridN),
    startStep: Math.floor(DEFAULT_START_TICK / stepTicks),
  });
  return createInProcessWeather(model);
}

/**
 * DESIGN.md, "Can a village be won?". Small planets under an even sky, a second each. The numbers in
 * docs/systems/chronicle.md are of planets as large as the game's under their real weather:
 * `WIN_SEEDS=24 npx vitest run tests/sim/opening/winning` prints them (minutes, `-`: never).
 */
describe('a village that does not believe', () => {
  it.each([1, 2])('seed %i: is won by love, by fear and by awe in 40 to 120 minutes', (seed) => {
    const world = worldOf(seed, 24);
    for (const player of ['love', 'fear', 'awe'] as const) {
      const { won, rose } = run(seed, player, world);
      expect(won, player).toBeGreaterThanOrEqual(40);
      expect(won, player).toBeLessThanOrEqual(120);
      // Neither on the first evening nor after everything else: a day and a half to two days.
      expect(rose, player).toBeGreaterThan(20);
      expect(rose, player).toBeLessThan(60);
    }
  });

  it.each([1, 2])('seed %i: is not won by one kind of wonder, nor by waiting', (seed) => {
    const world = worldOf(seed, 24);
    for (const player of ['nothing', 'rain', 'beside', 'land'] as const) {
      expect(run(seed, player, world).won, player).toBeNull();
    }
  });

  const seeds = Number(import.meta.env['WIN_SEEDS'] ?? 0);
  it.runIf(seeds > 0).each(Object.keys(PLAYERS) as (keyof typeof PLAYERS)[])(
    'table: %s',
    { timeout: 3_600_000 },
    (player) => {
      const all = Array.from({ length: seeds }, (_, i) =>
        run(i + 1, player, worldOf(i + 1, 128), true),
      );
      const won = all.map((r) => r.won?.toFixed(0) ?? '-');
      const most = Math.max(...all.map((r) => r.mostDevotion)).toFixed(0);
      // On purpose: a failure is what every reporter shows.
      expect.fail(`${player}: ${won.join(' ')}; most ${most}`);
    },
  );
});
