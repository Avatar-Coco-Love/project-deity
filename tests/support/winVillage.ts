import { localPlane } from '../../src/shared/localPlane';
import type { MiracleKind } from '../../src/shared/commands';
import { SIM_TICKS_PER_SECOND } from '../../src/shared/constants';
import type { SurfacePoint } from '../../src/shared/types';
import { type OpeningPlan, Plea, type Sim, type SimView, TICKS_PER_DAY } from '../../src/sim';
import { devotionOf } from '../../src/sim/beliefs';

/** Ticks of a minute of play at 1x. */
export const MINUTE = 60 * SIM_TICKS_PER_SECOND;

/** What a player with one idea does, asked every 20 ticks. */
type Player = (god: God, view: SimView, tick: number) => void;
interface God {
  readonly plan: OpeningPlan;
  cast(miracle: MiracleKind, target: SurfacePoint): boolean;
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

/**
 * Players of DESIGN.md, "Can a village be won?". `rain`, `beside` and `land` know one kind of wonder
 * and look at nobody.
 */
export const PLAYERS = {
  /** What they pray for: a shower, and first the way to their water. */
  love: (): Player => (god, view) => {
    const { dab } = god.plan.place;
    const [village] = view.settlements;
    if (village?.cutOff && dab) god.cast(dab.metres < 0 ? 'lowerLand' : 'raiseLand', dab.center);
    else if (view.prayers.some((p) => p.need === Plea.Water) && !village?.sky.rain)
      god.cast('rain', god.plan.place.home);
  },
  /** Two bolts a day, each into another hut. */
  fear: () =>
    every(TICKS_PER_DAY / 2, (god, { layouts }, n) => {
      const huts = layouts[0]?.huts ?? [];
      const hut = huts[n % Math.max(1, huts.length)];
      return hut !== undefined && god.cast('lightning', hut.at);
    }),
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
  nothing: (): Player => () => undefined,
  rain: () => every(TICKS_PER_DAY / 2, (god) => god.cast('rain', god.plan.place.home)),
  beside: () =>
    every(TICKS_PER_DAY / 2, (god, _, n) => god.cast('lightning', god.around(60, 2.4 * n))),
  land: () =>
    every(200, (god, _, n) => {
      god.cast(n % 3 === 0 ? 'lowerLand' : 'raiseLand', god.around(200, 0.7 * n));
      return true;
    }),
} satisfies Record<string, () => Player>;

export interface Played {
  /** Minutes at 1x until the village believed and until the god rose; null: not in that time. */
  readonly won: number | null;
  readonly rose: number | null;
  readonly mostDevotion: number;
}

export function play(sim: Sim, plan: OpeningPlan, player: Player, minutes: number): Played {
  const start = sim.getView().tick;
  const news = { won: null as number | null, rose: null as number | null };
  sim.on('VillageWon', ({ tick }) => (news.won ??= (tick - start) / MINUTE));
  sim.on('RankRose', ({ tick }) => (news.rose ??= (tick - start) / MINUTE));
  const { at } = localPlane(plan.place.home);
  const god: God = {
    plan,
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
