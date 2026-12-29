/**
 * Animals step aside for what stands or walks where they would be drawn (M5-68): huts, stores,
 * fires, effigies and people. Pure and without allocations; metres on the tangent axes of a group.
 * See docs/systems/wildlife.md, "Round huts and people".
 */

/** Numbers per foot in a list: a, b, radius. */
export const FOOT = 3;
/** Rounds over the feet: beside one hut an animal may touch the next. */
const PASSES = 4;

export interface Spot {
  a: number;
  b: number;
}

/**
 * Moves `p` out of the first `count` feet, each widened by `margin`, straight away from their
 * middles; the later ones have the last word. Where the animal wants to be (`wantA`, `wantB`) lies
 * behind a foot, it also slides round it by as much, on the shorter side, or on `side` (1, -1) if
 * both are as long.
 */
export function stepAside(
  p: Spot,
  feet: Float64Array,
  count: number,
  margin: number,
  wantA: number,
  wantB: number,
  side: number,
): void {
  for (let pass = 0; pass < PASSES; pass++) {
    let touched = false;
    for (let i = 0; i < count; i++) {
      const ca = feet[FOOT * i] as number;
      const cb = feet[FOOT * i + 1] as number;
      const r = (feet[FOOT * i + 2] as number) + margin;
      let na = p.a - ca;
      let nb = p.b - cb;
      const d2 = na * na + nb * nb;
      if (d2 >= r * r) continue;
      touched = true;
      const d = Math.sqrt(d2);
      if (d > 1e-6) {
        na /= d;
        nb /= d;
      } else {
        na = side;
        nb = 0;
      }
      const wa = wantA - ca;
      const wb = wantB - cb;
      if (pass === 0 && na * wa + nb * wb < 0) {
        const cross = na * wb - nb * wa;
        const way = Math.abs(cross) > 0.05 ? Math.sign(cross) : side;
        const slide = (way * (r - d)) / r;
        const ta = na - nb * slide;
        const tb = nb + na * slide;
        const l = Math.sqrt(ta * ta + tb * tb);
        na = ta / l;
        nb = tb / l;
      }
      // A hair more, so that rounding leaves it outside.
      p.a = ca + na * r * (1 + 1e-9);
      p.b = cb + nb * r * (1 + 1e-9);
    }
    if (!touched) return;
  }
}
