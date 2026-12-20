import { describe, expect, it } from 'vitest';
import { DEFAULT_CLIMATE_PARAMS } from '../../../src/world/planet/climate/params';
import { climateAltitudeKm } from '../../../src/world/planet/climate/temperature';
import {
  WEATHER_TEXTURE_HEIGHT,
  WEATHER_TEXTURE_WIDTH,
  buildTextureStencil,
  buildWeatherTexture,
  createInProcessWeather,
  createWeatherModel,
  displayBlend,
  resampleClimate,
  riverFlowAt,
  sampleTexels,
  sampleWeather,
  snapshotTransferables,
  type WeatherView,
} from '../../../src/sim/weather';
import { createPlanetGrid } from '../../../src/world/planetGrid';
import { TEST_PARAMS, syntheticPlanet } from './helpers';

const grid = createPlanetGrid(16);
const stencil = buildTextureStencil(grid);

describe('weather texture', () => {
  it('texel weights sum to 1 and reproduce sampleField', () => {
    const T = WEATHER_TEXTURE_WIDTH * WEATHER_TEXTURE_HEIGHT;
    expect(stencil.offsets.length).toBe(T + 1);
    for (let t = 0; t < T; t++) {
      let s = 0;
      for (let k = stencil.offsets[t] as number; k < (stencil.offsets[t + 1] as number); k++) {
        s += stencil.weights[k] as number;
      }
      expect(s).toBeCloseTo(1, 4);
    }
    const field = new Float32Array(grid.cellCount);
    for (let c = 0; c < grid.cellCount; c++)
      field[c] = Math.sin(c * 0.37) + (grid.centers[3 * c + 1] as number);
    const out = new Float32Array(T);
    sampleTexels(stencil, field, out);
    for (const t of [0, 77, 4100, T - 1]) {
      const i = t % WEATHER_TEXTURE_WIDTH;
      const j = Math.floor(t / WEATHER_TEXTURE_WIDTH);
      const lon = -Math.PI + ((i + 0.5) * 2 * Math.PI) / WEATHER_TEXTURE_WIDTH;
      const lat = -Math.PI / 2 + ((j + 0.5) * Math.PI) / WEATHER_TEXTURE_HEIGHT;
      const x = Math.cos(lat) * Math.sin(lon);
      const y = Math.sin(lat);
      const z = Math.cos(lat) * Math.cos(lon);
      expect(out[t]).toBeCloseTo(grid.sampleField(field, x, y, z), 4);
    }
  });

  it('packs cloud, precipitation, storm and snow share into RGBA8', () => {
    const N = grid.cellCount;
    const cloud = new Float32Array(N).fill(0.5);
    const precip = new Float32Array(N).fill(10);
    const storm = new Float32Array(N).fill(1);
    const temp = new Float32Array(N).fill(-5);
    const tex = buildWeatherTexture(stencil, cloud, precip, storm, temp);
    expect(tex.length).toBe(4 * WEATHER_TEXTURE_WIDTH * WEATHER_TEXTURE_HEIGHT);
    expect(tex[0]).toBe(128);
    expect(tex[1]).toBe(Math.round(255 * Math.sqrt(10 / 40)));
    expect(tex[2]).toBe(255);
    expect(tex[3]).toBe(255);
  });
});

describe('weather view', () => {
  const planet = syntheticPlanet();
  const model = createWeatherModel({
    seed: 'deity',
    grid,
    climate: resampleClimate(planet, 16),
    planet,
    startStep: 100,
    params: TEST_PARAMS,
  });
  const sys = createInProcessWeather(model, stencil);
  sys.advanceTo(1500);
  const view = sys.getView() as WeatherView;

  it('rotates snapshots and blends between them over one snapshot interval', () => {
    expect(view.previous.step).toBe(100);
    expect(view.current.step).toBe(150);
    expect(displayBlend(view, 1500)).toBe(0);
    expect(displayBlend(view, 1750)).toBeCloseTo(0.5, 9);
    expect(displayBlend(view, 9999)).toBe(1);
    expect(displayBlend({ ...view, previous: view.current }, 0)).toBe(1);
    expect(snapshotTransferables(view.current).length).toBeGreaterThan(8);
  });

  it('samples the fields at a point with a lapse-rate correction', () => {
    const w = sampleWeather(view, 0, 0.6, 0.8, 1500);
    expect(w.cloud).toBeGreaterThanOrEqual(0);
    expect(w.cloud).toBeLessThanOrEqual(1);
    expect(w.precipitation).toBeGreaterThanOrEqual(0);
    expect(w.snow).toBe(w.temperature <= 0.5);
    const low = sampleWeather(view, 0, 0.6, 0.8, 1500, 0.1);
    const high = sampleWeather(view, 0, 0.6, 0.8, 1500, 0.6);
    const dKm =
      climateAltitudeKm(0.6, DEFAULT_CLIMATE_PARAMS) -
      climateAltitudeKm(0.1, DEFAULT_CLIMATE_PARAMS);
    expect(dKm).toBeGreaterThan(0);
    expect(low.temperature - high.temperature).toBeCloseTo(
      DEFAULT_CLIMATE_PARAMS.lapseRate * dKm,
      3,
    );
    expect(riverFlowAt(view, 0)).not.toBeNull();
    expect(riverFlowAt(view, -1)).toBeNull();
    expect(riverFlowAt({ ...view, rivers: null }, 0)).toBeNull();
  });
});
