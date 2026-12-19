import { describe, expect, it } from 'vitest';
import { LruCache } from '../../src/world/lruCache';

describe('LruCache', () => {
  it('evicts least recently used first, honouring get() as a touch', () => {
    const evicted: string[] = [];
    const c = new LruCache<string, number>(2, (k) => evicted.push(k));
    c.set('a', 1);
    c.set('b', 2);
    c.set('c', 3);
    c.get('a'); // a is now newest
    expect(c.trim()).toBe(1);
    expect(evicted).toEqual(['b']);
    expect([...c.keys()]).toEqual(['c', 'a']);
  });

  it('peek does not touch', () => {
    const c = new LruCache<string, number>(1);
    c.set('a', 1);
    c.set('b', 2);
    expect(c.peek('a')).toBe(1);
    c.trim();
    expect(c.has('a')).toBe(false);
    expect(c.has('b')).toBe(true);
  });

  it('skips protected entries and may stay over capacity', () => {
    const evicted: string[] = [];
    const c = new LruCache<string, number>(1, (k) => evicted.push(k));
    for (const k of ['a', 'b', 'c', 'd']) c.set(k, 0);
    c.trim((k) => k === 'a' || k === 'b');
    expect(evicted).toEqual(['c', 'd']);
    expect(c.size).toBe(2); // over capacity: both remaining entries are protected
    c.trim((k) => k === 'a');
    expect(evicted).toEqual(['c', 'd', 'b']);
    expect([...c.keys()]).toEqual(['a']);
  });

  it('disposes a replaced value and everything on clear', () => {
    const evicted: number[] = [];
    const c = new LruCache<string, number>(5, (_k, v) => evicted.push(v));
    c.set('a', 1);
    c.set('a', 2);
    expect(evicted).toEqual([1]);
    c.set('b', 3);
    c.clear();
    expect(evicted).toEqual([1, 2, 3]);
    expect(c.size).toBe(0);
  });

  it('rejects bad capacities', () => {
    expect(() => new LruCache(-1)).toThrow(RangeError);
    expect(() => new LruCache(1.5)).toThrow(RangeError);
  });
});
