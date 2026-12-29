/**
 * What people can walk on (M5-04): one byte per 16 m cell of a flat map around a settlement, made
 * from the world when first asked for. A path is searched in a copy of a part of it
 * ({@link GroundWindow}), so thinking needs no terrain. A cell is a function of the world as it is,
 * whenever it was made: what an edit touches is forgotten. See docs/ARCHITECTURE.md, "Movement".
 */

import { type LocalPlane, localPlane } from '../../shared/localPlane';
import type { SurfacePoint } from '../../shared/types';
import type { GroundMemo } from '../../world/planetTerrain';
import type { World } from '../../world/worldQuery';
import { WALK_GROUND } from './params';
import { type Flat, type Round, isInRound } from './rounds';

/** The world queries walking needs. */
export type WalkWorld = Pick<World, 'standingWaterAt' | 'elevationM'> &
  Partial<Pick<World, 'rememberGround' | 'dryElevationM' | 'temperatureC'>>;

/**
 * Values of a cell: closed (water, an effigy), dry but too steep, or open: how dear a metre is,
 * `FLAT` on level ground.
 */
export const CLOSED = 0;
export const FLAT = 32;
export const STEEP = WALK_GROUND.climbCost;
export const isOpenCell = (value: number): boolean => value !== CLOSED && value !== STEEP;
/** Not looked at yet; never handed out. */
const UNKNOWN = 255;

/** A rectangle of cells as plain data; cell (0, 0) begins at `east0`, `north0` cells from `middle`. */
export interface GroundWindow {
  readonly middle: SurfacePoint;
  readonly east0: number;
  readonly north0: number;
  readonly width: number;
  readonly height: number;
  /** Row by row, from the south. */
  readonly cells: Uint8Array;
}

export interface WalkGround {
  readonly middle: SurfacePoint;
  readonly plane: LocalPlane;
  /** The value of a cell, by its number of cells east and north of the middle. */
  cell(east: number, north: number): number;
  /** The value of the cell of a unit direction. */
  at(p: SurfacePoint): number;
  /** Huts and other things on it that are smaller than a cell (M5-05); set by whoever knows them. */
  rounds: readonly Round[];
  /** Whether one can stand at a unit direction: an open cell, and in none of the `rounds`. */
  isOpen(p: SurfacePoint): boolean;
  window(east0: number, north0: number, width: number, height: number): GroundWindow;
  /** Looks at up to `count` more cells near the middle; false once all are known. */
  prepare(count: number): boolean;
  /** Looks at up to `count` more cells of such a window; whether all of it are known. */
  prepareWindow(
    east0: number,
    north0: number,
    width: number,
    height: number,
    count: number,
  ): boolean;
  /** The ground within `metres` of a unit direction is not what it was. */
  changed(center: SurfacePoint, metres: number): void;
}

/** Cells of a disc, from the middle outward. */
const READY: readonly (readonly [number, number])[] = (() => {
  const k = Math.ceil(WALK_GROUND.readyRadiusM / WALK_GROUND.cellM);
  const cells: [number, number][] = [];
  for (let i = -k; i < k; i++) {
    for (let j = -k; j < k; j++) {
      if ((i + 0.5) ** 2 + (j + 0.5) ** 2 <= k * k) cells.push([i, j]);
    }
  }
  return cells.sort(
    ([a, b], [c, d]) => (a + 0.5) ** 2 + (b + 0.5) ** 2 - (c + 0.5) ** 2 - (d + 0.5) ** 2,
  );
})();

/** `obstacles`: unit directions of what stands on the ground; tell `changed` when there are more. */
export function createWalkGround(
  world: WalkWorld,
  middle: SurfacePoint,
  obstacles: () => readonly SurfacePoint[] = () => [],
): WalkGround {
  /** One number per tile; far more of them than a settlement ever reaches. */
  const tileKey = (i: number, j: number): number => (i + 2048) * 4096 + (j + 2048);
  const { cellM, tileCells: T, probes, maxSlope, slopeCost, effigyM } = WALK_GROUND;
  const plane = localPlane(middle);
  const tiles = new Map<number, Uint8Array>();
  const heights = new Float64Array(probes * probes);
  /** Probes between two cells: they share those on their edges. */
  const P = probes - 1;
  const step = cellM / P;
  const at = [0, 0];
  let ready = 0;

  /** By tile, what is remembered of each probe: the land changes often, what is under it never. */
  const spots = new Map<number, (GroundMemo | null)[]>();
  /** Height (metres) of the ground at a probe, by its number east and north; NaN: water. */
  const probe = (i: number, j: number): number => {
    const { x, y, z } = plane.at((i * cellM) / P, (j * cellM) / P);
    const side = T * P;
    const ti = Math.floor(i / side);
    const tj = Math.floor(j / side);
    const key = tileKey(ti, tj);
    let known = spots.get(key);
    if (!known) spots.set(key, (known = []));
    const k = (j - tj * side) * side + (i - ti * side);
    const memo = (known[k] ??= world.rememberGround?.(x, y, z) ?? null);
    if (memo && world.dryElevationM) return world.dryElevationM(x, y, z, memo);
    return world.standingWaterAt(x, y, z) === 'none' ? world.elevationM(x, y, z) : NaN;
  };

  /** Metres east and north of what stands on the ground within reach of the map. */
  let taken: [number, number][] | null = null;
  const standingHere = (): [number, number][] =>
    (taken ??= obstacles()
      .filter((p) => p.x * middle.x + p.y * middle.y + p.z * middle.z > 0)
      .map((p) => {
        const out: [number, number] = [0, 0];
        plane.locate(p, out);
        return out;
      }));

  const isTaken = (east: number, north: number): boolean =>
    standingHere().some(([e, n]) => {
      const de = Math.max(0, east * cellM - e, e - (east + 1) * cellM);
      const dn = Math.max(0, north * cellM - n, n - (north + 1) * cellM);
      return de * de + dn * dn < effigyM * effigyM;
    });

  const look = (east: number, north: number): number => {
    if (isTaken(east, north)) return CLOSED;
    for (let j = 0; j < probes; j++) {
      for (let i = 0; i < probes; i++) {
        const height = probe(east * P + i, north * P + j);
        if (Number.isNaN(height)) return CLOSED;
        heights[j * probes + i] = height;
      }
    }
    // Over two probes, so that a bump does not close the way.
    let steepest = 0;
    for (let j = 0; j + 2 < probes; j++) {
      for (let i = 0; i + 2 < probes; i++) {
        const h = heights[j * probes + i] as number;
        const e = (heights[j * probes + i + 2] as number) - h;
        const n = (heights[(j + 2) * probes + i] as number) - h;
        steepest = Math.max(steepest, e * e + n * n);
      }
    }
    const slope = Math.sqrt(steepest) / (2 * step);
    return slope <= maxSlope ? Math.round(FLAT * (1 + slopeCost * slope)) : STEEP;
  };

  const cell = (east: number, north: number): number => {
    const ti = Math.floor(east / T);
    const tj = Math.floor(north / T);
    const key = tileKey(ti, tj);
    let tile = tiles.get(key);
    if (!tile) tiles.set(key, (tile = new Uint8Array(T * T).fill(UNKNOWN)));
    const k = (north - tj * T) * T + (east - ti * T);
    if (tile[k] === UNKNOWN) tile[k] = look(east, north);
    return tile[k] as number;
  };

  const isKnown = (east: number, north: number): boolean => {
    const [ti, tj] = [Math.floor(east / T), Math.floor(north / T)];
    const tile = tiles.get(tileKey(ti, tj));
    return tile !== undefined && tile[(north - tj * T) * T + (east - ti * T)] !== UNKNOWN;
  };

  const valueAt = (p: SurfacePoint): number => {
    plane.locate(p, at);
    const [e, n] = at as [number, number];
    return cell(Math.floor(e / cellM), Math.floor(n / cellM));
  };

  return {
    middle,
    plane,
    rounds: [],
    cell,
    at: valueAt,
    isOpen(p) {
      if (!isOpenCell(valueAt(p))) return false;
      plane.locate(p, at);
      return !isInRound(at as unknown as Flat, this.rounds, 0.6);
    },
    window(east0, north0, width, height) {
      const cells = new Uint8Array(width * height);
      for (let j = 0; j < height; j++) {
        for (let i = 0; i < width; i++) cells[j * width + i] = cell(east0 + i, north0 + j);
      }
      return { middle, east0, north0, width, height, cells };
    },
    prepare(count) {
      for (let left = count; left > 0 && ready < READY.length; ready++) {
        const [i, j] = READY[ready] as readonly [number, number];
        if (isKnown(i, j)) continue;
        cell(i, j);
        left--;
      }
      return ready < READY.length;
    },
    prepareWindow(east0, north0, width, height, count) {
      let left = count;
      for (let j = 0; j < height; j++) {
        for (let i = 0; i < width; i++) {
          if (isKnown(east0 + i, north0 + j)) continue;
          if (left-- <= 0) return false;
          cell(east0 + i, north0 + j);
        }
      }
      return true;
    },
    changed(center, metres) {
      taken = null;
      plane.locate(center, at);
      const [e, n] = at as [number, number];
      // On the other side of the planet the map says nothing.
      if (center.x * middle.x + center.y * middle.y + center.z * middle.z <= 0) return;
      for (const [key, tile] of tiles) {
        const ti = Math.floor(key / 4096) - 2048;
        const tj = (key % 4096) - 2048;
        for (let k = 0; k < tile.length; k++) {
          const east = (ti * T + (k % T) + 0.5) * cellM;
          const north = (tj * T + Math.floor(k / T) + 0.5) * cellM;
          const reach = metres * 1.02 + cellM;
          if ((east - e) ** 2 + (north - n) ** 2 <= reach * reach) tile[k] = UNKNOWN;
        }
      }
      ready = 0;
    },
  };
}
