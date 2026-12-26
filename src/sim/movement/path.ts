/**
 * The way from one place to another (M5-04), a pure function of the request: the cheapest way over
 * the open cells of its ground window, pulled straight. See docs/ARCHITECTURE.md, "Movement".
 */

import { localPlane } from '../../shared/localPlane';
import type { SurfacePoint, Tick } from '../../shared/types';
import { CLOSED, FLAT, type GroundWindow, type WalkGround } from './ground';
import { PATH, WALK_GROUND } from './params';
import { type Walk, createWalkPose, walkPose } from './walk';

/** A question to a {@link Thinker}: plain data with everything the answer needs. */
export interface PathRequest {
  readonly kind: 'path';
  /** Unique for all time: who asks and when the answer takes effect. */
  readonly id: string;
  readonly from: SurfacePoint;
  readonly to: SurfacePoint;
  readonly ground: GroundWindow;
}

const { cellM } = WALK_GROUND;
const STRAIGHT = cellM;
const DIAGONAL = cellM * Math.SQRT2;

/** The request for a path, or null if the goal is too far for one. */
export function pathRequest(
  id: string,
  ground: WalkGround,
  from: SurfacePoint,
  to: SurfacePoint,
): PathRequest | null {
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
  const window = ground.window(east0, north0, high(ae, be) - east0 + 1, high(an, bn) - north0 + 1);
  return { kind: 'path', id, from, to, ground: window };
}

/** Whether every cell a straight line crosses is open; coordinates in cells of the window. */
function clear(g: GroundWindow, x0: number, y0: number, x1: number, y1: number): boolean {
  let i = Math.floor(x0);
  let j = Math.floor(y0);
  const iEnd = Math.floor(x1);
  const jEnd = Math.floor(y1);
  const open = (a: number, b: number): boolean =>
    a >= 0 && b >= 0 && a < g.width && b < g.height && g.cells[b * g.width + a] !== CLOSED;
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
class Queue {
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

/** The cells of the cheapest way from cell `start` to `goal`, or null. */
function search(g: GroundWindow, start: number, goal: number): number[] | null {
  const { width: w, height: h, cells } = g;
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
    const x = c % w;
    const y = Math.floor(c / w);
    const here = cells[c] as number;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        if ((i === 0 && j === 0) || x + i < 0 || y + j < 0 || x + i >= w || y + j >= h) continue;
        const next = c + j * w + i;
        const there = cells[next] as number;
        if (there === CLOSED || done[next]) continue;
        // Not across the corner of a closed cell.
        if (i !== 0 && j !== 0 && (cells[c + i] === CLOSED || cells[c + j * w] === CLOSED))
          continue;
        const metres = i !== 0 && j !== 0 ? DIAGONAL : STRAIGHT;
        const total = (cost[c] as number) + (metres * (here + there)) / (2 * FLAT);
        if (total >= (cost[next] as number)) continue;
        cost[next] = total;
        from[next] = c;
        queue.push(next, total + least(next));
      }
    }
  }
  return null;
}

/**
 * The points of the way, `from` and `to` included, or null if there is none within the window.
 * Someone who stands where nobody can (the land changed under them) first goes straight to the
 * nearest open cell, through whatever is there.
 */
export function findPath(request: PathRequest): readonly SurfacePoint[] | null {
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
  if (g.cells[goal] === CLOSED) return null;

  const points: [number, number][] = [a];
  let start = cellOf(a);
  if (g.cells[start] === CLOSED) {
    let nearest = Infinity;
    for (let c = 0; c < g.cells.length; c++) {
      if (g.cells[c] === CLOSED) continue;
      const [x, y] = middleOf(c);
      const d = (x - a[0]) ** 2 + (y - a[1]) ** 2;
      if (d >= nearest) continue;
      nearest = d;
      start = c;
    }
    points.push(middleOf(start));
  }
  const way = search(g, start, goal);
  if (!way) return null;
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
  return Object.freeze(
    points.map(([x, y], i) => {
      if (i === 0) return from;
      if (i === points.length - 1) return to;
      return Object.freeze(plane.at((x + g.east0) * cellM, (y + g.north0) * cellM));
    }),
  );
}

const pose = createWalkPose();

/** Whether the ground under a walk is open from tick `from` to tick `to`, looked at every ~4 m. */
export function isWayOpen(ground: WalkGround, walk: Walk, from: Tick, to: Tick): boolean {
  // At 10 ticks per second.
  const step = Math.max(1, Math.floor(40 / walk.speed));
  for (let t = from; ; t += step) {
    const last = t >= to;
    if (!ground.isOpen(walkPose(walk, last ? to : t, pose))) return false;
    if (last) return true;
  }
}
