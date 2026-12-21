/**
 * Wind-driven surface currents and the sea-surface temperature anomaly on a coarse
 * latitude-longitude ocean grid (M3-03). Pure and deterministic (no randomness at all), typed
 * arrays only.
 *
 * - **Circulation**: Stommel's barotropic model on the sphere, `r lap(psi) + beta d(psi)/dx -
 *   damping psi = curl(tau) / (rho H)`, with the wind stress of the M2-06 prevailing winds,
 *   `psi = 0` on land and at the polar walls, and the beta term differenced upwind (toward the
 *   east) so the Sverdrup interior is integrated from the eastern coasts and the return flow is
 *   squeezed into a western boundary current (Gulf Stream, Kuroshio). Subtropical gyres turn
 *   clockwise in the north and counter-clockwise in the south; plus a direct wind drift along the
 *   equator (equatorial currents).
 * - **SST**: steady advection by the currents with relaxation toward the latitude's temperature
 *   (`relaxDays`) plus coastal upwelling (offshore Ekman transport) as a cold source; the anomaly
 *   is the deviation from the latitude's temperature, spread a few cells inland for coastal air.
 *
 * Grid layout: cell `(i, j)` at index `j * lonCells + i`, longitude `-pi + (i + 0.5) dLon`
 * (shared conventions: 0 along +Z, eastward), latitude `-maxLat + (j + 0.5) dLat`.
 * See docs/ARCHITECTURE.md, "Ocean currents".
 */

import { smoothstep } from '../../../shared/math';
import { SEASON_CENTRE_YEAR_FRACTIONS, declinationAt } from '../../../shared/solar';
import { DEFAULT_CLIMATE_PARAMS, type ClimateParams } from '../climate/params';
import { annualMeanInsolation, annualTemperatureFromInsolation } from '../climate/temperature';
import { prevailingWind } from '../climate/wind';
import { type LatLonGridShape, columnLongitude, latLonGridShape, rowLatitude } from '../latLonGrid';
import {
  type CurrentsParams,
  DEFAULT_CURRENTS_PARAMS,
  EARTH_OMEGA,
  EARTH_RADIUS_M,
} from './params';

/** Coarse latitude-longitude ocean grid geometry (the shared {@link LatLonGridShape}). */
export type OceanGridShape = LatLonGridShape;

/** The grid shape of `params`. */
export function oceanGridShape(params: CurrentsParams = DEFAULT_CURRENTS_PARAMS): OceanGridShape {
  return latLonGridShape(params.lonCells, params.latCells, params.maxLatDeg);
}

export { columnLongitude, rowLatitude };

/**
 * Seasonal surface winds on the ocean grid (M3-15, e.g. `CoarseWinds` of the `winds` stage):
 * per season (`Season` order) the wind toward east / north (m/s) at every coarse cell centre.
 */
export interface SeasonalGridWinds {
  readonly east: readonly Float32Array[];
  readonly north: readonly Float32Array[];
}

/**
 * The M2-06 prevailing wind bands (shifted with the thermal equator per season) on the ocean
 * grid: the winds of an all-ocean planet, used when no pressure-driven winds are given.
 */
export function bandGridWinds(
  shape: OceanGridShape,
  climate: ClimateParams = DEFAULT_CLIMATE_PARAMS,
): SeasonalGridWinds {
  const { lonCells: ni, latCells: nj } = shape;
  const east: Float32Array[] = [];
  const north: Float32Array[] = [];
  const w = [0, 0];
  for (let s = 0; s < 4; s++) {
    const shift =
      climate.bandShift *
      declinationAt((SEASON_CENTRE_YEAR_FRACTIONS[s] as number) - climate.bandShiftLag);
    const e = new Float32Array(ni * nj);
    const n = new Float32Array(ni * nj);
    for (let j = 0; j < nj; j++) {
      prevailingWind(((rowLatitude(shape, j) - shift) * 180) / Math.PI, w);
      e.fill(w[0] as number, j * ni, (j + 1) * ni);
      n.fill(w[1] as number, j * ni, (j + 1) * ni);
    }
    east.push(e);
    north.push(n);
  }
  return { east, north };
}

/** Result of {@link solveOceanCurrents}; arrays are per coarse cell (`j * lonCells + i`). */
export interface OceanCurrentsResult {
  readonly shape: OceanGridShape;
  /** Streamfunction (m^2/s; 0 on land): positive = clockwise flow around a maximum. */
  readonly psi: Float64Array;
  /** Surface current toward the east / north (m/s), 0 on land. */
  readonly east: Float32Array;
  readonly north: Float32Array;
  /** Coastal upwelling strength in [0, 1] (0 off the coast and on land). */
  readonly upwelling: Float32Array;
  /**
   * Sea-surface temperature anomaly (C) against the latitude's temperature on ocean cells; on
   * land the anomaly of the nearby sea fading inland (`landReachCells`, `landKeep`), else 0.
   */
  readonly sstAnomaly: Float32Array;
}

/**
 * Annual-mean wind stress (N/m^2, toward east / north) at latitude `lat` (radians): the mean over
 * the 4 seasons of `airDrag x |U| U` with the M2-06 prevailing wind bands shifted with the
 * thermal equator.
 */
export function windStress(
  lat: number,
  params: CurrentsParams = DEFAULT_CURRENTS_PARAMS,
  climate: ClimateParams = DEFAULT_CLIMATE_PARAMS,
  out: Float64Array | number[] = [0, 0],
): Float64Array | number[] {
  const w = [0, 0];
  let tx = 0;
  let ty = 0;
  for (let s = 0; s < 4; s++) {
    const shift =
      climate.bandShift *
      declinationAt((SEASON_CENTRE_YEAR_FRACTIONS[s] as number) - climate.bandShiftLag);
    prevailingWind(((lat - shift) * 180) / Math.PI, w);
    const u = w[0] as number;
    const v = w[1] as number;
    const speed = Math.sqrt(u * u + v * v);
    tx += params.airDrag * speed * u;
    ty += params.airDrag * speed * v;
  }
  out[0] = tx / 4;
  out[1] = ty / 4;
  return out;
}

/**
 * Solves the currents and the SST anomaly over the coarse `ocean` mask (1 = ocean, per cell,
 * length `lonCells x latCells` of `params`), driven by the seasonal `winds` on the same grid
 * (M3-15; default: the M2-06 bands, {@link bandGridWinds}). The wind stress is the mean over
 * the seasons of `airDrag x |U| U` per cell; its curl
 * `(1 / (R cos lat)) (d tau_n / d lon - d (tau_e cos lat) / d lat)` by central differences.
 */
export function solveOceanCurrents(
  ocean: Uint8Array,
  params: CurrentsParams = DEFAULT_CURRENTS_PARAMS,
  climate: ClimateParams = DEFAULT_CLIMATE_PARAMS,
  winds: SeasonalGridWinds | null = null,
): OceanCurrentsResult {
  const shape = oceanGridShape(params);
  const { lonCells: ni, latCells: nj, dLon, dLat } = shape;
  const count = ni * nj;
  if (ocean.length !== count) throw new Error('ocean mask length does not match the grid');
  const w = winds ?? bandGridWinds(shape, climate);
  for (let s = 0; s < 4; s++) {
    if (
      (w.east[s] as Float32Array).length !== count ||
      (w.north[s] as Float32Array).length !== count
    ) {
      throw new Error('wind grid does not match the ocean grid');
    }
  }
  const R = EARTH_RADIUS_M;
  const twoOmega = 2 * EARTH_OMEGA;

  // Per-row geometry; per-cell wind stress (seasonal mean), annual-mean zonal wind and forcing.
  const lat = new Float64Array(nj);
  const cosC = new Float64Array(nj);
  const cosN = new Float64Array(nj);
  const cosS = new Float64Array(nj);
  const t0 = new Float64Array(nj);
  for (let j = 0; j < nj; j++) {
    const phi = rowLatitude(shape, j);
    lat[j] = phi;
    cosC[j] = Math.cos(phi);
    cosN[j] = Math.cos(phi + dLat / 2);
    cosS[j] = Math.cos(phi - dLat / 2);
    t0[j] = annualTemperatureFromInsolation(annualMeanInsolation(phi));
  }
  const tauE = new Float64Array(count);
  const tauN = new Float64Array(count);
  const windE = new Float64Array(count);
  for (let s = 0; s < 4; s++) {
    const es = w.east[s] as Float32Array;
    const ns = w.north[s] as Float32Array;
    for (let c = 0; c < count; c++) {
      const u = es[c] as number;
      const v = ns[c] as number;
      const k = (params.airDrag * Math.sqrt(u * u + v * v)) / 4;
      tauE[c] = (tauE[c] as number) + k * u;
      tauN[c] = (tauN[c] as number) + k * v;
      windE[c] = (windE[c] as number) + u / 4;
    }
  }
  // The equation is multiplied by R^2, so the forcing is R^2 curl / (rho H).
  const forcing = new Float64Array(count);
  for (let j = 0; j < nj; j++) {
    const jn = Math.min(nj - 1, j + 1);
    const js = Math.max(0, j - 1);
    const cc = cosC[j] as number;
    const cn = Math.cos(lat[jn] as number);
    const cs = Math.cos(lat[js] as number);
    for (let i = 0; i < ni; i++) {
      const c = j * ni + i;
      const dTauN =
        ((tauN[j * ni + ((i + 1) % ni)] as number) -
          (tauN[j * ni + ((i - 1 + ni) % ni)] as number)) /
        (2 * dLon);
      const dTauE =
        ((tauE[jn * ni + i] as number) * cn - (tauE[js * ni + i] as number) * cs) /
        ((jn - js) * dLat);
      const curl = (dTauN - dTauE) / (R * cc);
      forcing[c] = (R * R * curl) / (params.waterDensity * params.layerDepthM);
    }
  }

  // Streamfunction: column line relaxation. Each column (all rows of one longitude) is solved
  // exactly (tridiagonal: the meridional friction), columns sweep westward so the upwind beta
  // term integrates from the eastern coasts within one sweep; land and walls are psi = 0.
  const psi = new Float64Array(count);
  const r = params.friction;
  const beta = twoOmega / dLon;
  const damp = params.channelDamping * twoOmega;
  const ax = new Float64Array(nj);
  const aN = new Float64Array(nj);
  const aS = new Float64Array(nj);
  const diag = new Float64Array(nj);
  for (let j = 0; j < nj; j++) {
    const cc = cosC[j] as number;
    ax[j] = r / (cc * cc * dLon * dLon);
    aN[j] = (r * (cosN[j] as number)) / (cc * dLat * dLat);
    aS[j] = (r * (cosS[j] as number)) / (cc * dLat * dLat);
    diag[j] = (aN[j] as number) + (aS[j] as number) + 2 * (ax[j] as number) + beta + damp;
  }
  const cp = new Float64Array(nj);
  const dp = new Float64Array(nj);
  // Row aggregation (a two-level correction): the zonal-mean mode of open channels (no
  // meridional coast, e.g. around a pole) is only damped weakly per sweep, so after every sweep a
  // uniform correction per row is solved from the row sums of the residual (Galerkin aggregate,
  // tridiagonal in j).
  const aggLo = new Float64Array(nj);
  const aggUp = new Float64Array(nj);
  const aggDiag = new Float64Array(nj);
  for (let j = 0; j < nj; j++) {
    const a = ax[j] as number;
    let lo = 0;
    let upv = 0;
    let d = 0;
    for (let i = 0; i < ni; i++) {
      const c = j * ni + i;
      if (!ocean[c]) continue;
      d += diag[j] as number;
      if (ocean[j * ni + (i === ni - 1 ? 0 : i + 1)]) d -= a + beta;
      if (ocean[j * ni + (i === 0 ? ni - 1 : i - 1)]) d -= a;
      if (j > 0 && ocean[c - ni]) lo -= aS[j] as number;
      if (j < nj - 1 && ocean[c + ni]) upv -= aN[j] as number;
    }
    aggLo[j] = lo;
    aggUp[j] = upv;
    aggDiag[j] = d;
  }
  const rowRes = new Float64Array(nj);
  const delta = new Float64Array(nj);
  for (let sweep = 0; sweep < params.solveSweeps; sweep++) {
    for (let i = ni - 1; i >= 0; i--) {
      const ie = i === ni - 1 ? 0 : i + 1;
      const iw = i === 0 ? ni - 1 : i - 1;
      // Thomas algorithm: -aS psi[j-1] + diag psi[j] - aN psi[j+1] = rhs (land: psi = 0).
      for (let j = 0; j < nj; j++) {
        const c = j * ni + i;
        let lo = 0;
        let up = 0;
        let d = 1;
        let rhs = 0;
        if (ocean[c]) {
          const a = ax[j] as number;
          lo = j > 0 && ocean[c - ni] ? -(aS[j] as number) : 0;
          up = j < nj - 1 && ocean[c + ni] ? -(aN[j] as number) : 0;
          d = diag[j] as number;
          rhs =
            (a + beta) * (psi[j * ni + ie] as number) +
            a * (psi[j * ni + iw] as number) -
            (forcing[c] as number);
        }
        const m = j > 0 ? d - lo * (cp[j - 1] as number) : d;
        cp[j] = up / m;
        dp[j] = (rhs - (j > 0 ? lo * (dp[j - 1] as number) : 0)) / m;
      }
      for (let j = nj - 1; j >= 0; j--) {
        const v =
          (dp[j] as number) -
          (j < nj - 1 ? (cp[j] as number) * (psi[(j + 1) * ni + i] as number) : 0);
        const k = j * ni + i;
        psi[k] = ocean[k]
          ? (psi[k] as number) + params.overRelaxation * (v - (psi[k] as number))
          : 0;
      }
    }
    // Residual row sums, then the aggregated tridiagonal solve and the correction.
    for (let j = 0; j < nj; j++) {
      const a = ax[j] as number;
      let sum = 0;
      for (let i = 0; i < ni; i++) {
        const c = j * ni + i;
        if (!ocean[c]) continue;
        const pe = psi[j * ni + (i === ni - 1 ? 0 : i + 1)] as number;
        const pw = psi[j * ni + (i === 0 ? ni - 1 : i - 1)] as number;
        const pn = j < nj - 1 ? (psi[c + ni] as number) : 0;
        const ps = j > 0 ? (psi[c - ni] as number) : 0;
        sum +=
          -(forcing[c] as number) -
          ((diag[j] as number) * (psi[c] as number) -
            (aN[j] as number) * pn -
            (aS[j] as number) * ps -
            (a + beta) * pe -
            a * pw);
      }
      rowRes[j] = sum;
    }
    for (let j = 0; j < nj; j++) {
      const d = aggDiag[j] as number;
      if (d === 0) {
        cp[j] = 0;
        dp[j] = 0;
        continue;
      }
      const lo = j > 0 ? (aggLo[j] as number) : 0;
      const m = d - lo * (j > 0 ? (cp[j - 1] as number) : 0);
      cp[j] = (aggUp[j] as number) / m;
      dp[j] = ((rowRes[j] as number) - lo * (j > 0 ? (dp[j - 1] as number) : 0)) / m;
    }
    for (let j = nj - 1; j >= 0; j--) {
      delta[j] =
        (dp[j] as number) - (j < nj - 1 ? (cp[j] as number) * (delta[j + 1] as number) : 0);
      const dj = delta[j] as number;
      for (let i = 0; i < ni; i++) {
        const c = j * ni + i;
        if (ocean[c]) psi[c] = (psi[c] as number) + dj;
      }
    }
  }

  // Velocities: u = -(1/R) d(psi)/d(phi), v = (1 / (R cos phi)) d(psi)/d(lambda), plus the
  // equatorial wind drift; no flow into land or the polar walls; capped.
  const east = new Float32Array(count);
  const north = new Float32Array(count);
  const isOcean = (i: number, j: number): boolean =>
    j >= 0 && j < nj && ocean[j * ni + ((i + ni) % ni)] === 1;
  const psiAt = (i: number, j: number): number =>
    j >= 0 && j < nj ? (psi[j * ni + ((i + ni) % ni)] as number) : 0;
  for (let j = 0; j < nj; j++) {
    const phi = lat[j] as number;
    const latDeg = (phi * 180) / Math.PI;
    const g = latDeg / params.equatorialDriftWidthDeg;
    const drift = params.equatorialDrift * Math.exp(-0.5 * g * g);
    for (let i = 0; i < ni; i++) {
      const c = j * ni + i;
      if (!ocean[c]) continue;
      let u = -(psiAt(i, j + 1) - psiAt(i, j - 1)) / (2 * R * dLat) + drift * (windE[c] as number);
      let v = (psiAt(i + 1, j) - psiAt(i - 1, j)) / (2 * R * (cosC[j] as number) * dLon);
      if ((u > 0 && !isOcean(i + 1, j)) || (u < 0 && !isOcean(i - 1, j))) u = 0;
      if ((v > 0 && !isOcean(i, j + 1)) || (v < 0 && !isOcean(i, j - 1))) v = 0;
      const speed = Math.sqrt(u * u + v * v);
      if (speed > params.maxSpeed) {
        u *= params.maxSpeed / speed;
        v *= params.maxSpeed / speed;
      }
      east[c] = u;
      north[c] = v;
    }
  }

  // Coastal upwelling: offshore Ekman transport (to the right of the stress in the north, to the
  // left in the south) along the offshore normal (away from the land neighbours).
  const upwelling = new Float32Array(count);
  for (let j = 0; j < nj; j++) {
    const phi = lat[j] as number;
    const absDeg = Math.abs((phi * 180) / Math.PI);
    const latFade =
      smoothstep(params.upwellingMinLatDeg, params.upwellingFullLatDeg, absDeg) *
      (1 - smoothstep(params.upwellingFadeStartDeg, params.upwellingFadeEndDeg, absDeg));
    if (latFade <= 0) continue;
    const s = phi < 0 ? -1 : 1;
    for (let i = 0; i < ni; i++) {
      const c = j * ni + i;
      if (!ocean[c]) continue;
      const mx = s * (tauN[c] as number);
      const my = -s * (tauE[c] as number);
      let nx = 0;
      let ny = 0;
      if (!isOcean(i + 1, j)) nx -= 1;
      if (!isOcean(i - 1, j)) nx += 1;
      if (j < nj - 1 && !isOcean(i, j + 1)) ny -= 1;
      if (j > 0 && !isOcean(i, j - 1)) ny += 1;
      const len = Math.sqrt(nx * nx + ny * ny);
      if (len === 0) continue;
      const offshore = (mx * nx + my * ny) / len;
      const w = Math.min(1, Math.max(0, offshore / params.upwellingStress));
      upwelling[c] = w * latFade;
    }
  }

  // SST: upwind advection with relaxation toward the latitude's temperature (minus upwelling).
  const relax = 1 / (params.relaxDays * 86400);
  const sst = new Float64Array(count);
  // The upwind stencil is fixed: per ocean cell the upstream x / y neighbours (-1 = none: land,
  // a wall or no flow), their weights |u| / dx, |v| / dy, the relaxation target term and the
  // inverse of the diagonal.
  const upX = new Int32Array(count).fill(-1);
  const upY = new Int32Array(count).fill(-1);
  const wX = new Float64Array(count);
  const wY = new Float64Array(count);
  const rhs = new Float64Array(count);
  const inv = new Float64Array(count);
  for (let j = 0; j < nj; j++) {
    const dx = R * (cosC[j] as number) * dLon;
    const dy = R * dLat;
    const target0 = t0[j] as number;
    for (let i = 0; i < ni; i++) {
      const c = j * ni + i;
      sst[c] = target0;
      if (!ocean[c]) continue;
      const u = east[c] as number;
      const v = north[c] as number;
      let den = relax;
      rhs[c] = relax * (target0 - params.upwellingCoolC * (upwelling[c] as number));
      if (u !== 0) {
        const ux = u > 0 ? (i === 0 ? ni - 1 : i - 1) : i === ni - 1 ? 0 : i + 1;
        const m = j * ni + ux;
        if (ocean[m]) {
          upX[c] = m;
          wX[c] = Math.abs(u) / dx;
          den += wX[c] as number;
        }
      }
      const uy = v > 0 ? j - 1 : j + 1;
      if (v !== 0 && uy >= 0 && uy < nj && ocean[uy * ni + i]) {
        upY[c] = uy * ni + i;
        wY[c] = Math.abs(v) / dy;
        den += wY[c] as number;
      }
      inv[c] = 1 / den;
    }
  }
  for (let sweep = 0; sweep < params.sstSweeps; sweep++) {
    const up = (sweep & 1) === 0;
    const west = (sweep & 2) === 0;
    for (let jj = 0; jj < nj; jj++) {
      const j = up ? jj : nj - 1 - jj;
      for (let k = 0; k < ni; k++) {
        const c = j * ni + (west ? ni - 1 - k : k);
        if (!ocean[c]) continue;
        const mx = upX[c] as number;
        const my = upY[c] as number;
        let num = rhs[c] as number;
        if (mx >= 0) num += (wX[c] as number) * (sst[mx] as number);
        if (my >= 0) num += (wY[c] as number) * (sst[my] as number);
        sst[c] = num * (inv[c] as number);
      }
    }
  }

  // Anomaly, then spread inland (coastal air).
  const sstAnomaly = new Float32Array(count);
  const filled = new Uint8Array(count);
  for (let j = 0; j < nj; j++) {
    for (let i = 0; i < ni; i++) {
      const c = j * ni + i;
      if (!ocean[c]) continue;
      sstAnomaly[c] = (sst[c] as number) - (t0[j] as number);
      filled[c] = 1;
    }
  }
  const next = new Float32Array(count);
  const nextFilled = new Uint8Array(count);
  for (let pass = 0; pass < params.landReachCells; pass++) {
    next.set(sstAnomaly);
    nextFilled.set(filled);
    for (let j = 0; j < nj; j++) {
      for (let i = 0; i < ni; i++) {
        const c = j * ni + i;
        if (filled[c]) continue;
        let sum = 0;
        let k = 0;
        const add = (ii: number, jjj: number): void => {
          if (jjj < 0 || jjj >= nj) return;
          const m = jjj * ni + ((ii + ni) % ni);
          if (!filled[m]) return;
          sum += sstAnomaly[m] as number;
          k++;
        };
        add(i + 1, j);
        add(i - 1, j);
        add(i, j + 1);
        add(i, j - 1);
        if (k === 0) continue;
        next[c] = (params.landKeep * sum) / k;
        nextFilled[c] = 1;
      }
    }
    sstAnomaly.set(next);
    filled.set(nextFilled);
  }

  return { shape, psi, east, north, upwelling, sstAnomaly };
}
