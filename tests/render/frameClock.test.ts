import { describe, expect, it } from 'vitest';
import { FrameClock } from '../../src/render/frameClock';

describe('frame clock (M5-64)', () => {
  it('goes by the time of the pictures, and never stands still or goes back', () => {
    const clock = new FrameClock();
    expect(clock.step(5000)).toBeLessThan(1e-3);
    for (let i = 1; i <= 5; i++) expect(clock.step(5000 + 8 * i)).toBeCloseTo(0.008, 12);
    // Two callbacks for one picture: the ground is still followed softly (`OrbitCamera.update`).
    expect(clock.step(5040)).toBeGreaterThan(0);
    expect(clock.step(5030)).toBeGreaterThan(0);
    expect(clock.step(5046)).toBeCloseTo(0.016, 12);
  });
});
