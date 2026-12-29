/**
 * The way from one place to another (M5-04), a pure function of the request: the cheapest way over
 * the open cells of its ground window, pulled straight. See docs/ARCHITECTURE.md, "Movement".
 */

import { localPlane } from '../../shared/localPlane';
import type { Vec3 } from '../../shared/math';
import type { SurfacePoint, Tick } from '../../shared/types';
import { CLOSED, FLAT, type GroundWindow, STEEP, type WalkGround, isOpenCell } from './ground';
import { PATH, WALK_GROUND } from './params';
import { type Flat, type Round, bend, isInRound, isLineClear } from './rounds';
import { type Walk, arrivalTick, createWalkPose, metresBetween, walkPose } from './walk';

/** A question to a {@link Thinker}: plain data with everything the answer needs. */
export interface PathRequest {
  readonly kind: 'path';
  /** Unique for all time: who asks and when the answer takes effect. */
  readonly id: string;
  readonly from: SurfacePoint;
  readonly to: SurfacePoint;
  readonly ground: GroundWindow;
  /** What stands in the window and is walked around. */
  readonly rounds: readonly Round[];
}

const { cellM } = WALK_GROUND;
const STRAIGHT = cellM;
const DIAGONAL = cellM * Math.SQRT2;

/** The part of the ground in which a way is looked for: from east, from north, width, height (cells). */
export function windowOf(
  ground: WalkGround,
  from: SurfacePoint,
  to: SurfacePoint,
): [number, number, number, number] | null {
  const a = [0, 0];
  const b = [0, 0];
  ground.plane.locate(from, a);
  ground.plane.locate(to, b);
  const [ae, an, be, bn] = [...a, ...b] as [number, number, number, number];
  if (!(Math.sqrt((ae - be) ** 2 + (an - bn) ** 2) <= PATH.maxM)) return null;
  const low = (p: number, q: number): number =>
    Math.floor(Math.min(p, q) / cellM) - PATH.marginCells;
  const high = (p: number, q: number): number =>
    Math.floor(Math.max(p, q) / cellM) + PATH.marginCells;
  const east0 = low(ae, be);
  const north0 = low(an, bn);
  return [east0, north0, high(ae, be) - east0 + 1, high(an, bn) - north0 + 1];
}

/** The request for a path, or null if the goal is too far for one. */
export function pathRequest(
  id: string,
  ground: WalkGround,
  from: SurfacePoint,
  to: SurfacePoint,
): PathRequest | null {
  const part = windowOf(ground, from, to);
  if (!part) return null;
  const [east0, north0] = part;
  const window = ground.window(...part);
  const inWindow = ({ east, north, radius }: Round): boolean => {
    const [e, n] = [east / cellM - east0, north / cellM - north0];
    const r = radius / cellM;
    return e > -r && n > -r && e < window.width + r && n < window.height + r;
  };
  const rounds = ground.rounds.filter(inWindow);
  return { kind: 'path', id, from, to, ground: window, rounds };
}

/** Whether every cell a straight line crosses is open; coordinates in cells of the window. */
function clear(g: GroundWindow, x0: number, y0: number, x1: number, y1: number): boolean {
  let i = Math.floor(x0);
  let j = Math.floor(y0);
  const iEnd = Math.floor(x1);
  const jEnd = Math.floor(y1);
  const open = (a: number, b: number): boolean =>
    a >= 0 &&
    b >= 0 &&
    a < g.width &&
    b < g.height &&
    isOpenCell(g.cells[b * g.width + a] as number);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const di = Math.sign(dx);
  const dj = Math.sign(dy);
  let tx = dx === 0 ? Infinity : ((di > 0 ? i + 1 : i) - x0) / dx;
  let ty = dy === 0 ? Infinity : ((dj > 0 ? j + 1 : j) - y0) / dy;
  const stepX = dx === 0 ? Infinity : di / dx;
  const stepY = dy === 0 ? Infinity : dj / dy;
  if (!open(i, j)) return false;
  for (let left = g.width + g.height + 2; left > 0 && (i !== iEnd || j !== jEnd); left--) {
    // Over a corner: neither of the two cells beside it may be closed.
    if (Math.abs(tx - ty) < 1e-9) {
      if (!open(i + di, j) || !open(i, j + dj)) return false;
      i += di;
      j += dj;
      tx += stepX;
      ty += stepY;
    } else if (tx < ty) {
      i += di;
      tx += stepX;
    } else {
      j += dj;
      ty += stepY;
    }
    if (!open(i, j)) return false;
  }
  return i === iEnd && j === jEnd;
}

/** Cells by their cost so far plus the least still to come; ties by cell, so always the same. */
export class Queue {
  readonly #cells: number[] = [];
  readonly #keys: number[] = [];

  get size(): number {
    return this.#cells.length;
  }

  #before(a: number, b: number): boolean {
    const d = (this.#keys[a] as number) - (this.#keys[b] as number);
    return d < 0 || (d === 0 && (this.#cells[a] as number) < (this.#cells[b] as number));
  }

  #swap(a: number, b: number): void {
    for (const list of [this.#cells, this.#keys]) {
      const x = list[a] as number;
      list[a] = list[b] as number;
      list[b] = x;
    }
  }

  push(cell: number, key: number): void {
    let i = this.#cells.push(cell) - 1;
    this.#keys.push(key);
    for (; i > 0; i = (i - 1) >> 1) {
      const up = (i - 1) >> 1;
      if (!this.#before(i, up)) return;
      this.#swap(i, up);
    }
  }

  pop(): number {
    const top = this.#cells[0] as number;
    this.#swap(0, this.#cells.length - 1);
    this.#cells.pop();
    this.#keys.pop();
    for (let i = 0; ;) {
      let least = i;
      for (const child of [2 * i + 1, 2 * i + 2]) {
        if (child < this.#cells.length && this.#before(child, least)) least = child;
      }
      if (least === i) return top;
      this.#swap(i, least);
      i = least;
    }
  }
}

/**
 * Calls `f(next, diagonal)` for the cells one can go to from cell `c`: open ones, steep ones too if
 * they `climb`, never across the corner of one that is not.
 */
function around(
  { width: w, height: h, cells }: GroundWindow,
  c: number,
  climb: boolean,
  f: (next: number, diagonal: boolean) => void,
): void {
  const goes = (cell: number): boolean => {
    const value = cells[cell] as number;
    return value !== CLOSED && (climb || value !== STEEP);
  };
  const x = c % w;
  const y = Math.floor(c / w);
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      if ((i === 0 && j === 0) || x + i < 0 || y + j < 0 || x + i >= w || y + j >= h) continue;
      const next = c + j * w + i;
      const diagonal = i !== 0 && j !== 0;
      if (goes(next) && !(diagonal && !(goes(c + i) && goes(c + j * w)))) f(next, diagonal);
    }
  }
}

/** The cells joined to `start`, itself included. */
function reachOf(g: GroundWindow, start: number, climb: boolean): Set<number> {
  const reached = new Set([start]);
  // A set hands out what is added while it is gone through.
  for (const c of reached) around(g, c, climb, (next) => reached.add(next));
  return reached;
}

/** The cells of the cheapest way from cell `start` to `goal`, or null. */
function search(g: GroundWindow, start: number, goal: number, climb: boolean): number[] | null {
  const { width: w, cells } = g;
  const cost = new Float64Array(cells.length).fill(Infinity);
  const from = new Int32Array(cells.length).fill(-1);
  const done = new Uint8Array(cells.length);
  const goalX = goal % w;
  const goalY = Math.floor(goal / w);
  const least = (c: number): number => {
    const dx = Math.abs((c % w) - goalX);
    const dy = Math.abs(Math.floor(c / w) - goalY);
    return Math.max(dx, dy) * STRAIGHT + Math.min(dx, dy) * (DIAGONAL - STRAIGHT);
  };
  const queue = new Queue();
  cost[start] = 0;
  queue.push(start, least(start));
  while (queue.size > 0) {
    const c = queue.pop();
    if (c === goal) {
      const way = [c];
      for (let at = c; (at = from[at] as number) >= 0;) way.push(at);
      return way.reverse();
    }
    if (done[c]) continue;
    done[c] = 1;
    const here = cells[c] as number;
    around(g, c, climb, (next, diagonal) => {
      if (done[next]) return;
      const metres = diagonal ? DIAGONAL : STRAIGHT;
      const dear = (metres * (here + (cells[next] as number))) / (2 * FLAT);
      const total = (cost[c] as number) + dear;
      if (total >= (cost[next] as number)) return;
      cost[next] = total;
      from[next] = c;
      queue.push(next, total + least(next));
    });
  }
  return null;
}

/** As {@link reachOf}, for whole windows: 1 for every cell joined to `start`. */
function floodOf(g: GroundWindow, start: number, climb: boolean): { at: Uint8Array; size: number } {
  const at = new Uint8Array(g.cells.length);
  const found = new Int32Array(g.cells.length);
  let size = 1;
  at[start] = 1;
  found[0] = start;
  for (let i = 0; i < size; i++) {
    around(g, found[i] as number, climb, (next) => {
      if (at[next] === 1) return;
      at[next] = 1;
      found[size++] = next;
    });
  }
  return { at, size };
}

/**
 * Whether {@link findPath} finds a way from an open cell, without looking for the best one. The answer
 * is the same for all of the cell.
 */
export function hasPath({ from, to, ground: g }: PathRequest): boolean {
  const plane = localPlane(g.middle);
  const at: [number, number] = [0, 0];
  const cellOf = (p: SurfacePoint): number => {
    plane.locate(p, at);
    const x = Math.floor(at[0] / cellM - g.east0);
    const y = Math.floor(at[1] / cellM - g.north0);
    return x >= 0 && y >= 0 && x < g.width && y < g.height ? y * g.width + x : -1;
  };
  const start = cellOf(from);
  const goal = cellOf(to);
  if (start < 0 || goal < 0) return false;
  if (!isOpenCell(g.cells[start] as number) || !isOpenCell(g.cells[goal] as number)) return false;
  const open = floodOf(g, goal, false);
  if (open.at[start] === 1) return true;
  if (open.size < PATH.pocketCells && open.size < floodOf(g, start, false).size) return false;
  return floodOf(g, goal, true).at[start] === 1;
}

/** A way, and how it is gone if not over open ground alone (`Walk.by`). */
export interface Way {
  readonly path: readonly SurfacePoint[];
  readonly by?: Walk['by'];
}

/**
 * The way between two cells: over open ground, or, if there is none, climbing over steep ground.
 * Nobody climbs from good ground into a pocket (`PATH.pocketCells`).
 */
function cellWay(g: GroundWindow, start: number, goal: number): [number[], boolean] | null {
  const way = search(g, start, goal, false);
  if (way) return [way, g.cells[start] === STEEP];
  const size = reachOf(g, goal, false).size;
  if (size < PATH.pocketCells && size < reachOf(g, start, false).size) return null;
  const climb = search(g, start, goal, true);
  return climb && [climb, true];
}

/**
 * The points of the way, `from` and `to` included, or null if there is none within the window.
 * Someone who stands in water (the land changed under them) first goes straight to the nearest open
 * cell from which the goal can be reached, through whatever is there.
 */
export function findPath(request: PathRequest): Way | null {
  const { from, to, ground: g } = request;
  const plane = localPlane(g.middle);
  const at = [0, 0];
  const locate = (p: SurfacePoint): [number, number] => {
    plane.locate(p, at);
    return [(at[0] as number) / cellM - g.east0, (at[1] as number) / cellM - g.north0];
  };
  const inside = ([x, y]: readonly [number, number]): boolean =>
    x >= 0 && y >= 0 && x < g.width && y < g.height;
  const a = locate(from);
  const b = locate(to);
  if (!inside(a) || !inside(b)) return null;
  const cellOf = ([x, y]: readonly [number, number]): number =>
    Math.floor(y) * g.width + Math.floor(x);
  const middleOf = (c: number): [number, number] => [
    (c % g.width) + 0.5,
    Math.floor(c / g.width) + 0.5,
  ];
  const goal = cellOf(b);
  if (!isOpenCell(g.cells[goal] as number)) return null;

  const points: [number, number][] = [a];
  let start = cellOf(a);
  const wet = g.cells[start] === CLOSED;
  if (wet) {
    const reach = reachOf(g, goal, true);
    // An islet: they would never get off it again.
    if (reach.size < PATH.pocketCells) return null;
    let nearest = Infinity;
    for (let c = 0; c < g.cells.length; c++) {
      if (!isOpenCell(g.cells[c] as number) || !reach.has(c)) continue;
      const [x, y] = middleOf(c);
      const d = (x - a[0]) ** 2 + (y - a[1]) ** 2;
      if (d >= nearest) continue;
      nearest = d;
      start = c;
    }
    points.push(middleOf(start));
  }
  const found = cellWay(g, start, goal);
  if (!found) return null;
  const [way, climbs] = found;
  // From the first to the last cell the real ends count, not the middles.
  const stops = way.map(middleOf);
  if (points.length === 1) stops[0] = a;
  if (stops.length > 1) stops[stops.length - 1] = b;
  else stops.push(b);
  let here = 0;
  while (here < stops.length - 1) {
    const p = stops[here] as [number, number];
    let next = stops.length - 1;
    while (next > here + 1) {
      const q = stops[next] as [number, number];
      if (clear(g, p[0], p[1], q[0], q[1])) break;
      next--;
    }
    points.push(stops[next] as [number, number]);
    here = next;
  }
  const bent = bend(
    points.map(([x, y]): Flat => [(x + g.east0) * cellM, (y + g.north0) * cellM]),
    request.rounds,
    ([e, n]) => {
      const p = [e / cellM - g.east0, n / cellM - g.north0] as const;
      return inside(p) && isOpenCell(g.cells[cellOf(p)] as number);
    },
  );
  const path = Object.freeze(
    bent.map(([east, north], i) => {
      if (i === 0) return from;
      if (i === bent.length - 1) return to;
      return Object.freeze(plane.at(east, north));
    }),
  );
  return wet ? { path, by: 'escape' } : climbs ? { path, by: 'climb' } : { path };
}

const pose = createWalkPose();

/**
 * Whether the ground under a walk is fit for it from tick `from` to tick `to`, looked at every ~4 m:
 * open, or steep where they climb, or anything on the first leg out of water.
 */
export function isWayOpen(ground: WalkGround, walk: Walk, from: Tick, to: Tick): boolean {
  const { path, by, speed } = walk;
  const arrival = arrivalTick(walk);
  const out = by === 'escape' ? metresBetween(path[0] as Vec3, (path[1] ?? path[0]) as Vec3) : -1;
  // At 10 ticks per second.
  const step = Math.max(1, Math.floor(40 / speed));
  for (let t = from; ; t += step) {
    const at = Math.min(t, to);
    const p = walkPose(walk, at, pose);
    if (at >= arrival || p.walked >= out) {
      const value = ground.at(p);
      if (value === CLOSED || (value === STEEP && !(by && at < arrival))) return false;
    }
    if (t >= to) return true;
  }
}

/**
 * Whether the rest of a walk from `tick` on keeps clear of what stands on the ground. Not looked at:
 * the way out of something they are in now and, if they are going `indoors`, the last step.
 */
export function isClearOfRounds(
  ground: WalkGround,
  walk: Walk,
  tick: Tick,
  indoors: boolean,
): boolean {
  const { rounds, plane } = ground;
  if (rounds.length === 0) return true;
  const { path } = walk;
  const flat = (p: Vec3): Flat => {
    const out: [number, number] = [0, 0];
    plane.locate(p, out);
    return out;
  };
  const { walked, moving } = walkPose(walk, tick, pose);
  let here = flat(pose);
  if (!moving && tick >= arrivalTick(walk)) return indoors || !isInRound(here, rounds, -0.05);
  let covered = 0;
  for (let i = 1; i < path.length; i++) {
    covered += metresBetween(path[i - 1] as Vec3, path[i] as Vec3);
    if (covered <= walked) continue;
    if (indoors && i === path.length - 1) return true;
    const next = flat(path[i] as Vec3);
    if (!isInRound(here, rounds) && !isLineClear(here, next, rounds)) return false;
    here = next;
  }
  return true;
}
