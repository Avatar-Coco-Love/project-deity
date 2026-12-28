/**
 * How far the camera can rise (M5-39): the rank of the god says it, in ranges from the camera to the
 * place it looks at. Pure; `OrbitCamera` and `OrbitController` keep to it. The numbers are in
 * `cameraFeel.ts`.
 */

import type { SurfacePoint } from '../shared/types';
import type { SimView } from '../sim/sim';
import { RANK_ZOOM } from './cameraFeel';
import { type FlightGoal, between } from './cameraFlight';

/**
 * The highest range in a world (metres). Infinity: as before there were ranks. That is so in a world
 * from that time, and while nobody lives in it: who looks for a place needs to see the land.
 */
export function zoomLimitM({
  rank,
  rules,
  people,
}: Pick<SimView, 'rank' | 'rules' | 'people'>): number {
  if (rules.isZoomWhole || people.persons.length === 0) return Infinity;
  return RANK_ZOOM.limitM[rank];
}

/**
 * The range to go to for `wanted` from `range`, with a limit: a way up slows down from
 * {@link RANK_ZOOM} `softFrom` of the limit on and never passes it, whatever the steps it is cut
 * into. The way down is free. Whoever is above the limit already gets no higher.
 */
export function rangeWithin(limit: number, range: number, wanted: number): number {
  if (wanted <= range || limit === Infinity) return wanted;
  if (range >= limit) return range;
  const band = -Math.log(RANK_ZOOM.softFrom);
  const left = Math.log(limit / range);
  const way = Math.log(wanted / range);
  const free = Math.max(0, left - band);
  if (way <= free) return wanted;
  return limit * Math.exp(-Math.min(left, band) * Math.exp(-(way - free) / band));
}

/** Where the camera looks when it first comes down to the whisper: the effigy, the village aside. */
export function whisperView({
  settlements,
  effigies,
}: Pick<SimView, 'settlements' | 'effigies'>): Omit<FlightGoal, 'range'> {
  const home = settlements.find((s) => s.home)?.home;
  const [first, ...others] = effigies.map((e) => e.position);
  if (!home || !first) return {};
  const nearness = ({ x, y, z }: SurfacePoint): number => x * home.x + y * home.y + z * home.z;
  const from = others.reduce((best, p) => (nearness(p) > nearness(best) ? p : best), first);
  const { along, aside, tilt } = RANK_ZOOM.look;
  return { at: between(from, home, along), heading: headingTo(from, home) + aside, tilt };
}

/** The heading (radians, 0 = north, + toward east) in which `to` lies from `from` (unit directions). */
export function headingTo(from: SurfacePoint, to: SurfacePoint): number {
  const lat = Math.asin(Math.min(1, Math.max(-1, from.y)));
  const lon = Math.atan2(from.x, from.z);
  const [sinLat, cosLat, sinLon, cosLon] = [
    Math.sin(lat),
    Math.cos(lat),
    Math.sin(lon),
    Math.cos(lon),
  ];
  const east = to.x * cosLon - to.z * sinLon;
  const north = to.y * cosLat - sinLat * (to.x * sinLon + to.z * cosLon);
  return Math.atan2(east, north);
}
