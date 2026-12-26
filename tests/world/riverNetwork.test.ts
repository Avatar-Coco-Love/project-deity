import { beforeAll, describe, expect, it } from 'vitest';
import { createRng } from '../../src/shared/rng';
import { PLANET_RADIUS_M, metresToElevation } from '../../src/shared/scale';
import { type PlanetData } from '../../src/world/planet';
import { PlanetGrid, createPlanetGrid } from '../../src/world/planetGrid';
import {
  DEFAULT_RIVER_PARAMS,
  RIVER_SEGMENT_STRIDE,
  buildRiverNetwork,
  carveRivers,
  nearestRiverPoint,
  riverBankM,
  riverDepthM,
  riverSurfaceLevels,
  riverWidthM,
  createRiverCarveInfo,
  type RiverNetwork,
} from '../../src/world/riverNetwork';
import { sharedPlanet } from '../support/sharedPlanet';
import { fastExpect } from '../support/fastExpect';

const RELIEF = 0.04;

describe('channel size from discharge', () => {
  it('width and depth grow with discharge and are clamped', () => {
    const p = DEFAULT_RIVER_PARAMS;
    let lastW = 0;
    let lastD = 0;
    for (const q of [0, 0.05, 0.18, 0.5, 1, 2, 4, 8, 100]) {
      const w = riverWidthM(q);
      const d = riverDepthM(q);
      expect(w).toBeGreaterThanOrEqual(lastW);
      expect(d).toBeGreaterThanOrEqual(lastD);
      expect(w).toBeGreaterThanOrEqual(p.widthMinM);
      expect(w).toBeLessThanOrEqual(p.widthMaxM);
      expect(d).toBeGreaterThanOrEqual(p.depthMinM);
      expect(d).toBeLessThanOrEqual(p.depthMaxM);
      lastW = w;
      lastD = d;
    }
    expect(riverWidthM(1)).toBeCloseTo(p.widthCoefM, 12);
    expect(riverDepthM(1)).toBeCloseTo(p.depthCoefM, 12);
    expect(riverBankM(10)).toBeCloseTo(12, 12);
  });
});

/**
 * A straight river along row j = 8 of face 0 (cells i = 2..12, discharge `q`) on flat land at
 * elevation 0.5, flowing into an ocean cell at i = 13.
 */
function straightRiver(q: number, grid: PlanetGrid): RiverNetwork {
  const n = grid.n;
  const cells = grid.cellCount;
  const elevation = new Float32Array(cells).fill(0.5);
  const lakeId = new Int32Array(cells).fill(-1);
  const lakeLevel = new Float32Array(cells).fill(NaN);
  const flowTo = new Int32Array(cells).fill(-1);
  const discharge = new Float32Array(cells);
  const river = new Uint8Array(cells);
  const ocean = grid.cellIndex(0, 13, 8);
  elevation[ocean] = -0.1;
  for (let i = 2; i <= 12; i++) {
    const c = grid.cellIndex(0, i, 8);
    flowTo[c] = grid.cellIndex(0, i + 1, 8);
    discharge[c] = q;
    river[c] = 1;
  }
  void n;
  return buildRiverNetwork(
    {
      grid,
      elevation,
      lakeId,
      lakeLevel,
      flowTo,
      discharge,
      river,
      seed: 1,
      landRelief: RELIEF,
    },
    { ...DEFAULT_RIVER_PARAMS, jitter: 0 },
  );
}

/** Carved depth (normalized) at `offsetM` metres to the side of the river at cell (0, 7, 8). */
function crossSection(net: RiverNetwork, grid: PlanetGrid, offsetM: number): number {
  const a = grid.cellIndex(0, 7, 8);
  const down = grid.cellIndex(0, 8, 8);
  const c = grid.centers;
  // Perpendicular to the river: p x (downstream - p), normalised.
  const p = [c[3 * a] as number, c[3 * a + 1] as number, c[3 * a + 2] as number];
  const f = [
    (c[3 * down] as number) - (p[0] as number),
    (c[3 * down + 1] as number) - (p[1] as number),
    (c[3 * down + 2] as number) - (p[2] as number),
  ];
  const u = [
    (p[1] as number) * (f[2] as number) - (p[2] as number) * (f[1] as number),
    (p[2] as number) * (f[0] as number) - (p[0] as number) * (f[2] as number),
    (p[0] as number) * (f[1] as number) - (p[1] as number) * (f[0] as number),
  ];
  const len = Math.hypot(u[0] as number, u[1] as number, u[2] as number);
  const s = offsetM / PLANET_RADIUS_M / len;
  const x = (p[0] as number) + (u[0] as number) * s;
  const y = (p[1] as number) + (u[1] as number) * s;
  const z = (p[2] as number) + (u[2] as number) * s;
  const l = Math.hypot(x, y, z);
  return 0.5 - carveRivers(net, grid, x / l, y / l, z / l, 0.5);
}

describe('buildRiverNetwork on a synthetic river', () => {
  const grid = createPlanetGrid(16);

  it('links every river cell to its receiver and ends at the ocean', () => {
    const net = straightRiver(1, grid);
    expect(net.nodeCount).toBe(12);
    expect(net.segmentCount).toBe(11 * DEFAULT_RIVER_PARAMS.subdivisions);
    let mouths = 0;
    for (let k = 0; k < net.nodeCount; k++) if ((net.nodeNext[k] as number) < 0) mouths++;
    expect(mouths).toBe(1);
  });

  it('carves a channel whose width and depth scale with discharge', () => {
    const small = straightRiver(0.2, grid);
    const big = straightRiver(5, grid);
    const depthSmall = crossSection(small, grid, 0);
    const depthBig = crossSection(big, grid, 0);
    expect(depthSmall).toBeCloseTo(metresToElevation(riverDepthM(0.2), RELIEF), 9);
    expect(depthBig).toBeCloseTo(metresToElevation(riverDepthM(5), RELIEF), 9);
    expect(depthBig).toBeGreaterThan(depthSmall);
    // Carved width: the first offset (1 m steps) with no carving.
    const extent = (net: RiverNetwork): number => {
      let m = 0;
      while (crossSection(net, grid, m) > 0) m++;
      return m;
    };
    const reachSmall = riverWidthM(0.2) / 2 + riverBankM(riverWidthM(0.2));
    const reachBig = riverWidthM(5) / 2 + riverBankM(riverWidthM(5));
    expect(Math.abs(extent(small) - reachSmall)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(extent(big) - reachBig)).toBeLessThanOrEqual(1.5);
    // The channel floor is full depth up to the half width (minus the U-shaped bed).
    expect(crossSection(big, grid, riverWidthM(5) / 2 - 1)).toBeGreaterThan(depthBig * 0.5);
    // Cross-sections are symmetric and fall off monotonically from the centre.
    let last = Infinity;
    for (let m = 0; m < reachBig + 2; m += 0.5) {
      const d = crossSection(big, grid, m);
      expect(d).toBeLessThanOrEqual(last + 1e-12);
      expect(d).toBeCloseTo(crossSection(big, grid, -m), 6);
      last = d;
    }
  });

  it('never carves below the bed and never raises terrain', () => {
    const net = straightRiver(2, grid);
    const rng = createRng(5);
    for (let s = 0; s < 2000; s++) {
      const x = rng.next() * 2 - 1;
      const y = rng.next() * 2 - 1;
      const z = rng.next() * 2 - 1;
      const l = Math.hypot(x, y, z);
      const e = rng.next() * 0.6 - 0.05;
      const out = carveRivers(net, grid, x / l, y / l, z / l, e);
      expect(out).toBeLessThanOrEqual(e);
    }
  });
});

describe('river water surface levels (M2-09)', () => {
  // 0 -> 1 -> 2 -> 3 (lake, fixed 5) ; 4 -> 2 ; 3 -> 5 -> 6 (sea, fixed 0)
  const next = Int32Array.from([1, 2, 3, 5, -1, 6, -1]);
  next[4] = 2;
  const order = Int32Array.from([0, 4, 1, 2, 3, 5, 6]);
  const fixed = Float64Array.from([NaN, NaN, NaN, 5, NaN, NaN, 0]);

  it('never rises downstream and keeps lake and sea levels', () => {
    // Raw surfaces rise downstream (deeper channels) and dip below the lake before it.
    const raw = Float64Array.from([9, 10, 4, 0, 7, 6, -3]);
    const s = riverSurfaceLevels(next, order, raw, fixed);
    for (let k = 0; k < next.length; k++) {
      const r = next[k] as number;
      if (r >= 0) expect(s[r]).toBeLessThanOrEqual(s[k] as number);
    }
    expect(s[3]).toBe(5); // lake level kept
    expect(s[6]).toBe(0); // sea level kept
    // The inlet reach that dipped below the lake is raised to meet it (no step at the inlet).
    expect(s[2]).toBe(5);
    expect(s[1]).toBe(9); // lowered to its donor's level (pass 1)
    expect(s[5]).toBe(5); // the outlet reach falls from the lake level
  });

  it('is deterministic and leaves already monotone free levels unchanged', () => {
    const raw = Float64Array.from([20, 18, 16, 0, 17, 4, 0]);
    const a = riverSurfaceLevels(next, order, raw, fixed);
    expect(Array.from(a)).toEqual(Array.from(riverSurfaceLevels(next, order, raw, fixed)));
    expect(Array.from(a)).toEqual([20, 18, 16, 5, 17, 4, 0]);
  });
});

describe('river network on the real planet (seed deity, n = 128)', () => {
  let data: PlanetData;
  let grid: PlanetGrid;
  let net: RiverNetwork;
  beforeAll(() => {
    data = sharedPlanet('deity', 128);
    grid = PlanetGrid.fromBuffers(data.grid);
    const f = data.fields;
    net = buildRiverNetwork({ grid, ...f, seed: 7, landRelief: RELIEF });
  }, 30_000);

  it('covers every river cell, with beds non-increasing downstream', () => {
    const nodeOf = new Map<number, number>();
    for (let k = 0; k < net.nodeCount; k++) nodeOf.set(net.nodeCell[k] as number, k);
    for (let c = 0; c < grid.cellCount; c++) {
      if (data.fields.river[c] !== 1) continue;
      const k = nodeOf.get(c);
      expect(k).toBeDefined();
      const next = net.nodeNext[k as number] as number;
      expect(net.nodeCell[next]).toBe(data.fields.flowTo[c]);
    }
    for (let k = 0; k < net.nodeCount; k++) {
      const r = net.nodeNext[k] as number;
      if (r >= 0) expect(net.nodeBed[r]).toBeLessThanOrEqual(net.nodeBed[k] as number);
      // Beds are below the cell's surface (land) or the water level (lakes, ocean).
      const c = net.nodeCell[k] as number;
      const lake = data.fields.lakeId[c] as number;
      const surface =
        lake >= 0
          ? (data.fields.lakeLevel[c] as number)
          : Math.max(0, data.fields.elevation[c] as number);
      expect(net.nodeBed[k]).toBeLessThan(surface);
    }
    const S = RIVER_SEGMENT_STRIDE;
    for (let g = 0; g < net.segmentCount; g++) {
      expect(net.segments[g * S + 7]).toBeLessThanOrEqual(net.segments[g * S + 6] as number);
    }
  });

  it('water surfaces: above the bed, at lake / sea level at lake and ocean nodes, monotone (M2-09)', () => {
    let lakes = 0;
    let seas = 0;
    for (let k = 0; k < net.nodeCount; k++) {
      const c = net.nodeCell[k] as number;
      expect(net.nodeSurface[k]).toBeGreaterThan(net.nodeBed[k] as number);
      const r = net.nodeNext[k] as number;
      if (r >= 0) expect(net.nodeSurface[r]).toBeLessThanOrEqual(net.nodeSurface[k] as number);
      if ((data.fields.lakeId[c] as number) >= 0) {
        expect(net.nodeSurface[k]).toBe(data.fields.lakeLevel[c]);
        lakes++;
      } else if ((data.fields.elevation[c] as number) < 0) {
        expect(net.nodeSurface[k]).toBe(0);
        seas++;
      } else {
        // Below the banks: at most the land surface minus a quarter of the channel depth.
        expect(net.nodeSurface[k]).toBeLessThan(data.fields.elevation[c] as number);
      }
    }
    expect(lakes).toBeGreaterThan(10);
    expect(seas).toBeGreaterThan(100);
    // Segment surfaces interpolate the node surfaces.
    const S = RIVER_SEGMENT_STRIDE;
    for (let g = 0; g < net.segmentCount; g++) {
      expect(net.segments[g * S + 15]).toBeLessThanOrEqual(net.segments[g * S + 14] as number);
    }
  });

  it('reports the channel weight and averaged surface / half width it reaches (M2-09)', () => {
    const info = createRiverCarveInfo();
    const S = RIVER_SEGMENT_STRIDE;
    for (let g = 0; g < net.segmentCount; g += 13) {
      const o = g * S;
      const p = [0, 1, 2].map(
        (i) => ((net.segments[o + i] as number) + (net.segments[o + 3 + i] as number)) / 2,
      ) as [number, number, number];
      const l = Math.hypot(...p);
      carveRivers(net, grid, p[0] / l, p[1] / l, p[2] / l, 0.5, info);
      expect(info.presence).toBe(1);
      const lo = Math.min(net.segments[o + 15] as number, net.segments[o + 14] as number);
      // Averaged with any other channel reached (confluences), else exactly this one's.
      expect(info.surface).toBeGreaterThan(lo - 0.01);
      expect(info.half).toBeGreaterThan(0);
    }
    carveRivers(net, grid, 0, 1, 0, 0.5, info);
    if (info.presence === 0) expect(info.surface).toBeNaN();
  });

  it('carved channel floors never rise downstream along sampled rivers', () => {
    // Walk the 20 longest rivers from their sources; sample the centreline every few metres.
    const indegree = new Int32Array(net.nodeCount);
    for (let k = 0; k < net.nodeCount; k++) {
      const r = net.nodeNext[k] as number;
      if (r >= 0) indegree[r] = (indegree[r] as number) + 1;
    }
    const sources: { k: number; len: number }[] = [];
    for (let k = 0; k < net.nodeCount; k++) {
      if (indegree[k] !== 0) continue;
      let len = 0;
      for (let j = k; j >= 0; j = net.nodeNext[j] as number) len++;
      sources.push({ k, len });
    }
    sources.sort((a, b) => b.len - a.len || a.k - b.k);
    expect(sources.length).toBeGreaterThan(50);
    const S = RIVER_SEGMENT_STRIDE;
    // Segment range of each link (links are in ascending source-node order).
    const firstSeg = new Int32Array(net.nodeCount).fill(-1);
    let seg = 0;
    for (let k = 0; k < net.nodeCount; k++) {
      if ((net.nodeNext[k] as number) < 0) continue;
      firstSeg[k] = seg;
      seg += DEFAULT_RIVER_PARAMS.subdivisions;
    }
    let checked = 0;
    for (const { k: src } of sources.slice(0, 20)) {
      let lastBed = Infinity;
      for (let k = src; (net.nodeNext[k] as number) >= 0; k = net.nodeNext[k] as number) {
        for (let s = 0; s < DEFAULT_RIVER_PARAMS.subdivisions; s++) {
          const o = ((firstSeg[k] as number) + s) * S;
          for (let t = 0; t <= 1; t += 0.25) {
            const x =
              (net.segments[o] as number) +
              ((net.segments[o + 3] as number) - (net.segments[o] as number)) * t;
            const y =
              (net.segments[o + 1] as number) +
              ((net.segments[o + 4] as number) - (net.segments[o + 1] as number)) * t;
            const z =
              (net.segments[o + 2] as number) +
              ((net.segments[o + 5] as number) - (net.segments[o + 2] as number)) * t;
            const l = Math.hypot(x, y, z);
            const bed =
              (net.segments[o + 6] as number) +
              ((net.segments[o + 7] as number) - (net.segments[o + 6] as number)) * t;
            fastExpect(bed).toBeLessThanOrEqual(lastBed + 1e-12);
            lastBed = bed;
            // On the centreline the carved surface is the bed (or lower terrain, never above; the
            // chord-to-sphere sagitta leaves ~1e-8 of U-shaped bed).
            const carved = carveRivers(net, grid, x / l, y / l, z / l, 0.9);
            fastExpect(carved).toBeLessThanOrEqual(bed + 1e-6);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
  });

  it('the per-cell index finds exactly the segments a brute-force scan finds', () => {
    const all = Int32Array.from({ length: net.segmentCount }, (_, i) => i);
    const rng = createRng(3);
    let carved = 0;
    for (let s = 0; s < 3000; s++) {
      // Points near random nodes (within ~1.5 cells).
      const k = Math.floor(rng.next() * net.nodeCount);
      const off = (Math.PI / 2 / grid.n) * 1.5;
      const x = (net.nodePos[3 * k] as number) + (rng.next() * 2 - 1) * off;
      const y = (net.nodePos[3 * k + 1] as number) + (rng.next() * 2 - 1) * off;
      const z = (net.nodePos[3 * k + 2] as number) + (rng.next() * 2 - 1) * off;
      const l = Math.hypot(x, y, z);
      const fast = carveRivers(net, grid, x / l, y / l, z / l, 0.9);
      const slow = carveRivers(net, grid, x / l, y / l, z / l, 0.9, null, undefined, all);
      expect(fast).toBe(slow);
      if (fast < 0.9) carved++;
    }
    expect(carved).toBeGreaterThan(300);
  });

  it('finds the nearest centreline point, and none out of reach (M3-30)', () => {
    const S = RIVER_SEGMENT_STRIDE;
    const rng = createRng('nearest river');
    for (let k = 0; k < 50; k++) {
      const o = Math.floor(rng.next() * net.segmentCount) * S;
      const mid = [0, 1, 2].map((i) => {
        return ((net.segments[o + i] as number) + (net.segments[o + 3 + i] as number)) / 2;
      });
      const [x, y, z] = mid.map((v) => v + (rng.next() - 0.5) * 0.01) as [number, number, number];
      const l = Math.hypot(x, y, z);
      const q = [x / l, y / l, z / l] as const;
      const p = nearestRiverPoint(net, ...q, 0.02);
      expect(p).not.toBeNull();
      if (!p) continue;
      const d = Math.hypot(p.x - q[0], p.y - q[1], p.z - q[2]);
      expect(d).toBeLessThanOrEqual(Math.hypot(...mid.map((v, i) => v - (q[i] as number))) + 1e-6);
      const info = createRiverCarveInfo();
      carveRivers(net, grid, p.x, p.y, p.z, 0.5, info);
      expect(info.edge).toBeGreaterThan(0);
      expect(nearestRiverPoint(net, ...q, d * 0.9)).toBeNull();
    }
  });

  it('is deterministic', () => {
    const again = buildRiverNetwork({ grid, ...data.fields, seed: 7, landRelief: RELIEF });
    expect(again.segments).toEqual(net.segments);
    expect(again.bucketSegs).toEqual(net.bucketSegs);
    const other = buildRiverNetwork({ grid, ...data.fields, seed: 8, landRelief: RELIEF });
    expect(other.segments).not.toEqual(net.segments);
  });
});
