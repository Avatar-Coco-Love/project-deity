import { describe, expect, it } from 'vitest';
import {
  BIOME_COLORS,
  BIOME_COLORS_LINEAR,
  BIOME_COUNT,
  BIOME_NAMES,
  Biome,
  classifyBiome,
  hexToLinearRgb,
  temperatureFor,
} from '../../src/world/biomes';
import { degToRad } from '../../src/shared/math';

const EQ = 0;
const MID = degToRad(40);
const HIGH = degToRad(62);
const POLE = degToRad(88);

describe('temperatureFor', () => {
  it('is warmest at the equator, coldest at the poles, and symmetric', () => {
    expect(temperatureFor(EQ, 0)).toBe(1);
    expect(temperatureFor(Math.PI / 2, 0)).toBeCloseTo(0, 12);
    expect(temperatureFor(-MID, 0.2)).toBe(temperatureFor(MID, 0.2));
    expect(temperatureFor(MID, 0)).toBeLessThan(temperatureFor(EQ, 0));
  });

  it('drops with altitude but not below sea level', () => {
    expect(temperatureFor(EQ, 0.8)).toBeLessThan(temperatureFor(EQ, 0.2));
    expect(temperatureFor(MID, -0.5)).toBe(temperatureFor(MID, 0));
  });

  it('stays in [0, 1]', () => {
    for (let lat = -2; lat <= 2; lat += 0.1) {
      for (let e = -1; e <= 1; e += 0.1) {
        const t = temperatureFor(lat, e);
        expect(t).toBeGreaterThanOrEqual(0);
        expect(t).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('classifyBiome', () => {
  it.each([
    ['deep ocean', -0.8, EQ, 0.5, Biome.DeepOcean],
    ['shallow ocean', -0.1, MID, 0.5, Biome.Ocean],
    ['polar sea ice', -0.3, POLE, 0.5, Biome.SeaIce],
    ['tropical beach', 0.01, EQ, 0.5, Biome.Beach],
    ['tropical desert', 0.2, EQ, 0.1, Biome.Desert],
    ['savanna', 0.2, EQ, 0.45, Biome.Savanna],
    ['rainforest', 0.2, EQ, 0.9, Biome.Rainforest],
    ['temperate grassland', 0.2, MID, 0.4, Biome.Grassland],
    ['temperate forest', 0.2, MID, 0.8, Biome.Forest],
    ['temperate desert', 0.2, MID, 0.1, Biome.Desert],
    ['taiga', 0.2, HIGH, 0.6, Biome.Taiga],
    ['tundra', 0.1, degToRad(75), 0.5, Biome.Tundra],
    ['polar snow', 0.2, POLE, 0.5, Biome.Snow],
    ['equatorial mountain', 0.8, EQ, 0.5, Biome.Mountain],
    ['snowy peak', 0.9, MID, 0.5, Biome.Snow],
  ])('%s', (_name, elevation, latitude, moisture, expected) => {
    expect(classifyBiome(elevation, latitude, moisture)).toBe(expected);
  });

  it('treats northern and southern latitudes alike', () => {
    for (let lat = 0; lat < 1.5; lat += 0.05) {
      for (const e of [-0.5, 0.02, 0.3, 0.7]) {
        expect(classifyBiome(e, -lat, 0.5)).toBe(classifyBiome(e, lat, 0.5));
      }
    }
  });

  it('only returns water biomes below sea level and land biomes above', () => {
    const water: number[] = [Biome.DeepOcean, Biome.Ocean, Biome.SeaIce];
    for (let lat = -1.5; lat <= 1.5; lat += 0.1) {
      for (let m = 0; m <= 1; m += 0.1) {
        expect(water).toContain(classifyBiome(-0.2, lat, m));
        expect(water).not.toContain(classifyBiome(0.3, lat, m));
      }
    }
  });
});

describe('biome colors', () => {
  it('has a name and color for every biome', () => {
    expect(Object.keys(Biome)).toHaveLength(BIOME_COUNT);
    expect(BIOME_NAMES).toHaveLength(BIOME_COUNT);
    expect(BIOME_COLORS).toHaveLength(BIOME_COUNT);
    expect(BIOME_COLORS_LINEAR).toHaveLength(BIOME_COUNT * 3);
    for (const c of BIOME_COLORS_LINEAR) {
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
  });

  it('converts sRGB hex to linear RGB', () => {
    expect(hexToLinearRgb(0xffffff)).toEqual([1, 1, 1]);
    expect(hexToLinearRgb(0x000000)).toEqual([0, 0, 0]);
    const [r, g, b] = hexToLinearRgb(0x808080);
    expect(r).toBeCloseTo(0.2158605, 6);
    expect(g).toBe(r);
    expect(b).toBe(r);
  });
});
