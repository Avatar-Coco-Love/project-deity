/** Season blending of 4 season-centre fields (M2-10), as the M2-08 terrain shader does it. */

import { seasonBlendWeights } from '../../shared/solar';

const W = [0, 0, 0, 0];

/**
 * Writes the blend of the four season-centre fields (`Season` order) at `yearFraction` into
 * `out` (linear between the two nearest season centres, `seasonBlendWeights`).
 */
export function seasonFieldBlend(
  fields: readonly [Float32Array, Float32Array, Float32Array, Float32Array],
  yearFraction: number,
  out: Float32Array,
): Float32Array {
  seasonBlendWeights(yearFraction, W);
  const [a, b, c, d] = fields;
  const [wa, wb, wc, wd] = W as [number, number, number, number];
  for (let i = 0; i < out.length; i++) {
    out[i] =
      wa * (a[i] as number) + wb * (b[i] as number) + wc * (c[i] as number) + wd * (d[i] as number);
  }
  return out;
}
