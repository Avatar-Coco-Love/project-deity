import { describe, expect, it } from 'vitest';
import { worldOf } from '../../support/openingWorld';
import { PLAYERS, run } from '../../support/winVillage';

/**
 * DESIGN.md, "Can a village be won?". Small planets under an even sky, a second each. The numbers in
 * docs/systems/chronicle.md are of planets as large as the game's under their real weather:
 * `WIN_SEEDS=1-48 npx vitest run tests/sim/opening/winning` prints them (minutes, `-`: never).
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

  it.each([1, 2])('seed %i: is not won faster by raging', (seed) => {
    const { won } = run(seed, 'fury', worldOf(seed, 24));
    expect(won ?? 120).toBeGreaterThanOrEqual(40);
  });

  it.each(['liftOne', 'liftAny', 'woodAlways', 'uproot'] as const)(
    'is not won by the hand alone: %s (M5-58)',
    (player) => {
      expect(run(1, player, worldOf(1, 24)).won).toBeNull();
    },
  );

  const [from = 0, to = 0] = String(import.meta.env['WIN_SEEDS'] ?? '')
    .split('-')
    .map(Number);
  it.runIf(to > 0).each(Object.keys(PLAYERS) as (keyof typeof PLAYERS)[])(
    'table: %s',
    { timeout: 3_600_000 },
    (player) => {
      const all = Array.from({ length: to - from + 1 }, (_, i) =>
        run(from + i, player, worldOf(from + i, 128), true),
      );
      const won = all.map((r) => r.won?.toFixed(0) ?? '-');
      const most = Math.max(...all.map((r) => r.mostDevotion)).toFixed(0);
      // On purpose: a failure is what every reporter shows.
      expect.fail(`${player}: ${won.join(' ')}; most ${most}`);
    },
  );
});
