import { DEFAULT_START_TICK } from '../../src/sim';
import {
  DEFAULT_WEATHER_PARAMS,
  createInProcessWeather,
  createWeatherModel,
  resampleClimate,
} from '../../src/sim/weather';
import { weatherPlanetInputs } from '../../src/workers/weatherClient';
import { createPlanetGrid } from '../../src/world/planetGrid';
import type { World } from '../../src/world/worldQuery';
import { begun, planOf } from './openingWorld';
import { localPlane } from '../../src/shared/localPlane';
import type { MiracleKind } from '../../src/shared/commands';
import { SIM_TICKS_PER_SECOND } from '../../src/shared/constants';
import type { EntityId, SurfacePoint } from '../../src/shared/types';
import {
  type OpeningPlan,
  Plea,
  type Sim,
  type SimView,
  TICKS_PER_DAY,
  woodPlaceOf,
} from '../../src/sim';
import { devotionOf } from '../../src/sim/beliefs';

/** Ticks of a minute of play at 1x. */
export const MINUTE = 60 * SIM_TICKS_PER_SECOND;

/** What a player with one idea does, asked every 20 ticks. */
type Player = (god: God, view: SimView, tick: number) => void;
interface God {
  readonly plan: OpeningPlan;
  cast(miracle: MiracleKind, target: SurfacePoint): boolean;
  /** Lifts somebody and sets them down there a moment later, as a quick finger does. */
  carry(person: EntityId, to: SurfacePoint): boolean;
  /** Pulls up the nearest tree that stands there and sets it down a moment later. */
  bringTree(to: SurfacePoint): boolean;
  /** A place so many metres from the middle of the village. */
  around(metres: number, angle: number): SurfacePoint;
}

/** Does it once in so many ticks; what cannot be done yet is tried again. */
const every = (ticks: number, act: (god: God, view: SimView, n: number) => boolean): Player => {
  let next = 0;
  let n = 0;
  return (god, view, tick) => {
    if (tick < next || !act(god, view, n)) return;
    next = tick + ticks;
    n++;
  };
};

/** A bolt into one hut after the other. */
const huts = (ticks: number): Player =>
  every(ticks, (god, { layouts }, n) => {
    const all = layouts[0]?.huts ?? [];
    const hut = all[n % Math.max(1, all.length)];
    return hut !== undefined && god.cast('lightning', hut.at);
  });

/**
 * The hand alone (M5-58): somebody from one side of the village to the other every minute, day and night.
 * `isSame`: always whoever was the first. Whoever is lost is left alone: to carry them home answers a
 * prayer, and is no longer the hand alone.
 */
const lifting = (isSame: boolean): Player => {
  let first: EntityId | null = null;
  return every(MINUTE, (god, { whereabouts, believer, settlements }, n) => {
    const lost = settlements[0]?.lost?.person;
    const others = whereabouts.filter(({ id }) => id !== believer && id !== lost);
    const to = god.around(30, 2.4 * n);
    if (isSame && first !== null) return god.carry(first, to);
    // Who comes next, or after them whoever is out of the hut.
    for (let i = 0; i < others.length; i++) {
      const id = others[(7 * n + i) % others.length]?.id;
      if (id !== undefined && god.carry(id, to)) {
        first = id;
        return true;
      }
    }
    return false;
  });
};

/**
 * Trees alone (M5-59): every so many ticks one more, to the store or out into the wild. As with
 * `lifting`, not while they pray for wood: that would answer a prayer.
 */
const trees = (ticks: number, isGift: boolean): Player =>
  every(ticks, (god, { settlements, layouts }, n) => {
    const [layout] = layouts;
    if (!layout || settlements[0]?.cold) return false;
    return god.bringTree(isGift ? woodPlaceOf(layout) : god.around(110, 2.4 * n));
  });

/**
 * Players of DESIGN.md, "Can a village be won?". `rain`, `beside` and `land` know one kind of wonder
 * and look at nobody.
 */
export const PLAYERS = {
  /** What they pray for: a shower, and first the way to their water or whoever is lost. */
  love: (): Player => (god, view) => {
    const { dab } = god.plan.place;
    const [village] = view.settlements;
    const { home, lost } = god.plan.place;
    if (village?.lost && lost) god.carry(village.lost.person, home);
    else if (village?.cold && view.layouts[0]) god.bringTree(woodPlaceOf(view.layouts[0]));
    else if (village?.cutOff && dab)
      god.cast(dab.metres < 0 ? 'lowerLand' : 'raiseLand', dab.center);
    else if (view.prayers.some((p) => p.need === Plea.Water) && !village?.sky.rain)
      god.cast('rain', god.plan.place.home);
  },
  /** Two bolts a day, each into another hut. */
  fear: () => huts(TICKS_PER_DAY / 2),
  /** In turn a bolt that hits nobody and a hill or a hollow, nine hours apart. */
  awe: () =>
    every((3 * TICKS_PER_DAY) / 8, (god, { faith }, n) => {
      if (n % 2 === 0) return god.cast('lightning', god.around(60, 2.4 * n));
      if (faith.amount < 30) return false;
      const most = Math.min(16, Math.floor((faith.amount - 10) / 5));
      for (let i = 0, done = 0; i < 24 && done < most; i++) {
        const shape = n % 4 === 1 ? 'raiseLand' : 'lowerLand';
        if (god.cast(shape, god.around(190, 2.4 * n + 0.12 * i))) done++;
      }
      return true;
    }),
  /** All the wrath there is faith for: a bolt into a hut every four minutes. */
  fury: () => huts(TICKS_PER_DAY / 4),
  nothing: (): Player => () => undefined,
  rain: () => every(TICKS_PER_DAY / 2, (god) => god.cast('rain', god.plan.place.home)),
  beside: () =>
    every(TICKS_PER_DAY / 2, (god, _, n) => god.cast('lightning', god.around(60, 2.4 * n))),
  land: () =>
    every(200, (god, _, n) => {
      god.cast(n % 3 === 0 ? 'lowerLand' : 'raiseLand', god.around(200, 0.7 * n));
      return true;
    }),
  liftOne: () => lifting(true),
  liftAny: () => lifting(false),
  woodDaily: () => trees(TICKS_PER_DAY / 2, true),
  woodAlways: () => trees(MINUTE, true),
  uproot: () => trees(MINUTE, false),
} satisfies Record<string, () => Player>;

export interface Played {
  /** Minutes at 1x until the village believed and until the god rose; null: not in that time. */
  readonly won: number | null;
  readonly rose: number | null;
  readonly mostDevotion: number;
}

export function play(
  world: World,
  sim: Sim,
  plan: OpeningPlan,
  player: Player,
  minutes: number,
): Played {
  const start = sim.getView().tick;
  const news = { won: null as number | null, rose: null as number | null };
  sim.on('VillageWon', ({ tick }) => (news.won ??= (tick - start) / MINUTE));
  sim.on('RankRose', ({ tick }) => (news.rose ??= (tick - start) / MINUTE));
  const { at } = localPlane(plan.place.home);
  const near = world.treesNear(plan.place.home, 220);
  const god: God = {
    plan,
    carry(person, to) {
      if (sim.check({ type: 'LiftPerson', person }) !== null) return false;
      sim.enqueue({ type: 'LiftPerson', person });
      sim.enqueue({ type: 'SetDownPerson', position: to });
      return true;
    },
    bringTree(to) {
      const { cell: tree } = near.find((t) => !sim.check({ type: 'LiftTree', tree: t.cell })) ?? {};
      if (tree === undefined) return false;
      sim.enqueue({ type: 'LiftTree', tree });
      sim.enqueue({ type: 'SetDownTree', position: to });
      return true;
    },
    around: (metres, angle) => at(metres * Math.cos(angle), metres * Math.sin(angle)),
    cast(miracle, target) {
      const command = { type: 'CastMiracle', miracle, target } as const;
      if (sim.check(command) !== null) return false;
      sim.enqueue(command);
      return true;
    },
  };
  let mostDevotion = 0;
  for (let i = 0; i < minutes * MINUTE && news.won === null; i++) {
    if (i % 20 === 0) player(god, sim.getView(), i);
    if (i % MINUTE === 0) {
      const { people, feelings, tick, settlements } = sim.getView();
      const members = new Set(settlements[0]?.members);
      mostDevotion = Math.max(mostDevotion, devotionOf(people, feelings, tick, members));
    }
    sim.tick();
  }
  return { ...news, mostDevotion };
}

/** A world from its first tick, 120 minutes at 1x; `real`: under its own weather. */
export const run = (
  seed: number,
  player: keyof typeof PLAYERS,
  world: World,
  real = false,
): Played => {
  const plan = planOf(world, seed);
  const weather = real ? weatherOf(world, seed) : undefined;
  return play(world, begun(world, seed, plan, weather), plan, PLAYERS[player](), 120);
};

function weatherOf(world: World, seed: number) {
  const { gridN, stepTicks } = DEFAULT_WEATHER_PARAMS;
  const planet = weatherPlanetInputs(world.view.data);
  const model = createWeatherModel({
    ...{ seed, planet, params: DEFAULT_WEATHER_PARAMS, cells: null },
    grid: createPlanetGrid(gridN),
    climate: resampleClimate(planet, gridN),
    startStep: Math.floor(DEFAULT_START_TICK / stepTicks),
  });
  return createInProcessWeather(model);
}
