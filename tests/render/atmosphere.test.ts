import { describe, expect, it } from 'vitest';
import {
  AERIAL_DENSITY_PER_M,
  AERIAL_FULL_RANGE,
  AERIAL_NONE_RANGE,
  AERIAL_SCALE_HEIGHT_M,
  AMBIENT_DAY,
  AMBIENT_NIGHT,
  ATMOSPHERE_GLSL,
  HAZE_DENSITY,
  SUN_NOON,
  aerialDepth,
  aerialHaze,
  aerialWeight,
  ambientColor,
  atmosphereGlow,
  groundSkyColor,
  hazeAmount,
  skyColor,
  sunlightColor,
} from '../../src/render/atmosphere';
import { sunDirection } from '../../src/sim/clock';
import { DEFAULT_START_TICK } from '../../src/sim/sim';

const lum = (c: readonly number[]): number =>
  0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number);

describe('lighting model', () => {
  it('sunlight: full noon colour by day, none at night, warmer toward the horizon', () => {
    expect(sunlightColor(1)).toEqual([...SUN_NOON]);
    expect(sunlightColor(-0.2)).toEqual([0, 0, 0]);
    const low = sunlightColor(0.1);
    const high = sunlightColor(0.6);
    // Redder (blue / red ratio lower) near the terminator.
    expect(low[2] / low[0]).toBeLessThan(high[2] / high[0]);
    // Brightness never decreases as the sun rises.
    let prev = -1;
    for (let k = -20; k <= 20; k++) {
      const l = lum(sunlightColor(k / 20));
      expect(l).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = l;
    }
  });

  it('ambient: dim, cool and readable at night, brighter by day', () => {
    const night = ambientColor(-1);
    const day = ambientColor(1);
    expect(night).toEqual([...AMBIENT_NIGHT]);
    expect(day).toEqual([...AMBIENT_DAY]);
    expect(lum(night)).toBeGreaterThan(0.03); // readable
    expect(lum(night)).toBeLessThan(lum(day) / 3); // but clearly night
    expect(night[2]).toBeGreaterThan(night[0]); // cool (blue)
  });

  it('sky: blue by day, dark at night, a sunset tint at the terminator', () => {
    const day = skyColor(1);
    const night = skyColor(-1);
    const dusk = skyColor(0);
    expect(day[2]).toBeGreaterThan(day[0]);
    expect(lum(night)).toBeLessThan(0.05);
    expect(dusk[0] / dusk[2]).toBeGreaterThan((day[0] / day[2]) * 2);
  });

  it('haze grows toward grazing view angles and stays light looking down', () => {
    expect(hazeAmount(1)).toBeCloseTo(1 - Math.exp(-HAZE_DENSITY / 1.04), 12);
    expect(hazeAmount(1)).toBeLessThan(0.05);
    expect(hazeAmount(0)).toBeGreaterThan(0.4);
    expect(hazeAmount(0)).toBeLessThan(1);
    expect(hazeAmount(-0.5)).toBe(hazeAmount(0));
    let prev = Infinity;
    for (let k = 0; k <= 20; k++) {
      const h = hazeAmount(k / 20);
      expect(h).toBeLessThan(prev);
      prev = h;
    }
  });

  it('atmosphere glow fades from the surface to the top of the shell', () => {
    expect(atmosphereGlow(0)).toBe(1);
    expect(atmosphereGlow(1)).toBe(0);
    expect(atmosphereGlow(0.03)).toBeGreaterThan(0);
    expect(atmosphereGlow(0.03)).toBeLessThan(atmosphereGlow(0.01));
  });

  it('start sun: the solstice morning sun, east of the home view so the terminator shows', () => {
    const s = sunDirection(DEFAULT_START_TICK);
    expect(Math.hypot(s.x, s.y, s.z)).toBeCloseTo(1, 12);
    const lat = Math.asin(s.y);
    const lon = Math.atan2(s.x, s.z);
    // Near the northern solstice (declination close to the 23.44 degree tilt).
    expect((lat * 180) / Math.PI).toBeGreaterThan(22);
    expect((lat * 180) / Math.PI).toBeLessThanOrEqual(23.44);
    // East of the home camera (lon 0) by 40-80 degrees: day side in view, terminator on the left.
    expect((lon * 180) / Math.PI).toBeGreaterThan(40);
    expect((lon * 180) / Math.PI).toBeLessThan(80);
  });

  it('the shader mirror is built from the same constants', () => {
    for (const name of [
      'sunlightColor',
      'ambientColor',
      'skyColor',
      'hazeAmount',
      'atmosphereGlow',
    ]) {
      expect(ATMOSPHERE_GLSL).toContain(`${name}(`);
    }
    expect(ATMOSPHERE_GLSL).toContain(String(HAZE_DENSITY));
    expect(ATMOSPHERE_GLSL).not.toMatch(/NaN|undefined/);
  });
});

describe('aerial perspective and ground sky (M3-06)', () => {
  it('haze grows with distance, fades with altitude, and integrates the density exactly', () => {
    expect(aerialDepth(20, 20, 0)).toBe(0);
    let prev = 0;
    for (const d of [100, 500, 1000, 2000, 4000]) {
      const h = aerialHaze(20, 20, d);
      expect(h).toBeGreaterThan(prev);
      expect(h).toBeLessThan(1);
      prev = h;
    }
    // Ground view numbers: noticeable at a kilometre, strong at a few.
    expect(aerialHaze(15, 15, 1000)).toBeGreaterThan(0.3);
    expect(aerialHaze(15, 15, 1000)).toBeLessThan(0.6);
    expect(aerialHaze(15, 15, 3000)).toBeGreaterThan(0.7);
    // Thinner air higher up.
    expect(aerialDepth(500, 500, 1000)).toBeLessThan(aerialDepth(0, 0, 1000));
    // Numerical integral along a slanted segment.
    for (const [a, b] of [
      [10, 400],
      [300, 0],
      [50, 50.01],
    ] as const) {
      const n = 2000;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const h = a + ((b - a) * (i + 0.5)) / n;
        sum += AERIAL_DENSITY_PER_M * Math.exp(-h / AERIAL_SCALE_HEIGHT_M);
      }
      const dist = 1500;
      expect(aerialDepth(a, b, dist)).toBeCloseTo((sum * dist) / n, 5);
    }
    // Symmetric in the endpoints.
    expect(aerialDepth(10, 300, 900)).toBeCloseTo(aerialDepth(300, 10, 900), 12);
  });

  it('the ground weight is 1 at the ground view and 0 at 1.07R and above (orbit unchanged)', () => {
    expect(aerialWeight(0.01)).toBe(1);
    expect(aerialWeight(AERIAL_FULL_RANGE)).toBe(1);
    expect(aerialWeight(AERIAL_NONE_RANGE)).toBe(0);
    expect(aerialWeight(0.5)).toBe(0);
    const mid = aerialWeight((AERIAL_FULL_RANGE + AERIAL_NONE_RANGE) / 2);
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8);
  });

  it('ground sky: paler horizon, glare toward the sun, warm at sunset, dark at night', () => {
    const zenith = groundSkyColor(1, 0, 0.8);
    const horizon = groundSkyColor(0, 0, 0.8);
    expect(lum(horizon)).toBeGreaterThan(lum(zenith));
    // Bluer overhead.
    expect(zenith[2] / zenith[0]).toBeGreaterThan(horizon[2] / horizon[0]);
    // Below the horizon the haze takes the horizon colour.
    expect(groundSkyColor(-0.3, 0, 0.8)).toEqual(horizon);
    // Glare: brighter toward the sun.
    expect(lum(groundSkyColor(0.1, 0.99, 0.3))).toBeGreaterThan(lum(groundSkyColor(0.1, 0, 0.3)));
    // Sunset: the horizon toward the sun is red-orange.
    const set = groundSkyColor(0.02, 0.97, 0.02);
    expect(set[0]).toBeGreaterThan(set[2]);
    // Night: dark everywhere.
    expect(lum(groundSkyColor(0.5, 0.5, -0.6))).toBeLessThan(0.05);
    expect(ATMOSPHERE_GLSL).toContain('uniform float uGround;');
    expect(ATMOSPHERE_GLSL).toContain('mediump vec3 applyHaze(');
    expect(ATMOSPHERE_GLSL).toContain('highp float aerialDepth(');
    expect(ATMOSPHERE_GLSL).toContain('mediump vec3 groundSky(');
  });
});
