/**
 * Fluvial erosion and hillslope diffusion on the planet grid. Both modify `elevation` in place and
 * never raise total land volume (sum of elevation x area over land): stream power only lowers,
 * diffusion only moves material between land cells. Neither touches ocean cells nor lowers land
 * below sea level 0, so no accidental new seas appear.
 */

import type { PlanetGrid } from '../../planetGrid';
import { cellDistanceM } from './geometry';
import { NO_LAKE } from './lakes';

export interface StreamPowerParams {
  /**
   * Erodibility x time step per pass, for discharge A in km^2 and distances in metres
   * (units m^(1-2m) per pass with A^m in km^(2m)).
   */
  readonly k: number;
  /** Discharge exponent m (slope exponent n is 1). */
  readonly m: number;
  /**
   * Channel threshold: cells with less discharge (km^2) are hillslopes and are not eroded by
   * stream power (diffusion still acts on them). 0 erodes everywhere.
   */
  readonly minDischarge: number;
}

/**
 * One implicit stream-power step, E = K A^m S (n = 1), solved downstream-first as in Braun &
 * Willett (2013): `h' = (h + F * h'_r) / (1 + F)` with `F = K A^m / distance(c, r)`, where `h'_r`
 * is the receiver's already updated height (sea level 0 for ocean receivers, the water level for
 * lake receivers). Unconditionally stable, never lowers a cell below its receiver's base, never
 * raises anything. Lake cells and hillslopes (discharge below `minDischarge`) are not eroded.
 *
 * `downstreamFirst` must list land cells with every receiver before its donors (the flood order).
 */
export function streamPowerErode(
  grid: PlanetGrid,
  elevation: Float32Array,
  flowTo: Int32Array,
  discharge: Float32Array,
  lakeId: Int32Array,
  lakeLevel: Float32Array,
  downstreamFirst: Int32Array,
  params: StreamPowerParams,
): void {
  const { k, m, minDischarge } = params;
  for (let o = 0; o < downstreamFirst.length; o++) {
    const c = downstreamFirst[o] as number;
    if (lakeId[c] !== NO_LAKE) continue;
    const a = discharge[c] as number;
    if (a < minDischarge) continue;
    const r = flowTo[c] as number;
    if (r < 0) continue;
    const er = elevation[r] as number;
    const base = er < 0 ? 0 : lakeId[r] !== NO_LAKE ? (lakeLevel[r] as number) : er;
    const h = elevation[c] as number;
    if (!(h > base)) continue;
    const f = (k * Math.pow(a, m)) / cellDistanceM(grid, c, r);
    elevation[c] = (h + f * base) / (1 + f);
  }
}

/**
 * `iterations` explicit steps of linear hillslope diffusion between neighbouring **land** cells
 * (ocean cells neither give nor take). The exchange between two cells is
 * `rate * (h_b - h_a) * min(area_a, area_b)` volume units, antisymmetric, so land volume is
 * conserved (up to float32 rounding) and each new height is a convex combination of old ones
 * (stable for `rate <= 1/8`), so land never drops below sea level. Acts as simple deposition:
 * material moves from ridges and banks into valley floors and pits.
 */
export function diffuseLand(
  grid: PlanetGrid,
  elevation: Float32Array,
  rate: number,
  iterations: number,
): void {
  if (!(rate > 0) || iterations <= 0) return;
  if (rate > 0.125) throw new RangeError(`diffusion rate ${rate} > 1/8 is unstable`);
  const { cellCount, neighbours, areas } = grid;
  const h = Float64Array.from(elevation);
  const next = new Float64Array(cellCount);
  for (let it = 0; it < iterations; it++) {
    for (let c = 0; c < cellCount; c++) {
      const hc = h[c] as number;
      if (hc < 0) {
        next[c] = hc;
        continue;
      }
      const ac = areas[c] as number;
      let delta = 0;
      for (let s = 0; s < 8; s++) {
        const nb = neighbours[c * 8 + s] as number;
        if (nb < 0) continue;
        const hn = h[nb] as number;
        if (hn < 0) continue;
        const an = areas[nb] as number;
        delta += (hn - hc) * (an < ac ? an / ac : 1);
      }
      next[c] = hc + rate * delta;
    }
    h.set(next);
  }
  for (let c = 0; c < cellCount; c++) elevation[c] = h[c] as number;
}
