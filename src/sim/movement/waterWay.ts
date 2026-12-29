/**
 * The way from a village to its fresh water (M5-40): whether somebody with full jars can go it, or
 * steep ground is on it and they have to go a long way round. Pure: a function of the ground.
 * See docs/systems/people.md, "The way to the water".
 */

import type { SurfacePoint } from '../../shared/types';
import type { World } from '../../world/worldQuery';
import { CLOSED, FLAT, type WalkGround } from './ground';
import { WALK_GROUND, WATER_WAY } from './params';
import { Queue } from './path';

export interface WaterWay {
  /** To the nearest fresh water, however steep it is (metres). */
  readonly directM: number;
  /** The shortest one with full jars; Infinity: none, or one far too long. */
  readonly aroundM: number;
  /** Where the direct one ends, at the bank, and the steepest place on it. */
  readonly to: SurfacePoint;
  readonly at: SurfacePoint;
}

const { cellM } = WALK_GROUND;
/** Cells to each side of the middle of the village that are looked at. */
const R = Math.ceil(WATER_WAY.reachM / cellM);
const SIDE = 2 * R;
/** Highest value of a cell (`WalkGround.cell`) that one crosses with full jars. */
const MOST = FLAT * (1 + WALK_GROUND.slopeCost * WATER_WAY.maxSlope);

const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

/** The longest way with full jars at which a village does not yet count as cut off (metres). */
const longestM = (directM: number): number => WATER_WAY.detour * directM + WATER_WAY.extraM;

/** Whether the way with full jars is so much longer that the village counts as cut off. */
export const isCutOff = ({ directM, aroundM }: Pick<WaterWay, 'directM' | 'aroundM'>): boolean =>
  aroundM > longestM(directM);

/** How much of the water they still bring home, in whole percent. */
export const waterBrought = ({ directM, aroundM }: Pick<WaterWay, 'directM' | 'aroundM'>): number =>
  Math.round(100 * Math.min(1, Math.max(WATER_WAY.least, directM / aroundM)));

/**
 * Null: no fresh water that one can walk to is near. With `onlyWhether` a way that is too long is
 * only told as Infinity, for a third of the work: enough for `isCutOff`.
 */
export function waterWay(
  ground: Pick<WalkGround, 'plane' | 'cell'>,
  world: Pick<World, 'standingWaterAt'>,
  onlyWhether = false,
): WaterWay | null {
  const { plane } = ground;
  /** By cell: 1 fresh water in it, 2 none; 0 not looked at. */
  const known = new Uint8Array(SIDE * SIDE);
  const isFresh = (c: number, east: number, north: number): boolean => {
    if (known[c] === 0) {
      known[c] = 2;
      for (let k = 0; k < 9 && known[c] === 2; k++) {
        const { x, y, z } = plane.at(
          (east + (k % 3) / 2) * cellM,
          (north + Math.floor(k / 3) / 2) * cellM,
        );
        const water = world.standingWaterAt(x, y, z);
        if (water === 'lake' || water === 'river') known[c] = 1;
      }
    }
    return known[c] === 1;
  };

  /** The shortest way over cells of at most this value, up to `farthest` metres, from its end back. */
  const shortest = (most: number, farthest: number): readonly [number, number[]] | null => {
    const cost = new Float64Array(SIDE * SIDE).fill(Infinity);
    const from = new Int32Array(SIDE * SIDE).fill(-1);
    const start = R * SIDE + R;
    const queue = new Queue();
    cost[start] = 0;
    queue.push(start, 0);
    const done = new Uint8Array(SIDE * SIDE);
    while (queue.size > 0) {
      const c = queue.pop();
      if (done[c]) continue;
      done[c] = 1;
      const here = cost[c] as number;
      if (here > farthest) return null;
      const east = (c % SIDE) - R;
      const north = Math.floor(c / SIDE) - R;
      const goes = (e: number, n: number): boolean => {
        const value = ground.cell(e, n);
        return value !== CLOSED && value <= most;
      };
      for (const [i, j] of NEIGHBOURS) {
        const [e, n] = [east + i, north + j];
        if (e < -R || n < -R || e >= R || n >= R) continue;
        const next = c + j * SIDE + i;
        if (done[next]) continue;
        const diagonal = i !== 0 && j !== 0;
        if (!diagonal && ground.cell(e, n) === CLOSED && isFresh(next, e, n)) {
          const way = [c];
          for (let at = c; (at = from[at] as number) >= 0;) way.push(at);
          return [here, way];
        }
        if (!goes(e, n) || (diagonal && !(goes(east + i, north) && goes(east, north + j))))
          continue;
        const total = here + (diagonal ? Math.SQRT2 : 1) * cellM;
        if (total >= (cost[next] as number)) continue;
        cost[next] = total;
        from[next] = c;
        queue.push(next, total);
      }
    }
    return null;
  };

  const direct = shortest(Infinity, WATER_WAY.reachM);
  if (!direct) return null;
  const [length, way] = direct;
  // The bank lies somewhere in the last cell; at a village by the water all of it does.
  const directM = Math.max(cellM, length);
  const middleOf = (c: number): SurfacePoint =>
    Object.freeze(
      plane.at(((c % SIDE) - R + 0.5) * cellM, (Math.floor(c / SIDE) - R + 0.5) * cellM),
    );
  const valueOf = (c: number): number => ground.cell((c % SIDE) - R, Math.floor(c / SIDE) - R);
  const steepest = way.reduce((a, b) => (valueOf(b) > valueOf(a) ? b : a));
  const isEasy = way.every((c) => valueOf(c) <= MOST);
  const around = isEasy
    ? null
    : shortest(MOST, onlyWhether ? longestM(directM) : directM / WATER_WAY.least);
  return Object.freeze({
    directM,
    aroundM: isEasy ? directM : (around?.[0] ?? Infinity),
    to: middleOf(way[0] as number),
    at: middleOf(steepest),
  });
}
