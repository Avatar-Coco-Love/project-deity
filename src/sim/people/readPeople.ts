/**
 * The check of people from storage (M5-02), for `readSave`. Believes nothing: types, ranges, caps
 * and that every link leads to somebody. What only a tampered save can hold is refused; what a
 * long game may bring about (great age, unmarried parents, friends across a feud) is not.
 */

import { type EntityId, type Tick, entityId } from '../../shared/types';
import { TICKS_PER_YEAR } from '../clock';
import { FACTS, type Fact, type FactInfo, type FactKind, MAX_MINOR_FACTS } from './facts';
import { LIKES, type Like } from './likes';
import { ADULT_AGE, MAX_BONDS, MAX_LIKES, MAX_TRAITS } from './params';
import {
  BODY_PART_COUNT,
  type Bond,
  DEATH_CAUSE_NAMES,
  type Dead,
  type DeathCause,
  type Feud,
  type House,
  type Kin,
  PEOPLE_VERSION,
  type People,
  type Person,
  type Sex,
} from './person';
import { SKILL_COUNT } from './skills';
import { TRAITS, type Trait, traitsClash } from './traits';

/** Far more than any world can have. */
const MAX_PEOPLE = 200_000;
const MAX_FACTS = 10_000;
const MAX_ID = 1e9;
const MAX_NAME_LENGTH = 40;
const FIRST_TICK = -1e12;

type Raw = Readonly<Record<string, unknown>>;

function fail(what: string): never {
  throw new RangeError(what);
}

function object(x: unknown, what: string): Raw {
  return typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Raw) : fail(what);
}

function whole(x: unknown, min: number, max: number, what: string): number {
  return typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : fail(what);
}

/** 0-100 or -100-100, with fractions. */
function level(x: unknown, min: number, what: string): number {
  return typeof x === 'number' && x >= min && x <= 100 ? x : fail(what);
}

function list<T>(x: unknown, max: number, what: string, read: (item: unknown) => T): readonly T[] {
  // `Array.from` also visits the holes of a sparse array, which `map` would pass over.
  return Array.isArray(x) && x.length <= max
    ? Object.freeze(Array.from(x as readonly unknown[], (item) => read(item)))
    : fail(what);
}

const readId = (x: unknown): EntityId => entityId(whole(x, 1, MAX_ID, 'id'));

function readName(x: unknown): string {
  const ok =
    typeof x === 'string' && x.length <= MAX_NAME_LENGTH && /^\p{L}[\p{L}\p{M} '-]*$/u.test(x);
  return ok ? x : fail('name');
}

/** Ids of a registry, each at most once. */
function readKinds<T extends number>(x: unknown, max: number, count: number, what: string) {
  const kinds = list(x, max, what, (id) => whole(id, 0, count - 1, what) as T);
  return new Set(kinds).size === kinds.length ? kinds : fail(what);
}

function readFact(x: unknown, now: Tick): Fact {
  const { tick, kind, who, numbers } = object(x, 'fact');
  const info: FactInfo = FACTS[whole(kind, 0, FACTS.length - 1, 'fact kind') as FactKind];
  const ids = list(who, info.who.length, 'fact persons', readId);
  let n = 0;
  const values = list(numbers, info.numbers.length, 'fact numbers', (v) =>
    whole(v, 0, info.numbers[n++]?.max ?? 0, 'fact number'),
  );
  if (ids.length !== info.who.length || new Set(ids).size !== ids.length) fail('fact persons');
  if (values.length !== info.numbers.length) fail('fact numbers');
  return Object.freeze({
    tick: whole(tick, FIRST_TICK, now, 'fact time'),
    kind: kind as FactKind,
    who: ids,
    numbers: values,
  });
}

function readHistory(x: unknown, birth: Tick, now: Tick): readonly Fact[] {
  const history = list(x, MAX_FACTS, 'history', (f) => readFact(f, now));
  history.forEach((f, i) => {
    if (f.tick < (history[i - 1]?.tick ?? birth)) fail('history out of order');
  });
  const minor = history.filter((f) => !FACTS[f.kind].major).length;
  return minor <= MAX_MINOR_FACTS ? history : fail('too many minor facts');
}

function readKin(raw: Raw, now: Tick): Kin {
  const birth = whole(raw['birth'], FIRST_TICK, now, 'birth');
  const parents = list(raw['parents'], 2, 'parents', readId);
  if (parents.length === 1 || (parents.length === 2 && parents[0] === parents[1])) fail('parents');
  return {
    id: readId(raw['id']),
    name: readName(raw['name']),
    sex: whole(raw['sex'], 0, 1, 'sex') as Sex,
    house: readId(raw['house']),
    birth,
    parents: parents as Kin['parents'],
    spouse: raw['spouse'] === null ? null : readId(raw['spouse']),
    history: readHistory(raw['history'], birth, now),
  };
}

function readBond(x: unknown): Bond {
  const { to, regard } = object(x, 'bond');
  return Object.freeze({ to: readId(to), regard: level(regard, -100, 'regard') });
}

function readPerson(x: unknown, now: Tick): Person {
  const raw = object(x, 'person');
  const kin = readKin(raw, now);
  const body = list(raw['body'], BODY_PART_COUNT, 'body', (v) => level(v, 0, 'body'));
  if (body.length !== BODY_PART_COUNT) fail('body');
  const traits = readKinds<Trait>(raw['traits'], MAX_TRAITS, TRAITS.length, 'traits');
  if (traits.some((a) => traits.some((b) => traitsClash(a, b)))) fail('traits');
  const skills = list(raw['skills'], SKILL_COUNT, 'skills', (v) => level(v, 0, 'skill'));
  const likes = readKinds<Like>(raw['likes'], MAX_LIKES, LIKES.length, 'likes');
  const dislikes = readKinds<Like>(raw['dislikes'], MAX_LIKES, LIKES.length, 'dislikes');
  if (likes.some((l) => dislikes.includes(l))) fail('likes and dislikes the same');
  const bonds = list(raw['bonds'], MAX_BONDS, 'bonds', readBond);
  if (new Set(bonds.map((b) => b.to)).size !== bonds.length) fail('bonds');
  const { love, fear, awe } = object(raw['feelings'], 'feelings');
  return Object.freeze({
    ...kin,
    body,
    traits,
    // Skills added to the game since: not learnt yet.
    skills: Object.freeze(Array.from({ length: SKILL_COUNT }, (_, i) => skills[i] ?? 0)),
    likes,
    dislikes,
    bonds,
    feelings: Object.freeze({
      love: level(love, 0, 'love'),
      fear: level(fear, 0, 'fear'),
      awe: level(awe, 0, 'awe'),
    }),
  });
}

function readDead(x: unknown, now: Tick): Dead {
  const raw = object(x, 'dead person');
  const kin = readKin(raw, now);
  return Object.freeze({
    ...kin,
    death: whole(raw['death'], kin.birth, now, 'death'),
    cause: whole(raw['cause'], 0, DEATH_CAUSE_NAMES.length - 1, 'cause of death') as DeathCause,
  });
}

function readHouse(x: unknown): House {
  const { id, name } = object(x, 'house');
  return Object.freeze({ id: readId(id), name: readName(name) });
}

function readFeud(x: unknown, now: Tick): Feud {
  const raw = object(x, 'feud');
  const houses = list(raw['houses'], 2, 'feud houses', readId);
  if (houses.length !== 2 || houses[0] === houses[1]) fail('feud houses');
  const began = readFact(raw['began'], now);
  const info: FactInfo = FACTS[began.kind];
  if (!info.startsFeud) fail('feud without a reason');
  return Object.freeze({ houses: houses as Feud['houses'], began });
}

/** By id, each only once. */
function index<T extends { readonly id: EntityId }>(items: readonly T[], what: string) {
  const byId = new Map(items.map((x) => [x.id, x]));
  return byId.size === items.length ? byId : fail(`${what} twice`);
}

/** Every link leads to somebody, and the family is possible. */
function checkLinks({ persons, dead, houses, feuds }: People): void {
  const everyone = index<Kin & { readonly death?: Tick }>([...persons, ...dead], 'person');
  const houseIds = index(houses, 'house');
  const known = (ids: readonly EntityId[]): void => {
    if (!ids.every((id) => everyone.has(id))) fail('link to nobody');
  };
  for (const x of everyone.values()) {
    if (!houseIds.has(x.house)) fail('link to no house');
    known(x.parents);
    // Parents are older than their children, so nobody can be their own ancestor.
    for (const id of x.parents) {
      const { birth, death = Infinity } = everyone.get(id) as Dead;
      // A father can die before the birth.
      if (birth + ADULT_AGE * TICKS_PER_YEAR > x.birth || death < x.birth - TICKS_PER_YEAR) {
        fail('impossible parent');
      }
    }
    for (const f of x.history) known(f.who);
    if (x.spouse === null) continue;
    known([x.spouse]);
    if (x.spouse === x.id) fail('married to themselves');
    // The living are true to each other and to the late one; a widow may have married again.
    if (x.death === undefined && everyone.get(x.spouse)?.spouse !== x.id)
      fail('one-sided marriage');
  }
  for (const { id, bonds } of persons) {
    known(bonds.map((b) => b.to));
    if (bonds.some((b) => b.to === id)) fail('bond with themselves');
  }
  const pairs = new Set<string>();
  for (const { houses: pair, began } of feuds) {
    if (!pair.every((id) => houseIds.has(id))) fail('link to no house');
    known(began.who);
    pairs.add([...pair].sort((a, b) => a - b).join());
  }
  if (pairs.size !== feuds.length) fail('feud twice');
}

/**
 * Checked, frozen copy of what a save holds as people at tick `now`, with known fields only.
 * Throws on the first fault, for `readSave` to catch.
 */
export function readPeople(raw: unknown, now: Tick): People {
  const x = object(raw, 'people');
  if (x['version'] !== PEOPLE_VERSION) fail('version of the people');
  const people: People = Object.freeze({
    version: PEOPLE_VERSION,
    persons: list(x['persons'], MAX_PEOPLE, 'persons', (p) => readPerson(p, now)),
    dead: list(x['dead'], MAX_PEOPLE, 'dead', (p) => readDead(p, now)),
    houses: list(x['houses'], MAX_PEOPLE, 'houses', readHouse),
    feuds: list(x['feuds'], MAX_PEOPLE, 'feuds', (f) => readFeud(f, now)),
  });
  checkLinks(people);
  return people;
}
