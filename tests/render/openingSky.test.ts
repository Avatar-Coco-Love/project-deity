import { describe, expect, it } from 'vitest';
import {
  CLEARED_CLOUD_SHARE,
  SKY_RETURN_MS,
  clearedWeather,
  createOpeningSky,
} from '../../src/render/openingSky';
import type { WeatherSample } from '../../src/sim/weather/view';
import { weatherSummary } from '../../src/ui/weatherFormat';

describe('the sky of the opening (M4-08)', () => {
  it('is clear at once while held and lets the weather back in slowly', () => {
    const sky = createOpeningSky();
    expect(sky.clearing).toBe(0);
    sky.hold(true);
    sky.update(1000);
    expect(sky.clearing).toBe(1);
    sky.hold(false);
    sky.update(5000);
    expect(sky.clearing).toBe(1);
    let last = 1;
    for (let t = 0.1; t <= 1.001; t += 0.1) {
      sky.hold(false);
      sky.update(5000 + t * SKY_RETURN_MS);
      expect(sky.clearing).toBeLessThan(last);
      last = sky.clearing;
    }
    expect(sky.clearing).toBeCloseTo(0, 6);
    sky.update(5001 + SKY_RETURN_MS);
    expect(sky.clearing).toBe(0);
  });

  it('never clears a world that starts with an effigy', () => {
    const sky = createOpeningSky();
    sky.hold(false);
    sky.update(1);
    expect(sky.clearing).toBe(0);
  });

  it('gives the card the weather that is drawn, and changes nothing else', () => {
    const storm: WeatherSample = {
      temperature: 9,
      cloud: 1,
      precipitation: 25,
      humidity: 0.9,
      windEast: 5,
      windNorth: 1,
      pressure: 990,
      storm: 0.8,
      snow: false,
    };
    expect(clearedWeather(storm, 0)).toBe(storm);
    const seen = clearedWeather(storm, 1);
    expect(weatherSummary(storm)).toBe('Storm');
    expect(weatherSummary(seen)).toBe('Partly cloudy');
    expect(seen).toEqual({ ...storm, cloud: CLEARED_CLOUD_SHARE, precipitation: 0, storm: 0 });
    expect(weatherSummary(clearedWeather(storm, 0.6))).toBe('Rain');
  });
});
