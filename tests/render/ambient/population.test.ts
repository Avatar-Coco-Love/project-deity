import { describe, expect, it } from 'vitest';
import {
  AMBIENT_KINDS,
  AMBIENT_WRAP_S,
  type AmbientKind,
  BOB_M,
} from '../../../src/render/ambient/kinds';
import {
  AT_POS,
  AT_STATE,
  AT_VECTOR,
  type AmbientWorld,
  type Brood,
  type BroodContext,
  GROUND_CELLS,
  SKY_CELLS,
  STRIDE,
  type SurfaceAt,
  cellAt,
  createBrood,
  flightNumber,
  groundBrood,
  placeInCell,
  skyBrood,
} from '../../../src/render/ambient/population';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import { seasonBlendWeights, seasonTrendWeights } from '../../../src/shared/solar';
import { Biome } from '../../../src/world/biomes';
import { FIRST_SEASON } from '../../../src/world/chunkSurface';
import { flat, meadow } from './helpers';

const M = PLANET_RADIUS_M;
const row = (key: string): number => AMBIENT_KINDS.findIndex((k) => k.key === key);

function context(
  world: AmbientWorld,
  surfaceAt: SurfaceAt,
  over: Partial<BroodContext> & { year?: number } = {},
): BroodContext {
  const { year = 0.25, ...rest } = over;
  return {
    seed: 7,
    kinds: AMBIENT_KINDS,
    awake: AMBIENT_KINDS.map(() => 1),
    world,
    surfaceAt,
    surfaceHeight: () => 0,
    radius: 1,
    season: { blend: seasonBlendWeights(year), trend: seasonTrendWeights(year) },
    seasonW: FIRST_SEASON,
    riverRise: 0,
    anchor: { x: 0, y: 0, z: 0 },
    ...rest,
  };
}

/** Individuals per kind over some cells. */
function census(c: BroodContext, cells = 200): Record<string, number> {
  const brood = createBrood();
  const n: Record<string, number> = {};
  for (let i = 0; i < cells; i++) {
    expect(groundBrood(c, 60_000 + i, brood)).toBe(true);
    for (let k = 0; k < brood.count; k++) {
      const { key } = AMBIENT_KINDS[brood.data[k * STRIDE + AT_STATE] as number] as AmbientKind;
      n[key] = (n[key] ?? 0) + 1;
    }
  }
  return n;
}
const copy = (b: Brood): number[] => [b.count, ...b.data.slice(0, b.count * STRIDE)];

describe('ambient population', () => {
  it('finds the cell of every place in it', () => {
    for (const n of [GROUND_CELLS, SKY_CELLS]) {
      for (let i = 0; i < 300; i++) {
        const cell = (i * 7919) % (6 * n * n);
        const p = placeInCell(n, cell, 0.1 + 0.8 * ((i * 0.37) % 1), 0.1 + 0.8 * ((i * 0.61) % 1));
        expect(cellAt(n, p.x, p.y, p.z)).toBe(cell);
      }
    }
  });

  it('is the same for the same seed and cell, in any order', () => {
    const c = context(meadow(), flat(20));
    const brood = createBrood();
    const cells = Array.from({ length: 40 }, (_, i) => 1000 + i);
    const first = cells.map((cell) => (groundBrood(c, cell, brood), copy(brood)));
    const again = [...cells].reverse().map((cell) => (groundBrood(c, cell, brood), copy(brood)));
    expect(again.reverse()).toEqual(first);
    const other = context(meadow(), flat(20), { seed: 8 });
    expect(cells.map((cell) => (groundBrood(other, cell, brood), copy(brood)))).not.toEqual(first);
  });

  it('puts insects on meadows, fish in the shallows, leaves under autumn trees', () => {
    const summer = census(context(meadow(), flat(20)));
    expect(summer.butterfly).toBeGreaterThan(200);
    expect(Object.keys(summer).sort()).toEqual(['butterfly', 'firefly']);

    const sea = meadow({ biome: Biome.Ocean, water: 'ocean', coast: 1, grass: 0, tree: 0 });
    expect(Object.keys(census(context(sea, flat(-1.6))))).toEqual(['fish']);
    expect(census(context(sea, flat(-12)))).toEqual({});
    expect(census(context(sea, flat(0.5)))).toEqual({});

    const forest = meadow({
      biome: Biome.Forest,
      tree: 0.7,
      grass: 0,
      seasonsC: [9, 19, 9, -3],
    });
    expect(census(context(forest, flat(20))).leaf).toBeUndefined();
    expect(census(context(forest, flat(20), { year: 0.5 })).leaf).toBeGreaterThan(200);
  });

  it('leaves out kinds that are not out, without moving the others', () => {
    const brood = createBrood();
    const all = context(meadow(), flat(20));
    const some = { ...all, awake: AMBIENT_KINDS.map((k) => (k.key === 'firefly' ? 0 : 1)) };
    for (let cell = 0; cell < 50; cell++) {
      groundBrood(all, cell, brood);
      const kept = Array.from(brood.ids.slice(0, brood.count)).filter(
        (_, k) => brood.data[k * STRIDE + AT_STATE] !== row('firefly'),
      );
      groundBrood(some, cell, brood);
      expect(Array.from(brood.ids.slice(0, brood.count))).toEqual(kept);
    }
  });

  it('waits where no terrain is drawn', () => {
    const c = context(meadow(), () => false);
    const brood = createBrood();
    let waiting = 0;
    for (let cell = 0; cell < 50; cell++) if (!groundBrood(c, cell, brood)) waiting++;
    expect(waiting).toBeGreaterThan(30);
    expect(brood.count).toBe(0);
  });

  it('keeps insects over the ground and the water everywhere on their beat', () => {
    // A river bed winding through rolling banks, with its water 0.9 m deep in the middle.
    const [river, bank] = [900, 420];
    const land = (x: number, y: number, z: number): number =>
      1.2 * Math.sin(bank * x) * Math.cos(bank * (y + z)) +
      3 * Math.min(1, 6 * Math.abs(Math.sin(river * 0.3 * (x + 0.4 * y - z)))) -
      1.8;
    const level = (x: number, y: number, z: number): number => Math.max(0, land(x, y, z));
    const e = 1e-5;
    const surface: SurfaceAt = (x, y, z, s, rise, out) => {
      flat(land(x, y, z))(x, y, z, s, rise, out);
      const g = [
        land(x + e, y, z) - land(x - e, y, z),
        land(x, y + e, z) - land(x, y - e, z),
        land(x, y, z + e) - land(x, y, z - e),
      ].map((v) => v / (2 * e * M)) as [number, number, number];
      const radial = g[0] * x + g[1] * y + g[2] * z;
      const n = [x, y, z].map((v, i) => v - ((g[i] as number) - radial * v));
      const l = Math.hypot(...n);
      [out.nx, out.ny, out.nz] = n.map((v) => v / l) as [number, number, number];
      return true;
    };
    const c = context(meadow({ water: 'river' }), surface);
    const brood = createBrood();
    const seen: Record<string, number> = {};
    let lowest = Infinity;
    for (let cell = 60_000; cell < 60_120; cell++) {
      groundBrood(c, cell, brood);
      for (let k = 0; k < brood.count; k++) {
        const o = brood.data.subarray(k * STRIDE);
        const kind = AMBIENT_KINDS[o[AT_STATE] as number] as AmbientKind;
        if (kind.motion === 'swim') continue;
        seen[kind.key] = (seen[kind.key] ?? 0) + 1;
        const bob = BOB_M[kind.motion === 'dart' ? 'dart' : 'flutter'];
        const p = [0, 1, 2].map((i) => o[AT_POS + i] as number) as [number, number, number];
        const r = Math.hypot(...p);
        const up = p.map((v) => v / r) as [number, number, number];
        const h = Math.hypot(up[0], up[2]);
        const east = [up[2] / h, 0, -up[0] / h] as const;
        const north = [
          up[1] * east[2],
          up[2] * east[0] - up[0] * east[2],
          -up[1] * east[0],
        ] as const;
        // The shader's path stays in this square; `at` as it computes it, at the lowest bob.
        for (let i = -1; i <= 1; i += 0.125) {
          for (let j = -1; j <= 1; j += 0.125) {
            const at = [0, 1, 2].map(
              (n) => kind.rangeM * (i * (east[n] as number) + j * (north[n] as number)),
            );
            const rise = at.reduce((sum, v, n) => sum + v * (o[AT_VECTOR + n] as number), 0);
            const q = p.map(
              (v, n) => v + (at[n] as number) + (rise - bob[0] - bob[1]) * (up[n] as number),
            ) as [number, number, number];
            const l = Math.hypot(...q);
            lowest = Math.min(lowest, l - M - level(q[0] / l, q[1] / l, q[2] / l));
          }
        }
      }
    }
    expect(seen.dragonfly).toBeGreaterThan(40);
    expect(seen.butterfly).toBeGreaterThan(40);
    expect(lowest).toBeGreaterThan(0.1);
  });

  it('starts a new flight every period, deterministically', () => {
    const k = AMBIENT_KINDS[row('bird')] as AmbientKind;
    const period = AMBIENT_WRAP_S / k.cycles;
    const at = flightNumber(7, k, 11, 100);
    expect(flightNumber(7, k, 11, 100 + period)).toBe(at + 1);
    const c = context(meadow(), flat(20));
    const flights = Array.from({ length: 20 }, (_, i) => {
      const brood = createBrood();
      skyBrood(c, row('bird'), 11, i, brood);
      return copy(brood);
    });
    const brood = createBrood();
    skyBrood(c, row('bird'), 11, 3, brood);
    expect(copy(brood)).toEqual(flights[3]);
    // Some of the time, with a few birds each, not always the same.
    const sizes = flights.map((f) => f[0] as number);
    expect(sizes.filter((n) => n === 0).length).toBeGreaterThan(0);
    expect(sizes.filter((n) => n >= 3 && n <= 6).length).toBeGreaterThan(5);
  });

  it('carries birds over the hills on their way', () => {
    const hill = (x: number, y: number, z: number): number =>
      (30 + 25 * Math.sin(x * 90) * Math.cos(y * 70 + z * 50)) / M;
    const c = context(meadow(), flat(20), { surfaceHeight: hill });
    const brood = createBrood();
    let checked = 0;
    for (let cell = 0; cell < 60; cell++) {
      skyBrood(c, row('bird'), cell, 0, brood);
      for (let k = 0; k < brood.count; k++) {
        const o = brood.data.subarray(k * STRIDE);
        for (let s = 0; s <= 1; s += 0.125) {
          const p = [0, 1, 2].map(
            (i) => (o[AT_POS + i] as number) + s * (o[AT_VECTOR + i] as number),
          ) as [number, number, number];
          const l = Math.hypot(...p);
          const up = l + 4 * s * (1 - s) * (o[AT_VECTOR + 3] as number) - M;
          expect(up - hill(p[0] / l, p[1] / l, p[2] / l) * M).toBeGreaterThan(20);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
  });
});
