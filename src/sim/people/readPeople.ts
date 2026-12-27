/**
 * The check of people from storage (M5-02), for `readSave`. Believes nothing: types, ranges, caps
 * and that every link leads to somebody. What only a tampered save can hold is refused; what a
 * long game may bring about (great age, unmarried parents, friends across a feud) is not.
 */

import type { ChronicleEvent, EventId } from '../../shared/chronicle';
import { type EntityId, type Tick, entityId } from '../../shared/types';
import { type Chronicle, eventInfo, findEvent } from '../chronicle';
import { TICKS_PER_YEAR } from '../clock';
import { MAX_ID } from '../ids';
import { MAX_MAJOR_EVENTS, MAX_MINOR_EVENTS } from './history';
import { LIKES, type Like } from './likes';
import { type SavedPeople, readBeliefs, withBeliefs } from './packedBeliefs';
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
  type Sex,
} from './person';
import { SKILL_COUNT } from './skills';
import { TRAITS, type Trait, traitsClash } from './traits';

/** Far more than any world can have. */
const MAX_PEOPLE = 200_000;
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

type FindEvent = (id: unknown) => ChronicleEvent;

function readHistory(x: unknown, birth: Tick, find: FindEvent): readonly EventId[] {
  const ids = list(x, MAX_MAJOR_EVENTS + MAX_MINOR_EVENTS, 'history', (id) => find(id).id);
  if (new Set(ids).size !== ids.length) fail('event twice');
  let last = birth;
  let major = 0;
  for (const id of ids) {
    const { tick, kind } = find(id);
    if (tick < last) fail('history out of order');
    last = tick;
    if (eventInfo(kind).major) major++;
  }
  if (major > MAX_MAJOR_EVENTS || ids.length - major > MAX_MINOR_EVENTS) fail('history too long');
  return ids;
}

function readKin(raw: Raw, now: Tick, find: FindEvent): Kin {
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
    history: readHistory(raw['history'], birth, find),
  };
}

function readBond(x: unknown): Bond {
  const { to, regard } = object(x, 'bond');
  return Object.freeze({ to: readId(to), regard: level(regard, -100, 'regard') });
}

function readPerson(x: unknown, now: Tick, find: FindEvent): SavedPeople['persons'][number] {
  const raw = object(x, 'person');
  const kin = readKin(raw, now, find);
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

function readDead(x: unknown, now: Tick, find: FindEvent): Dead {
  const raw = object(x, 'dead person');
  const kin = readKin(raw, now, find);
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

function readFeud(x: unknown, find: FindEvent): Feud {
  const raw = object(x, 'feud');
  const houses = list(raw['houses'], 2, 'feud houses', readId);
  if (houses.length !== 2 || houses[0] === houses[1]) fail('feud houses');
  const began = find(raw['began']);
  if (!eventInfo(began.kind).startsFeud) fail('feud without a reason');
  return Object.freeze({ houses: houses as Feud['houses'], began: began.id });
}

/** By id, each only once. */
function index<T extends { readonly id: EntityId }>(items: readonly T[], what: string) {
  const byId = new Map(items.map((x) => [x.id, x]));
  return byId.size === items.length ? byId : fail(`${what} twice`);
}

/** Every link leads to somebody, and the family is possible. */
function checkLinks({ persons, dead, houses, feuds }: SavedPeople): void {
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
  for (const { houses: pair } of feuds) {
    if (!pair.every((id) => houseIds.has(id))) fail('link to no house');
    pairs.add([...pair].sort((a, b) => a - b).join());
  }
  if (pairs.size !== feuds.length) fail('feud twice');
}

/**
 * Checked, frozen copy of what a save holds as people at tick `now`, with known fields only; their
 * histories, feuds and beliefs (`beliefs`: packed, `packBeliefs`) speak of events of `chronicle`.
 * Throws on the first fault, for `readSave` to catch.
 */
export function readPeople(
  raw: unknown,
  now: Tick,
  chronicle: Chronicle,
  beliefs: unknown = new Int32Array(0),
): People {
  const find: FindEvent = (id) =>
    findEvent(chronicle, whole(id, 1, MAX_ID, 'event') as EventId) ?? fail('link to no event');
  const x = object(raw, 'people');
  if (x['version'] !== PEOPLE_VERSION) fail('version of the people');
  const people: SavedPeople = Object.freeze({
    version: PEOPLE_VERSION,
    persons: list(x['persons'], MAX_PEOPLE, 'persons', (p) => readPerson(p, now, find)),
    dead: list(x['dead'], MAX_PEOPLE, 'dead', (p) => readDead(p, now, find)),
    houses: list(x['houses'], MAX_PEOPLE, 'houses', readHouse),
    feuds: list(x['feuds'], MAX_PEOPLE, 'feuds', (f) => readFeud(f, find)),
  });
  checkLinks(people);
  return withBeliefs(people, readBeliefs(beliefs, people, chronicle, now));
}
