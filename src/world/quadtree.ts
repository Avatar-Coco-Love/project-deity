/**
 * Pure quadtree LOD selection for the cube-sphere (no three.js, no DOM): which chunks should be
 * drawn for a camera. See docs/ARCHITECTURE.md, "Rendering and camera" (LOD).
 *
 * Each of the 6 faces is a quadtree of {@link ChunkId}s. Every update starts from the 6 roots and
 * greedily splits the visible leaf with the largest screen-space error (projected size of one grid
 * cell, in CSS pixels) until no leaf wants to split or the leaf cap is reached. Hysteresis: a node
 * that was split in the previous selection stays split until its error drops below
 * `mergeErrorPx` (< `splitErrorPx`), so chunks do not flicker at a threshold. Chunks hidden behind
 * the planet (horizon) or outside the view cone are culled and never become leaves.
 */

import { chunkKey, type ChunkId } from '../shared/chunk';
import { FACES, faceUvToSphere } from '../shared/cubeSphere';

/**
 * Deepest lod the drawn planet's chunks reach (lod 6: ~1.4 degrees per chunk; the renderer's
 * `LOD_MAX_LEVEL`). Lives here so world code can band-limit terrain detail against the finest
 * vertex spacing (M3-13, `terrain.ts` `FINEST_VERTEX_SPACING`) without importing the renderer.
 */
export const DRAWN_MAX_LOD = 6;

/** Camera input to {@link LodSelector.select}. Plain numbers so it can cross a worker boundary. */
export interface LodView {
  /** Camera position, world units, planet-centered. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /**
   * Unit view direction. Optional: without it there is no view-cone culling (horizon culling
   * always applies).
   */
  readonly dirX?: number;
  readonly dirY?: number;
  readonly dirZ?: number;
  /** Vertical field of view in radians. */
  readonly fovY: number;
  /** Viewport width / height. */
  readonly aspect: number;
  /** Viewport height in CSS pixels (screen-space error is measured in CSS px). */
  readonly viewportHeight: number;
  /**
   * Widens culling (M3-19 build-ahead): the horizon limit and the view-cone half-angle are
   * multiplied by this (default 1). Screen-space errors are unchanged, so chunks just outside the
   * view get the lod they will have once they come into view.
   */
  readonly cullScale?: number;
  /**
   * Leaf cap for this selection (M3-06 ground-view budget split), at most the selector's
   * `maxLeaves` (default that).
   */
  readonly maxLeaves?: number;
}

/** Tuning for {@link LodSelector}. */
export interface LodOptions {
  /** Planet radius in world units (sea level). */
  readonly radius: number;
  /** Highest terrain above `radius`, world units (bounds for culling and distances). */
  readonly maxHeight: number;
  /**
   * Lowest terrain relative to `radius`, world units, <= 0 (the sea floor, M1-09: `-oceanRelief`).
   * Default 0. Widens the shell cap downward for distances and the view cone; the horizon test
   * keeps the sea-level sphere as the occluder (the sea is drawn over anything behind it).
   */
  readonly minHeight?: number;
  /** Vertices per chunk side (error is per grid cell). */
  readonly resolution: number;
  /** Deepest lod a chunk may reach. */
  readonly maxLod: number;
  /** Split a leaf whose cell projects larger than this (CSS px). */
  readonly splitErrorPx: number;
  /** Merge a previously split node only once its error is below this (CSS px). */
  readonly mergeErrorPx: number;
  /** Hard cap on selected (visible) leaves: the triangle and draw-call budget. */
  readonly maxLeaves: number;
}

/** Result of one selection. */
export interface LodSelection {
  /** Visible leaves to draw, roots-first order of splitting (not sorted). */
  readonly leaves: readonly ChunkId[];
  /** Keys of the leaves, for membership tests. */
  readonly leafKeys: ReadonlySet<string>;
  /** Keys of nodes that were split (internal nodes). */
  readonly splitKeys: ReadonlySet<string>;
  /** Screen-space error (CSS px) of each leaf, by key. */
  readonly errors: ReadonlyMap<string, number>;
  /** True if a leaf still wanted to split when the leaf cap was reached. */
  readonly capped: boolean;
}

/** Bounding data of a node on the sphere. */
export interface NodeBounds {
  /** Unit direction of the chunk center. */
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  /** Max angle (radians) between the center direction and any point of the chunk. */
  readonly angle: number;
}

/** Margin on the sampled angular radius (the sphere-mapped boundary bulges between samples). */
const ANGLE_MARGIN = 1.02;

/** Angular bounds of a chunk: center direction and angular radius (sampled on its boundary). */
export function nodeBounds(id: ChunkId): NodeBounds {
  const s = 2 / 2 ** id.lod;
  const u0 = -1 + id.x * s;
  const v0 = -1 + id.y * s;
  const c = faceUvToSphere(id.face, u0 + s / 2, v0 + s / 2);
  let minDot = 1;
  // 3x3 boundary samples (corners and edge midpoints).
  for (let j = 0; j <= 2; j++) {
    for (let i = 0; i <= 2; i++) {
      if (i === 1 && j === 1) continue;
      const p = faceUvToSphere(id.face, u0 + (s * i) / 2, v0 + (s * j) / 2);
      minDot = Math.min(minDot, p.x * c.x + p.y * c.y + p.z * c.z);
    }
  }
  return { cx: c.x, cy: c.y, cz: c.z, angle: Math.acos(Math.min(1, minDot)) * ANGLE_MARGIN };
}

/** The 4 children of a node, in (x, y) order (0,0), (1,0), (0,1), (1,1). */
export function childIds(id: ChunkId): ChunkId[] {
  const lod = id.lod + 1;
  const x = id.x * 2;
  const y = id.y * 2;
  return [
    { face: id.face, lod, x, y },
    { face: id.face, lod, x: x + 1, y },
    { face: id.face, lod, x, y: y + 1 },
    { face: id.face, lod, x: x + 1, y: y + 1 },
  ];
}

/** Parent of a node, or undefined for a face root (lod 0). */
export function parentId(id: ChunkId): ChunkId | undefined {
  if (id.lod === 0) return undefined;
  return { face: id.face, lod: id.lod - 1, x: id.x >> 1, y: id.y >> 1 };
}

/** The 6 face roots (lod 0). */
export function rootIds(): ChunkId[] {
  return FACES.map((face) => ({ face, lod: 0, x: 0, y: 0 }));
}

/**
 * True if any part of the chunk (including terrain up to `maxHeight`) can be above the horizon
 * seen from the camera at distance `camDist` along unit direction `(dx, dy, dz)`. Conservative:
 * the occluder is the sea-level sphere, the chunk is its angular cap raised to `radius + maxHeight`.
 */
export function aboveHorizon(
  b: NodeBounds,
  dx: number,
  dy: number,
  dz: number,
  camDist: number,
  radius: number,
  maxHeight: number,
  scale = 1,
): boolean {
  if (camDist <= radius) return true;
  const cosToCam = b.cx * dx + b.cy * dy + b.cz * dz;
  const toCam = Math.acos(Math.max(-1, Math.min(1, cosToCam)));
  // A point at radius r is visible up to acos(R / D) + acos(R / r) away from the camera direction.
  const limit = (Math.acos(radius / camDist) + Math.acos(radius / (radius + maxHeight))) * scale;
  return toCam - b.angle <= limit;
}

/**
 * Region of a chunk: directions within `b.angle` of its center, radii in `[radius + minHeight,
 * radius + maxHeight]` (a "shell cap"; `minHeight` <= 0 is the sea floor, M1-09). The helpers below bound it exactly rather than with a bounding
 * sphere, which near the ground would be dominated by the terrain height range.
 */

/** Angle (radians) from the camera direction to the nearest direction of the chunk (0 if over it). */
function capAngleFromCamera(b: NodeBounds, dx: number, dy: number, dz: number): number {
  const cos = b.cx * dx + b.cy * dy + b.cz * dz;
  return Math.max(0, Math.acos(Math.max(-1, Math.min(1, cos))) - b.angle);
}

/**
 * Exact distance from a camera at distance `camDist` from the center to the nearest point of the
 * shell cap, given the angle `phi` from the camera direction to the cap.
 */
export function distanceToShellCap(
  phi: number,
  camDist: number,
  radius: number,
  maxHeight: number,
  minHeight = 0,
): number {
  // d^2 = D^2 + r^2 - 2 D r cos(phi), minimized over r in [R + lo, R + h] at r = D cos(phi).
  const r = Math.max(radius + minHeight, Math.min(radius + maxHeight, camDist * Math.cos(phi)));
  return Math.sqrt(Math.max(0, camDist * camDist + r * r - 2 * camDist * r * Math.cos(phi)));
}

/** Radius of a sphere centered at `c * (R + (lo + hi) / 2)` containing the shell cap. */
function shellCapBoundingRadius(
  b: NodeBounds,
  radius: number,
  maxHeight: number,
  minHeight: number,
): number {
  const m = radius + (minHeight + maxHeight) / 2;
  const cosA = Math.cos(b.angle);
  let best = (maxHeight - minHeight) / 2; // straight above/below the center
  for (const r of [radius + minHeight, radius + maxHeight]) {
    best = Math.max(best, Math.sqrt(Math.max(0, r * r + m * m - 2 * r * m * cosA)));
  }
  return best;
}

/** Cosine threshold for treating the view direction as pointing at the planet center. */
const NADIR_COS = 1 - 1e-9;

/** Selector with hysteresis state. One instance per planet; call {@link select} every frame. */
export class LodSelector {
  readonly options: LodOptions;
  #prevSplit: ReadonlySet<string> = new Set();

  constructor(options: LodOptions) {
    if (options.mergeErrorPx > options.splitErrorPx) {
      throw new RangeError('mergeErrorPx must be <= splitErrorPx');
    }
    if (!(options.maxLeaves >= 6)) throw new RangeError('maxLeaves must be >= 6');
    this.options = options;
  }

  /** Forgets the hysteresis state (e.g. after a teleport). */
  reset(): void {
    this.#prevSplit = new Set();
  }

  /** Selects the leaves to draw for `view`, updating the hysteresis state. */
  select(view: LodView): LodSelection {
    const o = this.options;
    const minHeight = Math.min(0, o.minHeight ?? 0);
    const camDist = Math.hypot(view.x, view.y, view.z);
    const dx = view.x / camDist;
    const dy = view.y / camDist;
    const dz = view.z / camDist;
    const pxPerRad = view.viewportHeight / (2 * Math.tan(view.fovY / 2));
    const hasDir = view.dirX !== undefined && view.dirY !== undefined && view.dirZ !== undefined;
    // Half-angle of the cone around the view direction that contains the whole frustum.
    const tanHalfY = Math.tan(view.fovY / 2);
    const cullScale = view.cullScale ?? 1;
    const coneHalf = Math.atan(tanHalfY * Math.hypot(1, view.aspect)) * cullScale;

    // The camera looks at the planet center (the orbit camera always does): exact cone test.
    const nadir =
      hasDir &&
      -((view.dirX as number) * dx + (view.dirY as number) * dy + (view.dirZ as number) * dz) >=
        NADIR_COS;

    const visible = (b: NodeBounds): boolean => {
      if (!aboveHorizon(b, dx, dy, dz, camDist, o.radius, o.maxHeight, cullScale)) return false;
      if (!hasDir) return true;
      if (nadir) {
        // Seen from the camera, a point at planet angle phi and radius r is at atan(r sin(phi) /
        // (D - r cos(phi))) from the view axis; over the cap this is smallest at the nearest phi and
        // the lowest radius R + minHeight (any visible point satisfies D > r cos(phi)).
        const phi = capAngleFromCamera(b, dx, dy, dz);
        if (phi >= Math.PI / 2) return false;
        const rLow = o.radius + minHeight;
        const beta = Math.atan2(rLow * Math.sin(phi), camDist - rLow * Math.cos(phi));
        return beta <= coneHalf;
      }
      // General direction: bounding sphere against the view cone.
      const r = shellCapBoundingRadius(b, o.radius, o.maxHeight, minHeight);
      const m = o.radius + (minHeight + o.maxHeight) / 2;
      const px = b.cx * m - view.x;
      const py = b.cy * m - view.y;
      const pz = b.cz * m - view.z;
      const d = Math.hypot(px, py, pz);
      if (d <= r) return true;
      const cos =
        (px * (view.dirX as number) + py * (view.dirY as number) + pz * (view.dirZ as number)) / d;
      const angle = Math.acos(Math.max(-1, Math.min(1, cos)));
      return angle - Math.asin(r / d) <= coneHalf;
    };

    // Screen-space error of a node: projected size of one grid cell (diagonal) at the nearest point.
    const errorOf = (b: NodeBounds): number => {
      const phi = capAngleFromCamera(b, dx, dy, dz);
      const d = Math.max(
        distanceToShellCap(phi, camDist, o.radius, o.maxHeight, minHeight),
        1e-6 * o.radius,
      );
      const cell = (2 * b.angle * o.radius) / (o.resolution - 1);
      return (cell / d) * pxPerRad;
    };

    interface Node {
      readonly id: ChunkId;
      readonly key: string;
      readonly error: number;
      /** Error relative to this node's threshold; > 1 wants to split. */
      readonly priority: number;
    }
    const prev = this.#prevSplit;
    const makeNode = (id: ChunkId): Node | undefined => {
      const b = nodeBounds(id);
      if (!visible(b)) return undefined;
      const key = chunkKey(id);
      const error = errorOf(b);
      const threshold = prev.has(key) ? o.mergeErrorPx : o.splitErrorPx;
      const priority = id.lod < o.maxLod ? error / threshold : 0;
      return { id, key, error, priority };
    };

    const maxLeaves = Math.max(6, Math.min(o.maxLeaves, Math.floor(view.maxLeaves ?? o.maxLeaves)));
    const heap = new MaxHeap<Node>((a, b) => a.priority - b.priority);
    const leaves = new Map<string, Node>();
    for (const id of rootIds()) {
      const n = makeNode(id);
      if (!n) continue;
      leaves.set(n.key, n);
      heap.push(n);
    }
    const splitKeys = new Set<string>();
    let capped = false;
    for (;;) {
      const top = heap.pop();
      if (!top || top.priority <= 1) break;
      const children: Node[] = [];
      for (const c of childIds(top.id)) {
        const n = makeNode(c);
        if (n) children.push(n);
      }
      if (leaves.size - 1 + children.length > maxLeaves) {
        capped = true;
        break;
      }
      leaves.delete(top.key);
      splitKeys.add(top.key);
      for (const n of children) {
        leaves.set(n.key, n);
        heap.push(n);
      }
    }
    this.#prevSplit = splitKeys;

    const out: ChunkId[] = [];
    const errors = new Map<string, number>();
    for (const n of leaves.values()) {
      out.push(n.id);
      errors.set(n.key, n.error);
    }
    return { leaves: out, leafKeys: new Set(leaves.keys()), splitKeys, errors, capped };
  }
}

/** Minimal binary max-heap. */
class MaxHeap<T> {
  readonly #items: T[] = [];
  readonly #cmp: (a: T, b: T) => number;

  constructor(cmp: (a: T, b: T) => number) {
    this.#cmp = cmp;
  }

  push(item: T): void {
    const a = this.#items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.#cmp(a[i] as T, a[p] as T) <= 0) break;
      [a[i], a[p]] = [a[p] as T, a[i] as T];
      i = p;
    }
  }

  pop(): T | undefined {
    const a = this.#items;
    if (a.length === 0) return undefined;
    const top = a[0] as T;
    const last = a.pop() as T;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.#cmp(a[l] as T, a[m] as T) > 0) m = l;
        if (r < a.length && this.#cmp(a[r] as T, a[m] as T) > 0) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m] as T, a[i] as T];
        i = m;
      }
    }
    return top;
  }
}
