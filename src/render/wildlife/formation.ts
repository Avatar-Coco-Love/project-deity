/**
 * Where the members of a group stand around its centre (M3-08). Pure and deterministic: a place
 * depends only on the group's id, the member's index and an animation time that the caller stops
 * when the world is paused. See docs/ARCHITECTURE.md, "Wildlife rendering".
 */

import { hash32 } from '../../shared/rng';
import type { Formation } from './looks';

/** Random numbers per member, each in [0, 1). */
export const MEMBER_LUCK = 4;

/** Writes the member's fixed random numbers to `out[at .. at + MEMBER_LUCK - 1]`. */
export function memberLuck(id: number, member: number, out: Float32Array, at: number): void {
  for (let k = 0; k < MEMBER_LUCK; k += 2) {
    const h = hash32(id, member, 0x3a08 + k);
    out[at + k] = (h & 0xffff) / 65536;
    out[at + k + 1] = (h >>> 16) / 65536;
  }
}

/** A place relative to the group's centre, metres. */
export interface Place {
  /** Along the group's fixed tangent axes (`vee`: along and right of its heading). */
  a: number;
  b: number;
  /** Birds: above or below the flock's height. Fish: 0 (shallowest) to 1 (deepest). */
  up: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** Members of one V before the next begins behind it. */
const VEE_SIZE = 21;
/** Walking speed of an animal wandering inside its group, m/s (peak ~2x). */
const WANDER_MPS = 0.22;
/** Period of an animal's stop and go, s. */
const STROLL_S = 34;
const SWIM_MPS = 0.7;
const CIRCLE_MPS = 7;
const SWARM_MPS = 8;

/**
 * Place of `member` at animation time `t` (seconds), for a formation of `spacingM` metres. Members
 * fill the formation from the centre out, so a growing group only adds animals at its edge.
 */
export function memberPlace(
  kind: Formation,
  member: number,
  spacingM: number,
  luck: Float32Array,
  at: number,
  t: number,
  out: Place,
): void {
  const l0 = luck[at] as number;
  const l1 = luck[at + 1] as number;
  const l2 = luck[at + 2] as number;
  const l3 = luck[at + 3] as number;
  // An even spread with some disorder.
  const r = spacingM * Math.sqrt(member + 0.5) * (0.88 + 0.24 * l0);
  const angle = member * GOLDEN + 0.7 * l1;
  switch (kind) {
    case 'scatter': {
      const reach = 0.35 * spacingM;
      const w = WANDER_MPS / reach;
      // Stop and go: the animal's own time runs at 0 to 2 times the clock.
      const nu = (2 * Math.PI) / (STROLL_S * (0.7 + 0.6 * l2));
      const own = t - Math.sin(nu * t + 6.3 * l3) / nu;
      out.a = r * Math.cos(angle) + reach * Math.sin(w * own + 6.3 * l1);
      out.b = r * Math.sin(angle) + reach * Math.sin(1.31 * w * own + 6.3 * l2);
      out.up = 0;
      return;
    }
    case 'vee': {
      const v = Math.floor(member / VEE_SIZE);
      const k = member % VEE_SIZE;
      const rank = Math.ceil(k / 2);
      const side = k % 2 === 0 ? 1 : -1;
      const lag = v * 5.5 * spacingM;
      out.a = -rank * 0.8 * spacingM - lag + 0.4 * Math.sin(0.5 * t + 6.3 * l0);
      out.b =
        side * rank * spacingM +
        (v === 0 ? 0 : (v % 2 === 0 ? 1 : -1) * 4 * spacingM) +
        0.4 * Math.sin(0.4 * t + 6.3 * l1);
      out.up = 0.8 * Math.sin(0.45 * t + 6.3 * l2) + 2.5 * v;
      return;
    }
    case 'circle': {
      // Each bird soars on its own circle, all circles close to the centre.
      const turn = spacingM * (1.1 + 2.4 * l0);
      const w = ((l1 < 0.5 ? 1 : -1) * CIRCLE_MPS * (0.8 + 0.4 * l2)) / turn;
      const c = 0.32 * r;
      out.a = c * Math.cos(angle) + turn * Math.cos(w * t + 6.3 * l3);
      out.b = c * Math.sin(angle) + turn * Math.sin(w * t + 6.3 * l3);
      out.up = (l2 - 0.3) * 3 * spacingM + 1.5 * Math.sin(0.3 * t + 6.3 * l0);
      return;
    }
    case 'swarm': {
      // A cloud that sweeps around the centre; members follow with a small lag, so turns run
      // through the cloud as a wave.
      const rc = spacingM * Math.cbrt(member + 0.5) * (0.85 + 0.3 * l0);
      const polar = Math.acos(1 - 2 * l2);
      const sweep = 9 * spacingM;
      const w = SWARM_MPS / sweep;
      const lag = t + (1.6 * rc * Math.cos(angle)) / SWARM_MPS + 0.5 * l3;
      const breathe = 1 + 0.35 * Math.sin(0.37 * lag);
      const flat = rc * Math.sin(polar) * breathe;
      out.a = flat * 1.5 * Math.cos(angle) + sweep * Math.sin(w * lag);
      out.b = (flat / breathe / breathe) * Math.sin(angle) + sweep * 0.6 * Math.sin(1.7 * w * lag);
      out.up = 0.55 * rc * Math.cos(polar) + 0.35 * sweep * Math.sin(1.3 * w * lag);
      return;
    }
    case 'shoal': {
      // Fish circle the middle of the shoal, all the same way round.
      const w = (SWIM_MPS * (0.85 + 0.3 * l2)) / Math.max(r, 2 * spacingM);
      const turn = angle + w * t;
      const wide = r * (1 + 0.08 * Math.sin(0.6 * t + 6.3 * l3));
      out.a = 1.25 * wide * Math.cos(turn);
      out.b = 0.8 * wide * Math.sin(turn);
      out.up = l3;
      return;
    }
  }
}

/** Upper bound of a member's distance from the centre, metres. */
export function formationRadius(kind: Formation, members: number, spacingM: number): number {
  const r = 1.15 * spacingM * Math.sqrt(members + 0.5);
  switch (kind) {
    case 'scatter':
      return r + 0.5 * spacingM;
    case 'vee':
      return spacingM * (5.5 * Math.ceil(members / VEE_SIZE) + 14) + 1;
    case 'circle':
      return 0.4 * r + 3.5 * spacingM;
    case 'swarm':
      return 2.4 * spacingM * Math.cbrt(members + 0.5) + 11 * spacingM;
    case 'shoal':
      return 1.35 * r;
  }
}
