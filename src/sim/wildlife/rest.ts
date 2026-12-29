/**
 * When herds rest and sleep (M5-68). Pure: a function of the seed, the herd, the step and the sun
 * over it, so nothing has to be remembered. See docs/systems/wildlife.md, "Rest and sleep".
 */

import type { Vec3 } from '../../shared/math';
import { hashToUnit } from '../../shared/rng';
import type { SpeciesInfo } from './species';

/** What a group does. In `HerdSnapshot.states`. */
export const HerdState = { Moving: 0, Resting: 1, Sleeping: 2 } as const;
export type HerdState = (typeof HerdState)[keyof typeof HerdState];

/** Movement steps of a stretch, spent at rest or not as a whole (90 s: a tenth of a day). */
export const STRETCH_STEPS = 9;
/** Share of the stretches at rest, sleep aside: on the way somewhere, and once there. */
export const REST_SHARE = { travelling: 0.05, there: 0.5 } as const;
/**
 * Share of the day a species that sleeps is asleep, on average ({@link SLEEP_COS}). A test holds it
 * against the herds.
 */
export const SLEEP_SHARE = 0.28;
/**
 * Pace of land animals on the way to a goal, in times {@link SpeciesInfo.speedMps}: it makes up for
 * the hours they stand still, so that herds keep up with the seasons (M5-68). A trot: bison 3.2 m/s,
 * antelope 3.5 m/s.
 */
export const TRAVEL_PACE = 1.6;

/** Fastest a group of the species moves, m/s. */
export function travelMps(species: Pick<SpeciesInfo, 'sleeps' | 'speedMps'>): number {
  return species.speedMps * (species.sleeps === null ? 1 : TRAVEL_PACE);
}

/** What a group of the species can walk per second on a long way, rest and sleep included, m/s. */
export function meanTravelMps(species: Pick<SpeciesInfo, 'sleeps' | 'speedMps'>): number {
  if (species.sleeps === null) return species.speedMps;
  return travelMps(species) * (1 - SLEEP_SHARE) * (1 - REST_SHARE.travelling);
}

/**
 * Sleep begins and ends where the cosine of the sun's hour angle passes this, by herd: 5.5 to 8
 * hours round midnight (or noon). More, and the bison herds fall behind the seasons.
 */
const SLEEP_COS: readonly [number, number] = [0.5, 0.75];

/**
 * Whether a herd of a species that sleeps by night (or day) is asleep. It takes both the hour and the
 * sun, so nobody sleeps through the polar night, or by the midnight sun.
 */
export function isAsleep(sleeps: 'night' | 'day', luck: number, sun: Vec3, at: Vec3): boolean {
  const side = sleeps === 'night' ? -1 : 1;
  const level = sun.x * at.x + sun.z * at.z;
  if (side * (level + sun.y * at.y) <= 0) return false;
  const [from, to] = SLEEP_COS;
  const reach = Math.hypot(sun.x, sun.z) * Math.hypot(at.x, at.z);
  return side * level > (from + (to - from) * luck) * reach;
}

/** What herd `id` does in a step, with the sun (unit direction) as it is then. */
export function herdStateAt(
  species: Pick<SpeciesInfo, 'sleeps'>,
  seed: number,
  id: number,
  step: number,
  sun: Vec3,
  at: Vec3,
  travelling: boolean,
): HerdState {
  if (species.sleeps === null) return HerdState.Moving;
  const luck = hashToUnit(seed, id, 4);
  if (isAsleep(species.sleeps, luck, sun, at)) return HerdState.Sleeping;
  // Every herd has its own beat.
  const stretch = Math.floor((step + Math.floor(luck * STRETCH_STEPS)) / STRETCH_STEPS);
  const share = travelling ? REST_SHARE.travelling : REST_SHARE.there;
  return hashToUnit(seed, id, stretch, 5) < share ? HerdState.Resting : HerdState.Moving;
}
