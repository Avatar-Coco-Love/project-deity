import { describe, expect, it } from 'vitest';
import { computeClimate } from '../../../../src/world/planet/climate';
import {
  DEFAULT_CURRENTS_PARAMS as P,
  type OceanCurrentsResult,
  coarseOceanMask,
  columnLongitude,
  computeCurrents,
  oceanGridShape,
  rowLatitude,
  solveOceanCurrents,
  windStress,
} from '../../../../src/world/planet/currents';
import { type PlanetGrid, createPlanetGrid } from '../../../../src/world/planetGrid';

const DEG = 180 / Math.PI;

/**
 * Aquaplanet with two meridional continents from 55 S to 55 N: A at lon -30..0, B at lon
 * 120..150 (basins 120 and 180 degrees wide, open polar channels).
 */
function isLand(latDeg: number, lonDeg: number): boolean {
  return Math.abs(latDeg) < 55 && ((lonDeg > -30 && lonDeg < 0) || (lonDeg > 120 && lonDeg < 150));
}

function coarseFixture(): Uint8Array {
  const s = oceanGridShape(P);
  const m = new Uint8Array(s.lonCells * s.latCells);
  for (let j = 0; j < s.latCells; j++) {
    for (let i = 0; i < s.lonCells; i++) {
      const land = isLand(rowLatitude(s, j) * DEG, columnLongitude(s, i) * DEG);
      m[j * s.lonCells + i] = land ? 0 : 1;
    }
  }
  return m;
}

const coarse = solveOceanCurrents(coarseFixture());

const grid32 = createPlanetGrid(32);

function latLonDeg(grid: PlanetGrid, c: number): [number, number] {
  const x = grid.centers[3 * c] as number;
  const y = grid.centers[3 * c + 1] as number;
  const z = grid.centers[3 * c + 2] as number;
  return [Math.asin(y) * DEG, Math.atan2(x, z) * DEG];
}

const elevation32 = new Float32Array(grid32.cellCount);
for (let c = 0; c < grid32.cellCount; c++) {
  const [la, lo] = latLonDeg(grid32, c);
  elevation32[c] = isLand(la, lo) ? 0.05 : -0.5;
}
const planet = computeCurrents(grid32, elevation32);

/** Coarse cell index nearest to (lat, lon) in degrees. */
function cellAt(r: OceanCurrentsResult, latDeg: number, lonDeg: number): number {
  const s = r.shape;
  const j = Math.floor((latDeg / DEG + s.maxLat) / s.dLat);
  const i = Math.floor((lonDeg / DEG + Math.PI) / s.dLon);
  return j * s.lonCells + ((i + s.lonCells) % s.lonCells);
}

/**
 * Circulation (m^2/s) counter-clockwise (seen from above) around the lat/lon rectangle: > 0 for a
 * counter-clockwise gyre, < 0 for a clockwise one.
 */
function circulation(
  r: OceanCurrentsResult,
  lat0: number,
  lat1: number,
  lon0: number,
  lon1: number,
): number {
  const s = r.shape;
  const R = 6.371e6;
  let g = 0;
  const dx = (lat: number): number => R * Math.cos(lat / DEG) * s.dLon;
  const dy = R * s.dLat;
  const step = s.dLon * DEG;
  for (let lon = lon0; lon <= lon1; lon += step) {
    g += (r.east[cellAt(r, lat0, lon)] as number) * dx(lat0);
    g -= (r.east[cellAt(r, lat1, lon)] as number) * dx(lat1);
  }
  for (let lat = lat0; lat <= lat1; lat += s.dLat * DEG) {
    g += (r.north[cellAt(r, lat, lon1)] as number) * dy;
    g -= (r.north[cellAt(r, lat, lon0)] as number) * dy;
  }
  return g;
}

describe('wind stress', () => {
  it('follows the wind bands: easterly trades, westerlies, polar easterlies', () => {
    expect(windStress(10 / DEG)[0]).toBeLessThan(-0.03);
    expect(windStress(45 / DEG)[0]).toBeGreaterThan(0.05);
    expect(windStress(-45 / DEG)[0]).toBeGreaterThan(0.05);
    expect(windStress(75 / DEG)[0]).toBeLessThan(0);
  });
});

describe('wind-driven circulation (aquaplanet with continents)', () => {
  it('subtropical gyres turn clockwise in the north and counter-clockwise in the south', () => {
    // Both basins (the second wraps around lon 180; cellAt wraps longitudes).
    for (const [lon0, lon1] of [
      [5, 115],
      [155, 325],
    ] as const) {
      const north = circulation(coarse, 15, 40, lon0, lon1);
      const south = circulation(coarse, -40, -15, lon0, lon1);
      expect(north, `north ${lon0}..${lon1}`).toBeLessThan(0);
      expect(south, `south ${lon0}..${lon1}`).toBeGreaterThan(0);
    }
    // The same on the planet-grid fixture (mask binned from the planet's elevation).
    expect(circulation(planet.coarse, 15, 40, 5, 115)).toBeLessThan(0);
    expect(circulation(planet.coarse, -40, -15, 5, 115)).toBeGreaterThan(0);
  });

  it('squeezes the return flow into a fast western boundary current', () => {
    for (const [lat, sign] of [
      [30, 1],
      [-30, -1],
    ] as const) {
      // Western edge of the basin east of continent A (its coast at lon 0) vs the interior.
      const west = sign * (coarse.north[cellAt(coarse, lat, 2)] as number);
      const interior = sign * (coarse.north[cellAt(coarse, lat, 60)] as number);
      expect(west, `lat ${lat}`).toBeGreaterThan(0.2);
      expect(interior, `lat ${lat}`).toBeLessThan(0);
      expect(west).toBeGreaterThan(4 * Math.abs(interior));
    }
  });

  it('drives westward equatorial currents', () => {
    let u = 0;
    let k = 0;
    for (let lon = 5; lon < 115; lon += 5) {
      u += coarse.east[cellAt(coarse, 0.5, lon)] as number;
      k++;
    }
    expect(u / k).toBeLessThan(-0.1);
  });

  it('has no flow on land, bounded speeds and finite values', () => {
    const mask = coarseFixture();
    for (let c = 0; c < mask.length; c++) {
      const sp = Math.hypot(coarse.east[c] as number, coarse.north[c] as number);
      expect(Number.isFinite(sp)).toBe(true);
      expect(sp).toBeLessThanOrEqual(P.maxSpeed + 1e-6);
      if (!mask[c]) expect(sp).toBe(0);
      expect(Number.isFinite(coarse.sstAnomaly[c] as number)).toBe(true);
    }
  });

  it('is deterministic', () => {
    const again = solveOceanCurrents(coarseFixture());
    expect(again.psi).toEqual(coarse.psi);
    expect(again.sstAnomaly).toEqual(coarse.sstAnomaly);
  });
});

describe('sea-surface temperature anomaly', () => {
  it('is warm along western boundary currents and cold where the coast upwells', () => {
    for (const lat of [30, -30]) {
      expect(coarse.sstAnomaly[cellAt(coarse, lat, 2)] as number, `${lat}`).toBeGreaterThan(1);
    }
    for (const lat of [20, -20]) {
      // Ocean just west of continent A (its west coast at lon -30): eastern boundary, upwelling.
      const c = cellAt(coarse, lat, -32);
      expect(coarse.upwelling[c] as number, `${lat}`).toBeGreaterThan(0.25);
      expect(coarse.sstAnomaly[c] as number, `${lat}`).toBeLessThan(-2);
    }
  });

  it('spreads a few cells inland for the coastal air and is 0 deep inland', () => {
    // Land cell next to the cold west coast keeps part of the anomaly; the continent centre none.
    expect(coarse.sstAnomaly[cellAt(coarse, 20, -28)] as number).toBeLessThan(-0.5);
    expect(coarse.sstAnomaly[cellAt(coarse, 20, -15)] as number).toBe(0);
  });
});

describe('computeCurrents on the planet grid', () => {
  it('bins the ocean mask and writes per-cell fields (no current on land)', () => {
    const mask = coarseOceanMask(grid32, elevation32);
    expect(mask).toEqual(planet.coarseOcean);
    const share = mask.reduce((a, b) => a + b, 0) / mask.length;
    expect(share).toBeGreaterThan(0.8);
    expect(share).toBeLessThan(0.95);
    for (let c = 0; c < grid32.cellCount; c++) {
      if ((elevation32[c] as number) >= 0) {
        expect(planet.currentEast[c]).toBe(0);
        expect(planet.currentNorth[c]).toBe(0);
      }
      expect(Number.isFinite(planet.sstAnomaly[c] as number)).toBe(true);
    }
  });
});

describe('climate coupling', () => {
  const withCurrents = computeClimate(grid32, elevation32, undefined, undefined, planet.sstAnomaly);
  const without = computeClimate(grid32, elevation32);

  /** Mean over land cells of continent A within the lat band and lon range. */
  function coastMean(field: Float32Array, lat0: number, lat1: number, lo0: number, lo1: number) {
    let sum = 0;
    let k = 0;
    for (let c = 0; c < grid32.cellCount; c++) {
      if ((elevation32[c] as number) < 0) continue;
      const [la, lo] = latLonDeg(grid32, c);
      if (Math.abs(la) < lat0 || Math.abs(la) > lat1 || lo < lo0 || lo > lo1) continue;
      sum += field[c] as number;
      k++;
    }
    expect(k).toBeGreaterThan(4);
    return sum / k;
  }

  it('west coasts beside cold currents are drier than east coasts at the same latitude', () => {
    const p = withCurrents.precipitationAnnual;
    // Subtropics: offshore trades and cold upwelling on the west coast, onshore trades and a warm
    // boundary current on the east coast.
    expect(coastMean(p, 12, 30, -30, -24)).toBeLessThan(0.75 * coastMean(p, 12, 30, -6, 0));
    // The cold current sharpens it where onshore westerlies blow over it (25-40 degrees: dry,
    // cool west coasts): colder and drier than the same planet without currents.
    const west = coastMean(p, 25, 40, -30, -24);
    expect(west).toBeLessThan(0.85 * coastMean(without.precipitationAnnual, 25, 40, -30, -24));
    expect(coastMean(withCurrents.temperatureMean, 25, 40, -30, -24)).toBeLessThan(
      coastMean(without.temperatureMean, 25, 40, -30, -24) - 0.5,
    );
  });

  it('warms the east coasts beside the western boundary currents', () => {
    expect(coastMean(withCurrents.temperatureMean, 25, 40, -6, 0)).toBeGreaterThan(
      coastMean(without.temperatureMean, 25, 40, -6, 0) + 0.3,
    );
  });

  it('weights the anomaly by maritime exposure: the deep interior is unchanged', () => {
    const k = withCurrents.continentality;
    for (let c = 0; c < grid32.cellCount; c++) {
      if ((k[c] as number) > 0.999) {
        expect(withCurrents.temperatureMean[c]).toBeCloseTo(
          without.temperatureMean[c] as number,
          4,
        );
      }
    }
  });
});
