import { describe, it } from 'vitest';
import { checkOpening } from '../../support/checkOpening';
import { worldOf } from '../../support/openingWorld';

// Seeds 1 to 100 over three files, so that they run side by side. Small planets: the ground at the
// village has all its detail, only the lie of the land is coarse.
describe('the lone believer at seeds 1 to 30 (M5-40)', () => {
  it.each([1, 11, 21])(
    'seeds %i and the nine after it: all there, and a need that can be eased',
    (from) => {
      for (let seed = from; seed < from + 10; seed++) checkOpening(worldOf(seed, 16), seed);
    },
  );
});
