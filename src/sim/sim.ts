/**
 * The simulation (M2-08): the documented `Sim` interface (`enqueue`, `tick`, `on`, `getView`).
 * Pure TypeScript: no three.js, no DOM, no wall-clock time, no `Math.random()`, so it runs
 * headless in tests with a fixed seed and a fixed number of ticks. It owns the world time (tick
 * and time speed), the effigies (M4-02), the faith (M4-03) and the terrain edits (M4-04), the
 * people, their settlements (M5-03) and where they walk (M5-04), and the chronicle of what happened
 * (M5-32) with what people believe (M5-33) and tell each other about it (M5-34), emits calendar events and
 * advances the weather (M2-10, a `WeatherSystem`) and the wildlife (M3-07, a `WildlifeSystem`), both worker-backed in the app; later systems become sim
 * systems stepped from {@link Sim.tick}, and heavy ones move to a worker behind the same interface.
 * See docs/ARCHITECTURE.md, "Simulation loop" and "Day/night and seasons".
 */

import {
  type Command,
  type TimeSpeed,
  isShapeLand,
  isSkyMiracle,
  isTimeSpeed,
} from '../shared/commands';
import type {
  CommandRejectionReason,
  EventHandler,
  GameEvent,
  GameEventType,
} from '../shared/events';
import { DEFAULT_WORLD_SEED } from '../shared/seed';
import { Author, type EventId, EventKind } from '../shared/chronicle';
import { hashString } from '../shared/rng';
import {
  type Felt,
  type LivesIn,
  createFelt,
  devotionOf,
  isReadable,
  isTellingTick,
  tellStories,
  witness,
} from './beliefs';
import { type Chronicle, createChronicle, eventFinder } from './chronicle';
import { type Effigy, type EffigyWorld, createEffigySystem, effigyRevealRadius } from './effigies';
import { Act, Block, worshipOver } from './daily';
import { type Held, type TreeWorld, createHand, createTreeHand } from './hand';
import { FAITH_UNITS, createFaithStore, effigyCost, effigyFaithPerHour } from './faith';
import type { FogGrid, FogView } from './fog';
import {
  type Scorch,
  type ShapeableWorld,
  type Shower,
  createShapeLand,
  createSkyMiracles,
} from './miracles';
import type { TerrainEdit } from '../world/terrainEdits';
import {
  type Thinker,
  type WalkWorld,
  type Whereabouts,
  createMovementSystem,
  WATER_WAY,
  createThinker,
  isCutOff,
  think,
  waterBrought,
  waterWay,
} from './movement';
import type { OpeningPlan } from './opening/openings';
import { OPENING } from './opening/params';
import { type IdCounters, createIdSource, idsAbove } from './ids';
import {
  NO_FAVOURITES,
  NO_PEOPLE,
  type People,
  isAdult,
  rememberedEvents,
  withFavourite,
} from './people';
import {
  NEW_WORLD_RULES,
  RANKS,
  type Rank,
  type WorldRules,
  isTimeToRise,
  powerOf,
  rankWith,
} from './rank';
import {
  type Settlement,
  type SettlementView,
  type SettlementWorld,
  type Settling,
  type VillageLayout,
  createSettlementSystem,
  isWithin,
} from './settlements';
import { NO_TREES, type Trees } from './trees';
import {
  type OpenPrayer,
  PRAYER,
  type SavedPrayer,
  WORSHIP,
  type Worship,
  createWorshipSystem,
  readPrayers,
  worshipUnits,
} from './worship';
import { type HourReport, type WeatherMemory, hourDue, ordinaryHour } from './weather/report';
import type { WeatherSystem } from './weather/system';
import type { WildlifeSystem } from './wildlife/system';
import type { WildlifeView } from './wildlife/view';
import { PLANET_RADIUS_M } from '../shared/scale';
import {
  type EntityId,
  type SurfacePoint,
  type Tick,
  assertNever,
  entityId,
} from '../shared/types';
import {
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  TICKS_PER_YEAR,
  type Season,
  type WorldClock,
  dayOf,
  season as seasonOfTick,
  worldClock,
} from './clock';

/**
 * Default start tick: the northern summer solstice (year fraction 0.25), time of day 0.32 at
 * longitude 0 (07:41 local at the home view, lon 0): morning at the home camera, with the
 * subsolar point ~65 degrees east and the terminator across the view's left half (the M1-09
 * display sun, `DISPLAY_TICK`, now the clock's starting point).
 */
export const DEFAULT_START_TICK: Tick = Math.round(0.25 * TICKS_PER_YEAR + 0.32 * TICKS_PER_DAY);

/** Default time speed (1x: a 960 s day). */
const DEFAULT_TIME_SPEED: TimeSpeed = 1;

/** Options for {@link createSim}. */
export interface SimOptions {
  /** World seed (systems fork their RNG streams from it). Default `DEFAULT_WORLD_SEED`. */
  readonly seed?: number | string;
  /** First tick (integer >= 0). Default {@link DEFAULT_START_TICK}. */
  readonly startTick?: Tick;
  /** Initial time speed. Default {@link DEFAULT_TIME_SPEED}. */
  readonly timeSpeed?: TimeSpeed;
  /**
   * Weather (M2-10): advanced to the current tick by every `tick()` (also while paused, so events
   * that arrived from a worker are delivered); its events are emitted with the tick's events.
   */
  readonly weather?: WeatherSystem | null;
  /**
   * What `weather` was made to go on from, of a saved world (M5-36). Default: it begins at
   * `startTick`.
   */
  readonly weatherMemory?: WeatherMemory | null;
  /** Wildlife (M3-07): advanced to the current tick by every `tick()`, read by the view. */
  readonly wildlife?: WildlifeSystem | null;
  /** Fog of war (M4-01), lifted by effigies and read by the view. Default: none, the whole planet is revealed. */
  readonly fog?: FogGrid | null;
  /** Faith at the start in `FAITH_UNITS`ths (`FaithView.units`, M4-03). Default `FAITH_PARAMS.start`. */
  readonly faithUnits?: number;
  /** Effigies at the start (`SimView.effigies` of a saved world, M4-05). Default: none. */
  readonly effigies?: readonly Effigy[];
  /** Terrain edits at the start (`SimView.terrainEdits` of a saved world, M4-04). Default: none. */
  readonly terrainEdits?: readonly TerrainEdit[];
  /** Showers that fall at the start, and where lightning struck (M5-37). Default: none. */
  readonly showers?: readonly Shower[];
  readonly scorches?: readonly Scorch[];
  /** What worship has brought, and the prayers still open (M5-38). Default: none. */
  readonly worships?: readonly Worship[];
  readonly prayers?: readonly SavedPrayer[];
  /** The highest rank reached (M5-39). Default: the lowest. */
  readonly rank?: Rank;
  /** What the world was made with (M5-39). Default: {@link NEW_WORLD_RULES}. */
  readonly rules?: WorldRules;
  /** Who believed first (M5-40). Default: nobody. */
  readonly believer?: EntityId | null;
  /** Whom the player has marked (M5-09). Default: nobody. */
  readonly favourites?: readonly EntityId[];
  /** People and settlements at the start, of a saved world (M5-03). Default: none; a group comes. */
  readonly people?: People;
  readonly settlements?: readonly Settlement[];
  /** The trees the hand has pulled up (M5-59). Default: none. */
  readonly trees?: Trees;
  /** What happened there (M5-32); histories and feuds of `people` speak of it. Default: nothing. */
  readonly chronicle?: Chronicle;
  /** What the next of each sort is called (M5-32). Default: one above the highest id there is. */
  readonly nextIds?: IdCounters;
  /** Where they are (M5-04). Default: everyone gets a place in their settlement. */
  readonly whereabouts?: readonly Whereabouts[];
  /** Works out what people think (M5-04). Default: at once, in this thread. */
  readonly thinker?: Thinker;
  /** Told what the people cost (the perf HUD); changes nothing. */
  readonly peopleMeter?: PeopleMeter;
}

/** A stopwatch from outside: the sim has no clock. Parts may be nested. */
export interface PeopleMeter {
  /** `rules`: settlements and the steps of the people; `thinking`: what may move to a worker. */
  start(part: 'rules' | 'thinking'): void;
  stop(part: 'rules' | 'thinking'): void;
}

/** What the sim's rules read of the planet, and where it applies the terrain edits. */
export type SimWorld = EffigyWorld & ShapeableWorld & SettlementWorld & WalkWorld & TreeWorld;

/** The god's faith (M4-03). */
export interface FaithView {
  /** Exact amount in `FAITH_UNITS`ths of a faith (an integer, for saving). */
  readonly units: number;
  /** Amount in faith, with its fraction. */
  readonly amount: number;
  /** The trickle of the effigies in faith per game hour, at any time speed. */
  readonly perHour: number;
  /** What the next effigy costs. */
  readonly effigyCost: number;
  /** What comes from people (M5-38). */
  readonly worship: WorshipView;
}

/** Faith from worship, of all settlements together. */
export interface WorshipView {
  /** People at worship now: they give faith. */
  readonly praying: number;
  /** People who pray at an effigy outside the hour of worship (M5-40): that gives none. */
  readonly visiting: number;
  /** What the worship that goes on, or else the last one, has brought so far, in `FAITH_UNITS`ths. */
  readonly units: number;
  /** Somebody has prayed to the god at some time: the first believer has, before the first look. */
  readonly hasPrayed: boolean;
  /** People live there, but no worship is over that would tell what they give: `next` is empty. */
  readonly isNew: boolean;
  /**
   * For each settlement with a worship behind it: in how many ticks its next hour of worship, or the
   * one that goes on, is over, and what it will bring from now on if it is like the last one. From
   * then on one brings `daily` every day.
   */
  readonly next: readonly {
    readonly ticks: number;
    readonly units: number;
    readonly daily: number;
  }[];
}

/** Immutable snapshot of the sim state for render and UI (a new object whenever it changes). */
export interface SimView {
  readonly seed: number | string;
  readonly tick: Tick;
  readonly timeSpeed: TimeSpeed;
  /** `timeSpeed === 0`. */
  readonly paused: boolean;
  /** Calendar of {@link tick} (`worldClock(tick)`). */
  readonly clock: WorldClock;
  /**
   * Animals per region and the herds (M3-07; queries in `wildlife/view.ts`), or null before the
   * wildlife exists. From a worker it may be some steps behind {@link tick}.
   */
  readonly wildlife: WildlifeView | null;
  /** Revealed parts of the planet (M4-01), or null without a fog: everything is revealed. */
  readonly fog: FogView | null;
  /** The god's effigies in the order they were raised (M4-02). */
  readonly effigies: readonly Effigy[];
  /** Whether the god may raise effigies at all (M5-39); what else they need, `Sim.check` tells. */
  readonly canRaiseEffigies: boolean;
  readonly faith: FaithView;
  /**
   * How deeply people believe (M5-39): the devotion of all adults / 100. It is never spent, and
   * falls when they turn away. Worked out when somebody asks.
   */
  readonly power: number;
  /** The highest rank that power has led to (M5-39). It never falls. */
  readonly rank: Rank;
  readonly rules: WorldRules;
  /**
   * Who believed first (M5-40), for good, though they may be dead by now; null: nobody did, as in a
   * world from before.
   */
  readonly believer: EntityId | null;
  /**
   * Whom the player has marked, the living and the dead, in that order (M5-09): a new array whenever
   * it changes. The first believer is one from the start.
   */
  readonly favourites: readonly EntityId[];
  /**
   * What the god's hand holds (M5-58), or null. Not saved: in `whereabouts` somebody stands where they
   * were lifted, in `trees` a tree is where it was, and there they are when the world is opened again.
   * A new object whenever it is another.
   */
  readonly held: Held | null;
  /** The trees the hand has pulled up, and those that lie about (M5-59): a new object whenever that changes. */
  readonly trees: Trees;
  /** The god's changes to the land (M4-04): a new array whenever they change. */
  readonly terrainEdits: readonly TerrainEdit[];
  /** The god's showers that fall now (M5-37): a new array whenever that changes. */
  readonly showers: readonly Shower[];
  /**
   * Where lightning struck in the last year, whoever sent it, the oldest first (M5-37): the ground is
   * black there, and the hut of `house`. A new array whenever it changes.
   */
  readonly scorches: readonly Scorch[];
  /** The worship of each settlement, today's or the last (M5-38): a new array whenever it changes. */
  readonly worships: readonly Worship[];
  /** Prayers nobody has answered yet, in the order they were said (M5-38): likewise. */
  readonly prayers: readonly OpenPrayer[];
  /** Everyone known by name (M5-02): a new object whenever it changes. */
  readonly people: People;
  /**
   * What each of `people.persons` feels for the god now, in that order (M5-33): from their settled
   * feelings, their beliefs and the day. A new array when one of these changes.
   */
  readonly feelings: readonly Felt[];
  /** What happened that somebody could still tell (M5-32): a new object whenever it changes. */
  readonly chronicle: Chronicle;
  /** What the next effigy, settlement, house and person will be called (M5-32). */
  readonly nextIds: IdCounters;
  /** Where they live and what they have (M5-03): a new array whenever it changes. */
  readonly settlements: readonly SettlementView[];
  /**
   * What the weather goes on from when this world is opened again (M5-36), or null without one. The
   * weather itself is read from its system.
   */
  readonly weatherMemory: WeatherMemory | null;
  /**
   * Where everyone is and goes (M5-04; `walkPose` for any moment), what they do and why, and what
   * they need (M5-05), by person id: a new array whenever it changes. Whoever is missing has no place and is not to be seen.
   */
  readonly whereabouts: readonly Whereabouts[];
  /** Where the huts, stores and fires stand (M5-05): a new array only when one of them moves. */
  readonly layouts: readonly VillageLayout[];
  /** Whether a group is on its way or finds no place to live. */
  readonly settling: Settling;
}

/** The simulation. Commands go in, events and views come out (data flows sim -> render). */
export interface Sim {
  /** Queues a command; it is applied at the start of the next {@link tick}. */
  enqueue(command: Command): void;
  /**
   * Why `command` would be refused if it were applied now, or null (M4-02). Changes nothing: the
   * UI asks before it offers an action; the sim decides again when the command is applied.
   */
  check(command: Command): CommandRejectionReason | null;
  /**
   * Looks a little ahead at the ground, a part at a time, so that {@link check} answers a
   * `SetDownPerson` there without delay (M5-58). True once it does. Changes nothing either.
   */
  prepareSetDown(at: SurfacePoint): boolean;
  /**
   * Gives the sim the generated planet (M4-02). Commands that need it are refused with `notReady`
   * until then, not kept: they never act on ground the player has not seen. The terrain edits are
   * applied to it at once and whenever they change (`World.setTerrainEdits`, M4-04).
   */
  setWorld(world: SimWorld | null): void;
  /**
   * An empty world begins with what `planOpening` has found for its planet (M5-40): an effigy of straw,
   * a village and the one who believes, at prayer. After `setWorld`.
   */
  begin(plan: OpeningPlan): void;
  /**
   * After `setWorld`, for a saved world whose planet other code generated (M4-05): takes away the
   * effigies that no longer have dry ground, gives their price back and returns them. Other trees
   * grow there too, so none of them has been pulled up (M5-59).
   */
  recheckEffigies(): readonly Effigy[];
  /**
   * The same for settlements (M5-03), after `recheckEffigies`: those with water in their ground move
   * to dry land, or look for it from then on. Returns those that had to go.
   */
  recheckSettlements(): readonly SettlementView[];
  /**
   * Does what is slow at first now, behind a loading box: the first group's arrival, if it is still
   * to come (80-200 ms, M5-03), else a look at the ground around the settlements (M5-04). If not
   * called, it is done when needed, with the same outcome.
   */
  prepareArrival(): void;
  /**
   * One fixed step: applies the queued commands (in order), then advances the tick by one and
   * emits the step's events, unless the time speed is 0 (paused: commands are still applied, the
   * tick does not move). It also stands still for a step if a thought that takes effect in it is not
   * answered yet (`Thinker`, M5-04), or a report of the weather (`WeatherSystem.reportDue`, M5-36):
   * calling it again before the thread was free to receive the answer is of no use. How many steps
   * run per real second is the driver's job (`sim/loop.ts`).
   */
  tick(): void;
  /** Subscribes to events of type `type`; returns the unsubscribe function. */
  on<T extends GameEventType>(type: T, handler: EventHandler<T>): () => void;
  /** The current state snapshot (cached: the same object until the state changes). */
  getView(): SimView;
}

/** Creates a sim at `startTick` (default {@link DEFAULT_START_TICK}). */
export function createSim(options: SimOptions = {}): Sim {
  const seed = options.seed ?? DEFAULT_WORLD_SEED;
  const startTick = options.startTick ?? DEFAULT_START_TICK;
  if (!Number.isInteger(startTick) || startTick < 0) {
    throw new RangeError(`startTick must be an integer >= 0, got ${startTick}`);
  }
  let tick: Tick = startTick;
  let speed: TimeSpeed = options.timeSpeed ?? DEFAULT_TIME_SPEED;
  let season: Season = seasonOfTick(tick);
  let view: SimView | null = null;
  const queue: Command[] = [];
  const pending: GameEvent[] = [];
  const handlers = new Map<GameEventType, Set<(event: GameEvent) => void>>();
  const weather = options.weather ?? null;
  let weatherMemory =
    options.weatherMemory ?? (weather ? Object.freeze({ tick: startTick, cells: null }) : null);
  const wildlife = options.wildlife ?? null;
  const fog = options.fog ?? null;
  const faith = createFaithStore(options.faithUnits);
  let rank: Rank = options.rank ?? RANKS[0];
  let rules = options.rules ?? NEW_WORLD_RULES;
  let believer = options.believer ?? null;
  let favourites = options.favourites ?? NO_FAVOURITES;
  let world: SimWorld | null = null;
  /** Recorded in this tick, and nobody was asked yet whether they saw it. */
  const unseen: EventId[] = [];
  const chronicle = createChronicle(options.chronicle, (event) => {
    pending.push({ type: 'EventRecorded', event });
    if (isReadable(event)) unseen.push(event.id);
  });
  const felt = createFelt();
  const ids = createIdSource(
    options.nextIds ??
      idsAbove({
        effigies: options.effigies ?? [],
        settlements: options.settlements ?? [],
        people: options.people ?? NO_PEOPLE,
      }),
  );
  const effigies = createEffigySystem({
    fog,
    faith,
    effigies: options.effigies,
    homes: () => settlements.homes,
    canRaise,
    ids,
    record: chronicle.record,
  });
  const land = createShapeLand({
    fog,
    faith,
    effigies: () => effigies.effigies,
    homes: () => settlements.homes,
    edits: options.terrainEdits,
    record: chronicle.record,
  });
  const settlements = createSettlementSystem({
    seed,
    startTick,
    fog,
    effigies: () => effigies.effigies,
    terrainEdits: () => land.edits,
    people: options.people,
    settlements: options.settlements,
    ids,
    chronicle,
    rainAt: (home, at) => heaven.rainAt(home, at),
    prayers: {
      askedFor: (id, kind) => worship.askedFor(id, kind),
      answered: (id, kind) => worship.answered(id, kind),
    },
  });
  const meter = options.peopleMeter;
  const metered = <T>(part: 'rules' | 'thinking', work: () => T): T => {
    meter?.start(part);
    const result = work();
    meter?.stop(part);
    return result;
  };
  const movement = createMovementSystem({
    seed,
    people: () => settlements.people,
    settlements: () => settlements.settlements,
    effigies: () => effigies.effigies,
    take: (id, resource, units) => settlements.take(id, resource, units),
    prays: (id, settlement) => {
      const s = settlements.settlements.find((x) => x.id === settlement);
      if (!s || s.won !== null) return 'fire';
      return visitorsOf(s).has(id) ? 'effigy' : null;
    },
    lost(id, at) {
      const missing = settlements.settlements.find((s) => s.lost?.person === id)?.lost;
      return missing ? (at < missing.until ? missing.at : 'home') : null;
    },
    whereabouts: options.whereabouts,
    thinker: options.thinker ?? createThinker((r) => metered('thinking', () => think(r))),
    thinkNow: (r) => metered('thinking', () => think(r)),
  });

  const hashSeed = typeof seed === 'string' ? hashString(seed) : Math.trunc(seed);
  const heaven = createSkyMiracles({
    seed: hashSeed,
    fog,
    faith,
    effigies: () => effigies.effigies,
    villages: () => settlements.settlements,
    layouts: () => movement.layouts,
    record: chronicle.record,
    showers: options.showers,
    scorches: options.scorches,
  });
  const hand = createHand({
    ...{ fog, settlements, movement, record: chronicle.record },
    world: () => world,
    now: () => tick,
    effigies: () => effigies.effigies,
    isBusy: () => treeHand.held !== null,
  });
  const treeHand = createTreeHand({
    ...{ seed: hashSeed, fog, settlements, movement, record: chronicle.record },
    world: () => world,
    now: () => tick,
    effigies: () => effigies.effigies,
    people: () => settlements.people,
    trees: options.trees ?? NO_TREES,
  });
  const heldNow = (): Held | null => {
    if (movement.held !== null) return Object.freeze({ kind: 'person', person: movement.held });
    return treeHand.held === null ? null : Object.freeze({ kind: 'tree', tree: treeHand.held });
  };
  /** Who is there to see and hear: whom the hand holds is not among them. */
  const present = (): readonly Whereabouts[] => {
    const { whereabouts, held } = movement;
    return held === null ? whereabouts : whereabouts.filter((w) => w.id !== held);
  };
  const worship = createWorshipSystem({
    ...{ faith, settlements, movement, chronicle },
    isInReach: ({ home }) =>
      home !== null &&
      effigies.effigies.length > 0 &&
      (!fog || fog.isRevealed(home.x, home.y, home.z)),
    isLast(id, settlement) {
      const s = settlements.settlements.find((x) => x.id === settlement);
      return s !== undefined && s.won === null && visitorsOf(s).has(id);
    },
    worships: options.worships,
    prayers: options.prayers && readPrayers(options.prayers, chronicle.chronicle, startTick),
  });
  /**
   * Who of a village that does not believe goes to the effigy to pray (M5-40): whoever feels enough for
   * the god, else the one who doubts least, so that there is always somebody to reach.
   */
  function visitorsOf({ id, members }: SettlementView): ReadonlySet<EntityId> {
    const { people } = settlements;
    const now = felt(people, chronicle.chronicle, dayOf(tick));
    if (visitors?.felt === now && visitors.village === id) return visitors.ids;
    const here = new Set(members);
    const own = now.filter((f) => here.has(f.id));
    let ids = own.filter((f) => f.devotion >= PRAYER.devotion).map((f) => f.id);
    if (ids.length === 0) {
      const grown = new Set(people.persons.filter((p) => isAdult(p, tick)).map((p) => p.id));
      const able = own.filter((f) => grown.has(f.id));
      const [first, ...rest] = able.length > 0 ? able : own;
      if (first) ids = [rest.reduce((a, b) => (b.devotion > a.devotion ? b : a), first).id];
    }
    visitors = { felt: now, village: id, ids: new Set(ids) };
    return visitors.ids;
  }
  let visitors: {
    readonly felt: readonly Felt[];
    readonly village: EntityId;
    readonly ids: ReadonlySet<EntityId>;
  } | null = null;

  /** Villages whose people have come to believe are the god's from now on (M5-40). */
  function judge(): void {
    if (tick % OPENING.wonStepTicks !== 0) return;
    for (const { id, won, home, members } of settlements.settlements) {
      if (won !== null || !home) continue;
      const { people } = settlements;
      const here = new Set(members);
      if (
        devotionOf(people, felt(people, chronicle.chronicle, dayOf(tick)), tick, here) <
        OPENING.wonFrom
      )
        continue;
      settlements.win(id, tick);
      pending.push({ type: 'VillageWon', settlementId: id, tick });
    }
  }

  /** The land has moved: whether villages that were cut off from their water can go there again. */
  function lookAtWays(center: SurfacePoint, metres: number): void {
    for (const { id, home, cutOff } of settlements.settlements) {
      if (!cutOff || !home || !world || !isWithin(home, center, WATER_WAY.reachM + metres))
        continue;
      const ground = movement.groundOf(id);
      const way = ground && waterWay(ground, world);
      if (!way) continue;
      if (!isCutOff(way)) settlements.openWay(id, tick);
      else settlements.moveWay(id, { brought: waterBrought(way), at: way.at, to: way.to }, tick);
    }
  }

  /** `worshipOver` by the home, which is asked at every view and changes once a day. */
  const overAt = new WeakMap<SurfacePoint, { readonly from: Tick; readonly over: Tick }>();
  const nextWorshipOver = (home: SurfacePoint, now: Tick): Tick => {
    const known = overAt.get(home);
    if (known && known.from <= now && now <= known.over) return known.over;
    const over = worshipOver(home, now);
    overAt.set(home, { from: now, over });
    return over;
  };
  const worshipView = (now: Tick): WorshipView => {
    const places = settlements.settlements.filter((s) => s.home && s.members.length > 0);
    const next = places.flatMap(({ id, home, founded }) => {
      const last = worship.worships.find((w) => w.settlement === id);
      if (!home || !last) return [];
      const { from, to, points, before } = last;
      const over = nextWorshipOver(home, now);
      // The hour that ends then has begun: what it has brought does not come again.
      const goesOn = over - to < WORSHIP.restTicks;
      const has = goesOn ? worshipUnits(points) : 0;
      if (before === 0 && to - founded < WORSHIP.thanksTicks) {
        // Newcomers' thanks count for little: a usual hour brings more.
        if (goesOn || now - to < TICKS_PER_HOUR) return [];
        const usual = worshipUnits(Math.round(points / WORSHIP.thanks));
        return [Object.freeze({ ticks: over - now, units: usual, daily: usual })];
      }
      // Nothing whole to go by, or only those thanks.
      if (goesOn && (before === 0 || from - founded < TICKS_PER_DAY)) return [];
      const whole = worshipUnits(goesOn ? before : points);
      return [Object.freeze({ ticks: over - now, units: Math.max(0, whole - has), daily: whole })];
    });
    let [praying, visiting] = [0, 0];
    for (const { id, doing } of movement.whereabouts) {
      if (doing.block === Block.Worship && movement.isWorshipping(id, now)) praying++;
      else if (movement.isVisiting(id, now)) visiting++;
    }
    return Object.freeze({
      praying,
      visiting,
      units: worship.worships.reduce((sum, w) => sum + worshipUnits(w.points), 0),
      hasPrayed: believer !== null || worship.worships.length > 0,
      isNew: places.length > 0 && next.length === 0,
      next: Object.freeze(next),
    });
  };
  const tellOfBolt = ({ at, house }: Scorch): void => {
    pending.push({ type: 'LightningStruck', at, house, tick });
  };
  /** Tells the weather whose sky to watch, when that has changed. */
  let watched: readonly SettlementView[] = [];
  const isSeen = ({ home }: SettlementView): boolean => home !== null;
  function watchSky(): void {
    const now = settlements.settlements;
    if (!weather || now === watched) return;
    const [before, after] = [watched.filter(isSeen), now.filter(isSeen)];
    watched = now;
    const same =
      before.length === after.length &&
      after.every(
        (s, i) =>
          s.id === before[i]?.id &&
          s.sky.since === before[i]?.sky.since &&
          s.dryUntil === before[i]?.dryUntil,
      );
    if (same) return;
    weather.watch(
      after.flatMap(({ id, home, sky, dryUntil }) =>
        home ? [{ id, at: home, since: sky.since, ...(dryUntil && { dryUntil }) }] : [],
      ),
    );
  }
  /** Tells the wildlife where people live, when that has changed (M5-68). */
  let homesTold: readonly SurfacePoint[] = [];
  let homesOf: readonly SettlementView[] = [];
  function tellHerds(): void {
    const now = settlements.settlements;
    if (!wildlife || now === homesOf) return;
    homesOf = now;
    const homes = now.flatMap(({ home }) => home ?? []);
    if (homes.length === homesTold.length && homes.every((h, i) => h === homesTold[i])) return;
    homesTold = homes;
    wildlife.setVillages(tick, homes);
  }
  function watchSettlements(): void {
    watchSky();
    tellHerds();
  }
  watchSettlements();
  // One that goes on from before the start catches up; what happened then was told then.
  weather?.advanceTo(startTick);

  /** The hour of the weather that takes effect at `at`; undefined: it is not known yet. */
  function hourAt(at: Tick): HourReport | null | undefined {
    if (weather) return weather.reportDue(at);
    const end = hourDue(at);
    return end === null ? null : ordinaryHour(end);
  }

  /**
   * In a world that starts with an effigy the next ones come with the village rank (M5-39). Never
   * the first, nor where there is no village that could lead to that rank: people who find no place
   * need another effigy.
   */
  function canRaise(): boolean {
    return (
      !rules.startsWithEffigy ||
      rank !== RANKS[0] ||
      effigies.effigies.length === 0 ||
      settlements.homes.length === 0
    );
  }

  /** The god rises when their power has grown enough (M5-39), and never falls. */
  function rise(): void {
    if (rank === RANKS[RANKS.length - 1] || !isTimeToRise(worship.worships, tick)) return;
    // The first day belongs to the one who believes (M5-40): not before a second morning of worship.
    if (believer !== null && worship.worships.some((w) => w.before === 0)) return;
    const { people } = settlements;
    const next = rankWith(
      powerOf(people, felt(people, chronicle.chronicle, dayOf(tick)), tick),
      rank,
    );
    if (next === rank) return;
    rank = next;
    pending.push({ type: 'RankRose', rank, tick });
  }

  const livesIn: LivesIn = (person) =>
    settlements.settlements.find((s) => s.members.includes(person))?.id ?? null;

  const doubts = (person: EntityId): boolean =>
    settlements.settlements.some((s) => s.won === null && s.members.includes(person));

  /**
   * Whoever sees what was recorded since the last call makes up their mind. Not at once when a
   * system reports, which may be in the middle of a change to the people, but in the same tick.
   */
  function lookAround(): void {
    if (unseen.length === 0) return;
    const find = eventFinder(chronicle.chronicle);
    const whereabouts = present();
    for (const id of unseen.splice(0)) {
      const event = find(id);
      if (!event) continue;
      settlements.change((p) =>
        witness(event, p, { seed: hashSeed, tick, whereabouts, find, livesIn, doubts }),
      );
    }
    view = null;
  }

  /** Whoever has their turn tells somebody near what they believe (M5-34). */
  function talk(): void {
    // Their turn is one of those at which they are stepped.
    const tellers = movement.turnsAt(tick).filter((id) => isTellingTick(id, tick));
    if (tellers.length === 0) return;
    const whereabouts = present();
    const find = eventFinder(chronicle.chronicle);
    settlements.change((people) => {
      const scene = { seed: hashSeed, tick, whereabouts, find, livesIn, doubts };
      const { people: after, told } = tellStories(people, tellers, scene);
      pending.push(...told);
      return after;
    });
  }

  function apply(command: Command): void {
    switch (command.type) {
      case 'SetTimeSpeed': {
        const next = command.speed;
        if (!isTimeSpeed(next) || next === speed) return;
        pending.push({ type: 'TimeSpeedChanged', speed: next, previous: speed, tick });
        speed = next;
        view = null;
        return;
      }
      case 'PlaceEffigy': {
        const placed = effigies.place(command.position, tick);
        if (typeof placed === 'string') {
          pending.push({ type: 'CommandRejected', command, reason: placed, tick });
          return;
        }
        const { id, position, level } = placed;
        pending.push({ type: 'EffigyBuilt', effigyId: id, position, tick });
        view = null;
        if (fog) {
          const radius = effigyRevealRadius(level);
          fog.reveal(position, radius);
          pending.push({ type: 'FogRevealed', center: position, radius, tick });
        }
        return;
      }
      case 'CastMiracle': {
        if (isSkyMiracle(command.miracle)) {
          const cast = heaven.cast(command.miracle, command.target, tick);
          if (typeof cast === 'string') {
            pending.push({ type: 'CommandRejected', command, reason: cast, tick });
            return;
          }
          view = null;
          if ('bolt' in cast) tellOfBolt(cast.bolt);
          else if (!settlements.rainedOn(cast.shower, tick)) {
            // Nobody lives there, but somebody may see it.
            const at = cast.shower.center;
            const [who, numbers] = [[null], [0]];
            chronicle.record({ tick, kind: EventKind.Rain, by: Author.God, at, who, numbers });
          }
          return;
        }
        // Commands may arrive as untyped JSON.
        if (!isShapeLand(command.miracle)) return;
        const dab = land.cast(command.miracle, command.target, tick);
        if (typeof dab === 'string') {
          pending.push({ type: 'CommandRejected', command, reason: dab, tick });
          return;
        }
        movement.landChanged(dab.center, dab.radius * PLANET_RADIUS_M);
        lookAtWays(dab.center, dab.radius * PLANET_RADIUS_M);
        pending.push({ type: 'TerrainEdited', ...dab, tick });
        view = null;
        return;
      }
      case 'LiftPerson':
      case 'SetDownPerson': {
        const isLift = command.type === 'LiftPerson';
        // Nobody is in the hand: there is nothing to put back.
        if (!isLift && command.position === null && movement.held === null) return;
        const reason = isLift
          ? hand.lift(command.person, tick)
          : hand.setDown(command.position, tick);
        if (reason !== null) pending.push({ type: 'CommandRejected', command, reason, tick });
        view = null;
        return;
      }
      case 'LiftTree':
      case 'SetDownTree': {
        const isLift = command.type === 'LiftTree';
        if (!isLift && command.position === null && treeHand.held === null) return;
        const reason = isLift
          ? treeHand.lift(command.tree)
          : treeHand.setDown(command.position, tick);
        if (reason !== null) pending.push({ type: 'CommandRejected', command, reason, tick });
        view = null;
        return;
      }
      case 'SetFavourite': {
        const next = withFavourite(favourites, command, settlements.people);
        if (typeof next === 'string') {
          pending.push({ type: 'CommandRejected', command, reason: next, tick });
          return;
        }
        if (next === favourites) return;
        favourites = next;
        view = null;
        return;
      }
      default:
        assertNever(command);
    }
  }

  /** `hour`: what the sky did over the settlements, if it takes effect now. */
  function advance(hour: HourReport | null): void {
    const next = tick + 1;
    if (Math.floor(next / TICKS_PER_DAY) !== Math.floor(tick / TICKS_PER_DAY)) {
      pending.push({ type: 'DayStarted', day: Math.floor(next / TICKS_PER_DAY), tick: next });
    }
    const nextSeason = seasonOfTick(next);
    if (nextSeason !== season) {
      season = nextSeason;
      pending.push({
        type: 'SeasonChanged',
        season: nextSeason,
        year: Math.floor(next / TICKS_PER_YEAR),
        tick: next,
      });
    }
    // An effigy raised at the start of this tick already counts.
    faith.accrue(effigyFaithPerHour(effigies.effigies.length));
    tick = next;
    meter?.start('rules');
    const settled = settlements.advance(tick);
    if (hour) {
      weatherMemory = hour.memory;
      settlements.weathered(hour, tick);
    }
    heaven.advance(tick).forEach(tellOfBolt);
    movement.advance(tick);
    hand.advance(tick);
    worship.advance(tick);
    lookAround();
    talk();
    judge();
    rise();
    if (chronicle.isSweepDue(tick)) {
      settlements.fade(tick);
      const before = chronicle.chronicle;
      // Legends will be further roots.
      const held = worship.prayers.map((p) => p.event);
      chronicle.sweep([rememberedEvents(settlements.people), { remembered: [], held }]);
      settlements.forget(before, tick);
    }
    meter?.stop('rules');
    if (settled?.home) {
      const { id: settlementId, home: position, members, founded } = settled;
      pending.push({
        type: 'PeopleSettled',
        settlementId,
        position,
        count: members.length,
        newcomers: founded === tick,
        tick,
      });
    }
    view = null;
  }

  function emit(): void {
    // Handlers run after the step, so they see the advanced state in `getView()`; events a
    // handler causes (e.g. by enqueueing a command) belong to a later tick.
    for (let i = 0; i < pending.length; i++) {
      const event = pending[i] as GameEvent;
      const set = handlers.get(event.type);
      if (set) for (const h of [...set]) h(event);
    }
    pending.length = 0;
  }

  return {
    enqueue(command) {
      queue.push(command);
    },
    prepareSetDown: (at) => hand.prepare(at),
    check(command) {
      if (command.type === 'PlaceEffigy') return effigies.refusal(command.position);
      if (command.type === 'CastMiracle' && isShapeLand(command.miracle)) {
        return land.refusal(command.miracle, command.target);
      }
      if (command.type === 'CastMiracle' && isSkyMiracle(command.miracle)) {
        return heaven.refusal(command.miracle, command.target);
      }
      if (command.type === 'LiftPerson') return hand.liftRefusal(command.person);
      if (command.type === 'SetDownPerson' && command.position) {
        return hand.setDownRefusal(command.position);
      }
      if (command.type === 'SetFavourite') {
        const next = withFavourite(favourites, command, settlements.people);
        return typeof next === 'string' ? next : null;
      }
      if (command.type === 'LiftTree') return treeHand.liftRefusal(command.tree);
      if (command.type === 'SetDownTree' && command.position) {
        return treeHand.setDownRefusal(command.position);
      }
      return null;
    },
    begin(plan) {
      if (!world || effigies.effigies.length > 0 || settlements.settlements.length > 0) {
        throw new Error('only an empty world with its planet can begin');
      }
      const { place, group, faith: amount, effigy, founded } = plan;
      rules = Object.freeze({ ...rules, startsWithEffigy: true });
      faith.spend(Math.max(0, Math.floor(faith.units / FAITH_UNITS) - amount));
      const raised = effigies.found(effigy.position, effigy.tick);
      const radius = effigyRevealRadius(raised.level);
      fog?.reveal(raised.position, radius);
      // The names the group gets: the first ones, in this order.
      const before = ids.counters.person;
      const named = (id: EntityId): EntityId => entityId(id + before - 1);
      const lost =
        plan.lost !== null && place.lost
          ? Object.freeze({ ...place.lost, person: named(plan.lost) })
          : null;
      const village = settlements.begin({ ...place, group, founded, lost });
      const one = named(plan.believer);
      believer = one;
      favourites = Object.freeze([one]);
      // Everyone has long made up their mind about what follows.
      chronicle.recall({
        ...{ tick: effigy.tick, kind: EventKind.EffigyRaised, by: Author.People },
        ...{ at: raised.position, who: [raised.id], numbers: [] },
      });
      const { sky, cutOff, cold, home } = place;
      const past = { by: Author.Nature, who: [village.id] };
      if (sky.dry !== null) {
        const kind = EventKind.DrySpell;
        chronicle.recall({ ...past, tick: sky.dry, kind, at: home, numbers: [] });
      }
      if (cutOff) {
        const { since, at, brought } = cutOff;
        chronicle.recall({ ...past, tick: since, kind: EventKind.WayCut, at, numbers: [brought] });
      }
      if (cold) {
        const kind = EventKind.WoodGone;
        chronicle.recall({ ...past, tick: cold.since, kind, at: home, numbers: [] });
      }
      if (lost) {
        const who = [village.id, lost.person];
        const { since: then, at } = lost;
        const kind = EventKind.WentMissing;
        chronicle.recall({ ...past, tick: then, kind, at, who, numbers: [] });
      }
      movement.resettle(tick);
      if (lost) {
        movement.lift(lost.person, tick);
        movement.setDown(lost.at, tick);
      }
      movement.put(one, Act.Visit, Block.Worship, tick);
      worship.ask(one, plan.plea, tick);
      unseen.length = 0;
      watchSettlements();
      view = null;
    },
    setWorld(next) {
      world = next;
      effigies.setWorld(world);
      land.setWorld(world);
      heaven.setWorld(world);
      settlements.setWorld(world);
      movement.setWorld(world, tick);
      view = null;
    },
    recheckEffigies() {
      const lost = effigies.recheck();
      treeHand.forget();
      view = null;
      return lost;
    },
    recheckSettlements() {
      const gone = settlements.recheck();
      if (gone.length > 0) {
        movement.resettle(tick);
        watchSettlements();
        view = null;
      }
      return gone;
    },
    prepareArrival() {
      settlements.prepare();
      movement.prepare();
    },
    tick() {
      if (queue.length > 0) {
        const commands = queue.splice(0, queue.length);
        for (const c of commands) apply(c);
        lookAround();
      }
      if (speed > 0 && movement.isReady(tick + 1)) {
        const hour = hourAt(tick + 1);
        if (hour !== undefined) advance(hour);
      }
      watchSettlements();
      if (weather) for (const e of weather.advanceTo(tick)) pending.push(e);
      wildlife?.advanceTo(tick);
      if (pending.length > 0) emit();
    },
    on(type, handler) {
      let set = handlers.get(type);
      if (!set) {
        set = new Set();
        handlers.set(type, set);
      }
      const h = handler as (event: GameEvent) => void;
      set.add(h);
      return () => {
        set.delete(h);
      };
    },
    getView() {
      const animals = wildlife?.getView() ?? null;
      const revealed = fog?.view ?? null;
      if (!view || view.wildlife !== animals || view.fog !== revealed) {
        view = Object.freeze({
          seed,
          tick,
          timeSpeed: speed,
          paused: speed === 0,
          clock: Object.freeze(worldClock(tick)),
          wildlife: animals,
          fog: revealed,
          effigies: effigies.effigies,
          terrainEdits: land.edits,
          showers: heaven.showers,
          scorches: heaven.scorches,
          worships: worship.worships,
          prayers: worship.prayers,
          people: settlements.people,
          // Only worked out when somebody asks.
          get feelings() {
            return felt(this.people, this.chronicle, dayOf(this.tick));
          },
          chronicle: chronicle.chronicle,
          nextIds: ids.counters,
          settlements: settlements.settlements,
          weatherMemory,
          whereabouts: movement.whereabouts,
          layouts: movement.layouts,
          settling: settlements.settling,
          canRaiseEffigies: canRaise(),
          get power() {
            return powerOf(this.people, this.feelings, this.tick);
          },
          rank,
          rules,
          believer,
          favourites,
          held: heldNow(),
          trees: treeHand.trees,
          faith: Object.freeze({
            units: faith.units,
            amount: faith.units / FAITH_UNITS,
            perHour: effigyFaithPerHour(effigies.effigies.length),
            effigyCost: effigyCost(effigies.effigies.length),
            worship: worshipView(tick),
          }),
        });
      }
      return view;
    },
  };
}
