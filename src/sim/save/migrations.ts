/**
 * Versions of the save format (M4-05). To change the format: raise {@link SAVE_VERSION} by one and
 * add the step from the version before it. See docs/ARCHITECTURE.md, "Save system".
 */

import { Author, type ChronicleEvent, type EventId } from '../../shared/chronicle';
import { GUIDE_STEPS, NEW_GUIDANCE } from '../../shared/guidance';
import { packChronicle } from '../chronicle';
import { FOG_HIDDEN } from '../fog';
import { type NamedThings, idsAbove } from '../ids';
import { NO_TREES } from '../trees';

/** Version of the saves this code writes. */
export const SAVE_VERSION = 15;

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
  1: (save) => ({
    ...save,
    people: { version: 1, persons: [], dead: [], houses: [], feuds: [] },
    settlements: [],
  }),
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
  // M5-32: what histories and feuds held themselves is one record now, and ids are counted.
  4: (save) => ({
    ...save,
    ...factsToEvents(save),
    nextIds: idsAbove(save as unknown as NamedThings),
  }),
  // M5-33: nobody believes anything yet; what they feel is what is settled in them.
  5: (save) => ({ ...save, beliefs: new Int32Array(0) }),
  // M5-36: until now nobody felt the weather, which begins anew as it did whenever a world was
  // opened.
  6: (save) => ({
    ...save,
    settlements: (save['settlements'] as RawSave[]).map((s) => ({
      ...s,
      sky: { since: save['tick'], wetness: 1, dry: null, storm: null, rain: null },
    })),
    weather: null,
  }),
  // M5-37: no god had sent rain or lightning yet, and storms did not strike.
  7: (save) => ({ ...save, showers: [], scorches: [] }),
  // M5-38: worship brought nothing yet, and nobody prayed for anything. The faith held stays.
  8: (save) => ({ ...save, worships: [], prayers: [] }),
  // M5-39: there were no ranks. Who has seen the whole world keeps it, with or without an effigy.
  9: (save) => {
    const isNew = isUnseen(save);
    return {
      ...save,
      rank: isNew ? 'whisper' : 'village',
      rules: { isZoomWhole: !isNew, startsWithEffigy: false },
    };
  },
  // M5-40: whoever is there came to the god, and was theirs from the first day.
  10: (save) => ({
    ...save,
    believer: null,
    settlements: (save['settlements'] as RawSave[]).map((s) => ({
      ...s,
      dryUntil: null,
      won: s['founded'],
      cutOff: null,
    })),
  }),
  // M5-45: who has played a world already is not taught it. A village that is theirs was never
  // announced, but that is long ago; one still to be won will be.
  11: (save) => ({
    ...save,
    guidance: isUnseen(save)
      ? NEW_GUIDANCE
      : {
          done: GUIDE_STEPS,
          isWonSeen: (save['settlements'] as RawSave[]).some((s) => s['won'] !== null),
        },
  }),
  // M5-58: nobody was missing yet.
  12: (save) => ({
    ...save,
    settlements: (save['settlements'] as RawSave[]).map((s) => ({ ...s, lost: null })),
  }),
  // M5-59: every tree stood where it grew, and nobody lacked wood.
  13: (save) => ({
    ...save,
    settlements: (save['settlements'] as RawSave[]).map((s) => ({ ...s, cold: null })),
    trees: NO_TREES,
  }),
  // M5-09: the first believer is a favourite from the start.
  14: (save) => ({
    ...save,
    favourites: save['believer'] === null ? [] : [save['believer']],
  }),
};

/** Whether nobody has been in that world yet: opening one lifts the fog at its start point. */
function isUnseen(save: RawSave): boolean {
  const { cells } = save['fog'] as { readonly cells: Uint8Array };
  return (save['effigies'] as unknown[]).length === 0 && cells.every((c) => c === FOG_HIDDEN);
}

/** Up to version 4 a history held these, and everyone who took part had a copy. */
type OldFact = Pick<ChronicleEvent, 'tick' | 'kind' | 'who' | 'numbers'>;
interface OldKin {
  readonly history: readonly OldFact[];
}
interface OldPeople {
  readonly persons: readonly OldKin[];
  readonly dead: readonly OldKin[];
  readonly feuds: readonly { readonly began: OldFact }[];
}

/** Equal facts become one event, numbered in order of time. */
function factsToEvents(save: RawSave) {
  const people = save['people'] as OldPeople;
  const { persons, dead, feuds } = people;
  const keyOf = ({ tick, kind, who, numbers }: OldFact): string =>
    JSON.stringify([tick, kind, who, numbers]);
  const facts = new Map<string, OldFact>();
  for (const fact of [
    ...persons.flatMap((p) => p.history),
    ...dead.flatMap((p) => p.history),
    ...feuds.map((f) => f.began),
  ]) {
    // Packing cuts what is not a 32 bit integer: refuse it rather than change what happened.
    if (![fact.tick, fact.kind, ...fact.who, ...fact.numbers].every(Number.isSafeInteger)) {
      throw new RangeError('malformed fact');
    }
    facts.set(keyOf(fact), fact);
  }
  const events = [...facts.values()]
    .sort((a, b) => a.tick - b.tick)
    .map(({ tick, kind, who, numbers }, i): ChronicleEvent => {
      const id = (i + 1) as EventId;
      return { id, tick, kind, by: Author.People, at: null, who, numbers, cause: null };
    });
  const ids = new Map(events.map((e) => [keyOf(e), e.id]));
  const idOf = (fact: OldFact) => ids.get(keyOf(fact));
  const withIds = <T extends OldKin>(list: readonly T[]) =>
    list.map((x) => ({ ...x, history: x.history.map(idOf) }));
  return {
    people: {
      ...people,
      version: 2,
      persons: withIds(persons),
      dead: withIds(dead),
      feuds: feuds.map((f) => ({ ...f, began: idOf(f.began) })),
    },
    chronicle: packChronicle({ nextId: (events.length + 1) as EventId, events }),
  };
}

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
