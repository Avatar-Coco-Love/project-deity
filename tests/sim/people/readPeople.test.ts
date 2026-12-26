import { describe, expect, it } from 'vitest';
import { Author, type EventId, EventKind } from '../../../src/shared/chronicle';
import type { EntityId } from '../../../src/shared/types';
import { type Chronicle } from '../../../src/sim/chronicle';
import { TICKS_PER_YEAR } from '../../../src/sim/clock';
import {
  BODY_PART_COUNT,
  type People,
  LIKES,
  MAX_BONDS,
  MAX_MAJOR_EVENTS,
  MAX_MINOR_EVENTS,
  PEOPLE_VERSION,
  SKILL_COUNT,
  TRAITS,
  Trait,
  generateGroup,
  readPeople,
} from '../../../src/sim/people';

const NOW = 5000;
const { people: GROUP, events: PAST } = generateGroup({ seed: 'atlas', tick: NOW });
/** Their past and, from 1001 on, more quarrels and weddings than anyone remembers. */
const EXTRA = 1001;
const [ONE, TWO] = GROUP.persons.map((p) => p.id) as [EntityId, EntityId];
const more = (from: number, kind: EventKind, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: (from + i) as EventId,
    tick: i,
    kind,
    by: Author.People,
    at: null,
    who: [ONE, TWO],
    numbers: [],
    cause: null,
  }));
const QUARRELS = more(EXTRA, EventKind.Quarrelled, MAX_MINOR_EVENTS + 1);
const WEDDINGS = more(EXTRA + 100, EventKind.Married, MAX_MAJOR_EVENTS + 1);
const CHRONICLE: Chronicle = {
  nextId: 2000 as EventId,
  events: [...PAST, ...QUARRELS, ...WEDDINGS],
};
const eventOf = (id: EventId) => PAST.find((e) => e.id === id);

/* eslint-disable @typescript-eslint/no-explicit-any -- a save is anything at all */
type Loose = any;

/** The group after `change`; `p` is a married person with living parents known, `d` a dead one. */
function broken(change: (g: Loose, p: Loose, d: Loose) => void): () => People {
  const g: Loose = structuredClone(GROUP);
  const living = new Set(g.persons.map((x: Loose) => x.id));
  const p = g.persons.find(
    (x: Loose) => living.has(x.spouse) && x.parents.length === 2 && x.bonds.length > 0,
  );
  change(g, p, g.dead[0]);
  return () => readPeople(g, NOW, CHRONICLE);
}

describe('readPeople', () => {
  it('accepts an honest group and hands out a frozen copy', () => {
    const read = broken(() => undefined)();
    expect(read).toEqual(GROUP);
    for (const x of [read, read.persons, read.persons[0], read.persons[0]?.skills, read.dead[0]]) {
      expect(Object.isFrozen(x)).toBe(true);
    }
  });

  it('drops fields it does not know', () => {
    const read = broken((g, p) => {
      g.extra = 1;
      p.note = 'x';
    })();
    expect(read).toEqual(GROUP);
  });

  it('takes skills added to the game since as not learnt', () => {
    const read = broken((_, p) => p.skills.pop())();
    expect(read.persons.every((x) => x.skills.length === SKILL_COUNT)).toBe(true);
  });

  it('believes what a long game can bring: great age, a new spouse after the first', () => {
    expect(() =>
      readPeople(structuredClone(GROUP), NOW + 500 * TICKS_PER_YEAR, CHRONICLE),
    ).not.toThrow();
    expect(
      broken((g, p, d) => {
        d.spouse = p.id;
        g.persons[0].feelings.love = 33.25;
      }),
    ).not.toThrow();
  });

  it.each([
    ['nothing', null],
    ['a list', []],
    ['a number', 3],
    ['another version', { ...GROUP, version: PEOPLE_VERSION + 1 }],
    ['an older version', { ...GROUP, version: PEOPLE_VERSION - 1 }],
    ['no persons', { ...GROUP, persons: undefined }],
    ['a list that only looks like one', { ...GROUP, persons: { length: 0 } }],
    ['holes', { ...GROUP, persons: new Array(3) }],
  ])('refuses %s', (_, raw) => {
    expect(() => readPeople(raw, NOW, CHRONICLE)).toThrow(RangeError);
  });

  const cases: [string, (g: Loose, p: Loose, d: Loose) => void][] = [
    // Types and ranges
    ['an id of 0', (_, p) => (p.id = 0)],
    ['an id as text', (_, p) => (p.id = '7')],
    ['an empty name', (_, p) => (p.name = '')],
    ['a name with markup', (_, p) => (p.name = '<b>Ana')],
    ['an endless name', (_, p) => (p.name = 'A'.repeat(1000))],
    ['another sex id', (_, p) => (p.sex = 2)],
    ['a birth in the future', (_, p) => (p.birth = NOW + 1)],
    ['a birth between ticks', (_, p) => (p.birth += 0.5)],
    ['a missing body part', (_, p) => p.body.pop()],
    ['a body part too many', (_, p) => p.body.push(100)],
    ['a body part that is no number', (_, p) => (p.body[BODY_PART_COUNT - 1] = NaN)],
    ['a body part beyond healthy', (_, p) => (p.body[0] = 101)],
    ['a skill below nothing', (_, p) => (p.skills[0] = -1)],
    ['a skill nobody knows', (_, p) => p.skills.push(1)],
    ['a feeling above 100', (_, p) => (p.feelings.awe = 101)],
    ['a missing feeling', (_, p) => delete p.feelings.fear],
    ['infinite love', (_, p) => (p.feelings.love = Infinity)],
    ['an unknown trait', (_, p) => (p.traits = [TRAITS.length])],
    ['a trait twice', (_, p) => (p.traits = [Trait.Brave, Trait.Brave])],
    ['opposite traits', (_, p) => (p.traits = [Trait.Brave, Trait.Timid])],
    ['too many traits', (_, p) => (p.traits = [0, 2, 4, 6])],
    ['an unknown like', (_, p) => (p.likes = [LIKES.length])],
    ['too many likes', (_, p) => (p.likes = [0, 1, 2, 3, 4])],
    ['a like that is a dislike', (_, p) => (p.dislikes = [p.likes[0]])],
    ['a death in the future', (_, _p, d) => (d.death = NOW + 1)],
    ['a death before the birth', (_, _p, d) => (d.death = d.birth - 1)],
    ['an unknown cause of death', (_, _p, d) => (d.cause = 99)],
    // History; the events themselves are checked in `chronicle.test.ts`
    ['an event nobody recorded', (_, p) => (p.history[0] = 999)],
    ['an event of the dead nobody recorded', (_, _p, d) => (d.history = [999])],
    ['a whole event instead of its id', (_, p) => (p.history[0] = eventOf(p.history[0]))],
    ['an event as text', (_, p) => (p.history[0] = String(p.history[0]))],
    ['an event twice', (_, p) => p.history.push(p.history.at(-1))],
    ['an event from before the birth', (_, p) => (p.birth = NOW)],
    [
      'history out of order',
      (_, p) => (p.history = [...p.history, QUARRELS[0]?.id, QUARRELS[1]?.id].reverse()),
    ],
    ['more minor events than anyone remembers', (_, p) => (p.history = QUARRELS.map((e) => e.id))],
    ['more major events than anyone remembers', (_, p) => (p.history = WEDDINGS.map((e) => e.id))],
    // Links
    ['the same person twice', (g) => g.persons.push(g.persons[0])],
    ['a dead person with the id of a living one', (_, p, d) => (d.id = p.id)],
    ['a house twice', (g) => g.houses.push(g.houses[0])],
    ['a house that does not exist', (_, p) => (p.house = 999)],
    ['parents who do not exist', (_, p) => (p.parents = [998, 999])],
    ['one parent', (_, p) => p.parents.pop()],
    ['one parent twice', (_, p) => (p.parents = [p.parents[0], p.parents[0]])],
    ['a spouse as parent', (_, p) => (p.parents = [p.parents[0], p.spouse])],
    ['oneself as parent', (_, p) => (p.parents = [p.parents[0], p.id])],
    [
      'parents dead long before',
      (g, p) => {
        const old = g.dead.find((x: Loose) => p.birth - x.birth > 60 * TICKS_PER_YEAR);
        old.death = p.birth - 2 * TICKS_PER_YEAR;
        old.history = [];
        p.parents = [p.parents[0], old.id];
      },
    ],
    ['a spouse who does not exist', (_, p) => (p.spouse = 999)],
    ['no word about a spouse', (_, p) => delete p.spouse],
    ['a marriage to oneself', (_, p) => (p.spouse = p.id)],
    ['a one-sided marriage', (_, p) => (p.spouse = null)],
    ['a bond with nobody', (_, p) => (p.bonds[0].to = 999)],
    ['a bond with oneself', (_, p) => (p.bonds[0].to = p.id)],
    ['a bond twice', (_, p) => (p.bonds = [p.bonds[0], p.bonds[0]])],
    ['a bond beyond hate', (_, p) => (p.bonds[0].regard = -101)],
    [
      'too many bonds',
      (g, p) =>
        (p.bonds = g.persons
          .filter((x: Loose) => x !== p)
          .slice(0, MAX_BONDS + 1)
          .map((x: Loose) => ({ to: x.id, regard: 1 }))),
    ],
    ['a feud of a house with itself', (g) => (g.feuds[0].houses[1] = g.feuds[0].houses[0])],
    ['a feud with no house', (g) => (g.feuds[0].houses[1] = 999)],
    [
      'the same feud from the other side',
      (g) => g.feuds.push({ ...g.feuds[0], houses: [...g.feuds[0].houses].reverse() }),
    ],
    ['a feud over a wedding', (g) => (g.feuds[0].began = WEDDINGS[0]?.id)],
    ['a feud over nothing anyone recorded', (g) => (g.feuds[0].began = 999)],
  ];
  it.each(cases)('refuses %s', (_, change) => {
    expect(broken(change)).toThrow(RangeError);
  });
});
