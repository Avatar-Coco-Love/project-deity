/**
 * The founding group (M5-02): persons with a past, all from the seed. The family comes from
 * `lineage.ts`; here everyone gets a name, a character, skills, friends and enemies.
 */

import { Author, type ChronicleEvent, EventKind, type EventId } from '../../shared/chronicle';
import { clamp } from '../../shared/math';
import { type Rng, createRng } from '../../shared/rng';
import { type EntityId, type Tick, entityId } from '../../shared/types';
import { TICKS_PER_YEAR } from '../clock';
import { NO_BELIEFS } from './beliefs';
import type { Effects } from './effects';
import { closeKin } from './family';
import { type Group, remember } from './history';
import { LIKES, type Like } from './likes';
import { type LineageEvent, type LineagePerson, liveLineage } from './lineage';
import { HOUSE_NAMES, NAMING_CUSTOMS, pickName } from './names';
import {
  ADULT_AGE,
  FOUNDING_FEELINGS,
  FOUNDING_SIZE,
  type FeelingRanges,
  GROUP_SIZE_LIMITS,
  MAX_BONDS,
} from './params';
import {
  BODY_PART_COUNT,
  type Bond,
  type Dead,
  type Kin,
  PEOPLE_VERSION,
  type Person,
  ageAt,
  isAdult,
} from './person';
import { SKILL_COUNT, type Skill } from './skills';
import { TRAITS, Trait, traitsClash } from './traits';

export interface GroupOptions {
  /** The world's seed. */
  readonly seed: number | string;
  /** When the group is made: everything that happened to them lies before. */
  readonly tick: Tick;
  /** Living persons, within `GROUP_SIZE_LIMITS`. By default the seed picks from `FOUNDING_SIZE`. */
  readonly size?: number;
  /** What grown-ups feel for the god; children feel less. Default `FOUNDING_FEELINGS`. */
  readonly feelings?: FeelingRanges;
  /** At most this share of the grown-ups has the trait `Doubting`. Default: as it comes. */
  readonly mostDoubting?: number;
}

/** An event before it has an id. The same object for everyone who took part. */
interface Deed extends Pick<ChronicleEvent, 'tick' | 'kind' | 'numbers'> {
  readonly who: readonly EntityId[];
}
/** With the events themselves instead of their ids. */
type Past<T extends Kin> = Omit<T, 'history'> & { readonly history: readonly Deed[] };
interface PastFeud {
  readonly houses: readonly [EntityId, EntityId];
  readonly began: Deed;
}

/** A living person while the parts are put together. */
interface Draft extends Past<Kin> {
  history: readonly Deed[];
  readonly age: number;
  readonly traits: readonly Trait[];
  readonly skills: number[];
  readonly likes: readonly Like[];
  readonly dislikes: readonly Like[];
  readonly bonds: Bond[];
}

const LIKE_COUNT = LIKES.length;
const TRAIT_COUNT = TRAITS.length;

function pickTraits(
  rng: Rng,
  parents: readonly Draft[],
  not: Trait | null = null,
): readonly Trait[] {
  const traits: Trait[] = [];
  const wanted = rng.pick([1, 2, 2, 2, 3]);
  const inherited = parents.flatMap((x) => x.traits);
  while (traits.length < wanted) {
    const trait =
      inherited.length > 0 && rng.bool(0.3)
        ? rng.pick(inherited)
        : (rng.int(0, TRAIT_COUNT - 1) as Trait);
    if (trait === not) continue;
    if (!traits.some((t) => t === trait || traitsClash(t, trait))) traits.push(trait);
  }
  return traits;
}

/** Whether they pull the mood at the same moment, or the choice of the same work, both ways. */
function contradict(a: Effects, b: Effects): boolean {
  return a.some((x) =>
    b.some((y) => {
      const same =
        (x.on === 'mood' && y.on === 'mood' && x.when === y.when) ||
        (x.on === 'jobChoice' && y.on === 'jobChoice' && x.skill === y.skill);
      return same && x.points * y.points < 0;
    }),
  );
}

/** Nothing that goes against their traits: the timid love neither storms nor the hunt. */
function pickLikes(rng: Rng, traits: readonly Trait[]): Pick<Draft, 'likes' | 'dislikes'> {
  const all = rng.shuffle(Array.from({ length: LIKE_COUNT }, (_, i) => i as Like));
  const fits = (effects: Effects): boolean =>
    !traits.some((t) => contradict(TRAITS[t].effects, effects));
  const likes = all.filter((l) => fits(LIKES[l].liked)).slice(0, rng.int(1, 3));
  const dislikes = all
    .filter((l) => !likes.includes(l) && fits(LIKES[l].disliked))
    .slice(0, rng.int(1, 2));
  return { likes, dislikes };
}

/** Whether these effects draw to a kind of work (> 0) or away from it. */
function pull(skill: Skill, ...effects: readonly Effects[]): number {
  let points = 0;
  for (const e of effects.flat()) if (e.on === 'jobChoice' && e.skill === skill) points += e.points;
  return points;
}

/** What years of work leave: the trade of the house, one of their own, a little of the rest. */
function pickSkills(
  rng: Rng,
  age: number,
  trade: Skill,
  { traits, likes, dislikes }: Pick<Draft, 'traits' | 'likes' | 'dislikes'>,
): number[] {
  const effects = [
    ...traits.map((t) => TRAITS[t].effects),
    ...likes.map((l) => LIKES[l].liked),
    ...dislikes.map((l) => LIKES[l].disliked),
  ];
  // Children help from 7 on; after 30 years of work nobody learns much more.
  const practice = Math.sqrt(clamp((age - 6) / 34, 0, 1));
  let own = trade;
  let best = -Infinity;
  const skills = Array.from({ length: SKILL_COUNT }, (_, i) => {
    const drawn = rng.float(0, 40) + pull(i as Skill, ...effects);
    if (i !== trade && drawn > best) [own, best] = [i as Skill, drawn];
    return rng.float(0, 18);
  });
  // Who dislikes the work of the house has learnt less of it.
  skills[trade] = rng.float(45, 90) + Math.min(0, pull(trade, ...effects));
  skills[own] = rng.float(30, 80);
  return skills.map((level) => Math.round(level * practice));
}

const asIs = (deed: Deed): Deed => deed;

/** Makes a group whose records are complete and agree with each other, and the events of its past. */
export function generateGroup(options: GroupOptions): Group {
  const { seed, tick, feelings: ranges = FOUNDING_FEELINGS } = options;
  const root = createRng(seed).fork('people');
  const size = options.size ?? root.fork('size').int(...FOUNDING_SIZE);
  const [least, most] = GROUP_SIZE_LIMITS;
  if (!Number.isInteger(size) || size < least || size > most) {
    throw new RangeError(`group size ${size} is not within ${least}-${most}`);
  }
  if (!Number.isSafeInteger(tick)) throw new RangeError(`tick ${tick} is not a whole number`);
  const lineage = liveLineage(root.fork('lineage'), size, tick);

  // Ids by age, the oldest first; so parents always come before their children.
  const everyone = [...lineage.living, ...lineage.dead].sort(
    (a, b) => a.birth - b.birth || a.index - b.index,
  );
  const ids = new Map(everyone.map((x, i) => [x, entityId(i + 1)]));
  const idOf = (x: LineagePerson): EntityId | undefined => ids.get(x);
  const idsOf = (list: readonly LineagePerson[]): EntityId[] =>
    list.map(idOf).filter((id) => id !== undefined);
  const deeds = new Map<LineageEvent, Deed>();
  const deedOf = (e: LineageEvent): Deed => {
    const { tick: at, kind, who, numbers } = e;
    const deed = deeds.get(e) ?? { tick: at, kind, who: idsOf(who), numbers };
    deeds.set(e, deed);
    return deed;
  };

  const naming = root.fork('names');
  const custom = naming.pick(NAMING_CUSTOMS);
  const taken = new Set<string>();
  const usedHouses = [...new Set(everyone.map((x) => x.house))].sort((a, b) => a - b);
  const houseNames = naming.shuffle([...HOUSE_NAMES]);
  const houses = usedHouses.map((_, i) => ({
    id: entityId(i + 1),
    name: houseNames[i] as string,
  }));
  const houseId = (house: number): EntityId => entityId(usedHouses.indexOf(house) + 1);

  const kinOf = (x: LineagePerson): Past<Kin> => {
    const parents = idsOf(x.parents);
    return {
      id: idOf(x) as EntityId,
      name: pickName(naming, custom, x.sex, taken),
      sex: x.sex,
      house: houseId(x.house),
      birth: x.birth,
      parents: parents.length === 2 ? (parents as [EntityId, EntityId]) : [],
      spouse: (x.spouse && idOf(x.spouse)) ?? null,
      // Deeds of someone nobody remembers are gone with them.
      history: x.events
        .map(deedOf)
        .filter((e) => e.who.length === 2)
        .reduce<readonly Deed[]>((history, e) => remember(history, e, asIs), []),
    };
  };

  const minds = root.fork('minds');
  const trades = minds.shuffle(Array.from({ length: SKILL_COUNT }, (_, i) => i as Skill));
  const drafts = new Map<EntityId, Draft>();
  const grown = lineage.living.filter((x) => isAdult(x, tick)).length;
  let doubters = Math.floor((options.mostDoubting ?? 1) * grown);
  const dead: Past<Dead>[] = [];
  for (const x of everyone) {
    const kin = kinOf(x);
    if (x.death) {
      dead.push({ ...kin, death: x.death.tick, cause: x.death.cause });
      continue;
    }
    const age = ageAt(kin, tick);
    const parents = kin.parents.map((id) => drafts.get(id)).filter((d) => d !== undefined);
    const isGrown = isAdult(kin, tick);
    const traits = pickTraits(minds, parents, isGrown && doubters <= 0 ? Trait.Doubting : null);
    if (isGrown && traits.includes(Trait.Doubting)) doubters--;
    const mind = { traits, ...pickLikes(minds, traits) };
    const trade = trades[(kin.house - 1) % trades.length] as Skill;
    const skills = pickSkills(minds, age, trade, mind);
    drafts.set(kin.id, { ...kin, age, ...mind, skills, bonds: [] });
  }

  const feuds: PastFeud[] = lineage.feuds.map(({ houses: [a, b], began }) => ({
    houses: [houseId(a), houseId(b)],
    began: deedOf(began),
  }));
  tieBonds(root.fork('bonds'), [...drafts.values()], dead, feuds, tick);

  const heart = root.fork('feelings');
  const persons = [...drafts.values()].map(({ age, ...rest }): Past<Person> => {
    // Small children know nothing of gods yet.
    const share = age < 5 ? 0 : age < ADULT_AGE ? 0.6 : 1;
    const feel = (range: readonly [number, number]): number =>
      Math.round(heart.float(...range) * share);
    return {
      ...rest,
      body: Array.from({ length: BODY_PART_COUNT }, () => 100),
      feelings: { love: feel(ranges.love), fear: feel(ranges.fear), awe: feel(ranges.awe) },
      beliefs: NO_BELIEFS,
    };
  });

  // Events in order of time; what several people took part in is one of them.
  const all = new Set<Deed>([
    ...persons.flatMap((x) => x.history),
    ...dead.flatMap((x) => x.history),
    ...feuds.map((f) => f.began),
  ]);
  const past = [...all].sort((a, b) => a.tick - b.tick);
  const eventIds = new Map(past.map((deed, i) => [deed, (i + 1) as EventId]));
  const eventId = (deed: Deed): EventId => eventIds.get(deed) as EventId;
  const withIds = <T extends Kin>(x: Past<T>): T =>
    ({ ...x, history: x.history.map(eventId) }) as unknown as T;
  return {
    people: {
      version: PEOPLE_VERSION,
      persons: persons.map((x) => withIds<Person>(x)),
      dead: dead.map((x) => withIds<Dead>(x)),
      houses,
      feuds: feuds.map((f) => ({ ...f, began: eventId(f.began) })),
    },
    events: past.map((deed) =>
      Object.freeze({ id: eventId(deed), ...deed, by: Author.People, at: null, cause: null }),
    ),
  };
}

/** Friendships, grudges and lessons, each with the event it comes from where there is one. */
function tieBonds(
  rng: Rng,
  drafts: readonly Draft[],
  dead: readonly Past<Dead>[],
  feuds: readonly PastFeud[],
  tick: Tick,
): void {
  const known = new Map<EntityId, Past<Kin>>([...drafts, ...dead].map((x) => [x.id, x]));
  const kin = (a: Past<Kin>, b: Past<Kin>): boolean => closeKin(a.id, b.id, (id) => known.get(id));
  const feudOf = (a: Past<Kin>, b: Past<Kin>): PastFeud | undefined =>
    feuds.find((f) => f.houses.includes(a.house) && f.houses.includes(b.house));
  const open = (a: Draft, b: Draft): boolean =>
    a !== b &&
    a.spouse !== b.id &&
    a.bonds.length < MAX_BONDS &&
    b.bonds.length < MAX_BONDS &&
    !a.bonds.some((x) => x.to === b.id);
  /** Since when they live among the others: from birth, but for those who came as strangers. */
  const since = (x: Past<Kin>): Tick =>
    x.parents.length === 0 ? (x.history[0]?.tick ?? x.birth) : x.birth;
  /** A time at which both were there and at least `age` years old, or null. */
  const together = (a: Past<Kin>, b: Past<Kin>, age: number, until = tick): Tick | null => {
    const first = Math.max(...[a, b].flatMap((x) => [since(x), x.birth + age * TICKS_PER_YEAR]));
    return first < until ? rng.int(first, until - 1) : null;
  };
  const tie = (a: Draft, b: Draft, regard: number): void => {
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      const felt = Math.round(regard + rng.float(-15, 15));
      x.bonds.push({ to: y.id, regard: Math.sign(regard) * clamp(Math.abs(felt), 5, 100) });
    }
  };
  const befalls = (deed: Deed, ...who: readonly Draft[]): void => {
    for (const x of who) x.history = remember(x.history, deed, asIs);
  };
  const share = (kind: EventKind, a: Draft, b: Draft, age: number): void => {
    const at = together(a, b, age);
    if (at !== null) befalls({ tick: at, kind, who: [a.id, b.id], numbers: [] }, a, b);
  };

  const old = drafts.filter((x) => x.age >= 5);
  const grown = drafts.filter((x) => x.age >= ADULT_AGE);

  // Who was wronged does not forget, and the other knows it.
  for (const { began } of feuds) {
    const [doer, wronged] = began.who.map((id) => drafts.find((x) => x.id === id));
    if (!doer || !wronged || !open(doer, wronged)) continue;
    wronged.bonds.push({ to: doer.id, regard: -rng.int(65, 95) });
    doer.bonds.push({ to: wronged.id, regard: -rng.int(15, 55) });
  }

  // Someone owes another their life.
  for (const x of old) {
    if (!rng.bool(0.06)) continue;
    const rescuer = rng.pick(grown);
    if (!open(x, rescuer) || kin(x, rescuer) || rescuer.age < x.age - 5) continue;
    share(EventKind.SavedLife, rescuer, x, Math.min(16, x.age - 1));
    tie(rescuer, x, rng.float(55, 85));
  }

  // The feuds of their houses.
  for (const feud of feuds) {
    const [sideA, sideB] = feud.houses.map((h) => grown.filter((x) => x.house === h));
    for (const a of sideA ?? []) {
      for (const b of sideB ?? []) {
        const near = feud.began.who.some((id) => [a, b].some((x) => x.id === id || kinTo(x, id)));
        if (!open(a, b) || kin(a, b) || !rng.bool(near ? 0.5 : 0.15)) continue;
        tie(a, b, near ? rng.float(-85, -45) : rng.float(-50, -20));
      }
    }
  }

  // Quarrels of their own, also among kin.
  for (const x of grown) {
    if (!rng.bool(0.15)) continue;
    const other = rng.pick(grown);
    if (!open(x, other)) continue;
    share(EventKind.Quarrelled, x, other, 14);
    tie(x, other, rng.float(-60, -20));
  }

  for (const x of old) {
    const gap = x.age < ADULT_AGE ? 3 : 12;
    const wanted = rng.int(0, 2);
    const near = rng.shuffle(
      old.filter(
        (y) =>
          Math.abs(y.age - x.age) <= gap &&
          y.age < ADULT_AGE === x.age < ADULT_AGE &&
          !kin(x, y) &&
          // A friend across a feud is rare, and a story.
          (!feudOf(x, y) || rng.bool(0.04)),
      ),
    );
    for (const y of near.filter((z) => open(x, z)).slice(0, wanted)) {
      if (!open(x, y)) break;
      if (rng.bool(0.5)) share(EventKind.Befriended, x, y, 5);
      tie(x, y, rng.float(25, 75));
    }
  }

  // Who taught them what they do best: often someone of the family, also one long dead.
  for (const x of old) {
    const level = Math.max(...x.skills);
    if (x.age < 12 || level < 20 || !rng.bool(0.6)) continue;
    const skill = x.skills.indexOf(level) as Skill;
    const mayTeach = (t: Past<Kin> & { readonly death?: Tick }, at: Tick): boolean =>
      ageAt(t, at) >= 20 && at >= since(t) && (t.death === undefined || t.death > at);
    const at = x.birth + Math.floor(rng.float(8, Math.min(16, x.age)) * TICKS_PER_YEAR);
    if (at < since(x)) continue;
    // Of the living it is known whether they can.
    const family = x.parents.flatMap((id) => [id, ...(known.get(id) as Past<Kin>).parents]);
    const teachers = [
      ...drafts.filter(
        (t) =>
          t !== x &&
          (family.includes(t.id) || t.house === x.house) &&
          (t.skills[skill] as number) >= 30,
      ),
      ...dead.filter((t) => family.includes(t.id)),
    ].filter((t) => mayTeach(t, at));
    if (teachers.length === 0) continue;
    const teacher = rng.pick(teachers);
    befalls({ tick: at, kind: EventKind.Taught, who: [teacher.id, x.id], numbers: [skill] }, x);
  }

  function kinTo(x: Past<Kin>, id: EntityId): boolean {
    const other = known.get(id);
    return other !== undefined && kin(x, other);
  }
}
