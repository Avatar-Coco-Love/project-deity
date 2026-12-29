/**
 * The ground round the settlements that herds keep clear of (M5-68): whether a place is in it, a
 * place beside it, and the way out for a herd that is in it. Pure, no randomness. See
 * docs/systems/wildlife.md, "Herds and villages".
 */

import { type LocalPlane, localPlane } from '../../shared/localPlane';
import type { Vec3 } from '../../shared/math';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { Tick } from '../../shared/types';

/**
 * No herd of land animals comes nearer than this to the middle of a settlement (metres): its ground
 * (35 m) and the farthest animal drawn round the middle of a herd (~70 m, bison from afar).
 */
export const VILLAGE_CLEAR_M = 120;
/** A way that led into it goes past so far outside instead. */
const PASS_M = 25;
/** Places round a settlement compared for that. */
const SIDES = 16;
/** On the way out a herd keeps this far from the middle, where the huts are, if it can. */
const CORE_M = 50;
/** Cells of the map of the way out: metres, and how many to each side of the middle. */
const CELL_M = 10;
const HALF = Math.ceil(VILLAGE_CLEAR_M / CELL_M) + 2;
const SIDE = 2 * HALF + 1;

/** Which settlements there are from a movement step on. */
export interface VillageChange {
  readonly step: number;
  /** The middles of all of them (unit directions). */
  readonly homes: readonly Vec3[];
}

/**
 * The first step that can know what is known at `tick`: the one after it, whether or not the step of
 * the tick itself was computed already.
 */
export const villageStepAt = (tick: Tick, stepTicks: number): number =>
  Math.floor(tick / stepTicks) + 1;

/** Something with a place (a unit direction) that is moved along. */
export interface Walker {
  x: number;
  y: number;
  z: number;
}

export interface KeepOut {
  readonly homes: readonly Vec3[];
  setHomes(homes: readonly Vec3[]): void;
  /** Which settlement's ground a unit direction is in: index, or -1. */
  at(x: number, y: number, z: number): number;
  /**
   * Moves `place`, if it is in such ground, to a place beside it that lies well on the way
   * `from` .. `to`; false (and unchanged) if there is none to stand on.
   */
  beside(place: Float64Array, from: Vec3, to: Vec3): boolean;
  /**
   * Moves a walker in the ground of settlement `home` at most `metres` along its way out, and says
   * whether there is one: none on an island that is all village.
   */
  leave(home: number, walker: Walker, metres: number): boolean;
}

interface Zone {
  readonly home: Vec3;
  readonly plane: LocalPlane;
  /** Next cell on the way out by cell (itself: is out), -1 = no way. Null until somebody asks. */
  next: Int32Array | null;
}

/** Below this squared chord a place is within {@link VILLAGE_CLEAR_M}. */
const CLEAR2 = (VILLAGE_CLEAR_M / PLANET_RADIUS_M) ** 2;

const chord2 = (a: Vec3, x: number, y: number, z: number): number =>
  (a.x - x) ** 2 + (a.y - y) ** 2 + (a.z - z) ** 2;

/** Metres east or north of a cell of the map. */
const metresOf = (i: number): number => (i - HALF) * CELL_M;

/** `canStand`: whether an animal can be at a unit direction. */
export function createKeepOut(canStand: (x: number, y: number, z: number) => boolean): KeepOut {
  let zones: readonly Zone[] = [];
  let homes: readonly Vec3[] = [];
  const spot = [0, 0];

  /** Breadth first from the rim inward; through the middle only for who has no other way. */
  const mapOf = ({ plane }: Zone): Int32Array => {
    const next = new Int32Array(SIDE * SIDE).fill(-1);
    const dry = new Uint8Array(SIDE * SIDE);
    const queue: number[] = [];
    const far = (c: number): number =>
      Math.hypot(metresOf(c % SIDE), metresOf(Math.floor(c / SIDE)));
    for (let c = 0; c < next.length; c++) {
      const p = plane.at(metresOf(c % SIDE), metresOf(Math.floor(c / SIDE)));
      dry[c] = canStand(p.x, p.y, p.z) ? 1 : 0;
      // A step more, so that who gets there is out in every rounding.
      if (dry[c] === 0 || far(c) < VILLAGE_CLEAR_M + 1) continue;
      next[c] = c;
      queue.push(c);
    }
    const flood = (nearest: number): void => {
      for (let head = 0; head < queue.length; head++) {
        const c = queue[head] as number;
        const i = c % SIDE;
        const j = Math.floor(c / SIDE);
        // Straight steps before diagonal ones.
        for (const [di, dj] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
          [1, 1],
          [-1, 1],
          [1, -1],
          [-1, -1],
        ] as const) {
          if (i + di < 0 || i + di >= SIDE || j + dj < 0 || j + dj >= SIDE) continue;
          const n = c + di + dj * SIDE;
          if (dry[n] === 0 || next[n] !== -1 || far(n) < nearest) continue;
          next[n] = c;
          queue.push(n);
        }
      }
    };
    flood(CORE_M);
    flood(0);
    return next;
  };

  /** The mapped cell a place is in or beside, -1 if none has a way out. */
  const cellOf = (next: Int32Array, east: number, north: number): number => {
    const i = Math.round(east / CELL_M) + HALF;
    const j = Math.round(north / CELL_M) + HALF;
    let best = -1;
    let least = Infinity;
    for (let b = Math.max(0, j - 1); b <= Math.min(SIDE - 1, j + 1); b++) {
      for (let a = Math.max(0, i - 1); a <= Math.min(SIDE - 1, i + 1); a++) {
        const c = a + b * SIDE;
        if ((next[c] as number) < 0) continue;
        const d = Math.hypot(metresOf(a) - east, metresOf(b) - north);
        if (d < least) [least, best] = [d, c];
      }
    }
    return best;
  };

  const at = (x: number, y: number, z: number): number => {
    for (let i = 0; i < homes.length; i++) {
      if (chord2(homes[i] as Vec3, x, y, z) < CLEAR2) return i;
    }
    return -1;
  };

  return {
    get homes() {
      return homes;
    },
    setHomes(next) {
      homes = next;
      zones = next.map((home) => ({ home, plane: localPlane(home), next: null }));
    },
    at,
    beside(place, from, to) {
      const zone = zones[at(place[0] as number, place[1] as number, place[2] as number)];
      if (!zone) return true;
      let least = Infinity;
      let best: Vec3 | null = null;
      for (let k = 0; k < SIDES; k++) {
        const angle = (2 * Math.PI * k) / SIDES;
        const r = VILLAGE_CLEAR_M + PASS_M;
        const p = zone.plane.at(r * Math.cos(angle), r * Math.sin(angle));
        const way = Math.sqrt(chord2(from, p.x, p.y, p.z)) + Math.sqrt(chord2(to, p.x, p.y, p.z));
        if (way >= least || at(p.x, p.y, p.z) >= 0 || !canStand(p.x, p.y, p.z)) continue;
        least = way;
        best = p;
      }
      if (!best) return false;
      place[0] = best.x;
      place[1] = best.y;
      place[2] = best.z;
      return true;
    },
    leave(home, walker, metres) {
      const zone = zones[home];
      if (!zone) return false;
      const next = (zone.next ??= mapOf(zone));
      zone.plane.locate(walker, spot);
      let [east, north] = spot as [number, number];
      const start = cellOf(next, east, north);
      if (start < 0) return false;
      // From the first cell on toward the one after it: going back to its middle is no way out.
      let to = next[start] as number;
      let left = metres;
      for (;;) {
        const de = metresOf(to % SIDE) - east;
        const dn = metresOf(Math.floor(to / SIDE)) - north;
        const l = Math.hypot(de, dn);
        const share = l > left ? left / l : 1;
        east += de * share;
        north += dn * share;
        left -= l;
        const after = next[to] as number;
        if (left <= 0 || after === to) break;
        to = after;
      }
      const p = zone.plane.at(east, north);
      walker.x = p.x;
      walker.y = p.y;
      walker.z = p.z;
      return true;
    },
  };
}
