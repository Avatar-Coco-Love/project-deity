import { SEASON_CENTRE_YEAR_FRACTIONS } from '../../../src/shared/solar';
import type { WeatherPlanetInputs } from '../../../src/sim/weather/climate';
import { DEFAULT_WEATHER_PARAMS, type WeatherParams } from '../../../src/sim/weather/params';
import { runHydrology } from '../../../src/world/planet/hydrology';
import { createPlanetGrid } from '../../../src/world/planetGrid';

/** Small weather grid for fast tests (planet grid 32 -> weather grid 16). */
export const TEST_PARAMS: WeatherParams = { ...DEFAULT_WEATHER_PARAMS, gridN: 16 };

export interface SyntheticOptions {
  /** Added to every temperature (C), e.g. -40 for a frozen planet. */
  readonly temperatureOffset?: number;
}

/**
 * Synthetic planet inputs on a planet grid of n = 32: two dome continents (hydrology run on them
 * for real flow routing and rivers), zonal Earth-like temperatures with seasons, and zonal
 * precipitation (ITCZ + storm tracks).
 */
export function syntheticPlanet(options: SyntheticOptions = {}): WeatherPlanetInputs {
  const gridN = 32;
  const grid = createPlanetGrid(gridN);
  const N = grid.cellCount;
  const elevation = new Float32Array(N);
  const bumps = [
    { lat: 0.35, lon: 0.2, r: 0.9 },
    { lat: -0.3, lon: 2.4, r: 0.7 },
  ];
  const lats = new Float64Array(N);
  for (let c = 0; c < N; c++) {
    const x = grid.centers[3 * c] as number;
    const y = grid.centers[3 * c + 1] as number;
    const z = grid.centers[3 * c + 2] as number;
    lats[c] = Math.asin(y);
    let e = -0.2;
    for (const b of bumps) {
      const bx = Math.cos(b.lat) * Math.sin(b.lon);
      const by = Math.sin(b.lat);
      const bz = Math.cos(b.lat) * Math.cos(b.lon);
      const ang = Math.acos(Math.min(1, x * bx + y * by + z * bz));
      e = Math.max(e, 0.6 * (1 - ang / b.r) - 0.05 + 0.03 * Math.sin(9 * x + 7 * z));
    }
    elevation[c] = e;
  }
  const hydro = runHydrology(grid, elevation);
  const off = options.temperatureOffset ?? 0;
  const temperature = SEASON_CENTRE_YEAR_FRACTIONS.map((f) => {
    const t = new Float32Array(N);
    for (let c = 0; c < N; c++) {
      const lat = lats[c] as number;
      t[c] = 28 - 45 * Math.sin(lat) ** 2 + 12 * Math.sin(lat) * Math.sin(2 * Math.PI * f) + off;
    }
    return t;
  }) as unknown as WeatherPlanetInputs['temperature'];
  const annual = new Float32Array(N);
  for (let c = 0; c < N; c++) {
    const d = ((lats[c] as number) * 180) / Math.PI;
    annual[c] =
      2000 * Math.exp(-((d / 12) ** 2)) + 800 * Math.exp(-(((Math.abs(d) - 50) / 10) ** 2)) + 150;
  }
  const precipitation = SEASON_CENTRE_YEAR_FRACTIONS.map((f) => {
    const p = new Float32Array(N);
    for (let c = 0; c < N; c++) {
      const s = 1 + 0.3 * Math.sin(lats[c] as number) * Math.sin(2 * Math.PI * f);
      p[c] = ((annual[c] as number) / 4) * s;
    }
    return p;
  }) as unknown as WeatherPlanetInputs['precipitation'];
  const precipitationAnnual = new Float32Array(N);
  for (let c = 0; c < N; c++) {
    let s = 0;
    for (const p of precipitation) s += p[c] as number;
    precipitationAnnual[c] = s;
  }
  return {
    gridN,
    areas: grid.areas,
    elevation,
    temperature,
    precipitation,
    precipitationAnnual,
    flowTo: hydro.flowTo,
    river: hydro.river,
  };
}
