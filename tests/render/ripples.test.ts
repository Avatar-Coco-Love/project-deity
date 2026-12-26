import { describe, expect, it } from 'vitest';
import {
  CAUSTIC_SIZE_M,
  CAUSTIC_SUN,
  RIPPLE_FULL_PIXELS,
  RIPPLE_GLSL,
  RIPPLE_LAYERS,
  RIPPLE_MIN_PIXELS,
  causticAmount,
  causticWeb,
  rippleNormal,
  ripplePixel,
  rippleShare,
  rippleSlope,
} from '../../src/render/ripples';
import { WAVE_TIME_WRAP_S } from '../../src/render/shore';
import { createRng } from '../../src/shared/rng';
import { type GlslValue, glslFunction } from './glslEval';
import { fastExpect } from '../support/fastExpect';

type V3 = [number, number, number];
const rng = createRng('ripples');
/** A place on the planet, in metres. */
const place = (): V3 => {
  const v = [rng.next() - 0.5, rng.next() - 0.5, rng.next() - 0.5];
  const l = Math.hypot(...v);
  return v.map((x) => (x / l) * 6371) as V3;
};
const places = Array.from({ length: 3000 }, place);
const longest = Math.max(...RIPPLE_LAYERS.map((l) => l.lengthM));

const wave3 = glslFunction(RIPPLE_GLSL, 'wave3');
const share = glslFunction(RIPPLE_GLSL, 'rippleShare');
const globals = { wave3, rippleShare: share, RIPPLE_LONGEST_M: longest };
const close = (a: GlslValue, b: readonly number[] | number): void => {
  const [x, y] = [[a].flat() as number[], [b].flat() as number[]];
  expect(x).toHaveLength(y.length);
  x.forEach((v, i) => expect(v).toBeCloseTo(y[i] as number, 6));
};

describe('ripples', () => {
  it('are the same in the shader', () => {
    const slope = glslFunction(RIPPLE_GLSL, 'rippleSlope', globals);
    const normal = glslFunction(RIPPLE_GLSL, 'rippleNormal');
    for (const p of places.slice(0, 40)) {
      for (const px of [0.01, 0.4, 2, 5, 50]) {
        const t = rng.next() * WAVE_TIME_WRAP_S;
        const s = rippleSlope(p, t, px);
        close(slope(p, t, px), s);
        const n = p.map((x) => x / 6371) as V3;
        close(normal(n, s), rippleNormal(n, s));
      }
    }
  });

  it('are gone before a wave is a few pixels wide, and whole close up', () => {
    expect(rippleShare(9, 9 / RIPPLE_MIN_PIXELS)).toBe(0);
    expect(rippleShare(9, 9 / RIPPLE_FULL_PIXELS)).toBe(1);
    for (const p of places.slice(0, 100)) {
      expect(rippleSlope(p, 12, longest / RIPPLE_MIN_PIXELS)).toEqual([0, 0, 0]);
    }
  });

  it('see the footprint of a slanted view, and keep whole pixels along it', () => {
    const glsl = glslFunction(RIPPLE_GLSL, 'ripplePixel');
    expect(ripplePixel(2, 1)).toBe(2);
    for (let cosV = 1; cosV >= 0.02; cosV -= 0.02) {
      expect(glsl(0.3, cosV)).toBeCloseTo(ripplePixel(0.3, cosV), 5);
      // The shortest wave still drawn, in pixels along the view.
      const along = ripplePixel(1, cosV) * RIPPLE_MIN_PIXELS * cosV;
      expect(along).toBeGreaterThan(2.49);
    }
  });

  it('never jump: neither as the pixel width changes nor when the wave clock wraps', () => {
    for (const p of places.slice(0, 50)) {
      close(rippleSlope(p, 0, 0.01), rippleSlope(p, WAVE_TIME_WRAP_S, 0.01));
      expect(causticWeb(p, 0)).toBeCloseTo(causticWeb(p, WAVE_TIME_WRAP_S), 6);
      let last = rippleSlope(p, 5, 0.01);
      for (let px = 0.01; px < 10; px *= 1.01) {
        const s = rippleSlope(p, 5, px);
        fastExpect(Math.hypot(...s.map((x, i) => x - (last[i] as number)))).toBeLessThan(0.006);
        last = s;
      }
    }
  });

  it('tilt the surface a little, to every side, and nowhere on the planet not at all', () => {
    const mean = [0, 0, 0];
    let steepest = 0;
    let square = 0;
    for (const p of places) {
      const n = p.map((x) => x / 6371) as V3;
      const tilted = rippleNormal(n, rippleSlope(p, 40, 0.01));
      expect(Math.hypot(...tilted)).toBeCloseTo(1, 9);
      const d = tilted.map((x, i) => x - (n[i] as number));
      const tilt = Math.hypot(...d);
      steepest = Math.max(steepest, tilt);
      square += tilt * tilt;
      d.forEach((x, i) => (mean[i] = (mean[i] as number) + x / places.length));
    }
    expect(steepest).toBeLessThan(0.3);
    const rms = Math.sqrt(square / places.length);
    expect(rms).toBeGreaterThan(0.05);
    expect(rms).toBeLessThan(0.12);
    expect(Math.hypot(...mean)).toBeLessThan(0.01);
  });

  it('do not repeat within a view: a shifted patch is not like itself', () => {
    const [ox, oy] = [0.6, 0.8];
    const at = (u: number, v: number): V3 => {
      const q = [6371 * ox + u * oy, 6371 * oy - u * ox, v];
      return q as V3;
    };
    const patch = (shift: number): number[] =>
      Array.from({ length: 400 }, (_, i) => {
        const s = rippleSlope(at((i % 20) * 2 + shift, Math.floor(i / 20) * 2), 0, 0.5);
        return s[2];
      });
    const base = patch(0);
    const norm = (a: number[]): number => Math.hypot(...a);
    for (let shift = 30; shift <= 400; shift += 5) {
      const other = patch(shift);
      const like = base.reduce((s, x, i) => s + x * (other[i] as number), 0);
      expect(Math.abs(like) / (norm(base) * norm(other))).toBeLessThan(0.75);
    }
  });
});

describe('caustics', () => {
  it('are the same in the shader', () => {
    const web = glslFunction(RIPPLE_GLSL, 'causticWeb', globals);
    const amount = glslFunction(RIPPLE_GLSL, 'causticAmount', globals);
    for (const p of places.slice(0, 40)) {
      const t = rng.next() * 100;
      close(web(p, t), causticWeb(p, t));
      const [d, px, sun] = [rng.next() * 9, rng.next(), rng.next()];
      close(amount(d, px, sun), causticAmount(d, px, sun));
    }
  });

  it('leave the bed as bright as it was on average', () => {
    const mean = places.reduce((s, p) => s + causticWeb(p, 30), 0) / places.length;
    expect(Math.abs(mean)).toBeLessThan(0.02);
  });

  it('only in shallows, close up and by day', () => {
    expect(causticAmount(1.5, 0.1, 1)).toBeGreaterThan(0.4);
    expect(causticAmount(0, 0.1, 1)).toBe(0);
    expect(causticAmount(-1, 0.1, 1)).toBe(0);
    expect(causticAmount(12, 0.1, 1)).toBe(0);
    expect(causticAmount(1.5, CAUSTIC_SIZE_M / RIPPLE_MIN_PIXELS, 1)).toBe(0);
    expect(causticAmount(1.5, 0.1, CAUSTIC_SUN[0])).toBe(0);
    expect(causticAmount(1.5, 0.1, -0.5)).toBe(0);
  });
});
