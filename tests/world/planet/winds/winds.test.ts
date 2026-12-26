import { describe, expect, it } from 'vitest';
import {
  computeClimate,
  prevailingWind,
  seasonBandShift,
} from '../../../../src/world/planet/climate';
import { DEFAULT_CLIMATE_PARAMS } from '../../../../src/world/planet/climate';
import { computeCurrents } from '../../../../src/world/planet/currents';
import {
  DEFAULT_WINDS_PARAMS as P,
  computeWinds,
  solvePressureWinds,
  windsGridShape,
  zonalPressure,
} from '../../../../src/world/planet/winds';
import { columnLongitude, rowLatitude } from '../../../../src/world/planet/latLonGrid';
import {
  DEG,
  FIXTURE_GRID,
  cellLatLonDeg,
  fixtureElevation,
  isFixtureLand,
} from '../aquaplanetFixture';
import { fastExpect } from '../../../support/fastExpect';

const shape = windsGridShape(P);
const { lonCells: ni, latCells: nj } = shape;
const SUMMER = 1;
const WINTER = 3;
/** Value `i` of season `s` of a four-season field (keeps the lint rule against `!`). */
const get = (q: readonly ArrayLike<number>[], s: number, i: number): number =>
  (q[s] as ArrayLike<number>)[i] as number;

function coarseLand(tropical = false): Float32Array {
  const m = new Float32Array(ni * nj);
  for (let j = 0; j < nj; j++) {
    for (let i = 0; i < ni; i++) {
      const land = isFixtureLand(
        rowLatitude(shape, j) * DEG,
        columnLongitude(shape, i) * DEG,
        tropical,
      );
      m[j * ni + i] = land ? 1 : 0;
    }
  }
  return m;
}

/** Coarse cell nearest to (lat, lon) degrees. */
function at(latDeg: number, lonDeg: number): number {
  const j = Math.floor((latDeg / DEG + shape.maxLat) / shape.dLat);
  const i = Math.floor((lonDeg / DEG + Math.PI) / shape.dLon);
  return j * ni + ((i + ni) % ni);
}

const coarse = solvePressureWinds(coarseLand());
const tropicalCoarse = solvePressureWinds(coarseLand(true));

describe('seasonal pressure (M3-15)', () => {
  it('gives an all-ocean planet exactly the M2-06 bands', () => {
    const r = solvePressureWinds(new Float32Array(ni * nj));
    const w = [0, 0];
    for (let s = 0; s < 4; s++) {
      for (let j = 0; j < nj; j += 5) {
        prevailingWind(
          (rowLatitude(shape, j) - seasonBandShift(s, DEFAULT_CLIMATE_PARAMS)) * DEG,
          w,
        );
        for (let i = 0; i < ni; i += 17) {
          const k = j * ni + i;
          expect(Math.abs(get(r.pressureAnomaly, s, k))).toBe(0);
          expect(get(r.east, s, k)).toBeCloseTo(w[0] as number, 5);
          expect(get(r.north, s, k)).toBeCloseTo(w[1] as number, 5);
        }
      }
    }
  });

  it('keeps the zonal mean: every row of the anomaly averages to 0', () => {
    for (let s = 0; s < 4; s++) {
      for (let j = 0; j < nj; j++) {
        let sum = 0;
        for (let i = 0; i < ni; i++) sum += get(coarse.pressureAnomaly, s, j * ni + i);
        expect(Math.abs(sum / ni)).toBeLessThan(1e-4);
      }
    }
  });

  it('makes continents low in summer and high in winter, oceans the opposite', () => {
    for (const [lat, sum, win] of [
      [40, SUMMER, WINTER],
      [-40, WINTER, SUMMER],
    ] as const) {
      // Interior of continent B (lon 120-150) vs mid-basin ocean at the same latitude.
      const land = at(lat, 135);
      const sea = at(lat, 60);
      expect(get(coarse.pressureAnomaly, sum, land), `${lat} summer land`).toBeLessThan(-2);
      expect(get(coarse.pressureAnomaly, sum, sea), `${lat} summer sea`).toBeGreaterThan(0.5);
      expect(get(coarse.pressureAnomaly, win, land), `${lat} winter land`).toBeGreaterThan(2);
      expect(get(coarse.pressureAnomaly, win, sea), `${lat} winter sea`).toBeLessThan(-0.5);
    }
  });

  it('puts subtropical highs over the oceans (in the annual mean and in summer)', () => {
    for (const [lat, summer] of [
      [27, SUMMER],
      [-27, WINTER],
    ] as const) {
      const sea = at(lat, 60);
      const land = at(lat, -15);
      let annual = 0;
      for (let s = 0; s < 4; s++) {
        annual += (get(coarse.pressureAnomaly, s, sea) - get(coarse.pressureAnomaly, s, land)) / 4;
      }
      expect(annual, `${lat}`).toBeGreaterThan(2);
      expect(get(coarse.pressureAnomaly, summer, sea)).toBeGreaterThan(
        get(coarse.pressureAnomaly, summer, land) + 4,
      );
    }
  });

  it('blows around highs clockwise in the north (anticlockwise in the south), turned toward low', () => {
    // Summer subtropical high over the basin between A and B (lon 0..120): along its western
    // edge (east coast of A) the flow is poleward, along its eastern edge (west coast of B)
    // equatorward.
    for (const [lat, s, sign] of [
      [32, SUMMER, 1],
      [-32, WINTER, -1],
    ] as const) {
      const west = sign * get(coarse.anomalyNorth, s, at(lat, 5));
      const east = sign * get(coarse.anomalyNorth, s, at(lat, 115));
      expect(west, `${lat} west flank`).toBeGreaterThan(0.5);
      expect(east, `${lat} east flank`).toBeLessThan(-0.5);
    }
    // Friction turns the wind toward lower pressure: the anomaly wind has a down-gradient part.
    let down = 0;
    let total = 0;
    for (let s = 0; s < 4; s++) {
      const p = coarse.pressureAnomaly[s] as Float32Array;
      for (let j = 4; j < nj - 4; j++) {
        for (let i = 0; i < ni; i++) {
          const k = j * ni + i;
          const gx =
            -(
              (p[j * ni + ((i + 1) % ni)] as number) - (p[j * ni + ((i - 1 + ni) % ni)] as number)
            ) / Math.cos(rowLatitude(shape, j));
          const gy = -((p[k + ni] as number) - (p[k - ni] as number));
          const dot = get(coarse.anomalyEast, s, k) * gx + get(coarse.anomalyNorth, s, k) * gy;
          if (Math.hypot(gx, gy) < 0.05) continue;
          total++;
          if (dot > 0) down++;
        }
      }
    }
    expect(down / total).toBeGreaterThan(0.9);
  });

  it('draws the monsoon across the equator toward a hot tropical continent and back in winter', () => {
    // South coast of continent C (5-35 N, lon 40-100): onshore (northward) in northern summer,
    // offshore in winter.
    let summer = 0;
    let winter = 0;
    for (let lon = 45; lon <= 95; lon += 5) {
      summer += get(tropicalCoarse.anomalyNorth, SUMMER, at(3, lon));
      winter += get(tropicalCoarse.anomalyNorth, WINTER, at(3, lon));
    }
    expect(summer / 11).toBeGreaterThan(1);
    expect(winter / 11).toBeLessThan(-1);
    expect(get(tropicalCoarse.pressureAnomaly, SUMMER, at(20, 70))).toBeLessThan(-3);
  });

  it('caps the pressure-driven wind and fades it out toward the polar rows', () => {
    for (let s = 0; s < 4; s++) {
      for (let k = 0; k < ni * nj; k++) {
        const sp = Math.hypot(get(coarse.anomalyEast, s, k), get(coarse.anomalyNorth, s, k));
        fastExpect(sp).toBeLessThanOrEqual(P.maxAnomalyWindMs + 1e-4);
        if (Math.abs(rowLatitude(shape, Math.floor(k / ni)) * DEG) > P.fadeEndDeg)
          expect(sp).toBe(0);
      }
    }
  });

  it('has an Earth-like zonal-mean pressure', () => {
    expect(zonalPressure(0)).toBeLessThan(1013);
    expect(zonalPressure(30)).toBeGreaterThan(1015);
    expect(zonalPressure(-60)).toBeLessThan(1005);
  });
});

describe('computeWinds on the planet grid (M3-15)', () => {
  const elevation = fixtureElevation(FIXTURE_GRID);
  const w = computeWinds(FIXTURE_GRID, elevation);

  it('is the band wind plus the interpolated anomaly, with seasonal means and pressure', () => {
    const band = [0, 0];
    for (let c = 0; c < FIXTURE_GRID.cellCount; c += 53) {
      const [la] = cellLatLonDeg(FIXTURE_GRID, c);
      let e = 0;
      for (let s = 0; s < 4; s++) {
        const shifted = la - seasonBandShift(s, DEFAULT_CLIMATE_PARAMS) * DEG;
        prevailingWind(shifted, band);
        expect(get(w.east, s, c) - get(w.anomalyEast, s, c)).toBeCloseTo(band[0] as number, 4);
        expect(get(w.north, s, c) - get(w.anomalyNorth, s, c)).toBeCloseTo(band[1] as number, 4);
        expect(get(w.pressure, s, c) - get(w.pressureAnomaly, s, c)).toBeCloseTo(
          zonalPressure(shifted),
          3,
        );
        e += get(w.east, s, c) / 4;
      }
      expect(w.meanEast[c]).toBeCloseTo(e, 4);
    }
  });

  it('is deterministic', () => {
    const again = computeWinds(FIXTURE_GRID, elevation);
    for (let s = 0; s < 4; s++) {
      expect(again.east[s]).toEqual(w.east[s]);
      expect(again.pressure[s]).toEqual(w.pressure[s]);
    }
  });

  it('keeps the gyres of the wind-driven currents', () => {
    const cu = computeCurrents(FIXTURE_GRID, elevation, undefined, undefined, undefined, w.coarse);
    const r = cu.coarse;
    // Meridional flow in the basin east of A at 30 N: northward along the western boundary,
    // southward in the interior (a clockwise gyre); mirrored in the south.
    const cs = r.shape;
    const cell = (la: number, lo: number): number =>
      Math.floor((la / DEG + cs.maxLat) / cs.dLat) * cs.lonCells +
      Math.floor((lo / DEG + Math.PI) / cs.dLon);
    expect(r.north[cell(30, 2)] as number).toBeGreaterThan(0.1);
    expect(r.north[cell(30, 60)] as number).toBeLessThan(0);
    expect(r.north[cell(-30, 2)] as number).toBeLessThan(-0.1);
    expect(r.north[cell(-30, 60)] as number).toBeGreaterThan(0);
  });
});

describe('coastal climates with pressure-driven winds (M3-15)', () => {
  const run = (tropical: boolean) => {
    const elevation = fixtureElevation(FIXTURE_GRID, tropical);
    const w = computeWinds(FIXTURE_GRID, elevation);
    const withWinds = computeClimate(
      FIXTURE_GRID,
      elevation,
      undefined,
      undefined,
      computeCurrents(FIXTURE_GRID, elevation, undefined, undefined, undefined, w.coarse)
        .sstAnomaly,
      w,
    );
    const bands = computeClimate(
      FIXTURE_GRID,
      elevation,
      undefined,
      undefined,
      computeCurrents(FIXTURE_GRID, elevation).sstAnomaly,
    );
    return { elevation, withWinds, bands };
  };
  const plain = run(false);
  const tropical = run(true);

  /** Mean over land cells in |lat| [lat0, lat1] (hemisphere `hemi`: 0 both) and lon [lo0, lo1]. */
  function mean(
    elevation: Float32Array,
    value: (c: number, north: boolean) => number,
    lat0: number,
    lat1: number,
    lo0: number,
    lo1: number,
    hemi = 0,
  ): number {
    let sum = 0;
    let k = 0;
    for (let c = 0; c < FIXTURE_GRID.cellCount; c++) {
      if ((elevation[c] as number) < 0) continue;
      const [la, lo] = cellLatLonDeg(FIXTURE_GRID, c);
      if ((hemi > 0 && la < 0) || (hemi < 0 && la > 0)) continue;
      if (Math.abs(la) < lat0 || Math.abs(la) > lat1 || lo < lo0 || lo > lo1) continue;
      sum += value(c, la >= 0);
      k++;
    }
    expect(k).toBeGreaterThan(4);
    return sum / k;
  }

  it('keeps mid-latitude west coasts by warm water milder in winter than east coasts', () => {
    const { elevation, withWinds: r } = plain;
    // Local winter: northern winter in the north, northern summer in the south.
    const winter = (c: number, north: boolean): number =>
      r.temperature[north ? WINTER : SUMMER][c] as number;
    for (const [w0, w1, e0, e1] of [
      [-30, -24, -6, 0],
      [120, 126, 144, 150],
    ] as const) {
      const west = mean(elevation, winter, 40, 55, w0, w1);
      const east = mean(elevation, winter, 40, 55, e0, e1);
      expect(west, `${w0}`).toBeGreaterThan(east + 5);
    }
  });

  it('makes subtropical east coasts (25-40 degrees) wetter than west coasts', () => {
    const { elevation, withWinds: r, bands } = plain;
    const p =
      (res: typeof r) =>
      (c: number): number =>
        res.precipitationAnnual[c] as number;
    for (const [w0, w1, e0, e1] of [
      [-30, -24, -6, 0],
      [120, 126, 144, 150],
    ] as const) {
      const west = mean(elevation, p(r), 25, 40, w0, w1);
      const east = mean(elevation, p(r), 25, 40, e0, e1);
      expect(east, `${w0}`).toBeGreaterThan(1.2 * west);
      // The zonal bands alone do not (their east coasts are the drier ones).
      expect(mean(elevation, p(bands), 25, 40, e0, e1)).toBeLessThan(
        mean(elevation, p(bands), 25, 40, w0, w1),
      );
    }
  });

  it('gives a large tropical continent a summer-wet, winter-dry monsoon coast', () => {
    const { elevation, withWinds: r, bands } = tropical;
    const season =
      (res: typeof r, s: number) =>
      (c: number): number =>
        (res.precipitation[s] as Float32Array)[c] as number;
    // South coast of C (5-10 N, lon 40-100).
    const ratio = (res: typeof r): number =>
      mean(elevation, season(res, SUMMER), 5, 10, 40, 100, 1) /
      mean(elevation, season(res, WINTER), 5, 10, 40, 100, 1);
    expect(mean(elevation, season(r, SUMMER), 5, 10, 40, 100, 1)).toBeGreaterThan(500);
    expect(ratio(r)).toBeGreaterThan(6);
    expect(ratio(r)).toBeGreaterThan(2 * ratio(bands));
  });
});
