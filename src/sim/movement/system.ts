/**
 * The movement of people (M5-04) and their day (M5-05): everyone has a place, does what the hour is
 * for or what they need, and keeps off water, steep ground, effigies and huts. Pure and deterministic, stepped from `Sim.tick()`. See docs/ARCHITECTURE.md,
 * "Movement".
 */

import { hashString } from '../../shared/rng';
import { PLANET_RADIUS_M } from '../../shared/scale';
import { seasonBlendWeights } from '../../shared/solar';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import type { WorldSeason } from '../../world/worldQuery';
import { TICKS_PER_HOUR, yearFraction } from '../clock';
import {
  ACTS,
  Act,
  type ActInfo,
  Block,
  COLD,
  DAY,
  type Doing,
  type Goal,
  NEEDS,
  Need,
  type NeedInfo,
  type Needs,
  PLACES,
  type Prays,
  type Schedule,
  SMALL_CHILD_AGE,
  appetite,
  isAtHome,
  keepsIn,
  wetOf,
  actForBlock,
  ageGroup,
  chooseGoal,
  createSchedule,
  firstNeeds,
  firstPlace,
  isWeak,
  needsAfter,
  remedyOf,
  shiftOf,
  stayTicks,
  urgentNeed,
} from '../daily';
import type { Effigy } from '../effigies';
import { type People, type Person, ageAt, isAdult } from '../people';
import {
  type Hut,
  Resource,
  SITE_PARAMS,
  type SettlementView,
  type Sky,
  type VillageLayout,
  layoutVillage,
  mealUnits,
} from '../settlements';
import { type WalkGround, isOpenCell, type WalkWorld, createWalkGround } from './ground';
import { paceOf } from './pace';
import { PATH, THINK, WALK_GROUND } from './params';
import { isClearOfRounds, isWayOpen, pathRequest } from './path';
import { type Thinker, type ThoughtAnswer, createThinker, think } from './thinker';
import { type Walk, arrivalTick, createWalkPose, metresBetween, standing, walkPose } from './walk';
import { type Whereabouts, isAsleep, isIndoors, thoughtId } from './whereabouts';

export interface MovementSystem {
  /**
   * Of everyone with a place, a new array whenever it changes. Whoever is missing is not to be seen:
   * their settlement has no place.
   */
  readonly whereabouts: readonly Whereabouts[];
  /**
   * Where the huts, the store and the fire of each settlement with a place stand: a new array only
   * when one of them moves. None before the world is there.
   */
  readonly layouts: readonly VillageLayout[];
  /** Who is stepped at `tick` (`isStepOf`), so that nobody has to look through everyone. */
  turnsAt(tick: Tick): readonly EntityId[];
  /** Of one person; undefined: they have no place. */
  whereIs(id: EntityId): Whereabouts | undefined;
  /**
   * Whether this is their hour of worship and they spend it so: on the way, there, or in their hut
   * when a storm keeps them in (M5-38). Eight steps a day at most.
   */
  isWorshipping(id: EntityId, tick: Tick): boolean;
  /** Whether they pray at the effigy now, at whatever hour (M5-40). */
  isVisiting(id: EntityId, tick: Tick): boolean;
  /** They stand where they would do this, at it already (the opening, M5-40). */
  put(id: EntityId, act: Act, block: Block, tick: Tick): void;
  /** The ground around a settlement; null: it has no place, or there is no world yet. */
  groundOf(settlement: EntityId): WalkGround | null;
  /** Whom the god's hand holds (M5-58): they stand where they were, need nothing and do nothing. */
  readonly held: EntityId | null;
  /** The hand takes hold of them. Set down without a place they go on from there, in a save as well. */
  lift(id: EntityId, tick: Tick): void;
  /** `at`: where they stand from now on; null: where they were. */
  setDown(at: SurfacePoint | null, tick: Tick): void;
  /** Whoever has no place yet gets one at once. */
  setWorld(world: WalkWorld | null, tick: Tick): void;
  /**
   * Whether every answer that takes effect at `tick` is there. If not, the clock must wait, so that
   * the time a thinker takes changes nothing.
   */
  isReady(tick: Tick): boolean;
  /** Called at every tick the clock reaches, after the settlements. */
  advance(tick: Tick): void;
  /** The ground within `metres` of a place is another now. */
  landChanged(center: SurfacePoint, metres: number): void;
  /** The settlements have changed outside `advance` (`SettlementSystem.recheck`). */
  resettle(tick: Tick): void;
  /** Looks at all the ground near the settlements now, not bit by bit. Changes no outcome. */
  prepare(): void;
}

export interface MovementSystemOptions {
  readonly seed: number | string;
  readonly people: () => People;
  readonly settlements: () => readonly SettlementView[];
  readonly effigies: () => readonly Effigy[];
  /** Takes up to so many units out of the stores of a settlement; returns how many there were. */
  readonly take: (settlement: EntityId, resource: Resource, units: number) => number;
  /**
   * Where somebody worships (M5-40): by the fire with their village, at the effigy while it does not
   * believe, or nowhere. Asked in the hour of worship only. Default: by the fire.
   */
  readonly prays?: ((id: EntityId, settlement: EntityId) => Prays) | undefined;
  /**
   * Whether somebody does not find home (M5-58): where they look for the way, or, once they know it
   * again, `home`. Default: nobody.
   */
  readonly lost?: ((id: EntityId, tick: Tick) => SurfacePoint | 'home' | null) | undefined;
  /** Of a saved world; open thoughts are asked again. */
  readonly whereabouts?: readonly Whereabouts[] | undefined;
  /** Default: thinks in this thread. */
  readonly thinker?: Thinker | undefined;
  /** For reactions that cannot wait; the same function as the thinker's. */
  readonly thinkNow?: typeof think | undefined;
}

/** A settlement's place, and what is around it. */
interface Camp {
  readonly id: EntityId;
  readonly home: SurfacePoint;
  readonly schedule: Schedule;
  /** When they came. */
  readonly founded: Tick;
  members: readonly EntityId[];
  /** By `Resource`. */
  stocks: readonly number[];
  sky: Sky;
  ground: WalkGround | null;
  layout: VillageLayout | null;
  /** Houses the layout was made for. */
  houses: readonly EntityId[];
  huts: Map<EntityId, Hut>;
  /** Where whoever is lost looks for the way (M5-58), as of their last step. */
  readonly astray: Map<EntityId, SurfacePoint>;
  /** Mean temperature by season (C). */
  seasonsC: readonly number[];
}

const samePlace = (a: SurfacePoint, b: SurfacePoint): boolean =>
  a.x === b.x && a.y === b.y && a.z === b.z;

/** The walk that comes of an answer, or null. */
function walkOf(
  answer: ThoughtAnswer | undefined | null,
  startTick: Tick,
  pace: number,
  into: SurfacePoint | null,
): Walk | null {
  if (!answer?.path) return null;
  const { by } = answer;
  const path = into ? Object.freeze([...answer.path, into]) : answer.path;
  const speed = by === 'climb' ? pace * PATH.climbPace : pace;
  return Object.freeze({ path, startTick, speed, ...(by && { by }) });
}

const endOf = ({ path }: Walk): SurfacePoint => path[path.length - 1] as SurfacePoint;

/** Too little to go to the store's jar again for (steps). */
const STILLED = 8;

/** Whoever has stood somewhere for so long (ticks) is done with it and need not wait. */
const LONG_AGO = 3 * THINK.settleTicks + (ACTS[Act.Stroll] as ActInfo).stay[1];

const APART = (PLACES.apartM / PLANET_RADIUS_M) ** 2;
/** Too near to stand beside; asked for everybody at every place tried. */
const isNear = (a: SurfacePoint, b: SurfacePoint): boolean => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz < APART;
};

export function createMovementSystem(options: MovementSystemOptions): MovementSystem {
  const { effigies, prays = (): Prays => 'fire', lost = () => null } = options;
  const { stepTicks, leadTicks, settleTicks } = THINK;
  const seed =
    typeof options.seed === 'string' ? hashString(options.seed) : Math.trunc(options.seed);
  const thinker = options.thinker ?? createThinker();
  const thinkNow = options.thinkNow ?? think;
  const pose = createWalkPose();

  let world: WalkWorld | null = null;
  let all = new Map<EntityId, Whereabouts>();
  /** Whether `all` is in the order of the ids. */
  let inOrder = false;
  let list: readonly Whereabouts[] | null = null;
  let layouts: readonly VillageLayout[] = Object.freeze([]);
  let camps = new Map<EntityId, Camp>();
  /** By person: only those with a home. */
  let campOf = new Map<EntityId, Camp>();
  let persons = new Map<EntityId, Person>();
  /** Who is stepped at which of the `stepTicks` ticks. */
  let turns: EntityId[][] = [];
  let seenPeople: People | null = null;
  let seenSettlements: readonly SettlementView[] | null = null;
  let seenEffigies = effigies();
  let held: EntityId | null = null;

  for (const w of options.whereabouts ?? []) {
    all.set(w.id, w);
    if (w.thought) thinker.ask(w.thought.request);
  }

  const set = (next: Whereabouts): void => {
    const before = all.get(next.id)?.thought;
    if (before && before !== next.thought) thinker.forget(before.request.id);
    if (!all.has(next.id)) inOrder = false;
    all.set(next.id, Object.freeze(next));
    list = null;
  };
  const drop = (id: EntityId): void => {
    const before = all.get(id)?.thought;
    if (before) thinker.forget(before.request.id);
    if (all.delete(id)) list = null;
    if (held === id) held = null;
  };

  /** Looks at the ground of a camp anew; its huts are still to be placed. */
  const survey = (camp: Camp): void => {
    const { home } = camp;
    camp.ground = world && createWalkGround(world, home, () => effigies().map((e) => e.position));
    const { x, y, z } = home;
    camp.seasonsC = ([0, 1, 2, 3] as const).map(
      (s: WorldSeason) => world?.temperatureC?.(x, y, z, s) ?? COLD.comfortC,
    );
    // Everything is placed anew, though it may well stand where it stood.
    camp.houses = [];
  };
  /** Works the layout out again; nothing changes if everything stays where it is. */
  const arrange = (camp: Camp): void => {
    const { id, home, ground, houses } = camp;
    const layout = world && ground && layoutVillage({ world, settlement: id, home, houses });
    const same = JSON.stringify(layout) === JSON.stringify(camp.layout);
    if (!same) camp.layout = layout;
    camp.huts = new Map();
    if (!ground || !layout) return;
    // A hut whose door cannot be reached is empty: its people go to the others.
    const reached = layout.huts.filter((h) => isOpenCell(ground.at(h.door)));
    camp.huts = new Map(
      layout.huts.flatMap((h, i) => {
        const hut = reached.includes(h) ? h : reached[i % reached.length];
        return hut ? h.houses.map((house) => [house, hut] as const) : [];
      }),
    );
    const { plane } = ground;
    const round = (at: SurfacePoint, radius: number) => {
      const p: [number, number] = [0, 0];
      plane.locate(at, p);
      return Object.freeze({ east: p[0], north: p[1], radius });
    };
    const { fire, fireRadiusM, store, huts } = layout;
    ground.rounds = Object.freeze([
      round(fire, fireRadiusM),
      ...(store ? [round(store.at, store.radiusM)] : []),
      ...huts.map((h) => round(h.at, h.radiusM)),
    ]);
  };
  const listLayouts = (): void => {
    const next = [...camps.values()].flatMap((c) => c.layout ?? []);
    if (next.length === layouts.length && next.every((l, i) => l === layouts[i])) return;
    layouts = Object.freeze(next);
  };

  /** Open ground at which nobody else of the settlement stands, goes or wants to go. */
  const isFree =
    (camp: Camp, ground: WalkGround, self: EntityId) =>
    (p: SurfacePoint): boolean => {
      if (!ground.isOpen(p)) return false;
      for (const id of camp.members) {
        const w = id === self ? undefined : all.get(id);
        if (!w) continue;
        if (isNear(endOf(w.walk), p) || (w.thought && isNear(w.thought.request.to, p)))
          return false;
      }
      return true;
    };

  const goalPlace = (person: Person, camp: Camp, ground: WalkGround, layout: VillageLayout) => ({
    seed,
    layout,
    effigy: effigies()[0]?.position ?? null,
    hut: camp.huts.get(person.house) ?? null,
    astray: camp.astray.get(person.id) ?? null,
    isFree: isFree(camp, ground, person.id),
  });

  /** Whoever stands somewhere without having walked there thinks of nothing new for so long. */
  const patienceOf = (id: EntityId): number => settleTicks * (2 + shiftOf(id, seed) / DAY.spread);

  /** The first thing newcomers do, whatever the hour, is to give thanks at the fire (M5-38). */
  const givesThanks = ({ id }: Person, { founded }: Camp, tick: Tick): boolean =>
    tick < founded + patienceOf(id) + leadTicks + TICKS_PER_HOUR;

  const blockAt = (person: Person, camp: Camp, tick: Tick): Block =>
    givesThanks(person, camp, tick)
      ? Block.Worship
      : camp.schedule.blockAt(
          tick,
          shiftOf(person.id, seed),
          DAY.bedEarlier[ageGroup(ageAt(person, tick))],
        );

  /**
   * If the same people live in the same houses, as when somebody has only changed their mind (many
   * times an hour, M5-34), keeps their new records and has nothing else to do.
   */
  const takeOver = (now: readonly Person[], before: readonly Person[]): boolean => {
    if (now.length !== before.length) return false;
    for (let i = 0; i < now.length; i++) {
      const [p, q] = [now[i] as Person, before[i] as Person];
      if (p !== q && (p.id !== q.id || p.house !== q.house)) return false;
    }
    for (let i = 0; i < now.length; i++) {
      const p = now[i] as Person;
      if (p !== before[i]) persons.set(p.id, p);
    }
    return true;
  };

  /** Brings everything up to who lives where now. */
  const sync = (tick: Tick): void => {
    const people = options.people();
    const settlements = options.settlements();
    if (seenPeople && people !== seenPeople && takeOver(people.persons, seenPeople.persons)) {
      seenPeople = people;
    }
    if (people === seenPeople && settlements === seenSettlements) return;
    if (
      people === seenPeople &&
      settlements.length === seenSettlements?.length &&
      settlements.every((s, i) => {
        const before = seenSettlements?.[i];
        return s.id === before?.id && s.home === before.home && s.members === before.members;
      })
    ) {
      // Only the stores or the sky have changed.
      seenSettlements = settlements;
      for (const { id, stocks, sky } of settlements) {
        const camp = camps.get(id);
        if (!camp) continue;
        camp.stocks = stocks;
        camp.sky = sky;
      }
      return;
    }
    if (people !== seenPeople) {
      persons = new Map(people.persons.map((p) => [p.id, p]));
      turns = Array.from({ length: stepTicks }, () => []);
      for (const { id } of people.persons) {
        turns[(stepTicks - (id % stepTicks)) % stepTicks]?.push(id);
      }
      for (const id of [...all.keys()]) if (!persons.has(id)) drop(id);
    }
    seenPeople = people;
    seenSettlements = settlements;
    const next = new Map<EntityId, Camp>();
    campOf = new Map();
    for (const { id, home, founded, members, stocks, sky } of settlements) {
      const before = camps.get(id);
      if (!home) {
        for (const m of members) drop(m);
        continue;
      }
      // They went to another place: nobody walks there over land and sea.
      const same = before && samePlace(before.home, home) ? before : null;
      if (before && !same) for (const m of members) drop(m);
      const camp: Camp = same ?? {
        ...{ id, home, founded, members, stocks, sky },
        ...{ schedule: createSchedule(home), ground: null, layout: null, houses: [] },
        ...{ huts: new Map(), astray: new Map(), seasonsC: [] },
      };
      camp.members = members;
      camp.stocks = stocks;
      camp.sky = sky;
      if (!camp.ground) survey(camp);
      const houses = [...new Set(members.flatMap((m) => persons.get(m)?.house ?? []))];
      houses.sort((a, b) => a - b);
      if (houses.join() !== camp.houses.join() || !camp.layout) {
        camp.houses = houses;
        arrange(camp);
      }
      next.set(id, camp);
      for (const m of members) {
        campOf.set(m, camp);
        const w = all.get(m);
        if (w && metresBetween(endOf(w.walk), home) > PATH.maxM) drop(m);
      }
      const { ground, layout } = camp;
      if (!ground || !layout) continue;
      for (const m of members) {
        const person = persons.get(m);
        if (!person || all.has(m)) continue;
        const at = firstPlace(m, tick, goalPlace(person, camp, ground, layout));
        const block = blockAt(person, camp, tick);
        set({
          id: m,
          walk: standing(at, tick),
          faces: home,
          indoors: false,
          doing: Object.freeze({ act: Act.Stroll, block, why: null }),
          needs: firstNeeds(m, seed),
          thought: null,
        });
      }
    }
    camps = next;
    listLayouts();
  };

  const fireBurns = ({ stocks, sky }: Camp): boolean => isFireLit(stocks, sky);

  /** Temperature outside (C). */
  const airAt = ({ seasonsC, schedule }: Camp, tick: Tick): number => {
    const w = seasonBlendWeights(yearFraction(tick)) as number[];
    const mean = w.reduce((sum, share, i) => sum + share * (seasonsC[i] as number), 0);
    return mean - COLD.dayNightC * Math.cos(2 * Math.PI * schedule.timeOfDay(tick));
  };

  /** The needs after the step that ends now, meals included. */
  const live = (w: Whereabouts, person: Person, camp: Camp, tick: Tick): Needs => {
    const { act } = w.doing;
    const there = tick >= arrivalTick(w.walk);
    const needs = needsAfter(w.needs, {
      asleep: isAsleep(w, tick),
      indoors: isIndoors(w, tick),
      byFire: there && act === Act.ByFire && fireBurns(camp),
      weak: isWeak(ageAt(person, tick)),
      airC: airAt(camp, tick),
      wet: wetOf(camp.sky),
      dry: camp.sky.dry !== null,
      company: there ? (ACTS[act] as ActInfo).company : 1,
    });
    // At the store: they take what they have gone without, as far as there is some.
    const drinks = act === Act.Eat || act === Act.Drink || act === Act.Haul;
    if (!there || !drinks) return needs;
    const after = [...needs];
    const take = (need: Need, resource: Resource): void => {
      const missed = after[need] as number;
      if (missed < STILLED) return;
      const each = mealUnits(resource, isAdult(person, tick));
      const steps = Math.min(missed, Math.floor((camp.stocks[resource] as number) / each));
      if (steps <= 0) return;
      after[need] = missed - options.take(camp.id, resource, steps * each) / each;
    };
    if (act === Act.Eat) take(Need.Hunger, Resource.Food);
    take(Need.Thirst, Resource.Water);
    // The stores have changed, nothing else.
    sync(tick);
    return Object.freeze(after);
  };

  /** Whether there is a way to see to a need now. */
  const canEase = (camp: Camp, person: Person, need: Need, tick: Tick): boolean => {
    const least = (r: Resource): boolean =>
      (camp.stocks[r] as number) >= mealUnits(r, isAdult(person, tick));
    if (need === Need.Hunger) return least(Resource.Food);
    if (need === Need.Thirst) return least(Resource.Water);
    // The fire lies in the open. Who is cold has their hut then, if they have one.
    if (wetOf(camp.sky) !== null && need !== Need.Rest) {
      return need === Need.Warmth && camp.huts.has(person.house);
    }
    return need !== Need.Warmth || fireBurns(camp);
  };

  /** What someone should do from `due` on, or null: go on as they are. */
  const nextDoing = (
    w: Whereabouts,
    needs: Needs,
    person: Person,
    camp: Camp,
    tick: Tick,
    due: Tick,
  ): Doing | null => {
    const { doing, walk } = w;
    const { act, why } = doing;
    const { eases, finishes } = ACTS[act] as ActInfo;
    const wet = wetOf(camp.sky);
    // Nobody sits by a fire that is out.
    const pointless = act === Act.ByFire && wet !== null;
    const remedy = (need: Need): Act => remedyOf(need, wet);
    const possible = (need: Need): boolean => canEase(camp, person, need, tick);
    const block = blockAt(person, camp, due);
    const way = lost(w.id, tick);
    if (way !== null) {
      // They go for nothing else, neither before nor on the way home.
      const next = way === 'home' ? Act.Stroll : Act.Astray;
      const isDone = due >= arrivalTick(walk) + stayTicks(act, w.id, walk.startTick, seed);
      return act === next && !isDone ? null : Object.freeze({ act: next, block, why: null });
    }
    const worships = block === Block.Worship ? prays(w.id, camp.id) : null;
    // At night there is one thing to do, for whoever found no way to it before.
    const fits = block !== Block.Sleep || act === Act.Sleep;
    const done = due >= arrivalTick(walk) + stayTicks(act, w.id, walk.startTick, seed);
    const shelter = (): Doing | null =>
      act === Act.Shelter && why === null && doing.block === block
        ? null
        : Object.freeze({ act: Act.Shelter, block, why: null });
    // In a free hour of rain they still go for a meal; what they have begun they finish.
    const stays =
      keepsIn(camp.sky, block, due) &&
      // The one who holds on to the god goes in the rain, too.
      (camp.sky.storm !== null || worships !== 'effigy') &&
      (camp.sky.storm !== null || block !== Block.Free || appetite(needs) === null);
    // The hour at the effigy comes once a day: a meal or a drink waits, even in a village without water.
    const fasts = worships === 'effigy';
    if (why !== null && possible(why) && !fasts) {
      // Seen to until it is well, so that two needs do not take turns.
      if ((needs[why] as number) > (NEEDS[why] as NeedInfo).eased) {
        // The fire has gone out in the rain, or burns again.
        return remedy(why) === act ? null : Object.freeze({ act: remedy(why), block, why });
      }
      if (finishes && !done) return null;
    } else {
      const urgent = fasts ? null : urgentNeed(needs, act === Act.Sleep, possible);
      if (urgent !== null && (pointless || !eases.includes(urgent))) {
        return Object.freeze({ act: remedy(urgent), block, why: urgent });
      }
      if (finishes && !done && why === null && !(fasts && act !== Act.Visit)) return null;
      const goesOn = why === null && !done && block === doing.block && fits;
      if (goesOn && !stays && !pointless && act !== Act.Shelter) return null;
    }
    if (stays) return shelter();
    const next = actForBlock(person, block, needs, act, tick, seed, worships);
    return next === Act.ByFire && wet !== null
      ? shelter()
      : Object.freeze({ act: next, block, why: null });
  };

  /** Off at once from where they are, or at least to a stop: for what cannot wait for a thought. */
  const react = (
    w: Whereabouts,
    person: Person,
    camp: Camp,
    ground: WalkGround,
    layout: VillageLayout,
    tick: Tick,
  ): void => {
    const { id, doing } = w;
    const { x, y, z, moving, hx, hy, hz } = walkPose(w.walk, tick, pose);
    const here = Object.freeze({ x, y, z });
    const place = goalPlace(person, camp, ground, layout);
    const goals: (Goal & { doing: Doing })[] = [];
    if (w.indoors || isAtHome(doing.act)) {
      const goal = chooseGoal(id, Act.Sleep, tick, place);
      if (goal) goals.push({ ...goal, doing });
    } else if (moving) goals.push({ to: endOf(w.walk), faces: w.faces, into: null, doing });
    const again = chooseGoal(id, doing.act, tick, place);
    if (again) goals.push({ ...again, doing });
    // Out of the way for now: that eases no need, so none may hold them to it.
    const aside = chooseGoal(id, Act.Stroll, tick, place);
    if (aside) {
      const stroll = Object.freeze({ ...doing, act: Act.Stroll, why: null });
      goals.push({ ...aside, doing: stroll });
    }
    for (const goal of goals) {
      const { to, faces, into } = goal;
      if (!ground.isOpen(to)) continue;
      const request = pathRequest(thoughtId(id, tick), ground, here, to);
      const walk = walkOf(request && thinkNow(request), tick, paceOf(person, tick, seed), into);
      if (!walk) continue;
      set({ ...w, walk, faces, indoors: into !== null, doing: goal.doing, thought: null });
      return;
    }
    // Nowhere to go: they stay as they stand.
    const faces = moving ? ahead(here, hx, hy, hz) : w.faces;
    set({ ...w, walk: standing(here, tick), faces, indoors: false, thought: null });
  };

  const step = (id: EntityId, tick: Tick): void => {
    if (id === held) return;
    const before = all.get(id);
    const camp = campOf.get(id);
    const person = persons.get(id);
    if (!before || !camp || !person) return;
    const { ground, layout } = camp;
    if (!ground || !layout) return;
    const way = lost(id, tick);
    if (way === null || way === 'home') camp.astray.delete(id);
    else camp.astray.set(id, way);
    // The wild gives whoever is lost what they need: nobody comes to harm out there.
    const needs = way === null ? live(before, person, camp, tick) : before.needs;
    let w: Whereabouts = { ...before, needs };
    const { thought } = w;
    if (thought && thought.due <= tick) {
      const answer = thinker.answer(thought.request.id);
      const walk = walkOf(answer, tick, thought.speed, thought.into);
      if (walk) {
        const { faces, into, doing } = thought;
        w = { ...w, walk, faces, indoors: into !== null, doing, thought: null };
      } else if (tick < arrivalTick(w.walk)) w = { ...w, thought: null };
      // No way there: they rest before the next try.
      else w = { ...w, walk: standing(endOf(w.walk), tick), thought: null };
    }
    const { walk, indoors } = w;
    const arrival = arrivalTick(walk);
    // The land may have changed since the way was found, or under their feet, or where huts stand.
    const until = Math.max(tick, Math.min(arrival, tick + PATH.watchTicks));
    const hut = camp.huts.get(person.house);
    const moved = indoors && !(hut && metresBetween(endOf(walk), hut.inside) < 0.5);
    if (
      moved ||
      !isWayOpen(ground, walk, tick, until) ||
      !isClearOfRounds(ground, walk, tick, indoors)
    ) {
      react(w, person, camp, ground, layout, tick);
      return;
    }
    const waits = walk.path.length === 1 && tick < walk.startTick + patienceOf(id);
    const due = tick + leadTicks;
    const doing = w.thought || waits ? null : nextDoing(w, w.needs, person, camp, tick, due);
    if (doing && isAtHome(doing.act) && isAtHome(w.doing.act)) {
      // They sleep on, for another reason; or they are in their hut as it is.
      set({ ...w, doing });
      return;
    }
    const next = doing && thoughtOf(w, doing, person, camp, ground, layout, tick, due);
    set(next ? { ...w, thought: next } : w);
  };

  /** What somebody does whom the hand has taken from what they did. */
  const idle = ({ id, doing: { block } }: Whereabouts, tick: Tick): Doing => {
    const act = lost(id, tick) === null ? Act.Stroll : Act.Astray;
    return Object.freeze({ act, block, why: null });
  };

  /** The question for the way to what someone does next, or null if there is no place for it. */
  const thoughtOf = (
    w: Whereabouts,
    doing: Doing,
    person: Person,
    camp: Camp,
    ground: WalkGround,
    layout: VillageLayout,
    tick: Tick,
    due: Tick,
  ): Whereabouts['thought'] => {
    const goal = chooseGoal(w.id, doing.act, tick, goalPlace(person, camp, ground, layout));
    if (!goal) return null;
    const { to, faces, into } = goal;
    const { x, y, z } = walkPose(w.walk, due, pose);
    const from = Object.freeze({ x, y, z });
    const request = pathRequest(thoughtId(w.id, due), ground, from, to);
    if (!request) return null;
    thinker.ask(request);
    return Object.freeze({ due, request, speed: paceOf(person, tick, seed), faces, into, doing });
  };

  const landChanged = (center: SurfacePoint, metres: number): void => {
    for (const { ground } of camps.values()) ground?.changed(center, metres);
  };

  return {
    get whereabouts() {
      if (!inOrder) all = new Map([...all].sort(([a], [b]) => a - b));
      inOrder = true;
      return (list ??= Object.freeze([...all.values()]));
    },
    get layouts() {
      return layouts;
    },
    turnsAt(tick) {
      const ids = turns[tick % stepTicks] ?? [];
      return held !== null && ids.includes(held) ? ids.filter((id) => id !== held) : ids;
    },
    whereIs: (id) => all.get(id),
    isWorshipping(id, tick) {
      const doing = all.get(id)?.doing;
      if (doing?.block !== Block.Worship || doing.why !== null) return false;
      if (doing.act === Act.Shelter) {
        // In their hut they pray as well, if they do at all.
        const camp = campOf.get(id);
        if (!camp || prays(id, camp.id) === null) return false;
      } else if (doing.act !== Act.Worship && doing.act !== Act.Visit) return false;
      const person = persons.get(id);
      const camp = campOf.get(id);
      return (
        person !== undefined &&
        camp !== undefined &&
        ageAt(person, tick) > SMALL_CHILD_AGE &&
        blockAt(person, camp, tick) === Block.Worship
      );
    },
    isVisiting(id, tick) {
      const w = all.get(id);
      return w?.doing.act === Act.Visit && tick >= arrivalTick(w.walk);
    },
    put(id, act, block, tick) {
      const camp = campOf.get(id);
      const person = persons.get(id);
      const w = all.get(id);
      if (!camp?.ground || !camp.layout || !person || !w) return;
      const goal = chooseGoal(id, act, tick, goalPlace(person, camp, camp.ground, camp.layout));
      if (!goal || goal.into) return;
      const doing = Object.freeze({ act, block, why: null });
      set({ ...w, walk: standing(goal.to, tick), faces: goal.faces, indoors: false, doing });
    },
    groundOf: (settlement) => camps.get(settlement)?.ground ?? null,
    get held() {
      return held;
    },
    lift(id, tick) {
      const w = all.get(id);
      if (!w || held !== null) return;
      const { x, y, z, moving, hx, hy, hz } = walkPose(w.walk, tick, pose);
      const here = Object.freeze({ x, y, z });
      // Not as if they had just come: whoever is put back takes up their day at their next step.
      const long = Math.max(0, tick - LONG_AGO);
      set({
        ...{ ...w, walk: standing(here, long), indoors: false, thought: null },
        faces: moving ? ahead(here, hx, hy, hz) : w.faces,
        doing: idle(w, tick),
      });
      held = id;
    },
    setDown(at, tick) {
      const w = held === null ? undefined : all.get(held);
      held = null;
      if (!w || !at) return;
      const walk = standing(Object.freeze({ ...at }), tick);
      set({ ...w, walk, faces: null, doing: idle(w, tick) });
    },
    setWorld(next, tick) {
      world = next;
      for (const camp of camps.values()) camp.ground = null;
      seenSettlements = null;
      sync(tick);
    },
    isReady(tick) {
      // A resumed game may run before its world is there: then nobody has a turn yet.
      if (!seenPeople) sync(tick);
      for (const id of turns[tick % stepTicks] ?? []) {
        const thought = all.get(id)?.thought;
        if (thought && thought.due <= tick && !thinker.answer(thought.request.id)) return false;
      }
      return true;
    },
    advance(tick) {
      if (effigies() !== seenEffigies) {
        const before = new Set(seenEffigies);
        seenEffigies = effigies();
        const now = new Set(seenEffigies);
        for (const e of now) if (!before.delete(e)) landChanged(e.position, WALK_GROUND.effigyM);
        for (const e of before) landChanged(e.position, WALK_GROUND.effigyM);
      }
      sync(tick);
      for (const id of turns[tick % stepTicks] ?? []) step(id, tick);
      for (const { ground } of camps.values()) ground?.prepare(WALK_GROUND.readyPerTick);
    },
    landChanged(center, metres) {
      landChanged(center, metres);
      for (const camp of camps.values()) {
        const near =
          metresBetween(camp.home, center) <=
          metres * 1.02 + SITE_PARAMS.radiusM + WALK_GROUND.cellM;
        if (near) arrange(camp);
      }
      listLayouts();
    },
    resettle: sync,
    prepare() {
      for (const { ground } of camps.values()) ground?.prepare(Infinity);
    },
  };
}

/** Whether the fire of a settlement burns: there is wood, and no rain or storm puts it out. */
export const isFireLit = (stocks: readonly number[], sky: Sky): boolean =>
  (stocks[Resource.Wood] as number) > 0 && wetOf(sky) === null;

/** A point some metres on in a direction: what someone looks at who stops there. */
function ahead(p: SurfacePoint, hx: number, hy: number, hz: number): SurfacePoint {
  const s = 0.002;
  const x = p.x + hx * s;
  const y = p.y + hy * s;
  const z = p.z + hz * s;
  const l = Math.hypot(x, y, z);
  return Object.freeze({ x: x / l, y: y / l, z: z / l });
}
