import { describe, expect, it } from 'vitest';
import { SIM_TICKS_PER_SECOND } from '../src/shared/constants';

describe('toolchain smoke test', () => {
  it('imports shared modules', () => {
    expect(SIM_TICKS_PER_SECOND).toBe(10);
  });
});
