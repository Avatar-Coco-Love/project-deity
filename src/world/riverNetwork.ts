/**
 * River channels for chunk detail (M2-07): a smoothed polyline network built from the planet's
 * river cells and their `flowTo` links, a per-cell spatial index over it, and the channel profile
 * that carves it into the terrain. Pure, deterministic (jitter from `hash32`), typed arrays only,
 * worker-safe; no three.js, no DOM. See docs/ARCHITECTURE.md, "Terrain from planet data".
 *
 * Units: positions are unit-sphere directions, distances are chords on the unit sphere (metres /
 * `PLANET_RADIUS_M`), bed levels and depths are normalized elevation (sea level 0).
 */

import type { Vec3 } from '../shared/math';
import { hash32 } from '../shared/rng';
import { PLANET_RADIUS_M, metresToElevation } from '../shared/scale';
import { NO_NEIGHBOUR, type PlanetGrid } from './planetGrid';

/** Channel size and shape parameters (metres unless noted). */
export interface RiverParams {
  /** Width = `widthCoefM * sqrt(discharge km^2)`, clamped to [widthMinM, widthMaxM]. */
  readonly widthCoefM: number;
  readonly widthMinM: number;
  readonly widthMaxM: number;
  /** Depth = `depthCoefM * discharge^depthExp`, clamped to [depthMinM, depthMaxM]. */
  readonly depthCoefM: number;
  readonly depthExp: number;
  readonly depthMinM: number;
  readonly depthMaxM: number;
  /** Bank (blend from channel edge to untouched terrain) = `bankFactor * width`, clamped. */
  readonly bankFactor: number;
  readonly bankMinM: number;
  readonly bankMaxM: number;
  /** Channel cross-section: the bed rises by `bedShape * depth * (d / halfWidth)^2` to the edge. */
  readonly bedShape: number;
  /** Node offset from the cell center, as a fraction of the cell size (breaks up grid lines). */
  readonly jitter: number;
  /** Catmull-Rom samples per cell-to-cell link. */
  readonly subdivisions: number;
  /**
   * Largest channel reach (half width + bank) as a fraction of the cell size. Keeps the 3 x 3
   * cell index exact (see {@link buildRiverNetwork}); wider channels have their bank trimmed.
   */
  readonly maxReachCells: number;
  /**
   * River water surface (M2-09) above the bed, as a fraction of the channel depth (before the
   * downstream monotonicity passes): the surface sits below the banks and above the bed.
   */
  readonly surfaceFraction: number;
}

export const DEFAULT_RIVER_PARAMS: RiverParams = {
  widthCoefM: 16,
  widthMinM: 5,
  widthMaxM: 36,
  depthCoefM: 4,
  depthExp: 0.4,
  depthMinM: 1.5,
  depthMaxM: 8,
  bankFactor: 1.2,
  bankMinM: 6,
  bankMaxM: 24,
  bedShape: 0.4,
  jitter: 0.25,
  subdivisions: 4,
  maxReachCells: 0.5,
  surfaceFraction: 0.75,
};

/** Channel width in metres for `discharge` km^2. */
export function riverWidthM(discharge: number, p: RiverParams = DEFAULT_RIVER_PARAMS): number {
  const w = p.widthCoefM * Math.sqrt(Math.max(0, discharge));
  return Math.min(p.widthMaxM, Math.max(p.widthMinM, w));
}

/** Channel depth in metres for `discharge` km^2. */
export function riverDepthM(discharge: number, p: RiverParams = DEFAULT_RIVER_PARAMS): number {
  const d = p.depthCoefM * Math.max(0, discharge) ** p.depthExp;
  return Math.min(p.depthMaxM, Math.max(p.depthMinM, d));
}

/** Bank width in metres for a channel of `widthM`. */
export function riverBankM(widthM: number, p: RiverParams = DEFAULT_RIVER_PARAMS): number {
  return Math.min(p.bankMaxM, Math.max(p.bankMinM, p.bankFactor * widthM));
}

/** What {@link buildRiverNetwork} reads (PlanetData fields, eroded `elevation`). */
export interface RiverNetworkInputs {
  readonly grid: PlanetGrid;
  readonly elevation: Float32Array;
  readonly lakeId: Int32Array;
  readonly lakeLevel: Float32Array;
  readonly flowTo: Int32Array;
  readonly discharge: Float32Array;
  readonly river: Uint8Array;
  /** uint32 seed of the node jitter. */
  readonly seed: number;
  /** Render units per normalized elevation (metres -> elevation conversion). */
  readonly landRelief: number;
  /**
   * Pre-carving surface elevation at a (jittered) node position; the bed never sits above it.
   * Default: the cell's own `elevation`.
   */
  readonly surfaceAt?: (x: number, y: number, z: number) => number;
}

/** Floats per sub-segment in {@link RiverNetwork.segments}. */
export const RIVER_SEGMENT_STRIDE = 16;
// Layout: ax ay az bx by bz | bedA bedB | halfA halfB | bankA bankB | depthA depthB |
// surfaceA surfaceB (M2-09 water surface).

/** The river network and its spatial index (plain typed arrays; cheap to rebuild per worker). */
export interface RiverNetwork {
  /** Nodes: cells on the network (river cells, their receivers, lake cells draining into them). */
  readonly nodeCount: number;
  /** Cell of each node (ascending). */
  readonly nodeCell: Int32Array;
  /** Downstream node, or -1 at a mouth (ocean / lake / end). */
  readonly nodeNext: Int32Array;
  /** Jittered node positions (unit directions, xyz interleaved). */
  readonly nodePos: Float64Array;
  /** Discharge at the node (km^2; terminal nodes take the largest inflow). */
  readonly nodeDischarge: Float64Array;
  /** Bed level (normalized elevation), non-increasing downstream. */
  readonly nodeBed: Float64Array;
  /**
   * Water surface level (M2-09, normalized elevation): `lakeLevel` at lake nodes, 0 (sea level)
   * at ocean nodes, `bed + surfaceFraction * depth` on land, made non-increasing downstream;
   * always >= the bed. See {@link riverSurfaceLevels}.
   */
  readonly nodeSurface: Float64Array;
  /** Sub-segments, {@link RIVER_SEGMENT_STRIDE} floats each. */
  readonly segmentCount: number;
  readonly segments: Float64Array;
  /** CSR index: segments that can reach a point in cell c are `bucketSegs[bucketStart[c]..bucketStart[c+1])`. */
  readonly bucketStart: Int32Array;
  readonly bucketSegs: Int32Array;
}

const UINT32 = 4294967296;

/**
 * Builds the network. Links: every river cell to its `flowTo` receiver (river, lake or ocean
 * cell), plus each lake cell that drains into a river cell outside the lake (lake outlets).
 * Nodes are offset from cell centers by a deterministic jitter (`hash32(seed, cell)`, up to
 * `jitter` cells), links are Catmull-Rom curves through the upstream main-stem donor and the
 * downstream receiver, sampled `subdivisions` times. Beds: land `min(elevation, surfaceAt(node))
 * - depth`, lake nodes `lakeLevel - depth`, ocean nodes `-depth`, then lowered downstream in
 * topological order so they never increase downstream (no pits along a channel). Each
 * sub-segment is registered in the 3 x 3 cells around points sampled every quarter cell along
 * it: a point within `maxReachCells` (+ the 1/8-cell sampling slack) of a segment lies in one of
 * those cells, so a query only reads its own cell's bucket.
 */
export function buildRiverNetwork(
  inputs: RiverNetworkInputs,
  params: RiverParams = DEFAULT_RIVER_PARAMS,
): RiverNetwork {
  const { grid, elevation, lakeId, lakeLevel, flowTo, discharge, river, seed, landRelief } = inputs;
  const cellCount = grid.cellCount;
  const centers = grid.centers;
  const cellAngle = Math.PI / 2 / grid.n; // mean cell size, unit-sphere units
  const toElev = (m: number): number => metresToElevation(m, landRelief);
  const toUnit = (m: number): number => m / PLANET_RADIUS_M;
  const maxReach = params.maxReachCells * cellAngle;

  // Links (source cell -> receiver), ascending by source.
  const isSource = (c: number): boolean => {
    const r = flowTo[c] as number;
    if (r < 0) return false;
    if ((river[c] as number) === 1) return true;
    const lake = lakeId[c] as number;
    return lake >= 0 && (river[r] as number) === 1 && (lakeId[r] as number) !== lake;
  };
  const nodeOf = new Int32Array(cellCount).fill(-1);
  let nodeCount = 0;
  for (let c = 0; c < cellCount; c++) {
    if (!isSource(c)) continue;
    if ((nodeOf[c] as number) < 0) nodeOf[c] = 0;
    const r = flowTo[c] as number;
    if ((nodeOf[r] as number) < 0) nodeOf[r] = 0;
  }
  for (let c = 0; c < cellCount; c++) if ((nodeOf[c] as number) >= 0) nodeOf[c] = nodeCount++;
  const nodeCell = new Int32Array(nodeCount);
  for (let c = 0; c < cellCount; c++) {
    const k = nodeOf[c] as number;
    if (k >= 0) nodeCell[k] = c;
  }
  const nodeNext = new Int32Array(nodeCount).fill(-1);
  const nodeDischarge = new Float64Array(nodeCount);
  for (let k = 0; k < nodeCount; k++) {
    const c = nodeCell[k] as number;
    nodeDischarge[k] = discharge[c] as number;
    if (isSource(c)) nodeNext[k] = nodeOf[flowTo[c] as number] as number;
  }
  // Main-stem donor (largest discharge, lowest index on ties) and terminal discharge.
  const mainDonor = new Int32Array(nodeCount).fill(-1);
  const indegree = new Int32Array(nodeCount);
  for (let k = 0; k < nodeCount; k++) {
    const r = nodeNext[k] as number;
    if (r < 0) continue;
    indegree[r] = (indegree[r] as number) + 1;
    const q = discharge[nodeCell[k] as number] as number;
    if (q > (nodeDischarge[r] as number)) nodeDischarge[r] = q;
    const best = mainDonor[r] as number;
    if (best < 0 || q > (discharge[nodeCell[best] as number] as number)) mainDonor[r] = k;
  }

  // Jittered positions.
  const nodePos = new Float64Array(3 * nodeCount);
  for (let k = 0; k < nodeCount; k++) {
    const c = nodeCell[k] as number;
    const nx = centers[3 * c] as number;
    const ny = centers[3 * c + 1] as number;
    const nz = centers[3 * c + 2] as number;
    // Tangent frame from the direction alone.
    let ax = 0;
    let ay = 1;
    const az = 0;
    if (Math.abs(ny) > 0.9) {
      ax = 1;
      ay = 0;
    }
    let tx = ay * nz - az * ny;
    let ty = az * nx - ax * nz;
    let tz = ax * ny - ay * nx;
    const tl = Math.hypot(tx, ty, tz);
    tx /= tl;
    ty /= tl;
    tz /= tl;
    const bx = ny * tz - nz * ty;
    const by = nz * tx - nx * tz;
    const bz = nx * ty - ny * tx;
    const angle = (hash32(seed, c, 1) / UINT32) * 2 * Math.PI;
    const radius = Math.sqrt(hash32(seed, c, 2) / UINT32) * params.jitter * cellAngle;
    const ca = Math.cos(angle) * radius;
    const sa = Math.sin(angle) * radius;
    const px = nx + ca * tx + sa * bx;
    const py = ny + ca * ty + sa * by;
    const pz = nz + ca * tz + sa * bz;
    const len = Math.hypot(px, py, pz);
    nodePos[3 * k] = px / len;
    nodePos[3 * k + 1] = py / len;
    nodePos[3 * k + 2] = pz / len;
  }

  // Beds, then lowered downstream (Kahn order: every donor before its receiver).
  const nodeBed = new Float64Array(nodeCount);
  for (let k = 0; k < nodeCount; k++) {
    const c = nodeCell[k] as number;
    const depth = toElev(riverDepthM(nodeDischarge[k] as number, params));
    const lake = lakeId[c] as number;
    let surface: number;
    if (lake >= 0) surface = lakeLevel[c] as number;
    else if ((elevation[c] as number) < 0) surface = 0;
    else {
      surface = elevation[c] as number;
      if (inputs.surfaceAt) {
        const s = inputs.surfaceAt(
          nodePos[3 * k] as number,
          nodePos[3 * k + 1] as number,
          nodePos[3 * k + 2] as number,
        );
        if (s < surface) surface = s;
      }
    }
    nodeBed[k] = surface - depth;
  }
  const queue = new Int32Array(nodeCount);
  let head = 0;
  let tail = 0;
  for (let k = 0; k < nodeCount; k++) if ((indegree[k] as number) === 0) queue[tail++] = k;
  while (head < tail) {
    const k = queue[head++] as number;
    const r = nodeNext[k] as number;
    if (r < 0) continue;
    if ((nodeBed[k] as number) < (nodeBed[r] as number)) nodeBed[r] = nodeBed[k] as number;
    indegree[r] = (indegree[r] as number) - 1;
    if ((indegree[r] as number) === 0) queue[tail++] = r;
  }

  // Water surfaces (M2-09): fixed at lakes and the sea, monotone downstream elsewhere.
  const fixedLevel = new Float64Array(nodeCount).fill(NaN);
  const rawSurface = new Float64Array(nodeCount);
  for (let k = 0; k < nodeCount; k++) {
    const c = nodeCell[k] as number;
    if ((lakeId[c] as number) >= 0) fixedLevel[k] = lakeLevel[c] as number;
    else if ((elevation[c] as number) < 0) fixedLevel[k] = 0;
    rawSurface[k] =
      (nodeBed[k] as number) +
      params.surfaceFraction * toElev(riverDepthM(nodeDischarge[k] as number, params));
  }
  const nodeSurface = riverSurfaceLevels(nodeNext, queue, rawSurface, fixedLevel);

  // Sub-segments along Catmull-Rom curves.
  let linkCount = 0;
  for (let k = 0; k < nodeCount; k++) if ((nodeNext[k] as number) >= 0) linkCount++;
  const sub = Math.max(1, Math.floor(params.subdivisions));
  const segmentCount = linkCount * sub;
  const S = RIVER_SEGMENT_STRIDE;
  const segments = new Float64Array(segmentCount * S);
  const pts = new Float64Array(3 * (sub + 1));
  let seg = 0;
  for (let a = 0; a < nodeCount; a++) {
    const b = nodeNext[a] as number;
    if (b < 0) continue;
    const d0 = mainDonor[a] as number;
    const n3 = nodeNext[b] as number;
    for (let i = 0; i < 3; i++) {
      const p1 = nodePos[3 * a + i] as number;
      const p2 = nodePos[3 * b + i] as number;
      const p0 = d0 >= 0 ? (nodePos[3 * d0 + i] as number) : 2 * p1 - p2;
      const p3 = n3 >= 0 ? (nodePos[3 * n3 + i] as number) : 2 * p2 - p1;
      for (let s = 0; s <= sub; s++) {
        const t = s / sub;
        const t2 = t * t;
        const t3 = t2 * t;
        pts[3 * s + i] =
          s === 0
            ? p1
            : s === sub
              ? p2
              : 0.5 *
                (2 * p1 +
                  (p2 - p0) * t +
                  (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
                  (3 * p1 - p0 - 3 * p2 + p3) * t3);
      }
    }
    for (let s = 1; s < sub; s++) {
      const len = Math.hypot(
        pts[3 * s] as number,
        pts[3 * s + 1] as number,
        pts[3 * s + 2] as number,
      );
      pts[3 * s] = (pts[3 * s] as number) / len;
      pts[3 * s + 1] = (pts[3 * s + 1] as number) / len;
      pts[3 * s + 2] = (pts[3 * s + 2] as number) / len;
    }
    const bedA = nodeBed[a] as number;
    const bedB = nodeBed[b] as number;
    const qA = nodeDischarge[a] as number;
    const qB = nodeDischarge[b] as number;
    const surfA = nodeSurface[a] as number;
    const surfB = nodeSurface[b] as number;
    for (let s = 0; s < sub; s++) {
      const o = seg * S;
      for (let i = 0; i < 3; i++) {
        segments[o + i] = pts[3 * s + i] as number;
        segments[o + 3 + i] = pts[3 * (s + 1) + i] as number;
      }
      for (let e = 0; e < 2; e++) {
        const t = (s + e) / sub;
        const q = qA + (qB - qA) * t;
        const widthM = riverWidthM(q, params);
        let half = toUnit(widthM / 2);
        let bank = toUnit(riverBankM(widthM, params));
        if (half > maxReach) half = maxReach;
        if (half + bank > maxReach) bank = maxReach - half;
        segments[o + 6 + e] = bedA + (bedB - bedA) * t;
        segments[o + 8 + e] = half;
        segments[o + 10 + e] = bank;
        segments[o + 12 + e] = toElev(riverDepthM(q, params));
        segments[o + 14 + e] = surfA + (surfB - surfA) * t;
      }
      seg++;
    }
  }

  // Spatial index: cells within reach of each sub-segment (3 x 3 around quarter-cell samples).
  const stamp = new Int32Array(cellCount).fill(-1);
  const pairCells: number[] = [];
  const pairSegs: number[] = [];
  const nb = grid.neighbours;
  const none = NO_NEIGHBOUR;
  const step = 0.25 * cellAngle;
  for (let g = 0; g < segmentCount; g++) {
    const o = g * S;
    const ax = segments[o] as number;
    const ay = segments[o + 1] as number;
    const az = segments[o + 2] as number;
    const dx = (segments[o + 3] as number) - ax;
    const dy = (segments[o + 4] as number) - ay;
    const dz = (segments[o + 5] as number) - az;
    const samples = Math.ceil(Math.hypot(dx, dy, dz) / step) + 1;
    for (let k = 0; k < samples; k++) {
      const t = samples === 1 ? 0 : k / (samples - 1);
      const c = grid.cellOf(ax + dx * t, ay + dy * t, az + dz * t);
      for (let m = -1; m < 8; m++) {
        const cc = m < 0 ? c : (nb[c * 8 + m] as number);
        if (cc === none || stamp[cc] === g) continue;
        stamp[cc] = g;
        pairCells.push(cc);
        pairSegs.push(g);
      }
    }
  }
  const bucketStart = new Int32Array(cellCount + 1);
  for (const c of pairCells) bucketStart[c + 1] = (bucketStart[c + 1] as number) + 1;
  for (let c = 0; c < cellCount; c++) {
    bucketStart[c + 1] = (bucketStart[c + 1] as number) + (bucketStart[c] as number);
  }
  const fill = bucketStart.slice(0, cellCount);
  const bucketSegs = new Int32Array(pairCells.length);
  for (let i = 0; i < pairCells.length; i++) {
    const c = pairCells[i] as number;
    const at = fill[c] as number;
    bucketSegs[at] = pairSegs[i] as number;
    fill[c] = at + 1;
  }

  return {
    nodeCount,
    nodeCell,
    nodeNext,
    nodePos,
    nodeDischarge,
    nodeBed,
    nodeSurface,
    segmentCount,
    segments,
    bucketStart,
    bucketSegs,
  };
}

/**
 * Water surface levels of the river nodes (M2-09). `order` lists every node with each donor
 * before its receiver (Kahn order); `raw` is the unconstrained surface (bed + a share of the
 * depth); `fixed` is the level at lake and ocean nodes (NaN elsewhere), which never changes.
 * Pass 1 (downstream, in `order`) lowers each free receiver to its donors' level, so water never
 * rises downstream where the channel deepens; pass 2 (upstream, reverse order) raises each free
 * node to its receiver's level, so a river entering a lake or the sea meets its level without a
 * step. The result is non-increasing along every link (tested) and, when `raw` and `fixed` are
 * at or above a bed that never increases downstream, never below that bed.
 */
export function riverSurfaceLevels(
  next: Int32Array,
  order: Int32Array,
  raw: Float64Array,
  fixed: Float64Array,
): Float64Array {
  const n = next.length;
  const s = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const f = fixed[k] as number;
    s[k] = f === f ? f : (raw[k] as number);
  }
  for (let i = 0; i < n; i++) {
    const k = order[i] as number;
    const r = next[k] as number;
    if (r < 0 || (fixed[r] as number) === (fixed[r] as number)) continue;
    if ((s[k] as number) < (s[r] as number)) s[r] = s[k] as number;
  }
  for (let i = n - 1; i >= 0; i--) {
    const k = order[i] as number;
    const r = next[k] as number;
    if (r < 0 || (fixed[k] as number) === (fixed[k] as number)) continue;
    if ((s[r] as number) > (s[k] as number)) s[k] = s[r] as number;
  }
  return s;
}

/**
 * The point of a river's centreline nearest to the unit direction (x, y, z), as a unit direction,
 * or null if there is none within `max` (chord). With `accept`, the nearest it accepts among the
 * nearest points of the segments. Looks at every segment (~0.05 ms): for single
 * questions such as a tap (M3-30), not for loops.
 */
export function nearestRiverPoint(
  net: RiverNetwork,
  x: number,
  y: number,
  z: number,
  max: number,
  accept?: (p: Vec3) => boolean,
): Vec3 | null {
  const seg = net.segments;
  let best = max * max;
  let hit: Vec3 | null = null;
  for (let k = 0; k < net.segmentCount; k++) {
    const o = k * RIVER_SEGMENT_STRIDE;
    const ax = seg[o] as number;
    const ay = seg[o + 1] as number;
    const az = seg[o + 2] as number;
    const abx = (seg[o + 3] as number) - ax;
    const aby = (seg[o + 4] as number) - ay;
    const abz = (seg[o + 5] as number) - az;
    const ab2 = abx * abx + aby * aby + abz * abz;
    const along = (x - ax) * abx + (y - ay) * aby + (z - az) * abz;
    const t = ab2 > 0 ? Math.min(1, Math.max(0, along / ab2)) : 0;
    const px = ax + abx * t;
    const py = ay + aby * t;
    const pz = az + abz * t;
    const d2 = (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2;
    if (d2 > best) continue;
    const l = Math.hypot(px, py, pz);
    const p = { x: px / l, y: py / l, z: pz / l };
    if (accept && !accept(p)) continue;
    best = d2;
    hit = p;
  }
  return hit;
}

/** Minimum water-colour fade beyond the channel half width (unit-sphere units; 6 m). */
const WET_FADE_MIN = 6 / PLANET_RADIUS_M;

/** Result of {@link carveRivers} besides the elevation (reused, allocation-free). */
export interface RiverCarveInfo {
  /** 0..1, 1 inside a channel (water), fading over its edge. */
  wet: number;
  /** Bed level of the nearest channel reached (normalized elevation), NaN if none. */
  bed: number;
  /**
   * M2-09 water: the largest channel weight reached (1 inside a channel, fading to 0 over its
   * bank), and the water surface level and half width (unit-sphere chord) averaged over the
   * channels reached, weighted by their channel weight (NaN when none is reached). Continuous
   * wherever `presence > 0`.
   */
  presence: number;
  surface: number;
  half: number;
  /**
   * M3-11: signed distance (unit-sphere chord) to the edge of the nearest channel reached,
   * `max over segments of (half width - d)`: > 0 inside a channel, < 0 on its bank; NaN when no
   * channel is reached. A smooth function of the point wherever one segment is the maximum (the
   * drawn river shoreline, see `planetTerrain`).
   */
  edge: number;
}

/** A fresh {@link RiverCarveInfo}. */
export function createRiverCarveInfo(): RiverCarveInfo {
  return { wet: 0, bed: NaN, presence: 0, surface: NaN, half: NaN, edge: NaN };
}

/**
 * Carves the channels reaching the unit direction (x, y, z) into elevation `e`: per sub-segment
 * at distance d (chord), with half width w, bank b, depth D and bed B interpolated along it,
 * target `B + bedShape * D * min(1, d / w)^2` and weight `p = 1` for `d <= w`, `1 -
 * smoothstep(w, w + b, d)` beyond; result `min` over segments of `e - p * max(0, e - target)`.
 * Only lowers; continuous; independent of segment order. Pass `segmentsFilter` (tests) to use a
 * plain list instead of the cell index.
 */
export function carveRivers(
  net: RiverNetwork,
  grid: PlanetGrid,
  x: number,
  y: number,
  z: number,
  e: number,
  info: RiverCarveInfo | null = null,
  bedShape: number = DEFAULT_RIVER_PARAMS.bedShape,
  segmentsFilter: ArrayLike<number> | null = null,
): number {
  let best = e;
  let wet = 0;
  let bedNear = NaN;
  let nearest = Infinity;
  let from = 0;
  let to: number;
  const list = segmentsFilter ?? net.bucketSegs;
  if (segmentsFilter) to = segmentsFilter.length;
  else {
    const c = grid.cellOf(x, y, z);
    from = net.bucketStart[c] as number;
    to = net.bucketStart[c + 1] as number;
  }
  if (from === to) {
    if (info) {
      info.wet = 0;
      info.bed = NaN;
      info.presence = 0;
      info.surface = NaN;
      info.half = NaN;
      info.edge = NaN;
    }
    return e;
  }
  let presence = 0;
  let edge = -Infinity;
  let sumP = 0;
  let sumPS = 0;
  let sumPH = 0;
  const seg = net.segments;
  const S = RIVER_SEGMENT_STRIDE;
  for (let k = from; k < to; k++) {
    const o = (list[k] as number) * S;
    const ax = seg[o] as number;
    const ay = seg[o + 1] as number;
    const az = seg[o + 2] as number;
    const abx = (seg[o + 3] as number) - ax;
    const aby = (seg[o + 4] as number) - ay;
    const abz = (seg[o + 5] as number) - az;
    const apx = x - ax;
    const apy = y - ay;
    const apz = z - az;
    const ab2 = abx * abx + aby * aby + abz * abz;
    let t = ab2 > 0 ? (apx * abx + apy * aby + apz * abz) / ab2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = apx - abx * t;
    const qy = apy - aby * t;
    const qz = apz - abz * t;
    const d2 = qx * qx + qy * qy + qz * qz;
    const halfA = seg[o + 8] as number;
    const halfB = seg[o + 9] as number;
    const bankA = seg[o + 10] as number;
    const bankB = seg[o + 11] as number;
    const half = halfA + (halfB - halfA) * t;
    const reach = half + bankA + (bankB - bankA) * t;
    if (d2 >= reach * reach) continue;
    const d = Math.sqrt(d2);
    if (half - d > edge) edge = half - d;
    const bedA = seg[o + 6] as number;
    const bed = bedA + ((seg[o + 7] as number) - bedA) * t;
    if (d < nearest) {
      nearest = d;
      bedNear = bed;
    }
    let p: number;
    let r: number;
    if (d <= half) {
      p = 1;
      r = half > 0 ? d / half : 1;
    } else {
      const f = (d - half) / (reach - half);
      p = 1 - f * f * (3 - 2 * f);
      r = 1;
    }
    // Water colour inside the channel, fading over its edge (0.6 w .. max(1.3 w, w + 6 m)) so
    // narrow channels stay continuous lines between coarse vertices instead of dashes.
    const fadeEnd = half * 1.3 > half + WET_FADE_MIN ? half * 1.3 : half + WET_FADE_MIN;
    const wf = (d - 0.6 * half) / (fadeEnd - 0.6 * half);
    const w = wf <= 0 ? 1 : wf >= 1 ? 0 : 1 - wf * wf * (3 - 2 * wf);
    if (w > wet) wet = w;
    if (p > presence) presence = p;
    if (p > 0) {
      const surfA = seg[o + 14] as number;
      sumP += p;
      sumPS += p * (surfA + ((seg[o + 15] as number) - surfA) * t);
      sumPH += p * half;
    }
    const depthA = seg[o + 12] as number;
    const target = bed + bedShape * (depthA + ((seg[o + 13] as number) - depthA) * t) * r * r;
    if (best > target) {
      const cand = e - p * (e > target ? e - target : 0);
      if (cand < best) best = cand;
    }
  }
  if (info) {
    info.wet = wet;
    info.bed = bedNear;
    info.presence = presence;
    info.surface = sumP > 0 ? sumPS / sumP : NaN;
    info.half = sumP > 0 ? sumPH / sumP : NaN;
    info.edge = edge > -Infinity ? edge : NaN;
  }
  return best;
}
