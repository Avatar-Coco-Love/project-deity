import { describe, expect, it } from 'vitest';
import { createRng } from '../../../../src/shared/rng';
import { CellMinHeap } from '../../../../src/world/planet/hydrology';

describe('CellMinHeap', () => {
  it('pops in key order, first-in-first-out among equal keys', () => {
    const rng = createRng('heap');
    const n = 2000;
    const keys = Array.from({ length: n }, () => Math.floor(rng.next() * 50));
    const heap = new CellMinHeap(n);
    keys.forEach((k, cell) => heap.push(cell, k));
    expect(heap.size).toBe(n);
    const popped: number[] = [];
    while (heap.size > 0) {
      const k = heap.peekKey();
      const cell = heap.pop();
      expect(keys[cell]).toBe(k);
      popped.push(cell);
    }
    const expected = keys
      .map((k, cell) => [k, cell] as const)
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .map(([, cell]) => cell);
    expect(popped).toEqual(expected);
  });

  it('interleaves pushes and pops and enforces capacity', () => {
    const heap = new CellMinHeap(3);
    heap.push(7, 2);
    heap.push(8, 1);
    expect(heap.pop()).toBe(8);
    heap.push(9, 0.5);
    heap.push(10, 3);
    expect(() => heap.push(11, 0)).toThrow(RangeError);
    expect([heap.pop(), heap.pop(), heap.pop()]).toEqual([9, 7, 10]);
    expect(() => heap.pop()).toThrow(RangeError);
  });
});
