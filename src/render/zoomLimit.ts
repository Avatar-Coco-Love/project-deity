/**
 * How far the camera can rise (M5-39): the rank of the god says it, in ranges from the camera to the
 * place it looks at. Pure; `OrbitCamera` and `OrbitController` keep to it. The numbers are in
 * `cameraFeel.ts`.
 */

import { PLANET_RADIUS_M } from '../shared/scale';
import type { SurfacePoint } from '../shared/types';
import type { SimView } from '../sim/sim';
import { RANK_ZOOM } from './cameraFeel';
import { type FlightGoal, between } from './cameraFlight';

/**
 * The highest range in a world (metres). Infinity: as before there were ranks. That is so in a world
 * from that time, and while nobody has a home in it: who looks for a place needs to see the land.
 */
export function zoomLimitM({
  rank,
  rules,
  settlements,
}: Pick<SimView, 'rank' | 'rules' | 'settlements'>): number {
  if (rules.isZoomWhole || !settlements.some((s) => s.home)) return Infinity;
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

const nearness = (a: SurfacePoint, b: SurfacePoint): number => a.x * b.x + a.y * b.y + a.z * b.z;

function nearestTo(to: SurfacePoint, all: readonly SurfacePoint[]): SurfacePoint | null {
  return all.reduce<SurfacePoint | null>(
    (best, p) => (best && nearness(best, to) >= nearness(p, to) ? best : p),
    null,
  );
}

/** The village nearest to a place, and how far it is (metres); null: nobody has a home. */
export function nearestHome(
  { settlements }: Pick<SimView, 'settlements'>,
  from: SurfacePoint,
): { readonly home: SurfacePoint; readonly metres: number } | null {
  const home = nearestTo(
    from,
    settlements.flatMap((s) => (s.home ? [s.home] : [])),
  );
  return home && { home, metres: metresBetween(from, home) };
}

const metresBetween = (a: SurfacePoint, b: SurfacePoint): number =>
  PLANET_RADIUS_M * Math.acos(Math.min(1, nearness(a, b)));

/**
 * Where the camera goes when it has to come down under a limit: to the village; as a whisper to the
 * effigy that called it, with the village aside.
 */
export function comeDownView({
  rank,
  settlements,
  effigies,
}: Pick<SimView, 'rank' | 'settlements' | 'effigies'>): Omit<FlightGoal, 'range'> {
  const home = settlements.find((s) => s.home)?.home;
  if (!home) return {};
  const from = nearestTo(
    home,
    effigies.map((e) => e.position),
  );
  if (rank !== 'whisper' || !from) return { at: home };
  const { along, mostM, aside, tilt } = RANK_ZOOM.look;
  const share = Math.min(along, mostM / Math.max(1, metresBetween(from, home)));
  return { at: between(from, home, share), heading: headingTo(from, home) + aside, tilt };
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
