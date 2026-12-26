import { describe, expect, it } from 'vitest';
import { createPeopleStopwatch } from '../../src/ui/peopleMeter';

describe('people stopwatch', () => {
  it('tells rules from the thinking inside them, per frame', () => {
    let now = 0;
    const watch = createPeopleStopwatch(() => now);
    const pass = (ms: number): void => void (now += ms);
    for (let frame = 0; frame < 2; frame++) {
      const start = now;
      for (let step = 0; step < 2; step++) {
        watch.start('rules');
        pass(1);
        watch.start('thinking');
        pass(3);
        watch.stop('thinking');
        pass(0.5);
        watch.stop('rules');
        pass(10);
      }
      watch.frame(start);
    }
    expect(watch.stats(40)).toEqual({
      count: 40,
      rulesMeanMs: 3,
      rulesMaxMs: 3,
      thinkingMeanMs: 6,
      thinkingMaxMs: 6,
    });
  });
});
