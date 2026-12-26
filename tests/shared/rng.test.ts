import { describe, expect, it } from 'vitest';
import {
  Rng,
  createRng,
  hash32,
  hashString,
  hashToUnit,
  type RngState,
} from '../../src/shared/rng';
import { fastExpect } from '../support/fastExpect';

function draws(rng: Rng, n: number): number[] {
  return Array.from({ length: n }, () => rng.nextUint32());
}

/** Chi-square statistic of `counts` against a uniform expectation. */
function chiSquare(counts: number[], total: number): number {
  const expected = total / counts.length;
  return counts.reduce((acc, c) => acc + (c - expected) ** 2 / expected, 0);
}

describe('Rng determinism', () => {
  it('same seed gives an identical sequence', () => {
    expect(draws(createRng(42), 1000)).toEqual(draws(createRng(42), 1000));
  });

  it('different seeds give different sequences', () => {
    expect(draws(createRng(1), 20)).not.toEqual(draws(createRng(2), 20));
  });

  it('matches golden values (fails if the algorithm or seeding changes)', () => {
    expect(draws(createRng(12345), 5)).toEqual([
      2142345551, 3083893245, 1997626643, 3123200824, 1123390551,
    ]);
    expect(draws(createRng('deity'), 3)).toEqual([2932821190, 585002876, 3470689042]);
    expect(hash32(1, 2, 3)).toBe(322125251);
    expect(hashString('hello')).toBe(2290972270);
  });

  it('string seeds are deterministic and distinct', () => {
    expect(draws(createRng('world-1'), 50)).toEqual(draws(createRng('world-1'), 50));
    expect(draws(createRng('world-1'), 50)).not.toEqual(draws(createRng('world-2'), 50));
  });

  it('number seeds wrap mod 2^32 and reject non-integers', () => {
    expect(draws(createRng(-1), 5)).toEqual(draws(createRng(0xffffffff), 5));
    expect(createRng(2 ** 32 + 7).seed).toBe(7);
    expect(() => createRng(1.5)).toThrow(RangeError);
    expect(() => createRng(Number.NaN)).toThrow(RangeError);
  });
});

describe('Rng ranges', () => {
  it('nextUint32 and next stay in range', () => {
    const rng = createRng(7);
    for (let i = 0; i < 10_000; i++) {
      const u = rng.nextUint32();
      fastExpect(Number.isInteger(u) && u >= 0 && u < 2 ** 32).toBe(true);
      const f = rng.next();
      fastExpect(f >= 0 && f < 1).toBe(true);
    }
  });

  it('float(min, max) stays in [min, max)', () => {
    const rng = createRng(8);
    for (let i = 0; i < 10_000; i++) {
      const f = rng.float(-3, 5);
      fastExpect(f >= -3 && f < 5).toBe(true);
    }
    expect(() => rng.float(2, 1)).toThrow(RangeError);
  });

  it('int(min, max) is inclusive and hits every value', () => {
    const rng = createRng(9);
    const seen = new Set<number>();
    for (let i = 0; i < 10_000; i++) {
      const n = rng.int(-2, 4);
      fastExpect(Number.isInteger(n) && n >= -2 && n <= 4).toBe(true);
      seen.add(n);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([-2, -1, 0, 1, 2, 3, 4]);
    expect(rng.int(5, 5)).toBe(5);
    expect(() => rng.int(3, 2)).toThrow(RangeError);
    expect(() => rng.int(0, 1.5)).toThrow(RangeError);
    expect(() => rng.int(0, 2 ** 32)).toThrow(RangeError);
    const big = rng.int(0, 2 ** 32 - 1);
    expect(big >= 0 && big < 2 ** 32).toBe(true);
  });

  it('is roughly uniform (chi-square sanity, loose bound)', () => {
    const rng = createRng(2026);
    const buckets = 10;
    const total = 100_000;
    const floats = new Array<number>(buckets).fill(0);
    const ints = new Array<number>(buckets).fill(0);
    for (let i = 0; i < total; i++) {
      const fb = Math.floor(rng.next() * buckets);
      floats[fb] = (floats[fb] ?? 0) + 1;
      const ib = rng.int(0, buckets - 1);
      ints[ib] = (ints[ib] ?? 0) + 1;
    }
    // 9 degrees of freedom: p = 0.001 critical value is ~27.9.
    expect(chiSquare(floats, total)).toBeLessThan(40);
    expect(chiSquare(ints, total)).toBeLessThan(40);
  });

  it('bool respects p', () => {
    const rng = createRng(3);
    let trues = 0;
    for (let i = 0; i < 10_000; i++) if (rng.bool(0.2)) trues++;
    expect(trues / 10_000).toBeGreaterThan(0.17);
    expect(trues / 10_000).toBeLessThan(0.23);
    expect(rng.bool(0)).toBe(false);
    expect(rng.bool(1)).toBe(true);
  });
});

describe('Rng collections', () => {
  it('pick returns an element and throws on empty', () => {
    const rng = createRng(4);
    const arr = ['a', 'b', 'c'] as const;
    for (let i = 0; i < 100; i++) expect(arr).toContain(rng.pick(arr));
    expect(() => rng.pick([])).toThrow(RangeError);
  });

  it('shuffle is an in-place, deterministic permutation', () => {
    const a = Array.from({ length: 50 }, (_, i) => i);
    const b = [...a];
    const out = createRng(5).shuffle(a);
    createRng(5).shuffle(b);
    expect(out).toBe(a);
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(a).not.toEqual(Array.from({ length: 50 }, (_, i) => i));
  });
});

describe('Rng fork', () => {
  it('does not advance the parent', () => {
    const parent = createRng(100);
    const control = createRng(100);
    parent.fork('terrain');
    parent.fork('weather');
    expect(draws(parent, 20)).toEqual(draws(control, 20));
  });

  it('same label gives the same stream regardless of parent position', () => {
    const parent = createRng(100);
    const early = draws(parent.fork('terrain'), 20);
    draws(parent, 37);
    expect(draws(parent.fork('terrain'), 20)).toEqual(early);
  });

  it('children are independent of the parent and of each other', () => {
    const parent = createRng(100);
    const a = draws(parent.fork('a'), 20);
    const b = draws(parent.fork('b'), 20);
    expect(a).not.toEqual(b);
    expect(a).not.toEqual(draws(createRng(100), 20));
    expect(draws(createRng(101).fork('a'), 20)).not.toEqual(a);
  });
});

describe('Rng state', () => {
  it('round-trips through JSON and resumes identically', () => {
    const rng = createRng('save-test');
    draws(rng, 13);
    const json = JSON.stringify(rng.getState());
    const restored = Rng.fromState(JSON.parse(json) as RngState);
    expect(draws(restored, 100)).toEqual(draws(rng, 100));
    expect(draws(restored.fork('x'), 10)).toEqual(draws(createRng('save-test').fork('x'), 10));
  });

  it('state is five uint32 values', () => {
    const state = createRng(1).getState();
    expect(state).toHaveLength(5);
    for (const n of state) expect(Number.isInteger(n) && n >= 0 && n < 2 ** 32).toBe(true);
  });

  it('rejects malformed state', () => {
    expect(() => Rng.fromState([1, 2, 3, 4] as unknown as RngState)).toThrow(RangeError);
    expect(() => Rng.fromState([1, 2, 3, 4, -1])).toThrow(RangeError);
    expect(() => Rng.fromState([1, 2, 3, 4, 0.5])).toThrow(RangeError);
  });
});

describe('stateless hashes', () => {
  it('hash32 is deterministic, order-sensitive and uint32', () => {
    expect(hash32(1, 2, 3)).toBe(hash32(1, 2, 3));
    expect(hash32(1, 2, 3)).not.toBe(hash32(3, 2, 1));
    expect(hash32(0)).not.toBe(hash32(0, 0));
    const h = hash32(-5, 2 ** 31);
    expect(Number.isInteger(h) && h >= 0 && h < 2 ** 32).toBe(true);
  });

  it('hashToUnit is in [0, 1) and roughly uniform over a grid', () => {
    const buckets = new Array<number>(10).fill(0);
    let total = 0;
    for (let x = 0; x < 200; x++) {
      for (let y = 0; y < 200; y++) {
        const f = hashToUnit(77, x, y);
        fastExpect(f >= 0 && f < 1).toBe(true);
        const b = Math.floor(f * 10);
        buckets[b] = (buckets[b] ?? 0) + 1;
        total++;
      }
    }
    expect(chiSquare(buckets, total)).toBeLessThan(40);
  });

  it('hashString differs for similar strings', () => {
    expect(hashString('a')).not.toBe(hashString('b'));
    expect(hashString('')).toBe(hashString(''));
  });
});
