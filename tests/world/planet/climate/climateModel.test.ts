import { describe, expect, it } from 'vitest';
import { degToRad } from '../../../../src/shared/math';
import { PLANET_RADIUS_M } from '../../../../src/shared/scale';
import { Biome } from '../../../../src/world/biomes';
import {
  DEFAULT_CLIMATE_PARAMS,
  aridityThreshold,
  annualTemperatureFromInsolation,
  classifyClimateBiome,
  computeClimate,
  computeTemperatures,
  computeWind,
  distanceToOcean,
  latitudeRainRate,
  prevailingWind,
  seasonBandShift,
  createUpwindGeometry,
  createUpwindStencil,
  solveTransport,
  upwindStencil,
  upwindValue,
} from '../../../../src/world/planet/climate';
import { type PlanetGrid, createPlanetGrid } from '../../../../src/world/planetGrid';

const P = DEFAULT_CLIMATE_PARAMS;
const grid32 = createPlanetGrid(32);

function latLonDeg(grid: PlanetGrid, c: number): [number, number] {
  const x = grid.centers[3 * c] as number;
  const y = grid.centers[3 * c + 1] as number;
  const z = grid.centers[3 * c + 2] as number;
  return [(Math.asin(y) * 180) / Math.PI, (Math.atan2(x, z) * 180) / Math.PI];
}

function latitudes(grid: PlanetGrid): Float64Array {
  const lat = new Float64Array(grid.cellCount);
  for (let c = 0; c < grid.cellCount; c++) lat[c] = Math.asin(grid.centers[3 * c + 1] as number);
  return lat;
}

/** `arrays[s][c]` (test helper for noUncheckedIndexedAccess). */
function at(arrays: readonly Float32Array[], s: number, c: number): number {
  return (arrays[s] as Float32Array)[c] as number;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

describe('temperature', () => {
  it('annual temperature rises monotonically with insolation', () => {
    let prev = -Infinity;
    for (let q = 150; q <= 450; q += 5) {
      const t = annualTemperatureFromInsolation(q);
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
    expect(annualTemperatureFromInsolation(416)).toBeCloseTo(26.5, 6);
    expect(annualTemperatureFromInsolation(172)).toBeCloseTo(-24, 6);
  });

  it('is warmer at the equator, colder at altitude, and summer is warmer than winter', () => {
    const lats = [0, 45, 45, -45, 80].map(degToRad);
    const lat = Float64Array.from(lats);
    const elevation = Float32Array.from([0.1, 0.1, 0.8, 0.1, 0.1]);
    const cont = Float32Array.from([0.5, 0.5, 0.5, 0.5, 0.5]);
    const seasons = [0, 1, 2, 3].map(() => new Float32Array(5));
    const meanT = new Float32Array(5);
    computeTemperatures(lat, elevation, cont, P, seasons, meanT);
    expect(meanT[0]).toBeGreaterThan(meanT[1] as number);
    expect(meanT[1]).toBeGreaterThan(meanT[4] as number);
    // Altitude: 0.7 normalized = 178 m = 1.78 km of climate altitude -> 11.6 C colder.
    expect((meanT[1] as number) - (meanT[2] as number)).toBeCloseTo(
      6.5 * ((0.7 * 254.84 * P.altitudeScale) / 1000),
      3,
    );
    // Northern summer (season 1) vs winter (3), and the reverse in the south.
    expect(at(seasons, 1, 1)).toBeGreaterThan(at(seasons, 3, 1) + 10);
    expect(at(seasons, 3, 3)).toBeGreaterThan(at(seasons, 1, 3) + 10);
    // Mean of the seasons.
    expect(meanT[1]).toBeCloseTo(
      (at(seasons, 0, 1) + at(seasons, 1, 1) + at(seasons, 2, 1) + at(seasons, 3, 1)) / 4,
      4,
    );
  });

  it('continentality increases the seasonal range', () => {
    const lat = Float64Array.from([degToRad(55), degToRad(55)]);
    const elevation = Float32Array.from([-0.2, 0.1]);
    const cont = Float32Array.from([0, 1]);
    const seasons = [0, 1, 2, 3].map(() => new Float32Array(2));
    computeTemperatures(lat, elevation, cont, P, seasons, new Float32Array(2));
    const range = (c: number): number => at(seasons, 1, c) - at(seasons, 3, c);
    expect(range(1)).toBeGreaterThan(3 * range(0));
    expect(range(0)).toBeGreaterThan(2);
  });

  it('takes each season from its own continentality (M3-15)', () => {
    const lat = Float64Array.from([degToRad(40)]);
    const elevation = Float32Array.from([0.1]);
    const one = (k: number): Float32Array => Float32Array.from([k]);
    const run = (cont: Float32Array | Float32Array[]): Float32Array[] => {
      const seasons = [0, 1, 2, 3].map(() => new Float32Array(1));
      computeTemperatures(lat, elevation, cont, P, seasons, new Float32Array(1));
      return seasons;
    };
    // Four identical seasons: the same as one array.
    expect(run([one(0.4), one(0.4), one(0.4), one(0.4)])).toEqual(run(one(0.4)));
    // Continental (offshore) winter, maritime summer: each season as with its own value.
    const mixed = run([one(0.5), one(0), one(0.5), one(1)]);
    expect(at(mixed, 1, 0)).toBe(at(run(one(0)), 1, 0));
    expect(at(mixed, 3, 0)).toBe(at(run(one(1)), 3, 0));
  });
});

describe('wind bands', () => {
  const w = new Float64Array(2);
  it('trades blow west and toward the equator', () => {
    prevailingWind(15, w);
    expect(w[0]).toBeLessThan(0);
    expect(w[1]).toBeLessThan(0);
    prevailingWind(-15, w);
    expect(w[0]).toBeLessThan(0);
    expect(w[1]).toBeGreaterThan(0);
  });
  it('westerlies blow east and poleward', () => {
    prevailingWind(45, w);
    expect(w[0]).toBeGreaterThan(0);
    expect(w[1]).toBeGreaterThan(0);
    prevailingWind(-45, w);
    expect(w[0]).toBeGreaterThan(0);
    expect(w[1]).toBeLessThan(0);
  });
  it('polar easterlies blow west and toward the equator', () => {
    prevailingWind(75, w);
    expect(w[0]).toBeLessThan(0);
    expect(w[1]).toBeLessThan(0);
  });
  it('never vanishes away from the poles', () => {
    for (let lat = -88; lat <= 88; lat += 0.5) {
      prevailingWind(lat, w);
      expect(Math.hypot(w[0] as number, w[1] as number)).toBeGreaterThan(0.2);
    }
  });
  it('bands follow the sun north in northern summer and south in winter', () => {
    expect(seasonBandShift(1, P)).toBeGreaterThan(degToRad(3));
    expect(seasonBandShift(3, P)).toBeLessThan(-degToRad(3));
  });
  it('upwind point lies against the wind at every latitude (westerlies: to the west)', () => {
    const lat = latitudes(grid32);
    const east = new Float32Array(grid32.cellCount);
    const north = new Float32Array(grid32.cellCount);
    computeWind(lat, 0, east, north);
    const stencil = createUpwindStencil(grid32.cellCount);
    upwindStencil(createUpwindGeometry(grid32), east, north, PLANET_RADIUS_M, stencil);
    const cx = Float64Array.from(grid32.centers.filter((_, i) => i % 3 === 0));
    const cy = Float64Array.from(grid32.centers.filter((_, i) => i % 3 === 1));
    const cz = Float64Array.from(grid32.centers.filter((_, i) => i % 3 === 2));
    let westerly = 0;
    let checked = 0;
    for (let c = 0; c < grid32.cellCount; c++) {
      const ue = east[c] as number;
      const un = north[c] as number;
      const speed = Math.hypot(ue, un);
      if (speed < 0.5) continue;
      // Interpolated upwind point minus the cell centre, in local east / north (M3-12: the old
      // pointer code had the north basis wrong, reversing the north part poleward of 45 deg).
      const dx = upwindValue(stencil, cx, c) - (cx[c] as number);
      const dy = upwindValue(stencil, cy, c) - (cy[c] as number);
      const dz = upwindValue(stencil, cz, c) - (cz[c] as number);
      const x = cx[c] as number;
      const y = cy[c] as number;
      const z = cz[c] as number;
      const rxz = Math.hypot(x, z);
      const de = (dx * z - dz * x) / rxz;
      const dn = dy * rxz - (y * (dx * x + dz * z)) / rxz;
      const cos = -(de * ue + dn * un) / (Math.hypot(de, dn) * speed);
      // Two bracketing neighbours: the point lies on the segment between them, at most 45 deg
      // (plus grid shear) off the exact upwind direction, usually much closer.
      expect(cos).toBeGreaterThan(Math.cos(degToRad(50)));
      expect(stencil.stepM[c]).toBeGreaterThan(0);
      const la = (lat[c] as number) * (180 / Math.PI);
      if (la > 40 && la < 50) {
        expect(de).toBeLessThan(0);
        westerly++;
      }
      checked++;
    }
    expect(westerly).toBeGreaterThan(50);
    expect(checked).toBeGreaterThan(grid32.cellCount / 2);
  });

  it('precipitation is the same under a 45 deg shift of the land (no grid-line lanes)', () => {
    // A continent with a ridge, and the same continent 45 deg further east: winds depend on
    // latitude only, so the rain must move with the land. The old one-neighbour pointers carried
    // moisture along grid lines and missed this by 2.8 % (n = 32; 2.3 % at n = 64).
    const world = (shift: number): Float32Array => {
      const e = new Float32Array(grid32.cellCount);
      const cy = Math.sin(0.61);
      const cz = Math.cos(0.61);
      for (let c = 0; c < grid32.cellCount; c++) {
        const y = grid32.centers[3 * c + 1] as number;
        const la = Math.asin(y);
        const lo =
          Math.atan2(grid32.centers[3 * c] as number, grid32.centers[3 * c + 2] as number) - shift;
        const d = Math.acos(Math.min(1, Math.sin(la) * cy + Math.cos(la) * Math.cos(lo) * cz));
        const ridge = d < 0.6 ? 0.4 * Math.exp(-(((lo + 0.15) / 0.06) ** 2)) : 0;
        e[c] = 0.35 * Math.cos(Math.min(Math.PI, d * 2.6)) + 0.05 + ridge;
      }
      return computeClimate(grid32, e).precipitationAnnual;
    };
    const shift = degToRad(45);
    const a = world(0);
    const b = world(shift);
    let diff = 0;
    let sum = 0;
    for (let la = -70; la <= 70; la += 1.5) {
      for (let lo = -180; lo < 180; lo += 1.5) {
        const p = degToRad(la);
        const q = degToRad(lo);
        const va = grid32.sampleField(
          a,
          Math.cos(p) * Math.sin(q),
          Math.sin(p),
          Math.cos(p) * Math.cos(q),
        );
        const vb = grid32.sampleField(
          b,
          Math.cos(p) * Math.sin(q + shift),
          Math.sin(p),
          Math.cos(p) * Math.cos(q + shift),
        );
        diff += Math.abs(va - vb);
        sum += Math.abs(va);
      }
    }
    expect(diff / sum).toBeLessThan(0.015);
  });
});

describe('transport and distances', () => {
  it('solves affine chains, a loop and a two-neighbour blend', () => {
    // 0 <- 1 <- 2 <- 3 (cell 0 is a source with a = 0); 4 <-> 5 loop; 6 reads 1/4 of 0 and 3/4
    // of 3.
    const s = createUpwindStencil(7);
    const up0 = [0, 0, 1, 2, 5, 4, 0];
    const up1 = [0, 0, 1, 2, 5, 4, 3];
    const w0 = [1, 1, 1, 1, 1, 1, 0.25];
    for (let c = 0; c < 7; c++) {
      s.up0[c] = up0[c] as number;
      s.up1[c] = up1[c] as number;
      s.w0[c] = w0[c] as number;
      s.stepM[c] = c === 0 ? 0 : 1;
      s.key[c] = c;
    }
    const a = Float64Array.from([0, 0.5, 0.5, 0.5, 0.5, 0.5, 1]);
    const b = Float64Array.from([1, 0, 0, 1, 1, 0, 0]);
    const out = new Float64Array(7);
    const sweeps = solveTransport(s, a, b, out);
    expect(Array.from(out.slice(0, 4))).toEqual([1, 0.5, 0.25, 1.125]);
    // m4 = 0.5 m5 + 1, m5 = 0.5 m4 -> m4 = 4/3, m5 = 2/3 (the loop is cut, then iterated).
    expect(out[4]).toBeCloseTo(4 / 3, 5);
    expect(out[5]).toBeCloseTo(2 / 3, 5);
    expect(out[6]).toBeCloseTo(0.25 * 1 + 0.75 * 1.125, 12);
    expect(sweeps).toBeGreaterThan(1);
  });

  it('distance to ocean is 0 at sea and grows inland at ~cell spacing', () => {
    const isOcean = new Uint8Array(grid32.cellCount);
    for (let c = 0; c < grid32.cellCount; c++) {
      isOcean[c] = latLonDeg(grid32, c)[0] < 0 ? 1 : 0;
    }
    const d = distanceToOcean(grid32, isOcean, PLANET_RADIUS_M);
    for (let c = 0; c < grid32.cellCount; c++) {
      const la = latLonDeg(grid32, c)[0];
      if (isOcean[c]) expect(d[c]).toBe(0);
      else {
        // Graph distance >= great-circle distance to the equator, and not much more.
        const gc = degToRad(la) * PLANET_RADIUS_M;
        expect(d[c]).toBeGreaterThan(gc * 0.9);
        expect(d[c]).toBeLessThan(gc * 1.25 + 400);
      }
    }
    const capped = distanceToOcean(grid32, isOcean, PLANET_RADIUS_M, 1000);
    for (let c = 0; c < grid32.cellCount; c++) {
      if ((d[c] as number) <= 1000) expect(capped[c]).toBe(d[c]);
      else expect(capped[c]).toBe(Infinity);
    }
  });
});

describe('precipitation', () => {
  it('the subtropical high is drier than the ITCZ and the storm track', () => {
    expect(latitudeRainRate(25, P)).toBeLessThan(latitudeRainRate(0, P) / 4);
    expect(latitudeRainRate(25, P)).toBeLessThan(latitudeRainRate(50, P) / 2);
  });

  /** Ocean planet with a land block (lat 30..60, lon -45..45) and an optional ridge at lon 0. */
  function ridgeWorld(ridge: boolean): { p: Float32Array; lat: number[]; lon: number[] } {
    const e = new Float32Array(grid32.cellCount);
    const lat: number[] = [];
    const lon: number[] = [];
    for (let c = 0; c < grid32.cellCount; c++) {
      const [la, lo] = latLonDeg(grid32, c);
      lat.push(la);
      lon.push(lo);
      const land = la > 30 && la < 60 && lo > -45 && lo < 45;
      e[c] = land ? 0.05 + (ridge ? 0.9 * Math.exp(-((lo / 4) ** 2)) : 0) : -0.5;
    }
    return { p: computeClimate(grid32, e).precipitationAnnual, lat, lon };
  }

  it('the lee of a mountain range under the westerlies is drier than its windward side', () => {
    const flat = ridgeWorld(false);
    const ridged = ridgeWorld(true);
    const band = (w: typeof flat, lo0: number, lo1: number): number => {
      const v: number[] = [];
      for (let c = 0; c < grid32.cellCount; c++) {
        const la = w.lat[c] as number;
        const lo = w.lon[c] as number;
        if (la > 38 && la < 52 && lo > lo0 && lo < lo1) v.push(w.p[c] as number);
      }
      expect(v.length).toBeGreaterThan(3);
      return mean(v);
    };
    const windward = band(ridged, -18, -5);
    const lee = band(ridged, 5, 18);
    expect(lee).toBeLessThan(0.6 * windward);
    // The ridge itself causes it: wetter windward and drier lee than on flat land.
    console.log('RS', windward, lee, band(flat, -18, -5), band(flat, 5, 18));
    expect(windward).toBeGreaterThan(band(flat, -18, -5));
    // (0.75: the westerlies here also blow poleward, so the lee gets some moisture from the
    // block's south coast as well as across the ridge.)
    expect(lee).toBeLessThan(0.75 * band(flat, 5, 18));
  });

  it('rain decreases with distance inland', () => {
    const flat = ridgeWorld(false);
    const coast: number[] = [];
    const inland: number[] = [];
    for (let c = 0; c < grid32.cellCount; c++) {
      const la = flat.lat[c] as number;
      const lo = flat.lon[c] as number;
      if (la < 40 || la > 50) continue;
      if (lo > -42 && lo < -30) coast.push(flat.p[c] as number);
      if (lo > 25 && lo < 40) inland.push(flat.p[c] as number);
    }
    expect(mean(inland)).toBeLessThan(0.8 * mean(coast));
  });
});

describe('biome classification', () => {
  it('follows temperature and precipitation', () => {
    expect(classifyClimateBiome(-0.5, 5, 10, 500, false)).toBe(Biome.DeepOcean);
    expect(classifyClimateBiome(-0.1, 5, 10, 500, false)).toBe(Biome.Ocean);
    expect(classifyClimateBiome(-0.1, -15, -5, 100, false)).toBe(Biome.SeaIce);
    expect(classifyClimateBiome(0.2, -20, -3, 100, false)).toBe(Biome.Snow);
    expect(classifyClimateBiome(0.2, -8, 6, 300, false)).toBe(Biome.Tundra);
    expect(classifyClimateBiome(0.8, 2, 12, 800, false)).toBe(Biome.Mountain);
    expect(classifyClimateBiome(0.02, 18, 24, 800, true)).toBe(Biome.Beach);
    expect(classifyClimateBiome(0.2, 25, 30, 100, false)).toBe(Biome.Desert);
    expect(classifyClimateBiome(0.2, 25, 28, 900, false)).toBe(Biome.Savanna);
    expect(classifyClimateBiome(0.2, 26, 27, 2500, false)).toBe(Biome.Rainforest);
    expect(classifyClimateBiome(0.2, 10, 20, 400, false)).toBe(Biome.Grassland);
    expect(classifyClimateBiome(0.2, 10, 20, 900, false)).toBe(Biome.Forest);
    expect(classifyClimateBiome(0.2, -2, 14, 500, false)).toBe(Biome.Taiga);
    expect(aridityThreshold(25)).toBe(640);
    expect(aridityThreshold(-20)).toBe(100);
  });
});
