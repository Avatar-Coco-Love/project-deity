import { describe, expect, it } from 'vitest';
import {
  AUTUMN_COLOR,
  SEASONS_GLSL,
  SEA_ICE_FULL_C,
  SEA_ICE_START_C,
  SNOW_ALBEDO,
  SNOW_FULL_C,
  SNOW_START_C,
  autumnAmount,
  seaIceCover,
  freshIceCover,
  LAKE_ICE_START_C,
  LAKE_ICE_FULL_C,
  RIVER_ICE_START_C,
  RIVER_ICE_FULL_C,
  seasonalAlbedo,
  snowCover,
  vegetationWeight,
  winterAmount,
} from '../../src/render/seasons';
import { BIOME_COLORS_LINEAR, Biome } from '../../src/world/biomes';
import { NO_CLIMATE_TEMPERATURE } from '../../src/world/terrainChunk';

const biome = (b: Biome): [number, number, number] => [
  BIOME_COLORS_LINEAR[3 * b] as number,
  BIOME_COLORS_LINEAR[3 * b + 1] as number,
  BIOME_COLORS_LINEAR[3 * b + 2] as number,
];

describe('seasonal look', () => {
  it('snow: none when warm, full when cold, soft in between, less on steep slopes', () => {
    expect(snowCover(SNOW_START_C, 1)).toBe(0);
    expect(snowCover(SNOW_FULL_C, 1)).toBe(1);
    expect(snowCover(-20, 1)).toBe(1);
    const mid = snowCover((SNOW_START_C + SNOW_FULL_C) / 2, 1);
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(0.7);
    for (let t = -5; t < 5; t += 0.25)
      expect(snowCover(t, 1)).toBeGreaterThanOrEqual(snowCover(t + 0.25, 1));
    expect(snowCover(-10, 0.3)).toBeLessThan(0.5);
    expect(snowCover(-10, 0.3)).toBeGreaterThan(0);
  });

  it('sea ice follows the seasonal temperature over the ocean', () => {
    expect(seaIceCover(SEA_ICE_START_C)).toBe(0);
    expect(seaIceCover(5)).toBe(0);
    expect(seaIceCover(SEA_ICE_FULL_C)).toBe(1);
    expect(seaIceCover(-30)).toBe(1);
    expect(seaIceCover(NO_CLIMATE_TEMPERATURE)).toBe(0);
  });

  it('fresh-water ice: still lakes freeze before rivers, both well below 0 C (M2-09)', () => {
    expect(freshIceCover(0, 0)).toBe(0);
    expect(freshIceCover(LAKE_ICE_START_C, 0)).toBe(0);
    expect(freshIceCover(LAKE_ICE_FULL_C, 0)).toBe(1);
    expect(freshIceCover(RIVER_ICE_START_C, 1)).toBe(0);
    expect(freshIceCover(RIVER_ICE_FULL_C, 1)).toBe(1);
    for (let t = -14; t < 2; t += 0.5) {
      expect(freshIceCover(t, 0)).toBeGreaterThanOrEqual(freshIceCover(t, 0.5));
      expect(freshIceCover(t, 0.5)).toBeGreaterThanOrEqual(freshIceCover(t, 1));
      expect(freshIceCover(t, 0)).toBeGreaterThanOrEqual(freshIceCover(t + 0.5, 0));
    }
    // On its way into the sea (flow 1 to 2) a river is no lake (M3-25).
    expect(freshIceCover(RIVER_ICE_START_C, 1.9)).toBe(0);
    expect(freshIceCover(NO_CLIMATE_TEMPERATURE, 0)).toBe(0);
    expect(SEASONS_GLSL).toContain('freshIceCover');
  });

  it('vegetation weight: green biomes yes; desert, rock, snow, sand, water no', () => {
    for (const b of [Biome.Forest, Biome.Rainforest, Biome.Grassland, Biome.Taiga]) {
      expect(vegetationWeight(...biome(b))).toBeGreaterThan(0.5);
    }
    for (const b of [Biome.Desert, Biome.Beach, Biome.Mountain, Biome.Snow, Biome.Ocean]) {
      expect(vegetationWeight(...biome(b))).toBe(0);
    }
  });

  it('autumn while cooling in the leaf window; winter dullness only where seasons are marked', () => {
    expect(autumnAmount(9, -6)).toBe(1);
    expect(autumnAmount(9, +6)).toBe(0); // spring: warming
    expect(autumnAmount(9, -0.5)).toBe(0); // tropics: hardly cooling
    expect(autumnAmount(20, -6)).toBe(0); // still summer-warm
    expect(autumnAmount(-3, -6)).toBe(0); // winter
    expect(winterAmount(-2, 20)).toBe(1);
    expect(winterAmount(-2, 2)).toBe(0); // a cold place without seasons (tropical highland)
    expect(winterAmount(12, 20)).toBe(0);
  });

  it('tints forests by season, leaves the tropics, deserts and the no-climate default alone', () => {
    const forest = biome(Biome.Forest);
    const summer = seasonalAlbedo(forest, 16, 0, 15, 1, 1);
    const autumn = seasonalAlbedo(forest, 9, -6, 15, 1, 1);
    const winter = seasonalAlbedo(forest, 2, -1, 15, 1, 1);
    const snowy = seasonalAlbedo(forest, -5, 0, 15, 1, 1);
    for (let k = 0; k < 3; k++) {
      expect(summer[k]).toBeCloseTo(forest[k] as number, 9);
      expect(snowy[k]).toBeCloseTo(SNOW_ALBEDO[k] as number, 9);
    }
    // Autumn moves toward the autumn colour (redder than green); winter is duller.
    expect(autumn[0] - autumn[1]).toBeGreaterThan(forest[0] - forest[1]);
    expect(Math.abs(autumn[0] - AUTUMN_COLOR[0])).toBeLessThan(
      Math.abs(forest[0] - AUTUMN_COLOR[0]),
    );
    const sat = (c: number[]): number => Math.max(...c) - Math.min(...c);
    expect(sat(winter)).toBeLessThan(sat(forest));
    // Tropics (amplitude 2, trend ~0.5) and deserts do not change; the sea floor gets no snow.
    const rain = biome(Biome.Rainforest);
    expect(seasonalAlbedo(rain, 25, -0.5, 2, 1, 1)).toEqual(rain.map((x) => expect.closeTo(x, 9)));
    const desert = biome(Biome.Desert);
    expect(seasonalAlbedo(desert, 9, -6, 15, 1, 1)).toEqual(
      desert.map((x) => expect.closeTo(x, 9)),
    );
    expect(seasonalAlbedo(desert, -10, 0, 15, 1, 0)).toEqual(
      desert.map((x) => expect.closeTo(x, 9)),
    );
    expect(seasonalAlbedo(forest, NO_CLIMATE_TEMPERATURE, 0, 0, 1, 1)).toEqual(
      forest.map((x) => expect.closeTo(x, 9)),
    );
  });

  it('the shader mirror is built from the same constants', () => {
    for (const name of ['snowCover', 'seaIceCover', 'seasonalAlbedo']) {
      expect(SEASONS_GLSL).toContain(`${name}(`);
    }
    expect(SEASONS_GLSL).toContain(String(SEA_ICE_FULL_C));
    expect(SEASONS_GLSL).not.toMatch(/\bflat\b/); // a GLSL ES 3 keyword
  });
});
