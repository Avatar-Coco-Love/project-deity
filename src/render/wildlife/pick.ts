/** Finding what was tapped among many small things (M3-08). Pure: plain numbers, no three.js. */

/** The camera a set of points is seen with: view rotation, projection scale and viewport. */
export interface PickView {
  /** Column-major 4 x 4 view matrix; only its rotation is used (points are camera-relative). */
  readonly view: ArrayLike<number>;
  /** Projection scales, `projectionMatrix[0]` and `[5]`. */
  readonly scaleX: number;
  readonly scaleY: number;
  /** Viewport in CSS pixels. */
  readonly width: number;
  readonly height: number;
}

/** Points to pick from: camera-relative position, half size, and the id of the group each is in. */
export interface PickPoints {
  count: number;
  /** x, y, z, half size, all in the same unit; the size adds to the tolerance. */
  data: Float32Array;
  ids: Int32Array;
}

export function createPickPoints(): PickPoints {
  return { count: 0, data: new Float32Array(4 * 64), ids: new Int32Array(64) };
}

/** Appends a point (the arrays grow by doubling). */
export function addPickPoint(
  p: PickPoints,
  x: number,
  y: number,
  z: number,
  half: number,
  id: number,
): void {
  if (p.count === p.ids.length) {
    const data = new Float32Array(2 * p.data.length);
    data.set(p.data);
    const ids = new Int32Array(2 * p.ids.length);
    ids.set(p.ids);
    p.data = data;
    p.ids = ids;
  }
  p.data[4 * p.count] = x;
  p.data[4 * p.count + 1] = y;
  p.data[4 * p.count + 2] = z;
  p.data[4 * p.count + 3] = half;
  p.ids[p.count++] = id;
}

/** Something the finger may mean, and how far (CSS px) from it the finger is; below 0 on its body. */
export interface Picked {
  readonly id: number;
  readonly px: number;
}

/**
 * The group with a point nearest to the pixel (`px`, `py`), or null if none is within
 * `tolerancePx` of it (plus the point's own size on screen). Points farther from the camera than
 * `maxDistance` are behind the ground and not picked, nor are groups that `accept` refuses.
 */
export function pickNearest(
  points: PickPoints,
  v: PickView,
  px: number,
  py: number,
  tolerancePx: number,
  maxDistance = Infinity,
  accept: (id: number) => boolean = () => true,
): Picked | null {
  const m = v.view;
  const fx = 0.5 * v.width * v.scaleX;
  const fy = 0.5 * v.height * v.scaleY;
  let best: number | null = null;
  let bestD = tolerancePx;
  for (let i = 0; i < points.count; i++) {
    const x = points.data[4 * i] as number;
    const y = points.data[4 * i + 1] as number;
    const z = points.data[4 * i + 2] as number;
    const depth = -((m[2] as number) * x + (m[6] as number) * y + (m[10] as number) * z);
    if (depth <= 0 || Math.sqrt(x * x + y * y + z * z) > maxDistance) continue;
    const sx =
      0.5 * v.width +
      ((m[0] as number) * x + (m[4] as number) * y + (m[8] as number) * z) * (fx / depth);
    const sy =
      0.5 * v.height -
      ((m[1] as number) * x + (m[5] as number) * y + (m[9] as number) * z) * (fy / depth);
    const d = Math.hypot(sx - px, sy - py) - (points.data[4 * i + 3] as number) * (fx / depth);
    if (d < bestD && accept(points.ids[i] as number)) {
      bestD = d;
      best = points.ids[i] as number;
    }
  }
  return best === null ? null : { id: best, px: bestD };
}
