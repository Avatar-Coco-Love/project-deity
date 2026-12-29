/**
 * The way to a person (M5-09), and back to the first believer (M5-45): where one tap leads the camera
 * at any time. Pure, tested.
 */

import { CAMERA_STOPS } from '../render/cameraFeel';
import type { EntityId, SurfacePoint } from '../shared/types';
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

/**
 * The way to somebody living: where they are, or while they are out of sight to the village they
 * belong to. `placeOf`: where somebody is; null: under the fog, or gone. Null: there is no way.
 */
export function wayToPerson(
  person: EntityId,
  {
    people,
    settlements,
    whereabouts,
    tick,
  }: Pick<SimView, 'people' | 'settlements' | 'whereabouts' | 'tick'>,
  placeOf: (person: EntityId) => SurfacePoint | null,
): WayBack | null {
  const who = people.persons.find((p) => p.id === person);
  if (!who) return null;
  const at = placeOf(person);
  if (at) {
    const where = whereabouts.find((w) => w.id === person);
    const isInHut = where !== undefined && isIndoors(where, tick);
    return { at, rangeM: NEAR_M, notice: isInHut ? inHutNotice(who) : null };
  }
  const home = settlements.find((s) => s.members.includes(person))?.home;
  return home ? { at: home, rangeM: PLACE_M, notice: elsewhereNotice(who, true) } : null;
}

/** Null: this world never had one. `placeOf` as for {@link wayToPerson}. */
export function wayToBeliever(
  view: Pick<SimView, 'believer' | 'people' | 'settlements' | 'effigies' | 'whereabouts' | 'tick'>,
  placeOf: (person: EntityId) => SurfacePoint | null,
): WayBack | null {
  const { believer, people, settlements, effigies } = view;
  if (believer === null) return null;
  const way = wayToPerson(believer, view, placeOf);
  if (way) return way;
  const isAlive = people.persons.some((p) => p.id === believer);
  const who = findKin(people, believer);
  // The dead belong to no village; the effigy is the one they made.
  const place = effigies[0]?.position ?? settlements.find((s) => s.home)?.home;
  if (!place) return null;
  return { at: place, rangeM: PLACE_M, notice: who ? elsewhereNotice(who, isAlive) : null };
}
