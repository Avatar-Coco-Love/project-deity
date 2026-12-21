import { describe, expect, it } from 'vitest';
import { vec3ToLatLon } from '../../../../src/shared/cubeSphere';
import { metresToElevation } from '../../../../src/shared/scale';
import {
  COAST_NAMES,
  CoastType,
  DEFAULT_COAST_PARAMS,
  classifyCoast,
  computeCoasts,
  shapeShelf,
  seasonalWaveExposure,
  waveExposure,
} from '../../../../src/world/planet';
import { oceanMask, type CoastFieldInputs } from '../../../../src/world/planet/coasts';
import { prevailingWind } from '../../../../src/world/planet/climate';
import { NO_NEIGHBOUR, createPlanetGrid, type PlanetGrid } from '../../../../src/world/planetGrid';

const DEG = 180 / Math.PI;
const grid: PlanetGrid = createPlanetGrid(32);
const N = grid.cellCount;
const lat = new Float64Array(N);
const lon = new Float64Array(N);
for (let c = 0; c < N; c++) {
  const ll = vec3ToLatLon({
    x: grid.centers[3 * c] as number,
    y: grid.centers[3 * c + 1] as number,
    z: grid.centers[3 * c + 2] as number,
  });
  lat[c] = ll.lat * DEG;
  lon[c] = ll.lon * DEG;
}

/**
 * Synthetic continent: lat [-30, 30], lon [0, 60] degrees in a deep ocean. The west half is a
 * gentle plain (a low coast: 0.1 = 25 m at the shore), the east coast a high plateau ending at
 * the sea (0.6 = 150 m: a cliff). Uniform easterly wind (blowing toward the west), so the east
 * coast is windward (open fetch) and the west coast is the lee.
 */
function continent(): Float32Array {
  const e = new Float32Array(N);
  for (let c = 0; c < N; c++) {
    const la = lat[c] as number;
    const lo = lon[c] as number;
    if (Math.abs(la) > 30 || lo < 0 || lo > 60) {
      e[c] = -0.6;
      continue;
    }
    e[c] = lo < 40 ? 0.1 + 0.004 * lo : 0.6;
  }
  return e;
}

function inputs(
  elevation: Float32Array,
  meanC: number,
  coldestC: number,
  mouth?: { cell: number; to: number; discharge: number },
): CoastFieldInputs {
  const flowTo = new Int32Array(N).fill(-1);
  const river = new Uint8Array(N);
  const discharge = new Float32Array(N);
  if (mouth) {
    river[mouth.cell] = 1;
    flowTo[mouth.cell] = mouth.to;
    discharge[mouth.cell] = mouth.discharge;
  }
  const t = (v: number): Float32Array => new Float32Array(N).fill(v);
  return {
    elevation,
    lakeId: new Int32Array(N).fill(-1),
    river,
    flowTo,
    discharge,
    windEast: t(-6),
    windNorth: t(0),
    temperatureMean: t(meanC),
    temperatureSeasons: [t(meanC), t(meanC + 4), t(meanC), t(coldestC)],
  };
}

/** Land shore cells of the synthetic continent, by coast side (west lon < 30, east). */
function shoreCells(elevation: Float32Array): { west: number[]; east: number[] } {
  const ocean = oceanMask(elevation, new Int32Array(N).fill(-1));
  const west: number[] = [];
  const east: number[] = [];
  for (let c = 0; c < N; c++) {
    if (ocean[c] === 1 || Math.abs(lat[c] as number) > 24) continue;
    let sea = false;
    for (let k = 0; k < 8; k++) {
      const d = grid.neighbours[c * 8 + k] as number;
      if (d !== NO_NEIGHBOUR && ocean[d] === 1) sea = true;
    }
    if (!sea) continue;
    if ((lon[c] as number) < 30) west.push(c);
    else east.push(c);
  }
  return { west, east };
}

const share = (cells: number[], coast: Uint8Array, t: number): number =>
  cells.filter((c) => coast[c] === t).length / cells.length;

describe('coast classification rule (M3-02)', () => {
  const base = { slope: 0.2, exposure: 0.3, meanC: 12, coldestC: 4, mouthDischarge: 0 };
  it('gives every class from slope, exposure, temperature and river mouths', () => {
    expect(classifyCoast(base)).toBe(CoastType.Beach);
    expect(classifyCoast({ ...base, slope: 0.9 })).toBe(CoastType.Cliff);
    // Wave-cut cliffs: moderately steep and exposed.
    expect(classifyCoast({ ...base, slope: 0.55, exposure: 0.2 })).toBe(CoastType.Rocky);
    expect(classifyCoast({ ...base, slope: 0.55, exposure: 0.6 })).toBe(CoastType.Cliff);
    expect(classifyCoast({ ...base, slope: 0.45 })).toBe(CoastType.Rocky);
    expect(classifyCoast({ ...base, slope: 0.25, exposure: 0.6 })).toBe(CoastType.Rocky);
    // Ice-scoured.
    expect(classifyCoast({ ...base, slope: 0.17, meanC: -8, coldestC: -20 })).toBe(CoastType.Rocky);
    expect(classifyCoast({ ...base, slope: 0.05, exposure: 0.1 })).toBe(CoastType.Marsh);
    expect(classifyCoast({ ...base, mouthDischarge: 1 })).toBe(CoastType.Marsh);
    // A small river does not make a delta; a cliff keeps its face (the river cuts a gorge).
    expect(classifyCoast({ ...base, mouthDischarge: 0.1 })).toBe(CoastType.Beach);
    expect(classifyCoast({ ...base, slope: 0.9, mouthDischarge: 3 })).toBe(CoastType.Cliff);
    expect(classifyCoast({ ...base, meanC: 26, coldestC: 22 })).toBe(CoastType.Coral);
    // Coral needs warm water all year.
    expect(classifyCoast({ ...base, meanC: 26, coldestC: 12 })).toBe(CoastType.Beach);
    expect(classifyCoast({ ...base, slope: 0.9, meanC: 26, coldestC: 22 })).toBe(CoastType.Cliff);
    expect(COAST_NAMES).toHaveLength(6);
  });
});

describe('coasts on a synthetic continent (M3-02)', () => {
  const elevation = continent();
  const { west, east } = shoreCells(elevation);

  it('has a windward east coast more exposed than the lee west coast', () => {
    expect(west.length).toBeGreaterThan(10);
    expect(east.length).toBeGreaterThan(10);
    const ocean = oceanMask(elevation, new Int32Array(N).fill(-1));
    const mean = (cells: number[]): number =>
      cells.reduce((s, c) => s + waveExposure(grid, ocean, c, -6, 0), 0) / cells.length;
    expect(mean(east)).toBeGreaterThan(0.5);
    expect(mean(west)).toBeLessThan(0.3);
    expect(mean(east)).toBeGreaterThan(mean(west) + 0.3);
    // No wind: only the openness term, the same on both sides.
    for (const c of [...east, ...west]) {
      const e = waveExposure(grid, ocean, c, 0, 0);
      expect(e).toBeGreaterThanOrEqual(0);
      expect(e).toBeLessThanOrEqual(DEFAULT_COAST_PARAMS.opennessShare + 1e-12);
    }
  });

  it('puts cliffs on the steep coast and beaches on the gentle one (temperate)', () => {
    const r = computeCoasts(grid, inputs(elevation, 14, 6));
    expect(share(east, r.coast, CoastType.Cliff)).toBeGreaterThan(0.8);
    expect(share(west, r.coast, CoastType.Beach)).toBeGreaterThan(0.6);
    expect(share(west, r.coast, CoastType.Cliff)).toBe(0);
  });

  it('turns the gentle coast into coral shallows in the tropics, rocky shores when frozen', () => {
    const warm = computeCoasts(grid, inputs(elevation, 27, 23));
    expect(share(west, warm.coast, CoastType.Coral)).toBeGreaterThan(0.6);
    expect(share(east, warm.coast, CoastType.Cliff)).toBeGreaterThan(0.8);
    const cold = computeCoasts(grid, inputs(elevation, -10, -25));
    expect(share(west, cold.coast, CoastType.Rocky)).toBeGreaterThan(0.6);
  });

  it('makes a delta at a large river mouth and its shore neighbours', () => {
    const ocean = oceanMask(elevation, new Int32Array(N).fill(-1));
    const mouth = west.find((c) => Math.abs(lat[c] as number) < 3) as number;
    let to = -1;
    for (let k = 0; k < 8 && to < 0; k++) {
      const d = grid.neighbours[mouth * 8 + k] as number;
      if (d !== NO_NEIGHBOUR && ocean[d] === 1) to = d;
    }
    const r = computeCoasts(grid, inputs(elevation, 14, 6, { cell: mouth, to, discharge: 2 }));
    expect(r.coast[mouth]).toBe(CoastType.Marsh);
    // The ocean cell the river flows into votes for the delta too.
    expect(r.coast[to]).toBe(CoastType.Marsh);
    const without = computeCoasts(grid, inputs(elevation, 14, 6));
    expect(without.coast[mouth]).toBe(CoastType.Beach);
  });

  it('classifies exactly the shore cells (land next to sea, sea next to land)', () => {
    const r = computeCoasts(grid, inputs(elevation, 14, 6));
    const ocean = oceanMask(elevation, new Int32Array(N).fill(-1));
    for (let c = 0; c < N; c++) {
      let other = false;
      for (let k = 0; k < 8; k++) {
        const d = grid.neighbours[c * 8 + k] as number;
        if (d !== NO_NEIGHBOUR && ocean[d] !== ocean[c]) other = true;
      }
      if (other) expect(r.coast[c]).toBeGreaterThan(0);
      else {
        expect(r.coast[c]).toBe(0);
        expect(r.coastExposure[c]).toBe(0);
      }
      expect(r.coastExposure[c]).toBeGreaterThanOrEqual(0);
      expect(r.coastExposure[c]).toBeLessThanOrEqual(1);
    }
  });

  it('is deterministic', () => {
    const a = computeCoasts(grid, inputs(elevation, 20, 10));
    const b = computeCoasts(grid, inputs(elevation, 20, 10));
    expect(a.coast).toEqual(b.coast);
    expect(a.coastExposure).toEqual(b.coastExposure);
  });
});

describe('wave exposure at mid and high latitudes (M3-18)', () => {
  /**
   * Land block lat [L - 12, L + 12], lon [0, 50] in a deep ocean. Shore cells by side: south /
   * north (within 4 degrees of that edge, away from the lon edges), west / east (likewise).
   */
  function block(L: number): {
    ocean: Uint8Array;
    side: Record<'south' | 'north' | 'west' | 'east', number[]>;
  } {
    const e = new Float32Array(N);
    for (let c = 0; c < N; c++) {
      const la = lat[c] as number;
      const lo = lon[c] as number;
      e[c] = Math.abs(la - L) <= 12 && lo >= 0 && lo <= 50 ? 0.1 : -0.6;
    }
    const ocean = oceanMask(e, new Int32Array(N).fill(-1));
    const side = {
      south: [] as number[],
      north: [] as number[],
      west: [] as number[],
      east: [] as number[],
    };
    for (let c = 0; c < N; c++) {
      if (ocean[c] === 1) continue;
      let sea = false;
      for (let k = 0; k < 8; k++) {
        const d = grid.neighbours[c * 8 + k] as number;
        if (d !== NO_NEIGHBOUR && ocean[d] === 1) sea = true;
      }
      if (!sea) continue;
      const la = lat[c] as number;
      const lo = lon[c] as number;
      const midLon = lo > 8 && lo < 42;
      const midLat = Math.abs(la - L) < 7;
      if (midLon && la < L - 8) side.south.push(c);
      if (midLon && la > L + 8) side.north.push(c);
      if (midLat && lo < 8) side.west.push(c);
      if (midLat && lo > 42) side.east.push(c);
    }
    return { ocean, side };
  }

  const mean = (ocean: Uint8Array, cells: number[], we: number, wn: number): number =>
    cells.reduce((s, c) => s + waveExposure(grid, ocean, c, we, wn), 0) / cells.length;

  for (const L of [50, 60, -50, -60]) {
    it(`exposes the windward coast more than the lee at ${L} degrees`, () => {
      const { ocean, side } = block(L);
      for (const cells of Object.values(side)) expect(cells.length).toBeGreaterThan(3);
      // Meridional winds (the north basis: until M3-18 these were reversed poleward of 45).
      expect(mean(ocean, side.south, 0, 8)).toBeGreaterThan(mean(ocean, side.north, 0, 8) + 0.3);
      expect(mean(ocean, side.north, 0, -8)).toBeGreaterThan(mean(ocean, side.south, 0, -8) + 0.3);
      // The prevailing wind there (westerlies with a poleward or equatorward part).
      const w = new Float64Array(2);
      prevailingWind(L, w);
      const we = w[0] as number;
      const wn = w[1] as number;
      const [up, lee] = we > 0 ? [side.west, side.east] : [side.east, side.west];
      expect(mean(ocean, up, we, wn)).toBeGreaterThan(mean(ocean, lee, we, wn) + 0.2);
      // A wind from the south-west (toward the north-east) favours the south and west coasts.
      const sw = mean(ocean, [...side.south, ...side.west], 6, 6);
      const ne = mean(ocean, [...side.north, ...side.east], 6, 6);
      expect(sw).toBeGreaterThan(ne + 0.3);
    });
  }

  it('averages the exposure over seasonal winds (M3-15 monsoon coasts)', () => {
    const { ocean, side } = block(50);
    const uniform = (v: number) => [0, 1, 2, 3].map(() => new Float32Array(N).fill(v));
    // Four identical seasons: exactly the single-wind exposure.
    for (const c of [...side.south, ...side.west]) {
      expect(seasonalWaveExposure(grid, ocean, c, uniform(6), uniform(-3))).toBeCloseTo(
        waveExposure(grid, ocean, c, 6, -3),
        12,
      );
    }
    // Onshore half the year, offshore the other half: the mean of the two exposures.
    const east = [0, 1, 2, 3].map((s) => new Float32Array(N).fill(s < 2 ? 8 : -8));
    const north = uniform(0);
    for (const c of side.west) {
      const both = seasonalWaveExposure(grid, ocean, c, east, north);
      const on = waveExposure(grid, ocean, c, 8, 0);
      const off = waveExposure(grid, ocean, c, -8, 0);
      expect(both).toBeCloseTo((on + off) / 2, 12);
      expect(on).toBeGreaterThan(off + 0.2);
    }
  });
});

describe('continental shelf (M3-02)', () => {
  const cell = Math.PI / 2 / grid.n;
  /** Ocean cells on the equator east of the continent, by distance (cells) from the coast. */
  function eastProfile(e: Float32Array): { d: number; depthM: number }[] {
    const out: { d: number; depthM: number }[] = [];
    for (let c = 0; c < N; c++) {
      if (Math.abs(lat[c] as number) > 1.5 || (lon[c] as number) < 60 || (lon[c] as number) > 120)
        continue;
      if ((e[c] as number) >= 0) continue;
      out.push({
        d: ((lon[c] as number) - 60) / DEG / cell,
        depthM: (-(e[c] as number) * 254.84) as number,
      });
    }
    return out.sort((a, b) => a.d - b.d);
  }

  it('gives a shallow shelf deepening offshore, keeps land and deep ocean, never makes land', () => {
    const before = continent();
    const e = before.slice();
    // The profile itself, without the coastline constraint (tested below): the test coast is a
    // 150 m cliff, whose first ring the constraint keeps deep.
    shapeShelf(grid, e, new Int32Array(N).fill(-1), null, {
      ...DEFAULT_COAST_PARAMS,
      shelfCoastShift: 1,
    });
    for (let c = 0; c < N; c++) {
      if ((before[c] as number) >= 0) expect(e[c]).toBe(before[c]);
      else expect(e[c] as number).toBeLessThanOrEqual(-metresToElevation(0.5) + 1e-7);
    }
    const p = eastProfile(e);
    expect(p.length).toBeGreaterThan(5);
    const near = p[0] as { d: number; depthM: number };
    expect(near.depthM).toBeGreaterThan(DEFAULT_COAST_PARAMS.shelfCoastDepthM - 1);
    expect(near.depthM).toBeLessThan(DEFAULT_COAST_PARAMS.shelfCoastDepthM + 4);
    for (let i = 1; i < p.length; i++) {
      expect((p[i] as { depthM: number }).depthM).toBeGreaterThanOrEqual(
        (p[i - 1] as { depthM: number }).depthM - 1e-3,
      );
    }
    // Beyond the shelf and its slope the floor is untouched.
    const far = p.filter(
      (q) =>
        q.d > DEFAULT_COAST_PARAMS.shelfWidthPassive + DEFAULT_COAST_PARAMS.shelfSlopeWidth + 1.5,
    );
    expect(far.length).toBeGreaterThan(0);
    for (const q of far) expect(q.depthM).toBeCloseTo(0.6 * 254.84, 3);
  });

  it('moves the drawn coastline at most shelfCoastShift of a cell seaward (M3-12)', () => {
    // A coast whose land height varies along it: the zero crossing of the bilinear elevation
    // between each land cell and its ocean neighbour must keep that variation (a constant shallow
    // first ring would pin every crossing to just off the ocean cell centre: a ruler coast).
    const before = continent();
    for (let c = 0; c < N; c++) {
      const lo = lon[c] as number;
      if ((before[c] as number) > 0 && lo >= 40)
        before[c] = 0.05 + (0.5 * ((lat[c] as number) + 30)) / 60;
    }
    const e = before.slice();
    shapeShelf(grid, e, new Int32Array(N).fill(-1), null);
    const shift = DEFAULT_COAST_PARAMS.shelfCoastShift;
    let pairs = 0;
    let minT = 1;
    let maxT = 0;
    for (let c = 0; c < N; c++) {
      if ((before[c] as number) <= 0) continue;
      for (let k = 0; k < 8; k += 2) {
        const m = grid.neighbours[c * 8 + k] as number;
        if (m < 0 || (before[m] as number) >= 0) continue;
        const a = before[c] as number;
        const t0 = a / (a - (before[m] as number));
        const t1 = a / (a - (e[m] as number));
        expect(t1).toBeGreaterThanOrEqual(t0 - 1e-6);
        expect(t1).toBeLessThanOrEqual(t0 + shift + 1e-6);
        pairs++;
        if ((lon[c] as number) > 50) {
          minT = Math.min(minT, t1);
          maxT = Math.max(maxT, t1);
        }
      }
    }
    expect(pairs).toBeGreaterThan(50);
    // Along the east coast the crossing still varies with the land height.
    expect(maxT - minT).toBeGreaterThan(0.2);
  });

  it('is narrower on an active margin (convergent boundary offshore)', () => {
    const passive = continent();
    shapeShelf(grid, passive, new Int32Array(N).fill(-1), null);
    const active = continent();
    const boundary = new Uint8Array(N);
    for (let c = 0; c < N; c++) {
      const lo = lon[c] as number;
      if (Math.abs(lat[c] as number) < 30 && lo > 62 && lo < 66) boundary[c] = 1;
    }
    shapeShelf(grid, active, new Int32Array(N).fill(-1), boundary);
    const at = (e: Float32Array, d: number): number => {
      const p = eastProfile(e);
      return (p.find((q) => q.d >= d) as { depthM: number }).depthM;
    };
    expect(at(active, 3.5)).toBeGreaterThan(at(passive, 3.5) + 10);
  });
});
