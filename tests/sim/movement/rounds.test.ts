import { describe, expect, it } from 'vitest';
import { type Flat, type Round, bend, isInRound, isLineClear } from '../../../src/sim';
import { hashToUnit } from '../../../src/shared/rng';

const open = (): boolean => true;
const length = (way: readonly Flat[]): number =>
  way.reduce((sum, p, i) => {
    const q = way[i - 1] ?? p;
    return sum + Math.hypot(p[0] - q[0], p[1] - q[1]);
  }, 0);
const isClear = (way: readonly Flat[], rounds: readonly Round[]): boolean =>
  way.every((p, i) => i === 0 || isLineClear(way[i - 1] as Flat, p, rounds));

describe('the way round huts', () => {
  it('is left alone where nothing stands', () => {
    const way: Flat[] = [
      [0, 0],
      [40, 3],
    ];
    expect(bend(way, [{ east: 20, north: 12, radius: 5 }], open)).toEqual(way);
    expect(bend(way, [], open)).toBe(way);
  });

  it('goes round one on the shorter side, or the other if that is closed', () => {
    const hut = { east: 20, north: 1, radius: 5 };
    const ends: Flat[] = [
      [0, 0],
      [40, 0],
    ];
    const south = bend(ends, [hut], open);
    expect(isClear(south, [hut])).toBe(true);
    expect(Math.min(...south.map((p) => p[1]))).toBeLessThan(-4);
    expect(length(south)).toBeLessThan(44);
    const north = bend(ends, [hut], (p) => p[1] > -1);
    expect(isClear(north, [hut])).toBe(true);
    expect(Math.max(...north.map((p) => p[1]))).toBeGreaterThan(5);
  });

  it('leads out of one straight outward', () => {
    const hut = { east: 0, north: 0, radius: 5 };
    const way = bend(
      [
        [-1, 0],
        [30, 0],
      ],
      [hut],
      open,
    );
    expect(way[1]?.[0]).toBeLessThan(-5);
    expect(isClear(way.slice(1), [hut])).toBe(true);
  });

  it('never enters one, through any village, and is not much longer', () => {
    for (let k = 0; k < 400; k++) {
      const luck = (i: number): number => hashToUnit(k, i);
      const count = 3 + Math.floor(10 * luck(0));
      const rounds: Round[] = [];
      for (let i = 0; i < 60 && rounds.length < count; i++) {
        const c = {
          east: 60 * luck(3 * i + 1) - 30,
          north: 60 * luck(3 * i + 2) - 30,
          radius: 1.5 + 3.5 * luck(3 * i + 3),
        };
        const apart = (o: Round): boolean =>
          Math.hypot(o.east - c.east, o.north - c.north) >= o.radius + c.radius + 3;
        if (rounds.every(apart)) rounds.push(c);
      }
      const a = 2 * Math.PI * luck(500);
      const ends: Flat[] = [
        [45 * Math.cos(a), 45 * Math.sin(a)],
        [-45 * Math.cos(a), -45 * Math.sin(a)],
      ];
      const way = bend(ends, rounds, open);
      expect(way[way.length - 1]).toEqual(ends[1]);
      expect(isClear(way, rounds), `${k}`).toBe(true);
      expect(way.some((p) => isInRound(p, rounds))).toBe(false);
      expect(length(way)).toBeLessThan(90 * 1.35);
    }
  });
});
