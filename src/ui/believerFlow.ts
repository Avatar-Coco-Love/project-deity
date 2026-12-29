/**
 * The way back to the first believer (M5-45): where one tap leads the camera at any time. Pure,
 * tested.
 */

import { CAMERA_STOPS } from '../render/cameraFeel';
import type { SurfacePoint } from '../shared/types';
import { isIndoors } from '../sim/movement';
import type { SimView } from '../sim/sim';
import { elsewhereNotice, inHutNotice } from './guideText';
import type { SaveNotice } from './saveText';
import { findKin } from './storyText';

export interface WayBack {
  readonly at: SurfacePoint;
  /** Metres from there. */
  readonly rangeM: number;
  /** Why they are not to be seen there; null: they are. */
  readonly notice: SaveNotice | null;
}

/** Near enough to see what they do, with the ground around them (metres). */
const NEAR_M = CAMERA_STOPS[0]?.rangeM ?? 25;
/** Over a place without them. */
const PLACE_M = 60;

/** `placeOf`: where somebody is; null: under the fog, or gone. Null: this world never had one. */
export function wayToBeliever(
  {
    believer,
    people,
    settlements,
    effigies,
    whereabouts,
    tick,
  }: Pick<SimView, 'believer' | 'people' | 'settlements' | 'effigies' | 'whereabouts' | 'tick'>,
  placeOf: (person: NonNullable<SimView['believer']>) => SurfacePoint | null,
): WayBack | null {
  if (believer === null) return null;
  const isAlive = people.persons.some((p) => p.id === believer);
  const at = isAlive ? placeOf(believer) : null;
  const who = findKin(people, believer);
  if (at) {
    const where = whereabouts.find((w) => w.id === believer);
    const isInHut = where !== undefined && isIndoors(where, tick);
    return { at, rangeM: NEAR_M, notice: isInHut && who ? inHutNotice(who) : null };
  }
  const home = settlements.find((s) => s.members.includes(believer))?.home;
  // The dead belong to no village; the effigy is the one they made.
  const place = home ?? effigies[0]?.position ?? settlements.find((s) => s.home)?.home;
  if (!place) return null;
  return { at: place, rangeM: PLACE_M, notice: who ? elsewhereNotice(who, isAlive) : null };
}
