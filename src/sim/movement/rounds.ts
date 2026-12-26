/**
 * Round things on the ground that are smaller than a cell of the walk map (M5-05): huts, a store, a
 * fire. A path is found over the cells first and then bent round them. Coordinates are metres east
 * and north of the middle of the map. See docs/ARCHITECTURE.md, "Movement".
 */

import { detourM } from '../settlements/layout';

export interface Round {
  readonly east: number;
  readonly north: number;
  /** Nobody comes nearer to the middle than this. */
  readonly radius: number;
}

export type Flat = readonly [east: number, north: number];

/** Between two points of a detour: its chords stay outside the radius. */
const TURN = Math.PI / 6;
/** Things stand apart, so a detour runs into another one once or twice at most. */
const DEPTH = 6;

/** Nearest that a straight line comes to the middle, and how far along (0-1) that is. */
function nearest([px, py]: Flat, [qx, qy]: Flat, c: Round): [distance: number, along: number] {
  const dx = qx - px;
  const dy = qy - py;
  const l = dx * dx + dy * dy;
  const t = l > 0 ? ((c.east - px) * dx + (c.north - py) * dy) / l : 0;
  const along = Math.min(1, Math.max(0, t));
  return [Math.hypot(px + dx * along - c.east, py + dy * along - c.north), along];
}

export const isInRound = ([e, n]: Flat, rounds: readonly Round[], more = 0): boolean =>
  rounds.some((c) => Math.hypot(e - c.east, n - c.north) < c.radius + more);

/** Whether a straight line from `p` to `q` comes into none of them. */
export function isLineClear(p: Flat, q: Flat, rounds: readonly Round[]): boolean {
  return rounds.every((c) => nearest(p, q, c)[0] >= c.radius - 0.05);
}

/** The points between `p` and `q` that lead round `c`, the shorter way or the `other`. */
function roundAbout(p: Flat, q: Flat, c: Round, other: boolean): Flat[] {
  const r = detourM(c.radius);
  const [pe, pn] = [p[0] - c.east, p[1] - c.north];
  const [qe, qn] = [q[0] - c.east, q[1] - c.north];
  const [dp, dq] = [Math.hypot(pe, pn), Math.hypot(qe, qn)];
  const from = Math.atan2(pn, pe);
  let turn = Math.atan2(qn, qe) - from;
  turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
  if (other) turn -= 2 * Math.PI * (Math.sign(turn) || 1);
  const way = Math.sign(turn) || 1;
  // Along the tangents, where the ends are outside.
  const leave = dp > r ? Math.acos(r / dp) : 0;
  const arrive = dq > r ? Math.acos(r / dq) : 0;
  const first = from + way * leave;
  const arc = Math.max(0, Math.abs(turn) - leave - arrive);
  const steps = Math.ceil(arc / TURN);
  const points: Flat[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = first + (steps > 0 ? (way * arc * i) / steps : 0);
    points.push([c.east + r * Math.cos(a), c.north + r * Math.sin(a)]);
  }
  return points;
}

/** The way through `points`, bent round everything in between. `isOpen`: where one may go. */
export function bend(
  points: readonly Flat[],
  rounds: readonly Round[],
  isOpen: (p: Flat) => boolean,
): readonly Flat[] {
  if (rounds.length === 0) return points;
  const out: Flat[] = [points[0] as Flat];
  const leg = (p: Flat, q: Flat, depth: number): void => {
    let hit: Round | null = null;
    let first = Infinity;
    for (const c of rounds) {
      const [distance, along] = nearest(p, q, c);
      if (distance >= c.radius || along >= first) continue;
      hit = c;
      first = along;
    }
    if (!hit || depth === 0) {
      out.push(q);
      return;
    }
    const { east, north, radius } = hit;
    const d = Math.hypot(p[0] - east, p[1] - north);
    if (d < radius) {
      // Whoever is in one leaves it straight outward.
      const [ue, un] = d > 0 ? [(p[0] - east) / d, (p[1] - north) / d] : [1, 0];
      const r = detourM(radius);
      const edge: Flat = [east + r * ue, north + r * un];
      out.push(edge);
      leg(edge, q, depth - 1);
      return;
    }
    let via = roundAbout(p, q, hit, false);
    if (!via.every(isOpen)) {
      const other = roundAbout(p, q, hit, true);
      if (other.every(isOpen)) via = other;
    }
    let last = p;
    for (const v of [...via, q]) {
      if (isLineClear(last, v, rounds)) out.push(v);
      else leg(last, v, depth - 1);
      last = v;
    }
  };
  for (let i = 1; i < points.length; i++) leg(points[i - 1] as Flat, points[i] as Flat, DEPTH);
  return out;
}
