/**
 * The movement of people (M5-04): everyone has a place, goes on errands and keeps off water, steep
 * ground and effigies. Pure and deterministic, stepped from `Sim.tick()`. See docs/ARCHITECTURE.md,
 * "Movement".
 */

import { hashString } from '../../shared/rng';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import type { Effigy } from '../effigies';
import type { People, Person } from '../people';
import type { SettlementView } from '../settlements';
import { chooseErrand, firstPlace, paceOf, restTicks } from './errands';
import { type WalkGround, type WalkWorld, createWalkGround } from './ground';
import { ERRANDS, PATH, THINK, WALK_GROUND } from './params';
import { isWayOpen, pathRequest } from './path';
import { type Thinker, type ThoughtAnswer, createThinker, think } from './thinker';
import { type Walk, arrivalTick, createWalkPose, metresBetween, standing, walkPose } from './walk';
import { type Whereabouts, thoughtId } from './whereabouts';

export interface MovementSystem {
  /**
   * Of everyone with a place, a new array whenever it changes. Whoever is missing is not to be seen:
   * their settlement has no place.
   */
  readonly whereabouts: readonly Whereabouts[];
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
  /** Of a saved world; open thoughts are asked again. */
  readonly whereabouts?: readonly Whereabouts[] | undefined;
  /** Default: thinks in this thread. */
  readonly thinker?: Thinker | undefined;
  /** For reactions that cannot wait; the same function as the thinker's. */
  readonly thinkNow?: typeof think | undefined;
}

/** A settlement's place, and what is around it. */
interface Camp {
  readonly home: SurfacePoint;
  readonly members: readonly EntityId[];
  ground: WalkGround | null;
}

const samePlace = (a: SurfacePoint, b: SurfacePoint): boolean =>
  a.x === b.x && a.y === b.y && a.z === b.z;

/** The walk that comes of an answer, or null. */
function walkOf(
  answer: ThoughtAnswer | undefined | null,
  startTick: Tick,
  pace: number,
): Walk | null {
  if (!answer?.path) return null;
  const { path, by } = answer;
  const speed = by === 'climb' ? pace * PATH.climbPace : pace;
  return Object.freeze({ path, startTick, speed, ...(by && { by }) });
}

const endOf = ({ path }: Walk): SurfacePoint => path[path.length - 1] as SurfacePoint;

export function createMovementSystem(options: MovementSystemOptions): MovementSystem {
  const { effigies } = options;
  const { stepTicks, leadTicks } = THINK;
  const seed =
    typeof options.seed === 'string' ? hashString(options.seed) : Math.trunc(options.seed);
  const thinker = options.thinker ?? createThinker();
  const thinkNow = options.thinkNow ?? think;
  const pose = createWalkPose();

  let world: WalkWorld | null = null;
  const all = new Map<EntityId, Whereabouts>();
  let list: readonly Whereabouts[] | null = null;
  let camps = new Map<EntityId, Camp>();
  /** By person: only those with a home. */
  let campOf = new Map<EntityId, Camp>();
  let persons = new Map<EntityId, Person>();
  /** Who is stepped at which of the `stepTicks` ticks. */
  let turns: EntityId[][] = [];
  let seenPeople: People | null = null;
  let seenSettlements: readonly SettlementView[] | null = null;
  let seenEffigies = effigies();

  for (const w of options.whereabouts ?? []) {
    all.set(w.id, w);
    if (w.thought) thinker.ask(w.thought.request);
  }

  const set = (id: EntityId, next: Omit<Whereabouts, 'id'>): void => {
    const before = all.get(id)?.thought;
    if (before && before !== next.thought) thinker.forget(before.request.id);
    all.set(id, Object.freeze({ id, ...next }));
    list = null;
  };
  const drop = (id: EntityId): void => {
    const before = all.get(id)?.thought;
    if (before) thinker.forget(before.request.id);
    if (all.delete(id)) list = null;
  };

  const groundAt = (home: SurfacePoint): WalkGround | null =>
    world && createWalkGround(world, home, () => effigies().map((e) => e.position));

  /** Open ground at which nobody else of the settlement stands, goes or wants to go. */
  const isFree =
    (camp: Camp, ground: WalkGround, self: EntityId) =>
    (p: SurfacePoint): boolean => {
      for (const id of camp.members) {
        const w = id === self ? undefined : all.get(id);
        if (!w) continue;
        if (metresBetween(endOf(w.walk), p) < ERRANDS.apartM) return false;
        if (w.thought && metresBetween(w.thought.request.to, p) < ERRANDS.apartM) return false;
      }
      return ground.isOpen(p);
    };

  /** Brings everything up to who lives where now. */
  const sync = (tick: Tick): void => {
    const people = options.people();
    const settlements = options.settlements();
    if (people === seenPeople && settlements === seenSettlements) return;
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
    for (const { id, home, members } of settlements) {
      const before = camps.get(id);
      if (!home) {
        for (const m of members) drop(m);
        continue;
      }
      const same = before && samePlace(before.home, home) ? before : null;
      // They went to another place: nobody walks there over land and sea.
      if (before && !same) for (const m of members) drop(m);
      const camp: Camp = { home, members, ground: same ? same.ground : groundAt(home) };
      next.set(id, camp);
      for (const m of members) {
        campOf.set(m, camp);
        const w = all.get(m);
        if (w && metresBetween(endOf(w.walk), home) > PATH.maxM) drop(m);
      }
      const { ground } = camp;
      if (!ground) continue;
      for (const m of members) {
        const person = persons.get(m);
        if (!person || all.has(m)) continue;
        const place = { seed, home, isFree: isFree(camp, ground, m) };
        const at = firstPlace(person, tick, place);
        set(m, { walk: standing(at, tick), faces: home, thought: null });
      }
    }
    camps = next;
  };

  /** Off at once from where they are, or at least to a stop: for what cannot wait for a thought. */
  const react = (person: Person, camp: Camp, ground: WalkGround, tick: Tick): void => {
    const { id } = person;
    const w = all.get(id) as Whereabouts;
    const { x, y, z, moving, hx, hy, hz } = walkPose(w.walk, tick, pose);
    const here = Object.freeze({ x, y, z });
    const goals: { to: SurfacePoint; faces: SurfacePoint | null }[] = [];
    if (moving) goals.push({ to: endOf(w.walk), faces: w.faces });
    const place = { seed, home: camp.home, isFree: isFree(camp, ground, id) };
    const other = chooseErrand(person, tick, place);
    if (other) goals.push(other);
    for (const { to, faces } of goals) {
      if (!ground.isOpen(to)) continue;
      const request = pathRequest(thoughtId(id, tick), ground, here, to);
      const walk = walkOf(request && thinkNow(request), tick, paceOf(person, tick, seed));
      if (!walk) continue;
      set(id, { walk, faces, thought: null });
      return;
    }
    // Nowhere to go: they stay as they stand.
    const faces = moving ? ahead(here, hx, hy, hz) : w.faces;
    set(id, { walk: standing(here, tick), faces, thought: null });
  };

  const step = (id: EntityId, tick: Tick): void => {
    const w = all.get(id);
    const camp = campOf.get(id);
    const person = persons.get(id);
    if (!w || !camp || !person) return;
    const { ground } = camp;
    const { thought } = w;
    if (thought && thought.due <= tick) {
      const walk = walkOf(thinker.answer(thought.request.id), tick, thought.speed);
      const faces = walk ? thought.faces : w.faces;
      set(id, { walk: walk ?? standing(endOf(w.walk), tick), faces, thought: null });
    }
    if (!ground) return;
    const { walk } = all.get(id) as Whereabouts;
    const arrival = arrivalTick(walk);
    // The land may have changed since the way was found, or under their feet.
    const until = Math.max(tick, Math.min(arrival, tick + PATH.watchTicks));
    if (!isWayOpen(ground, walk, tick, until)) {
      react(person, camp, ground, tick);
      return;
    }
    if (tick < arrival || all.get(id)?.thought) return;
    const due = tick + leadTicks;
    if (due < arrival + restTicks(person, walk.startTick, seed)) return;
    const place = { seed, home: camp.home, isFree: isFree(camp, ground, id) };
    const errand = chooseErrand(person, tick, place);
    const from = endOf(walk);
    const request = errand && pathRequest(thoughtId(id, due), ground, from, errand.to);
    if (!request) return;
    const speed = paceOf(person, tick, seed);
    thinker.ask(request);
    set(id, {
      walk,
      faces: w.faces,
      thought: Object.freeze({ due, request, speed, faces: errand.faces }),
    });
  };

  const landChanged = (center: SurfacePoint, metres: number): void => {
    for (const { ground } of camps.values()) ground?.changed(center, metres);
  };

  return {
    get whereabouts() {
      return (list ??= Object.freeze([...all.values()].sort((a, b) => a.id - b.id)));
    },
    setWorld(next, tick) {
      world = next;
      for (const camp of camps.values()) camp.ground = groundAt(camp.home);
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
    landChanged,
    resettle: sync,
    prepare() {
      for (const { ground } of camps.values()) ground?.prepare(Infinity);
    },
  };
}

/** A point some metres on in a direction: what someone looks at who stops there. */
function ahead(p: SurfacePoint, hx: number, hy: number, hz: number): SurfacePoint {
  const s = 0.002;
  const x = p.x + hx * s;
  const y = p.y + hy * s;
  const z = p.z + hz * s;
  const l = Math.hypot(x, y, z);
  return Object.freeze({ x: x / l, y: y / l, z: z / l });
}
