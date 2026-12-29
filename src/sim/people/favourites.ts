/**
 * Whom the player wants to keep an eye on (M5-09): ids of people, the living and the dead, in the
 * order they were marked. A favourite who dies stays one. Pure. See docs/ARCHITECTURE.md, "People".
 */

import type { EntityId } from '../../shared/types';
import { MAX_FAVOURITES } from './params';
import type { People } from './person';

export const NO_FAVOURITES: readonly EntityId[] = Object.freeze([]);

const isKnown = ({ persons, dead }: Pick<People, 'persons' | 'dead'>, id: EntityId): boolean =>
  persons.some((p) => p.id === id) || dead.some((p) => p.id === id);

/**
 * The favourites once `person` is marked (`on`) or no longer; the same list if nothing changes. Or why
 * not: `invalid`: nobody knows them; `full`: there are {@link MAX_FAVOURITES}.
 */
export function withFavourite(
  favourites: readonly EntityId[],
  { person, on }: { readonly person: EntityId; readonly on: boolean },
  people: Pick<People, 'persons' | 'dead'>,
): readonly EntityId[] | 'invalid' | 'full' {
  if (favourites.includes(person) === on) return favourites;
  if (!on) return Object.freeze(favourites.filter((id) => id !== person));
  if (!isKnown(people, person)) return 'invalid';
  if (favourites.length >= MAX_FAVOURITES) return 'full';
  return Object.freeze([...favourites, person]);
}

/** Those of a save. A fault loses the mark, never the world. */
export function readFavourites(
  raw: unknown,
  people: Pick<People, 'persons' | 'dead'>,
): readonly EntityId[] {
  if (!Array.isArray(raw)) return NO_FAVOURITES;
  const known = (raw as EntityId[]).filter((id) => isKnown(people, id));
  return Object.freeze([...new Set(known)].slice(0, MAX_FAVOURITES));
}
