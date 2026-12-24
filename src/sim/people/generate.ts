/**
 * The founding group (M5-02): persons with a past, all from the seed. The family comes from
 * `lineage.ts`; here everyone gets a name, a character, skills, friends and enemies.
 */

import { clamp } from '../../shared/math';
import { type Rng, createRng } from '../../shared/rng';
import { type EntityId, type Tick, entityId } from '../../shared/types';
import { TICKS_PER_YEAR } from '../clock';
import type { Effects } from './effects';
import { type Fact, FactKind, rememberFact } from './facts';
import { closeKin } from './family';
import { LIKES, type Like } from './likes';
import { type LineageFact, type LineagePerson, liveLineage } from './lineage';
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
  type Feud,
  type Kin,
  PEOPLE_VERSION,
  type People,
  type Person,
  ageAt,
} from './person';
import { SKILL_COUNT, type Skill } from './skills';
import { TRAITS, type Trait, traitsClash } from './traits';

export interface GroupOptions {
  /** The world's seed. */
  readonly seed: number | string;
  /** When the group is made: everything that happened to them lies before. */
  readonly tick: Tick;
  /** Living persons, within `GROUP_SIZE_LIMITS`. By default the seed picks from `FOUNDING_SIZE`. */
  readonly size?: number;
  /** What grown-ups feel for the god; children feel less. Default `FOUNDING_FEELINGS`. */
  readonly feelings?: FeelingRanges;
}

/** A living person while the parts are put together. */
interface Draft extends Kin {
  history: readonly Fact[];
  readonly age: number;
  readonly traits: readonly Trait[];
  readonly skills: number[];
  readonly likes: readonly Like[];
  readonly dislikes: readonly Like[];
  readonly bonds: Bond[];
}

const LIKE_COUNT = LIKES.length;
const TRAIT_COUNT = TRAITS.length;

function pickTraits(rng: Rng, parents: readonly Draft[]): readonly Trait[] {
  const traits: Trait[] = [];
  const wanted = rng.pick([1, 2, 2, 2, 3]);
  const inherited = parents.flatMap((x) => x.traits);
  while (traits.length < wanted) {
    const trait =
      inherited.length > 0 && rng.bool(0.3)
        ? rng.pick(inherited)
        : (rng.int(0, TRAIT_COUNT - 1) as Trait);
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

/** Makes a group whose records are complete and agree with each other. */
export function generateGroup(options: GroupOptions): People {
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
  const factOf = ({ tick: at, kind, who, numbers }: LineageFact): Fact => ({
    tick: at,
    kind,
    who: idsOf(who),
    numbers,
  });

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

  const kinOf = (x: LineagePerson): Kin => {
    const parents = idsOf(x.parents);
    return {
      id: idOf(x) as EntityId,
      name: pickName(naming, custom, x.sex, taken),
      sex: x.sex,
      house: houseId(x.house),
      birth: x.birth,
      parents: parents.length === 2 ? (parents as [EntityId, EntityId]) : [],
      spouse: (x.spouse && idOf(x.spouse)) ?? null,
      // Facts about someone nobody remembers are gone with them.
      history: x.facts
        .map(factOf)
        .filter((f) => f.who.length === 2)
        .sort((a, b) => a.tick - b.tick),
    };
  };

  const minds = root.fork('minds');
  const trades = minds.shuffle(Array.from({ length: SKILL_COUNT }, (_, i) => i as Skill));
  const drafts = new Map<EntityId, Draft>();
  const dead: Dead[] = [];
  for (const x of everyone) {
    const kin = kinOf(x);
    if (x.death) {
      dead.push({ ...kin, death: x.death.tick, cause: x.death.cause });
      continue;
    }
    const age = ageAt(kin, tick);
    const parents = kin.parents.map((id) => drafts.get(id)).filter((d) => d !== undefined);
    const traits = pickTraits(minds, parents);
    const mind = { traits, ...pickLikes(minds, traits) };
    const trade = trades[(kin.house - 1) % trades.length] as Skill;
    const skills = pickSkills(minds, age, trade, mind);
    drafts.set(kin.id, { ...kin, age, ...mind, skills, bonds: [] });
  }

  const feuds: Feud[] = lineage.feuds.map(({ houses: [a, b], began }) => ({
    houses: [houseId(a), houseId(b)],
    began: factOf(began),
  }));
  tieBonds(root.fork('bonds'), [...drafts.values()], dead, feuds, tick);

  const heart = root.fork('feelings');
  const persons = [...drafts.values()].map(({ age, ...rest }): Person => {
    // Small children know nothing of gods yet.
    const share = age < 5 ? 0 : age < ADULT_AGE ? 0.6 : 1;
    const feel = (range: readonly [number, number]): number =>
      Math.round(heart.float(...range) * share);
    return {
      ...rest,
      body: Array.from({ length: BODY_PART_COUNT }, () => 100),
      feelings: { love: feel(ranges.love), fear: feel(ranges.fear), awe: feel(ranges.awe) },
    };
  });
  return { version: PEOPLE_VERSION, persons, dead, houses, feuds };
}

/** Friendships, grudges and lessons, each with the fact it comes from where there is one. */
function tieBonds(
  rng: Rng,
  drafts: readonly Draft[],
  dead: readonly Dead[],
  feuds: readonly Feud[],
  tick: Tick,
): void {
  const known = new Map<EntityId, Kin>([...drafts, ...dead].map((x) => [x.id, x]));
  const kin = (a: Kin, b: Kin): boolean => closeKin(a.id, b.id, (id) => known.get(id));
  const feudOf = (a: Kin, b: Kin): Feud | undefined =>
    feuds.find((f) => f.houses.includes(a.house) && f.houses.includes(b.house));
  const open = (a: Draft, b: Draft): boolean =>
    a !== b &&
    a.spouse !== b.id &&
    a.bonds.length < MAX_BONDS &&
    b.bonds.length < MAX_BONDS &&
    !a.bonds.some((x) => x.to === b.id);
  /** Since when they live among the others: from birth, but for those who came as strangers. */
  const since = (x: Kin): Tick =>
    x.parents.length === 0 ? (x.history[0]?.tick ?? x.birth) : x.birth;
  /** A time at which both were there and at least `age` years old, or null. */
  const together = (a: Kin, b: Kin, age: number, until = tick): Tick | null => {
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
  const remember = (fact: Fact, ...who: readonly Draft[]): void => {
    for (const x of who) x.history = rememberFact(x.history, fact);
  };
  const share = (kind: FactKind, a: Draft, b: Draft, age: number): void => {
    const at = together(a, b, age);
    if (at !== null) remember({ tick: at, kind, who: [a.id, b.id], numbers: [] }, a, b);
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
    share(FactKind.SavedLife, rescuer, x, Math.min(16, x.age - 1));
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
    share(FactKind.Quarrelled, x, other, 14);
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
      if (rng.bool(0.5)) share(FactKind.Befriended, x, y, 5);
      tie(x, y, rng.float(25, 75));
    }
  }

  // Who taught them what they do best: often someone of the family, also one long dead.
  for (const x of old) {
    const level = Math.max(...x.skills);
    if (x.age < 12 || level < 20 || !rng.bool(0.6)) continue;
    const skill = x.skills.indexOf(level) as Skill;
    const mayTeach = (t: Kin & { readonly death?: Tick }, at: Tick): boolean =>
      ageAt(t, at) >= 20 && at >= since(t) && (t.death === undefined || t.death > at);
    const at = x.birth + Math.floor(rng.float(8, Math.min(16, x.age)) * TICKS_PER_YEAR);
    if (at < since(x)) continue;
    // Of the living it is known whether they can.
    const family = x.parents.flatMap((id) => [id, ...(known.get(id) as Kin).parents]);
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
    remember({ tick: at, kind: FactKind.Taught, who: [teacher.id, x.id], numbers: [skill] }, x);
  }

  function kinTo(x: Kin, id: EntityId): boolean {
    const other = known.get(id);
    return other !== undefined && kin(x, other);
  }
}
