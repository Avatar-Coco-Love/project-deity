/**
 * Steady-state transport of a quantity along the upwind cell graph. Each cell's value is an
 * affine function of its upwind neighbour's: `m[c] = a[c] * m[up[c]] + b[c]` (decay / rain-out in
 * `a`, sources such as ocean evaporation in `b`). The graph has exactly one upwind pointer per
 * cell (a functional graph; zonal winds close it into loops around the planet), so the steady
 * state is solved by pointer doubling: after k rounds every cell holds the composition of the
 * 2^k maps upwind of it. Contributions from beyond 2^k steps upwind are dropped (taken as 0),
 * which is exact to within the product of 2^k decay factors. See docs/ARCHITECTURE.md, "Climate".
 */

/** Doubling rounds: 2^9 = 512 cells upwind (~4 times around the planet at n = 128). */
export const TRANSPORT_ROUNDS = 9;

/** Scratch buffers for {@link solveTransport}, reusable across calls of the same size. */
export interface TransportScratch {
  readonly a: Float64Array;
  readonly b: Float64Array;
  readonly a2: Float64Array;
  readonly b2: Float64Array;
  readonly p: Int32Array;
  readonly p2: Int32Array;
}

export function createTransportScratch(cellCount: number): TransportScratch {
  return {
    a: new Float64Array(cellCount),
    b: new Float64Array(cellCount),
    a2: new Float64Array(cellCount),
    b2: new Float64Array(cellCount),
    p: new Int32Array(cellCount),
    p2: new Int32Array(cellCount),
  };
}

/**
 * Solves `out[c] = a[c] * out[up[c]] + b[c]` for all cells (`a` in [0, 1]). `a`, `b` and `up` are
 * not modified. Allocation-free with a `scratch` of matching size.
 */
export function solveTransport(
  up: Int32Array,
  a: Float64Array,
  b: Float64Array,
  out: Float64Array,
  scratch: TransportScratch = createTransportScratch(up.length),
  rounds: number = TRANSPORT_ROUNDS,
): void {
  const n = up.length;
  let ca = scratch.a;
  let cb = scratch.b;
  let cp = scratch.p;
  let na = scratch.a2;
  let nb = scratch.b2;
  let np = scratch.p2;
  ca.set(a);
  cb.set(b);
  cp.set(up);
  for (let r = 0; r < rounds; r++) {
    for (let c = 0; c < n; c++) {
      const p = cp[c] as number;
      const ac = ca[c] as number;
      na[c] = ac * (ca[p] as number);
      nb[c] = ac * (cb[p] as number) + (cb[c] as number);
      np[c] = cp[p] as number;
    }
    [ca, na] = [na, ca];
    [cb, nb] = [nb, cb];
    [cp, np] = [np, cp];
  }
  out.set(cb);
}
