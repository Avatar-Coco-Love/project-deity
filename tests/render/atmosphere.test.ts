import { describe, expect, it } from 'vitest';
import {
  AMBIENT_DAY,
  AMBIENT_NIGHT,
  ATMOSPHERE_GLSL,
  DISPLAY_TICK,
  HAZE_DENSITY,
  SUN_NOON,
  ambientColor,
  atmosphereGlow,
  displaySunDirection,
  hazeAmount,
  skyColor,
  sunlightColor,
} from '../../src/render/atmosphere';
import { sunDirection } from '../../src/sim/clock';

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

  it('display sun: the solstice sun, east of the home view so the terminator shows', () => {
    const s = displaySunDirection();
    expect(s).toEqual(sunDirection(DISPLAY_TICK));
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
