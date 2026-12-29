import { describe, expect, it } from 'vitest';
import { worldOf } from '../../support/openingWorld';
import { run } from '../../support/winVillage';

/** The other half of winning.test.ts, in a file of its own so that both run side by side. */
describe('a village that does not believe', () => {
  it.each([1, 2])('seed %i: is not won by one kind of wonder, nor by waiting', (seed) => {
    const world = worldOf(seed, 24);
    for (const player of ['nothing', 'rain', 'beside', 'land'] as const) {
      expect(run(seed, player, world).won, player).toBeNull();
    }
  });
});
