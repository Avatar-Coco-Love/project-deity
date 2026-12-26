/**
 * What people can walk on (M5-04): one byte per 16 m cell of a flat map around a settlement, made
 * from the world when first asked for. A path is searched in a copy of a part of it
 * ({@link GroundWindow}), so thinking needs no terrain. A cell is a function of the world as it is,
 * whenever it was made: what an edit touches is forgotten. See docs/ARCHITECTURE.md, "Movement".
 */

import { type LocalPlane, localPlane } from '../../shared/localPlane';
import type { SurfacePoint } from '../../shared/types';
import type { World } from '../../world/worldQuery';
import { WALK_GROUND } from './params';

/** The world queries walking needs. */
export type WalkWorld = Pick<World, 'standingWaterAt' | 'elevationM'>;

/** Values of a cell: closed (water, too steep), or how dear a metre is, `FLAT` on level ground. */
export const CLOSED = 0;
export const FLAT = 32;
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
  /** Whether one can stand at a unit direction. */
  isOpen(p: SurfacePoint): boolean;
  window(east0: number, north0: number, width: number, height: number): GroundWindow;
  /** Looks at up to `count` more cells near the middle; false once all are known. */
  prepare(count: number): boolean;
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
  const { cellM, tileCells: T, probes, maxSlope, slopeCost, effigyM } = WALK_GROUND;
  const plane = localPlane(middle);
  const tiles = new Map<number, Uint8Array>();
  const heights = new Float64Array(probes * probes);
  const step = cellM / (probes - 1);
  const at = [0, 0];
  let ready = 0;

  const isTaken = (east: number, north: number): boolean =>
    obstacles().some((p) => {
      if (p.x * middle.x + p.y * middle.y + p.z * middle.z <= 0) return false;
      plane.locate(p, at);
      const [e, n] = at as [number, number];
      const de = Math.max(0, east * cellM - e, e - (east + 1) * cellM);
      const dn = Math.max(0, north * cellM - n, n - (north + 1) * cellM);
      return de * de + dn * dn < effigyM * effigyM;
    });

  const look = (east: number, north: number): number => {
    if (isTaken(east, north)) return CLOSED;
    for (let j = 0; j < probes; j++) {
      for (let i = 0; i < probes; i++) {
        const { x, y, z } = plane.at(east * cellM + i * step, north * cellM + j * step);
        if (world.standingWaterAt(x, y, z) !== 'none') return CLOSED;
        heights[j * probes + i] = world.elevationM(x, y, z);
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
    return slope <= maxSlope ? Math.round(FLAT * (1 + slopeCost * slope)) : CLOSED;
  };

  /** One number per tile; far more of them than a settlement ever reaches. */
  const tileKey = (i: number, j: number): number => (i + 2048) * 4096 + (j + 2048);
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

  return {
    middle,
    plane,
    cell,
    isOpen(p) {
      plane.locate(p, at);
      const [e, n] = at as [number, number];
      return cell(Math.floor(e / cellM), Math.floor(n / cellM)) !== CLOSED;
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
        const tile = tiles.get(tileKey(Math.floor(i / T), Math.floor(j / T)));
        const k = (j - Math.floor(j / T) * T) * T + (i - Math.floor(i / T) * T);
        if (tile && tile[k] !== UNKNOWN) continue;
        cell(i, j);
        left--;
      }
      return ready < READY.length;
    },
    changed(center, metres) {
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
