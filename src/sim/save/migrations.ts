/**
 * Versions of the save format (M4-05). To change the format: raise {@link SAVE_VERSION} by one and
 * add the step from the version before it. See docs/ARCHITECTURE.md, "Save system".
 */

import { NO_PEOPLE } from '../people';

/** Version of the saves this code writes. */
export const SAVE_VERSION = 4;

/** A save as it comes from storage: nothing about its fields is known. */
export type RawSave = Readonly<Record<string, unknown>>;

/** `MIGRATIONS[v]` makes a save of version v + 1 out of one of version v (its `version` is set). */
export type MigrationTable = Readonly<Record<number, (save: RawSave) => RawSave>>;

/**
 * One entry per version from 1 to `SAVE_VERSION - 1`. A step may throw on a malformed save, and
 * its result is checked like any other save, so it need not check what it copies.
 */
export const MIGRATIONS: MigrationTable = {
  // M5-03: nobody lives there yet, so the first group comes to the effigies that stand.
  1: (save) => ({ ...save, people: NO_PEOPLE, settlements: [] }),
  // M5-04: everyone gets a place in their settlement when the world is there.
  2: (save) => ({ ...save, whereabouts: [] }),
  // M5-05: people have a day and needs. They stay where they are or walk on, with the needs of an
  // ordinary moment, a little different from person to person; what they were thinking about is
  // thought anew. Whoever stands where a hut is now walks out of it.
  3: (save) => ({
    ...save,
    whereabouts: (save['whereabouts'] as RawSave[]).map(({ id, walk, faces }) => ({
      id,
      walk,
      faces,
      indoors: false,
      doing: { act: 0, block: 1, why: null },
      needs: [40, 24, 50, 0, 30].map((n, i) => n + ((7 * Number(id) + 5 * i) % 17)),
      thought: null,
    })),
  }),
};

/** `raw` (of a version from 1 to `to`) brought up to version `to`. */
export function migrateSave(
  raw: RawSave,
  table: MigrationTable = MIGRATIONS,
  to: number = SAVE_VERSION,
): RawSave {
  let save = raw;
  for (let v = raw['version'] as number; v < to; v++) {
    const step = table[v];
    if (!step) throw new RangeError(`no migration from save version ${v}`);
    save = { ...step(save), version: v + 1 };
  }
  return save;
}
