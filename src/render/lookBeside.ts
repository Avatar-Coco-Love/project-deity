/**
 * Where the camera has to look so that a place is seen elsewhere than in the middle of the screen
 * (M5-09): beside the card that covers the middle. The ground is taken to be flat, as it is near
 * enough from where people can be told apart. Pure, no three.js.
 */

import { localPlane } from '../shared/localPlane';
import type { Vec3 } from '../shared/math';
import { lookUpM } from './orbitCamera';

/** A place on the screen: -1 to 1, right and up, as in clip space. */
export interface Spot {
  readonly x: number;
  readonly y: number;
}

export interface LookFrom {
  /** Of the camera from the place looked at (metres). */
  readonly rangeM: number;
  /** Radians from straight down. */
  readonly tilt: number;
  readonly heading: number;
  /** Half the width and height of the view at distance 1. */
  readonly tanX: number;
  readonly tanY: number;
}

/** What is to be seen toward the horizon is taken to be no further off than so many ranges. */
const MOST_RANGES = 3;

/** How deep in the view the ground at `spot` is, in ranges: 1 in the middle, more above it. */
export function depthAt(spot: Spot, { rangeM, tilt, tanY }: LookFrom): number {
  const height = Math.cos(tilt) + lookUpM(rangeM) / rangeM;
  const down = Math.cos(tilt) - spot.y * tanY * Math.sin(tilt);
  return Math.min(MOST_RANGES, height / Math.max(down, 1e-6));
}

/** The unit direction to look at, so that the one of `place` is seen at `spot`. */
export function lookBeside(place: Vec3, spot: Spot, from: LookFrom): Vec3 {
  const { rangeM, tilt, heading, tanX, tanY } = from;
  const depth = depthAt(spot, from);
  const [sin, cos] = [Math.sin(tilt), Math.cos(tilt)];
  const ahead = rangeM * (depth * (sin + spot.y * tanY * cos) - sin);
  const right = rangeM * depth * spot.x * tanX;
  const [e, n] = [Math.sin(heading), Math.cos(heading)];
  return localPlane(place).at(-(ahead * e + right * n), -(ahead * n - right * e));
}
