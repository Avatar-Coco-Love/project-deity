import { describe, expect, it } from 'vitest';
import { DISC_PX, type Point, ringPlaces } from '../../src/ui/fanLayout';

/** The areas `ringControl.ts` offers: clear of the bottom row, then all below the faith. */
const areasOf = (w: number, h: number) => {
  const whole = { left: 8, right: w - 8, top: 58, bottom: h - 8 };
  return [{ ...whole, bottom: h - 78 }, whole];
};
const farthest = (places: readonly Point[]) =>
  Math.max(...places.map(({ x, y }) => Math.hypot(x, y)));

describe('the ring around a held place (M5-55)', () => {
  it.each([
    [360, 740],
    [412, 860],
    [860, 412],
  ])('fits everywhere on %i x %i, clear of the finger and of each other', (w, h) => {
    const areas = areasOf(w, h);
    const whole = areas[1] as (typeof areas)[number];
    const wrong: string[] = [];
    const far = new Map<number, number>();
    for (const count of [1, 3, 5]) {
      for (let x = 0; x <= w; x += 12) {
        for (let y = 0; y <= h; y += 12) {
          const places = ringPlaces(count, { x, y }, areas);
          const isRight =
            places.length === count &&
            places.every(
              (p, i) =>
                x + p.x - DISC_PX / 2 >= whole.left &&
                x + p.x + DISC_PX / 2 <= whole.right &&
                y + p.y - DISC_PX / 2 >= whole.top &&
                y + p.y + DISC_PX / 2 <= whole.bottom &&
                // The nearest edge of a power is 75 px from the finger or more.
                Math.hypot(p.x, p.y) >= DISC_PX / 2 + 75 &&
                places.every((q, j) => i === j || Math.hypot(p.x - q.x, p.y - q.y) >= DISC_PX + 4),
            );
          if (!isRight) wrong.push(`${count} at ${x},${y}`);
          far.set(count, Math.max(far.get(count) ?? 0, farthest(places)));
        }
      }
    }
    expect(wrong).toEqual([]);
    // Near enough to slide there.
    expect(far.get(3)).toBeLessThan(260);
    expect(far.get(5)).toBeLessThan(400);
  });

  it('stands over the finger where there is room, and off the bottom row', () => {
    const places = ringPlaces(3, { x: 206, y: 430 }, areasOf(412, 860));
    expect(places.map(({ x }) => Math.sign(x))).toEqual([-1, 0, 1]);
    expect(Math.max(...places.map(({ y }) => y))).toBeLessThan(0);
    for (const x of [0, 206, 412]) {
      for (const { y } of ringPlaces(3, { x, y: 850 }, areasOf(412, 860))) {
        expect(850 + y + DISC_PX / 2).toBeLessThanOrEqual(860 - 78);
      }
    }
  });
});
