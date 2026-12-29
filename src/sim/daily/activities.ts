/**
 * What people do and why (M5-05): the schedule says what an hour is for, an urgent need comes
 * before it. Until there are jobs (M5-06) work is going out and bringing something back. By chance,
 * but always the same. See docs/ARCHITECTURE.md, "Needs and the day".
 */

import { type LocalPlane, localPlane } from '../../shared/localPlane';
import { hash32, hashToUnit } from '../../shared/rng';
import type { SurfacePoint, Tick } from '../../shared/types';
import { type Person, ageAt } from '../people';
import { ADULT_AGE } from '../people/params';
import type { Hut, VillageLayout } from '../settlements/layout';
import { Need, NEEDS, type Needs, appetite } from './needs';
import { APPETITE, DAY, ELDER_AGE, PASTIME, PLACES, SMALL_CHILD_AGE } from './params';
import { BLOCK_COUNT, Block } from './schedule';
import type { Wet } from './shelter';

/** Activity ids. Saved: append only. */
export const Act = {
  /** About the settlement; children play. */
  Stroll: 0,
  ByFire: 1,
  Eat: 2,
  Drink: 3,
  Sleep: 4,
  /** Out on the land. */
  Work: 5,
  /** Back to the store with what they found. */
  Haul: 6,
  Worship: 7,
  /** In their hut, awake, until the weather is better or they are warm again (M5-36). */
  Shelter: 8,
  /** To the effigy, to pray there: what believers do while their village does not worship (M5-40). */
  Visit: 9,
  /** Out in the wild, and does not find the way home (M5-58). */
  Astray: 10,
} as const;
export type Act = (typeof Act)[keyof typeof Act];

export interface ActInfo {
  readonly name: string;
  /** Ticks spent there; Infinity: until the hour is for something else, or the need is eased. */
  readonly stay: readonly [min: number, max: number];
  /** What a step of it adds to the need of company. */
  readonly company: number;
  /** The needs it sees to. */
  readonly eases: readonly Need[];
  /** Too short to break off when the hour ends. */
  readonly finishes?: true;
}

/** By {@link Act}. */
export const ACTS: readonly ActInfo[] = [
  { name: 'out and about', stay: [150, 700], company: 0, eases: [] },
  { name: 'by the fire', stay: [400, 1200], company: -4, eases: [Need.Warmth, Need.Company] },
  {
    name: 'eating',
    stay: [150, 300],
    company: -2,
    eases: [Need.Hunger, Need.Thirst],
    finishes: true,
  },
  { name: 'drinking', stay: [50, 120], company: -1, eases: [Need.Thirst], finishes: true },
  { name: 'asleep', stay: [Infinity, Infinity], company: -1, eases: [Need.Rest] },
  { name: 'at work', stay: [400, 1200], company: 1, eases: [] },
  { name: 'bringing things to the store', stay: [80, 250], company: 0, eases: [] },
  { name: 'praying', stay: [Infinity, Infinity], company: -3, eases: [] },
  {
    name: 'sheltering',
    stay: [Infinity, Infinity],
    company: -2,
    eases: [Need.Warmth, Need.Company],
  },
  // Farther than an hour of worship is long: they stay when they get there.
  { name: 'praying at the effigy', stay: [400, 800], company: 0, eases: [], finishes: true },
  { name: 'lost, and looking for the way home', stay: [80, 300], company: 0, eases: [] },
];

/** What somebody is doing, or on the way to do. */
export interface Doing {
  readonly act: Act;
  /** The hour it was begun in. */
  readonly block: Block;
  /** The need that broke the schedule; null: it is the hour for it. */
  readonly why: Need | null;
}

export type AgeGroup = 'child' | 'adult' | 'elder';

/** By age alone; what each does and how fast they are follows from it. */
export function ageGroup(age: number): AgeGroup {
  return age < ADULT_AGE ? 'child' : age >= ELDER_AGE ? 'elder' : 'adult';
}

/** Whether they tire fast. */
export const isWeak = (age: number): boolean => age <= SMALL_CHILD_AGE || age >= ELDER_AGE;

/** Different uses of the same person and tick; 1 is the pace (`movement/pace.ts`). */
const Use = { Stay: 2, Kind: 3, Place: 4, Shift: 5, Start: 6 } as const;

const between = ([a, b]: readonly [number, number], t: number): number => a + (b - a) * t;

/** Hours a person's clock is behind that of the settlement. */
export function shiftOf(id: number, seed: number): number {
  return DAY.spread * (2 * hashToUnit(seed, id, Use.Shift) - 1);
}

/** How long (ticks) they stay at what they walked to from `startTick` on. */
export function stayTicks(act: Act, id: number, startTick: Tick, seed: number): number {
  const { stay } = ACTS[act] as ActInfo;
  if (stay[0] === Infinity) return Infinity;
  return Math.round(between(stay, hashToUnit(seed, id, Use.Stay, startTick)));
}

/** The needs of someone who just came: a journey lies behind them. */
export function firstNeeds(id: number, seed: number): Needs {
  const most = [80, 48, 60, 24, 60];
  return Object.freeze(most.map((m, i) => Math.floor(m * hashToUnit(seed, id, Use.Start, i))));
}

/** What stills a need. */
const REMEDY: readonly Act[] = [Act.Eat, Act.Drink, Act.Sleep, Act.ByFire, Act.ByFire];
/** In the wet no fire burns: whoever is cold goes to their hut. */
export const remedyOf = (need: Need, wet: Wet = null): Act =>
  need === Need.Warmth && wet !== null ? Act.Shelter : (REMEDY[need] as Act);

/** Whether it is done in one's hut: from one to the other nobody has to go anywhere. */
export const isAtHome = (act: Act): boolean => act === Act.Sleep || act === Act.Shelter;

/** What an hour of worship is for somebody (M5-40): see `MovementSystemOptions.prays`. */
export type Prays = 'fire' | 'effigy' | null;

/**
 * What to do in an hour, decided at `tick` by who did `last` so far, if the weather does not keep them
 * in (`keepsIn`). `prays`: where they worship; null: they do not, and the hour is free.
 */
export function actForBlock(
  person: Person,
  block: Block,
  needs: Needs,
  last: Act,
  tick: Tick,
  seed: number,
  prays: Prays = 'fire',
): Act {
  if (block === Block.Sleep) return Act.Sleep;
  const age = ageAt(person, tick);
  const group = ageGroup(age);
  const luck = hashToUnit(seed, person.id, Use.Kind, tick);
  if (block === Block.Worship && age > SMALL_CHILD_AGE && prays) {
    return prays === 'fire' ? Act.Worship : Act.Visit;
  }
  if (block === Block.Work && group === 'adult') return last === Act.Work ? Act.Haul : Act.Work;
  if (block === Block.Work) {
    const { byFire, store } = PASTIME.day;
    // Whoever is at home drinks when they like.
    if ((needs[Need.Thirst] as number) >= APPETITE.atHome) return Act.Drink;
    if (luck < byFire[group === 'child' ? 'child' : 'elder']) return Act.ByFire;
    const share = store[group === 'child' ? 'child' : 'elder'];
    return luck > 1 - share ? Act.Haul : Act.Stroll;
  }
  const want = appetite(needs);
  if (want !== null) return remedyOf(want);
  return luck < PASTIME.free.byFire[group] ? Act.ByFire : Act.Stroll;
}

/** Where to, and what for. */
export interface Goal {
  readonly to: SurfacePoint;
  /** What they look at when they are there; null: the way they came. */
  readonly faces: SurfacePoint | null;
  /** From `to` on into their hut, to here; null: they stay outside. */
  readonly into: SurfacePoint | null;
}

export interface GoalPlace {
  /** `hashString` or number of the world's seed. */
  readonly seed: number;
  readonly layout: VillageLayout;
  /** Where the effigy is that they pray to, if any. */
  readonly effigy: SurfacePoint | null;
  readonly hut: Hut | null;
  /** Where they are lost (M5-58); null: they are not. */
  readonly astray?: SurfacePoint | null;
  /** Whether one can stand there, and nobody else does or will. */
  readonly isFree: (p: SurfacePoint) => boolean;
}

/** A place for an activity, decided at `tick`; null if every place tried is taken or closed. */
export function chooseGoal(id: number, act: Act, tick: Tick, place: GoalPlace): Goal | null {
  const { seed, layout, effigy, hut, astray, isFree } = place;
  const { home, fire, store } = layout;
  if (isAtHome(act) && hut) return { to: hut.door, faces: null, into: hut.inside };
  let middle: SurfacePoint = fire;
  let faces: SurfacePoint | null = fire;
  let range: readonly [number, number] = PLACES.byFire;
  let towards = 0;
  let spread = Math.PI;
  if (act === Act.Stroll || act === Act.Work) {
    middle = home;
    faces = null;
    range = act === Act.Work ? PLACES.out : PLACES.about;
  } else if (act === Act.Astray) {
    middle = astray ?? home;
    faces = null;
    range = PLACES.astray;
  } else if (act === Act.Worship && effigy) {
    faces = effigy;
    range = PLACES.worship;
    towards = Math.PI + bearing(localPlane(fire), effigy);
    spread = PLACES.worshipSpread;
  } else if (act === Act.Visit && effigy) {
    // On the side of the village, from where the way is known to go.
    middle = faces = effigy;
    range = PLACES.visit;
    towards = bearing(localPlane(effigy), home);
    spread = PLACES.visitSpread;
  } else if (store && (act === Act.Eat || act === Act.Drink || act === Act.Haul)) {
    middle = faces = store.at;
    const [near, far] = PLACES.byStore;
    range = [store.radiusM + near, store.radiusM + far];
  }
  const { at } = localPlane(middle);
  for (let i = 0; i < PLACES.tries; i++) {
    const h = hash32(seed, id, Use.Place, tick, i);
    const angle = towards + spread * (2 * hashToUnit(h, 1) - 1);
    // Farther out when the good places are taken.
    const r = between(range, hashToUnit(h, 2)) * (1 + 0.05 * i);
    const to = Object.freeze(at(r * Math.cos(angle), r * Math.sin(angle)));
    if (isFree(to)) return { to, faces, into: null };
  }
  return null;
}

/** Angle from east toward north at which a point lies, however far. */
function bearing(plane: LocalPlane, p: SurfacePoint): number {
  const out: [number, number] = [0, 0];
  plane.locate(p, out);
  return Math.atan2(out[1], out[0]);
}

/** Where someone who has no place yet stands: about the settlement. */
export function firstPlace(id: number, tick: Tick, place: GoalPlace): SurfacePoint {
  const { at } = localPlane(place.layout.home);
  let to: SurfacePoint = place.layout.home;
  for (let i = 0; i < 4 * PLACES.tries; i++) {
    const h = hash32(place.seed, id, Use.Place, tick, i);
    const angle = 2 * Math.PI * hashToUnit(h, 1);
    const r = between([PLACES.byFire[0], PLACES.about[1]], Math.sqrt(hashToUnit(h, 2)));
    to = at(r * Math.cos(angle), r * Math.sin(angle));
    if (place.isFree(to)) break;
  }
  return Object.freeze(to);
}

function oneOf<T extends number>(x: unknown, count: number): T {
  if (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < count) return x as T;
  throw new RangeError('doing');
}

/** Checked, frozen copy of what a save holds. */
export function readDoing(raw: unknown): Doing {
  if (typeof raw !== 'object' || raw === null) throw new RangeError('doing');
  const { act, block, why } = raw as Record<string, unknown>;
  return Object.freeze({
    act: oneOf<Act>(act, ACTS.length),
    block: oneOf<Block>(block, BLOCK_COUNT),
    why: why === null ? null : oneOf<Need>(why, NEEDS.length),
  });
}
