import { beforeAll, describe, expect, it } from 'vitest';
import { BIOME_COUNT, BIOME_NAMES, Biome } from '../../../../src/world/biomes';
import { PlanetGrid } from '../../../../src/world/planetGrid';
import {
  CLIMATE_RIVER_MIN_DISCHARGE,
  landMeanPrecipitation,
  precipitationWeights,
} from '../../../../src/world/planet/climate';
import {
  SEASONAL_PRECIPITATION_FIELDS,
  classifyRivers,
  computeDischarge,
  SEASONAL_TEMPERATURE_FIELDS,
  type PlanetData,
  generatePlanet,
} from '../../../../src/world/planet';
import { sharedPlanet } from '../../../support/sharedPlanet';

const N = 64;
const SEEDS = ['deity', 'atlas', 7] as const;
const planets = new Map<string | number, PlanetData>();

beforeAll(() => {
  for (const s of SEEDS) planets.set(s, sharedPlanet(s, N));
});

function get(seed: string | number): PlanetData {
  return planets.get(seed) as PlanetData;
}

/** Latitude in degrees of every cell. */
function cellLat(data: PlanetData): Float64Array {
  const lat = new Float64Array(data.cellCount);
  for (let c = 0; c < data.cellCount; c++) {
    lat[c] = (Math.asin(data.grid.centers[3 * c + 1] as number) * 180) / Math.PI;
  }
  return lat;
}

/** Area-free mean of `field` over cells whose latitude is in [lo, hi). */
function bandMean(
  data: PlanetData,
  field: ArrayLike<number>,
  lo: number,
  hi: number,
  filter: (c: number) => boolean = () => true,
): number {
  const lat = cellLat(data);
  let sum = 0;
  let n = 0;
  for (let c = 0; c < data.cellCount; c++) {
    const l = lat[c] as number;
    if (l >= lo && l < hi && filter(c)) {
      sum += field[c] as number;
      n++;
    }
  }
  return sum / n;
}

describe.each(SEEDS)('planet climate (seed %s)', (seed) => {
  it('is warmer at the equator than at the poles in the annual mean', () => {
    const d = get(seed);
    const t = d.fields.temperatureMean;
    const eq = bandMean(d, t, -10, 10);
    expect(eq).toBeGreaterThan(bandMean(d, t, 70, 91) + 25);
    expect(eq).toBeGreaterThan(bandMean(d, t, -91, -70) + 25);
    expect(eq).toBeGreaterThan(15);
  });

  it('the summer hemisphere is warmer than the winter hemisphere', () => {
    const d = get(seed);
    const summer = d.fields.temperatureSummer; // northern summer
    const winter = d.fields.temperatureWinter; // northern winter
    expect(bandMean(d, summer, 30, 70)).toBeGreaterThan(bandMean(d, summer, -70, -30) + 5);
    expect(bandMean(d, winter, -70, -30)).toBeGreaterThan(bandMean(d, winter, 30, 70) + 5);
    expect(bandMean(d, summer, 30, 70)).toBeGreaterThan(bandMean(d, winter, 30, 70) + 5);
  });

  it('high land is colder than low land at the same latitudes', () => {
    const d = get(seed);
    const e = d.fields.elevation;
    const t = d.fields.temperatureMean;
    const low = bandMean(d, t, -40, 40, (c) => (e[c] as number) >= 0 && (e[c] as number) < 0.15);
    const high = bandMean(d, t, -40, 40, (c) => (e[c] as number) > 0.6);
    expect(high).toBeLessThan(low - 5);
  });

  it('deserts concentrate in the subtropical band and continental interiors', () => {
    const d = get(seed);
    const lat = cellLat(d);
    let land = 0;
    let deserts = 0;
    let subLand = 0;
    let subDeserts = 0;
    let eqLand = 0;
    let eqDeserts = 0;
    for (let c = 0; c < d.cellCount; c++) {
      if ((d.fields.elevation[c] as number) < 0) continue;
      const a = Math.abs(lat[c] as number);
      const desert = d.fields.biome[c] === Biome.Desert ? 1 : 0;
      land++;
      deserts += desert;
      if (a >= 18 && a < 35) {
        subLand++;
        subDeserts += desert;
      }
      if (a < 8) {
        eqLand++;
        eqDeserts += desert;
      }
    }
    expect(deserts).toBeGreaterThan(0);
    // Subtropical land is more often desert than land overall and than equatorial land.
    expect(subDeserts / subLand).toBeGreaterThan(deserts / land);
    expect(subDeserts / subLand).toBeGreaterThan(eqDeserts / eqLand);
    // Ocean rain is higher under the ITCZ than under the subtropical highs.
    const ocean = (c: number): boolean => (d.fields.elevation[c] as number) < 0;
    const p = d.fields.precipitationAnnual;
    expect(bandMean(d, p, -5, 5, ocean)).toBeGreaterThan(3 * bandMean(d, p, 20, 32, ocean));
  });

  it('seasonal fields add up to the annual ones', () => {
    const d = get(seed);
    const f = d.fields;
    for (let c = 0; c < d.cellCount; c += 17) {
      let p = 0;
      let t = 0;
      for (const name of SEASONAL_PRECIPITATION_FIELDS) p += f[name][c] as number;
      for (const name of SEASONAL_TEMPERATURE_FIELDS) t += f[name][c] as number;
      expect(f.precipitationAnnual[c]).toBeCloseTo(p, 1);
      expect(f.temperatureMean[c]).toBeCloseTo(t / 4, 3);
      expect(f.precipitationAnnual[c]).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(f.temperatureMean[c])).toBe(true);
    }
  });
});

describe('planet biomes', () => {
  it('every biome is present (seed deity) and the distribution is sane', () => {
    const d = get('deity');
    const counts = new Array<number>(BIOME_COUNT).fill(0);
    for (const b of d.fields.biome) counts[b] = (counts[b] as number) + 1;
    const pct = counts.map((k) => (100 * k) / d.cellCount);
    // Reported in docs/ARCHITECTURE.md, "Climate".
    console.info(
      `biomes (deity, n=${N}): ` +
        pct.map((p, i) => `${BIOME_NAMES[i]} ${p.toFixed(1)}%`).join(', '),
    );
    for (let b = 0; b < BIOME_COUNT; b++) expect(counts[b], BIOME_NAMES[b]).toBeGreaterThan(0);
    const land =
      100 -
      (pct[Biome.DeepOcean] as number) -
      (pct[Biome.Ocean] as number) -
      (pct[Biome.SeaIce] as number);
    const forests =
      (pct[Biome.Forest] as number) +
      (pct[Biome.Rainforest] as number) +
      (pct[Biome.Taiga] as number);
    expect(forests / land).toBeGreaterThan(0.1);
    expect((pct[Biome.Desert] as number) / land).toBeGreaterThan(0.03);
    expect((pct[Biome.Desert] as number) / land).toBeLessThan(0.35);
    expect(((pct[Biome.Snow] as number) + (pct[Biome.SeaIce] as number)) / 100).toBeLessThan(0.2);
  });

  it('is deterministic', () => {
    const again = generatePlanet('deity', { gridN: N });
    const d = get('deity');
    expect(again.fields.biome).toEqual(d.fields.biome);
    expect(again.fields.precipitationAnnual).toEqual(d.fields.precipitationAnnual);
    expect(again.fields.temperatureSummer).toEqual(d.fields.temperatureSummer);
    expect(again.fields.windEast).toEqual(d.fields.windEast);
  });
});

describe('discharge with climate rain', () => {
  it('weights discharge by precipitation relative to the land mean', () => {
    const d = get('deity');
    const grid = PlanetGrid.fromBuffers(d.grid);
    const f = d.fields;
    const w = precipitationWeights(grid, f.elevation, f.precipitationAnnual);
    // Land-mean weight is 1.
    expect(landMeanPrecipitation(grid, f.elevation, w)).toBeCloseTo(1, 5);
    expect(f.discharge).toEqual(computeDischarge(grid, f.flowTo, f.elevation, w));
    expect(f.river).toEqual(
      classifyRivers(f.discharge, f.elevation, f.lakeId, CLIMATE_RIVER_MIN_DISCHARGE),
    );
  });

  it('wet biomes carry rivers more often than deserts', () => {
    let desertLand = 0;
    let desertRiver = 0;
    let wetLand = 0;
    let wetRiver = 0;
    for (const seed of SEEDS) {
      const f = get(seed).fields;
      for (let c = 0; c < f.biome.length; c++) {
        const b = f.biome[c];
        if (b === Biome.Desert) {
          desertLand++;
          desertRiver += f.river[c] as number;
        } else if (b === Biome.Rainforest || b === Biome.Forest || b === Biome.Taiga) {
          wetLand++;
          wetRiver += f.river[c] as number;
        }
      }
    }
    expect(wetRiver).toBeGreaterThan(0);
    expect(desertRiver / desertLand).toBeLessThan(wetRiver / wetLand);
  });
});
