/**
 * Prevailing surface wind bands (the upwind stencil used for moisture transport is in
 * `transport.ts`).
 * See docs/ARCHITECTURE.md, "Climate".
 */

import { declinationAt, SEASON_CENTRE_YEAR_FRACTIONS } from '../../../shared/solar';
import type { ClimateParams } from './params';

/** Latitude step (degrees) of the wind profile tables. */
const TABLE_STEP_DEG = 5;

/**
 * Zonal-mean surface wind toward the east (m/s) at |latitude| 0, 5, ..., 90 degrees from the
 * thermal equator (Earth-like): trade easterlies 0-28, westerlies 28-63 (peak ~45), polar
 * easterlies beyond. Zero crossings deliberately differ from those of {@link POLEWARD_WIND} so the
 * wind never vanishes away from the poles (every cell has an upwind direction).
 */
const EAST_WIND: readonly number[] = [
  -4.5, -5.5, -6.5, -6.5, -5.5, -2.5, 1, 4, 6.5, 8, 7.5, 5.5, 2.5, -0.5, -2.5, -3.5, -3, -2, -1,
];

/**
 * Zonal-mean surface wind toward the pole (m/s; northward in the north, southward in the south)
 * at |latitude| 0, 5, ..., 90: equatorward trades (Hadley cell), poleward in the Ferrel cell
 * (30-60), equatorward polar outflow.
 */
const POLEWARD_WIND: readonly number[] = [
  0, -1.5, -2.5, -2.5, -2, -1, 0, 0.8, 1.2, 1.2, 1, 0.5, 0, -0.6, -1, -1, -0.8, -0.4, 0,
];

function table(values: readonly number[], absDeg: number): number {
  const x = Math.min(90, absDeg) / TABLE_STEP_DEG;
  const i = Math.min(values.length - 2, Math.floor(x));
  const t = x - i;
  return (values[i] as number) * (1 - t) + (values[i + 1] as number) * t;
}

/**
 * Prevailing wind at a latitude (degrees) measured from the thermal equator: writes
 * `[east, north]` in m/s to `out`.
 */
export function prevailingWind(latDeg: number, out: Float64Array | number[]): void {
  const a = Math.abs(latDeg);
  out[0] = table(EAST_WIND, a);
  out[1] = (latDeg < 0 ? -1 : 1) * table(POLEWARD_WIND, a);
}

/**
 * Latitude shift (radians) of the thermal equator, wind bands and ITCZ in season `season`
 * (0..3, `sim/clock` Season order): `bandShift` times the solar declination `bandShiftLag` of a
 * year earlier (the atmosphere lags the sun).
 */
export function seasonBandShift(season: number, params: ClimateParams): number {
  const f = (SEASON_CENTRE_YEAR_FRACTIONS[season] as number) - params.bandShiftLag;
  return params.bandShift * declinationAt(f);
}

/**
 * Fills `east`/`north` (m/s, tangent-plane components) with the prevailing wind of every cell,
 * with the bands shifted north by `shiftRad`. `lat` is the cell latitude in radians.
 */
export function computeWind(
  lat: Float64Array,
  shiftRad: number,
  east: Float32Array,
  north: Float32Array,
): void {
  const out = new Float64Array(2);
  const toDeg = 180 / Math.PI;
  for (let c = 0; c < lat.length; c++) {
    prevailingWind(((lat[c] as number) - shiftRad) * toDeg, out);
    east[c] = out[0] as number;
    north[c] = out[1] as number;
  }
}
