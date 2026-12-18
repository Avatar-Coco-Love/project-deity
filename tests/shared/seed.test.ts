import { describe, expect, it } from 'vitest';
import { DEFAULT_WORLD_SEED, MAX_SEED_LENGTH, parseWorldSeed } from '../../src/shared/seed';

describe('parseWorldSeed', () => {
  it('defaults when the parameter is missing or blank', () => {
    expect(parseWorldSeed('')).toBe(DEFAULT_WORLD_SEED);
    expect(parseWorldSeed('?other=1')).toBe(DEFAULT_WORLD_SEED);
    expect(parseWorldSeed('?seed=')).toBe(DEFAULT_WORLD_SEED);
    expect(parseWorldSeed('?seed=%20%20')).toBe(DEFAULT_WORLD_SEED);
  });

  it('parses decimal integers as numbers and everything else as strings', () => {
    expect(parseWorldSeed('?seed=42')).toBe(42);
    expect(parseWorldSeed('seed=0')).toBe(0);
    expect(parseWorldSeed('?seed=atlantis')).toBe('atlantis');
    expect(parseWorldSeed('?seed=-5')).toBe('-5');
    expect(parseWorldSeed('?seed=1.5')).toBe('1.5');
    expect(parseWorldSeed('?seed=12345678901')).toBe('12345678901');
    expect(parseWorldSeed('?seed=hello%20world')).toBe('hello world');
  });

  it('truncates very long seeds', () => {
    const s = parseWorldSeed(`?seed=${'x'.repeat(500)}`);
    expect(s).toBe('x'.repeat(MAX_SEED_LENGTH));
  });
});
