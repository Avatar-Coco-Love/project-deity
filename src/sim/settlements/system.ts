/**
 * The settlements (M5-03): the first group comes to an effigy, finds a place to live and keeps its
 * stores. Pure and deterministic, stepped from `Sim.tick()`. See docs/ARCHITECTURE.md,
 * "Settlements".
 */

import { Author, type ChronicleEvent, type EventId, EventKind } from '../../shared/chronicle';
import { PLANET_RADIUS_M } from '../../shared/scale';
import type { EntityId, SurfacePoint, Tick } from '../../shared/types';
import {
  type Chronicle,
  type ChronicleStore,
  type EventReport,
  eventFinder,
  eventInfo,
  findEvent,
} from '../chronicle';
import { dayOf } from '../clock';
import type { Effigy } from '../effigies';
import type { FogGrid } from '../fog';
import type { IdSource } from '../ids';
import { type HourReport, isWatched } from '../weather/report';
import {
  type Group,
  NO_PEOPLE,
  type People,
  type Person,
  forgetEvents,
  fadeBeliefs,
  generateGroup,
  isAdult,
  letBeliefsGo,
  moveGroup,
  remember,
} from '../people';
import { SETTLEMENT_PARAMS } from './params';
import {
  type Hands,
  RESOURCES,
  Resource,
  STOCK_UNITS_PER_KG,
  broughtStocks,
  flowOf,
  storeOf,
} from './resources';
import { type CutOff, type Lost, type Settlement, type SettlementView, Stage } from './settlement';
import { type SettlementWorld, type SiteSearch, findSite, isHomeDry, isWithin } from './site';
import {
  DRY,
  ORDINARY,
  type ShowerHour,
  type Sky,
  newSky,
  skyAfter,
  thirstOf,
  waterShare,
} from './sky';

/**
 * What a group without a home is doing: `coming` = on its way, `noSite` = there is no place for it
 * near any effigy, until the land, the fog or the effigies change.
 */
export type Settling = 'coming' | 'noSite' | null;

/** What `SettlementSystem.begin` puts into an empty world (M5-40). */
export interface FirstVillage extends Pick<
  Settlement,
  'founded' | 'sky' | 'dryUntil' | 'cutOff' | 'cold'
> {
  /** As they are named in this world (M5-58). */
  readonly lost: Lost | null;
  /** As made for tick 0. */
  readonly group: Group;
  readonly home: SurfacePoint;
  /** Water in the store, in days of need. */
  readonly waterDays: number;
}

export interface SettlementSystem {
  /** Everyone, a new object whenever it changes. */
  readonly people: People;
  /** A new array whenever it changes. */
  readonly settlements: readonly SettlementView[];
  /** The middles of the settlements that have a place. */
  readonly homes: readonly SurfacePoint[];
  readonly settling: Settling;
  setWorld(world: SettlementWorld | null): void;
  /** Does the slow part of an arrival ahead of time, if one is to come. Changes no outcome. */
  prepare(): void;
  /** Called at every tick the clock reaches. Returns the settlement that found its place now. */
  advance(tick: Tick): SettlementView | null;
  /** A village is there from the start, with everyone in it (M5-40). Only in an empty world. */
  begin(village: FirstVillage): SettlementView;
  /** They believe: from now on they are the god's (M5-40). */
  win(id: EntityId, tick: Tick): void;
  /** The way to the water can be gone again: they tell of it (M5-40). */
  openWay(id: EntityId, tick: Tick): void;
  /** It is still cut off, but another way now. */
  moveWay(id: EntityId, way: Pick<CutOff, 'brought' | 'at' | 'to'>, tick: Tick): void;
  /** Whoever does not find home looks for the way around another place now (M5-58). */
  moveLost(id: EntityId, at: SurfacePoint, tick: Tick): void;
  /** They are home, by the hand or on their own feet, and all tell of it. */
  endLost(id: EntityId, by: Author, tick: Tick): void;
  /**
   * The hand has set down a tree at their store (M5-59): it is firewood at once, as far as there is room
   * (`woodRoomKg`), and all tell of it. `lover`: who loved that tree.
   */
  giveWood(
    id: EntityId,
    wood: { readonly kg: number; readonly at: SurfacePoint; readonly lover: EntityId | null },
    tick: Tick,
  ): void;
  /** How much more firewood their store takes, in whole kg. */
  woodRoomKg(id: EntityId): number;
  /** What the sky did over the settlements in an hour, which takes effect at `tick` (M5-36). */
  weathered(hour: HourReport, tick: Tick): void;
  /**
   * It begins to rain at once on the settlements within `radius` (radians) of `center`, by a miracle
   * (M5-37). They tell of it on any day. Returns whether there was one.
   */
  rainedOn(shower: { readonly center: SurfacePoint; readonly radius: number }, tick: Tick): boolean;
  /** Takes up to so many units out of a store; returns how many there were. */
  take(id: EntityId, resource: Resource, units: number): number;
  /**
   * For a planet made anew by other code: a settlement whose ground has water in it now moves to the
   * nearest good place, or looks for one later. Returns those that had to go.
   */
  recheck(): readonly SettlementView[];
  /** People change by something outside this system: they have seen or heard of an event (M5-33). */
  change(by: (people: People) => People): void;
  /** At the start of a day, before the sweep: beliefs that hardly weigh any more are let go. */
  fade(tick: Tick): void;
  /**
   * After the sweep: everyone lets go of the events that are not in the chronicle any more. `before`
   * is what it held then: a belief that goes leaves a part of what it added to the feelings.
   */
  forget(before: Chronicle, tick: Tick): void;
}

export interface SettlementSystemOptions {
  readonly seed: number | string;
  readonly startTick: Tick;
  readonly fog: FogGrid | null;
  readonly effigies: () => readonly Effigy[];
  /** Compared by identity: a change of the land may make room. */
  readonly terrainEdits: () => unknown;
  /** Of a saved world. Default: nobody yet. */
  readonly people?: People | undefined;
  readonly settlements?: readonly Settlement[] | undefined;
  readonly ids: IdSource;
  /** What showers add to the hour that takes effect at `tick` (M5-37). Default: there are none. */
  readonly rainAt?: (home: SurfacePoint, tick: Tick) => ShowerHour;
  /** Who prays for what an event would bring, and that it has come (M5-38). Default: nobody. */
  readonly prayers?: {
    askedFor(settlement: EntityId, kind: EventKind): EventId | null;
    answered(settlement: EntityId, kind: EventKind): void;
  };
  /** Gets the past of a group and hears where people settle. */
  readonly chronicle: Pick<ChronicleStore, 'chronicle' | 'adopt' | 'record'>;
}

export function createSettlementSystem(options: SettlementSystemOptions): SettlementSystem {
  const { fog, effigies, ids, chronicle } = options;
  const { stepTicks, arrivalTicks } = SETTLEMENT_PARAMS;
  let world: SettlementWorld | null = null;
  let people = options.people ?? NO_PEOPLE;
  /** Of `people`, made when needed: beliefs change more often than anybody asks. */
  let byId: ReadonlyMap<EntityId, Person> | null = null;
  /** The first group as if it came at tick 0, the first of all. */
  let founders: Group | null = null;
  /** What the last search that found nothing knew, and the effigies tried since. */
  let tried: { readonly known: readonly unknown[]; readonly at: Set<number> } | null = null;

  const setPeople = (next: People): void => {
    people = next;
    byId = null;
  };
  const change = (by: (people: People) => People): void => {
    const next = by(people);
    if (next !== people) setPeople(next);
  };

  const handsOf = (members: readonly EntityId[], tick: Tick): Hands => {
    const known = (byId ??= new Map(people.persons.map((p) => [p.id, p])));
    let adults = 0;
    for (const id of members) if (isAdult(known.get(id) as Person, tick)) adults++;
    return { adults, children: members.length - adults };
  };
  /** Ages count from the last step on, so a saved world shows the same as the one it was. */
  const lastStep = (tick: Tick): Tick => tick - (tick % stepTicks);
  const shareOf = ({ sky, cutOff, cold }: Settlement, resource: number): number => {
    if (resource === Resource.Wood && cold) return 0;
    if (resource !== Resource.Water) return 1;
    // What falls on the roofs needs no way.
    return waterShare(sky) * (cutOff && sky.rain === null ? cutOff.brought / 100 : 1);
  };
  const viewOf = (s: Settlement, tick: Tick): SettlementView => {
    const hands = handsOf(s.members, lastStep(tick));
    const stores = RESOURCES.map((r, i) => {
      const stock = s.stocks[i] as number;
      return storeOf(stock, flowOf(r, stock, hands, shareOf(s, i)));
    });
    return Object.freeze({ ...s, controlled: s.won !== null, stores: Object.freeze(stores) });
  };

  let now = options.startTick;
  let settlements: readonly SettlementView[] = Object.freeze(
    (options.settlements ?? []).map((s) => viewOf(s, now)),
  );
  const homes = (except?: Settlement): SurfacePoint[] =>
    settlements.flatMap((s) => (s.home && s !== except ? [s.home] : []));

  const search = (w: SettlementWorld, except?: Settlement): SiteSearch => ({
    world: w,
    isRevealed: (x, y, z) => !fog || fog.isRevealed(x, y, z),
    effigies: effigies().map((e) => e.position),
    homes: homes(except),
  });

  const makeFounders = (): Group => (founders ??= generateGroup({ seed: options.seed, tick: 0 }));

  /**
   * A place near the first effigy, else near another. One search takes milliseconds, so each step
   * looks around the first and, in turn, one more. Which one follows from the tick alone, so a world
   * that was saved in between finds the same.
   */
  const findHome = (w: SettlementWorld, tick: Tick): SurfacePoint | null => {
    const all = effigies();
    const known = [all, fog?.view, options.terrainEdits()];
    if (!tried || known.some((x, i) => x !== tried?.known[i])) tried = { known, at: new Set() };
    const turn = all.length > 1 ? 1 + ((tick / stepTicks) % (all.length - 1)) : 0;
    for (const i of new Set([0, turn])) {
      const effigy = all[i];
      if (!effigy || tried.at.has(i)) continue;
      const home = findSite(search(w), effigy.position);
      if (home) {
        tried = null;
        return home;
      }
      tried.at.add(i);
    }
    return null;
  };

  /** A group comes at `tick` with its past, under names that nobody had before. */
  const arrive = (group: Group, tick: Tick): Group => {
    const { persons, dead, houses } = group.people;
    const arrived = moveGroup(group, {
      ticks: tick,
      persons: ids.take('person', persons.length + dead.length) - 1,
      houses: ids.take('house', houses.length) - 1,
      events: chronicle.chronicle.nextId - 1,
    });
    chronicle.adopt(arrived.events);
    setPeople(arrived.people);
    return arrived;
  };

  /** It happened to everyone who lives there. */
  const tellOfSettling = (s: Settlement, home: SurfacePoint, tick: Tick): void => {
    const event = chronicle.record({
      tick,
      kind: EventKind.PeopleSettled,
      by: Author.People,
      at: home,
      who: [s.id],
      numbers: [s.members.length],
    });
    const members = new Set(s.members);
    const find = (id: EventId) => findEvent(chronicle.chronicle, id) as ChronicleEvent;
    setPeople({
      ...people,
      persons: people.persons.map((p) =>
        members.has(p.id) ? { ...p, history: remember(p.history, event.id, find) } : p,
      ),
    });
  };

  /** `by` gives the new record of one of them; null: it stays. */
  const replace = (
    id: EntityId,
    by: (s: SettlementView) => Settlement | null,
    tick: Tick,
  ): void => {
    const next = settlements.map((s) => {
      const record = s.id === id ? by(s) : null;
      return record ? viewOf(record, tick) : s;
    });
    if (next.some((s, i) => s !== settlements[i])) settlements = Object.freeze(next);
  };

  /** Everyone uses and gathers for the step that ends at `tick`. */
  const live = (s: SettlementView, tick: Tick): SettlementView => {
    const hands = handsOf(s.members, tick - stepTicks);
    const stocks = RESOURCES.map((r, i) => {
      const stock = s.stocks[i] as number;
      const { gathered, used } = flowOf(r, stock, hands, shareOf(s, i));
      return stock + gathered - used;
    });
    return viewOf({ ...recordOf(s), stocks: Object.freeze(stocks) }, tick);
  };

  /**
   * Something that answers prayers has come, whoever sent it (M5-38): it has the first of them as its
   * cause, which has the dry spell as its own.
   */
  const tellAnswer = (s: Settlement, report: EventReport): void => {
    const asked = options.prayers?.askedFor(s.id, report.kind) ?? null;
    chronicle.record({ ...report, cause: asked ?? report.cause ?? null });
    options.prayers?.answered(s.id, report.kind);
  };

  /** Rain comes to a settlement: how much it was missed, and the dry spell it eases. */
  const tellOfRain = (s: Settlement, by: Author, tick: Tick): void => {
    const { sky } = s;
    const spell =
      sky.dry === null
        ? undefined
        : chronicle.chronicle.events.find(
            (e) => e.kind === EventKind.DrySpell && e.who[0] === s.id && e.tick === sky.dry,
          );
    tellAnswer(s, {
      ...{ tick, kind: EventKind.Rain, by, at: s.home, who: [s.id] },
      ...{ numbers: [thirstOf(sky)], cause: spell?.id ?? null },
    });
  };

  /** Tells of what has begun: how strong a storm is, how much the rain was missed. */
  const tellOfSky = (s: Settlement, before: Sky, now: Sky, storm: number, tick: Tick): void => {
    const report = { tick, by: Author.Nature, at: s.home, who: [s.id] };
    // While it grows within its first half day it is the same event, which becomes heavier. One that
    // began as part of the storm before it belongs to that event, and is not news when that is older.
    const { ticks } = eventInfo(EventKind.Storm).mergeWithin ?? { ticks: 0 };
    const { storm: since } = now;
    const told =
      since === null
        ? undefined
        : [...chronicle.chronicle.events]
            .reverse()
            .find(
              (e) => e.kind === EventKind.Storm && e.who[0] === s.id && e.tick >= since - ticks,
            );
    if (since !== null && tick - (told?.tick ?? since) <= ticks) {
      chronicle.record({ ...report, kind: EventKind.Storm, numbers: [storm] });
    }
    if (now.dry !== null && before.dry === null) {
      chronicle.record({ ...report, kind: EventKind.DrySpell, numbers: [] });
    }
    const { dry } = before;
    if (dry === null) return;
    // Rain is worth a story when it was missed.
    if (now.rain !== null && before.rain === null) tellOfRain(s, Author.Nature, tick);
    // Many small rains end a spell too, and whoever blamed the god for it hears that (M5-37).
    if (now.dry !== null) return;
    const { events } = chronicle.chronicle;
    const isOurs = (kind: EventKind) => (e: ChronicleEvent) =>
      e.kind === kind && e.who[0] === s.id && e.tick >= dry;
    // Whoever still prays hears of it all the same.
    const isAsked = Boolean(options.prayers?.askedFor(s.id, EventKind.DrySpellOver));
    if (!isAsked && events.some(isOurs(EventKind.Rain))) return;
    const cause = events.find(isOurs(EventKind.DrySpell))?.id ?? null;
    tellAnswer(s, { ...report, kind: EventKind.DrySpellOver, numbers: [], cause });
  };

  /** What it was that has them without wood, for the event that ends it. */
  const woodRoomKg = (id: EntityId): number => {
    const store = settlements.find((s) => s.id === id)?.stores[Resource.Wood];
    return store ? Math.max(0, Math.floor(store.roomKg - store.kg)) : 0;
  };

  const woodGone = ({ id, cold }: Settlement): EventId | null =>
    chronicle.chronicle.events.find(
      (e) => e.kind === EventKind.WoodGone && e.who[0] === id && e.tick === cold?.since,
    )?.id ?? null;

  return {
    get people() {
      return people;
    },
    get settlements() {
      return settlements;
    },
    get homes() {
      return homes();
    },
    get settling() {
      const waiting =
        settlements.length === 0 ? effigies().length > 0 : settlements.some((s) => !s.home);
      if (!waiting) return null;
      return tried && tried.at.size >= effigies().length ? 'noSite' : 'coming';
    },
    setWorld(next) {
      world = next;
      tried = null;
    },
    prepare() {
      if (settlements.length > 0) return;
      makeFounders();
      // The distances to fresh water are worked out at the first question.
      world?.freshWaterDistanceM(0, 0, 1);
    },
    advance(tick) {
      now = tick;
      if (tick % stepTicks !== 0) return null;
      if (settlements.length > 0) {
        settlements = Object.freeze(settlements.map((s) => live(s, tick)));
        for (const s of settlements) {
          if (!s.cold || tick < s.cold.until) continue;
          replace(s.id, (x) => ({ ...recordOf(x), cold: null }), tick);
          tellAnswer(s, {
            ...{ tick, kind: EventKind.WoodFound, by: Author.People, at: s.home, who: [s.id] },
            ...{ numbers: [], cause: woodGone(s) },
          });
        }
      }
      const homeless = settlements.find((s) => !s.home);
      if (!world || (settlements.length > 0 && !homeless)) return null;
      const caller = effigies()[0];
      if (!caller || (!homeless && tick < caller.tick + arrivalTicks)) return null;
      const home = findHome(world, tick);
      if (!home) return null;
      if (homeless) {
        const settled = viewOf(
          { ...recordOf(homeless), home, sky: newSky(tick), cutOff: null, lost: null, cold: null },
          tick,
        );
        settlements = Object.freeze(settlements.map((s) => (s === homeless ? settled : s)));
        tellOfSettling(settled, home, tick);
        return settled;
      }
      arrive(makeFounders(), tick);
      founders = null;
      const members = Object.freeze(people.persons.map((p) => p.id));
      const stocks = Object.freeze(broughtStocks(handsOf(members, tick)));
      const first = viewOf(
        {
          ...{ id: ids.take('settlement'), stage: Stage.Band, home, founded: tick },
          // They came to the god.
          ...{ members, stocks, sky: newSky(tick), dryUntil: null, won: tick, cutOff: null },
          ...{ lost: null, cold: null },
        },
        tick,
      );
      settlements = Object.freeze([first]);
      tellOfSettling(first, home, tick);
      return first;
    },
    begin({ group, home, founded, sky, dryUntil, waterDays, cutOff, lost, cold }) {
      // What they lived through ended at tick 0, like the past of every group.
      const { people: arrived } = arrive(group, 0);
      const members = Object.freeze(arrived.persons.map((p) => p.id));
      const stocks = broughtStocks(handsOf(members, now)).map((units, i) =>
        i === Resource.Water
          ? Math.round(units * waterDays)
          : i === Resource.Wood && cold
            ? 0
            : units,
      );
      const village = viewOf(
        {
          ...{ id: ids.take('settlement'), stage: Stage.Band, home, founded, members },
          ...{ stocks: Object.freeze(stocks), sky, dryUntil, won: null, cutOff },
          ...{ lost, cold },
        },
        now,
      );
      settlements = Object.freeze([village]);
      return village;
    },
    win(id, tick) {
      replace(id, (s) => (s.won === null ? { ...recordOf(s), won: tick } : null), tick);
    },
    openWay(id, tick) {
      const s = settlements.find((x) => x.id === id);
      if (!s?.cutOff) return;
      const { since } = s.cutOff;
      replace(id, (x) => ({ ...recordOf(x), cutOff: null }), tick);
      const cut = chronicle.chronicle.events.find(
        (e) => e.kind === EventKind.WayCut && e.who[0] === id && e.tick === since,
      );
      tellAnswer(s, {
        ...{ tick, kind: EventKind.WayOpened, by: Author.God, at: s.cutOff.at, who: [id] },
        ...{ numbers: [], cause: cut?.id ?? null },
      });
    },
    moveWay(id, way, tick) {
      replace(id, (s) => s.cutOff && { ...recordOf(s), cutOff: { ...s.cutOff, ...way } }, tick);
    },
    moveLost(id, at, tick) {
      replace(id, (s) => s.lost && { ...recordOf(s), lost: { ...s.lost, at } }, tick);
    },
    endLost(id, by, tick) {
      const s = settlements.find((x) => x.id === id);
      if (!s?.lost) return;
      const { person, since } = s.lost;
      replace(id, (x) => ({ ...recordOf(x), lost: null }), tick);
      const missing = chronicle.chronicle.events.find(
        (e) => e.kind === EventKind.WentMissing && e.who[0] === id && e.tick === since,
      );
      tellAnswer(s, {
        ...{ tick, by, at: s.home, who: [id, person], numbers: [], cause: missing?.id ?? null },
        kind: by === Author.God ? EventKind.BroughtHome : EventKind.FoundHome,
      });
    },
    woodRoomKg,
    giveWood(id, gift, tick) {
      const s = settlements.find((x) => x.id === id);
      if (!s) return;
      const { at, lover } = gift;
      // What does not fit is lost.
      const kg = Math.min(gift.kg, woodRoomKg(id));
      const stocks = s.stocks.map((u, i) =>
        i === Resource.Wood ? u + kg * STOCK_UNITS_PER_KG : u,
      );
      replace(id, (x) => ({ ...recordOf(x), stocks: Object.freeze(stocks), cold: null }), tick);
      tellAnswer(s, {
        ...{ tick, kind: EventKind.WoodGiven, by: Author.God, at, who: [id, lover] },
        ...{ numbers: [kg, 1], cause: woodGone(s) },
      });
    },
    weathered(hour, tick) {
      const next = settlements.map((s) => {
        if (!s.home) return s;
        // An hour that was not watched as a whole was an ordinary one, but for the showers.
        const watched = isWatched(s.sky, hour.tick) && hour.places.find((p) => p.id === s.id);
        const here = watched || (isDrySummer(s, hour.tick) ? DRY : ORDINARY);
        const sky = skyAfter(s.sky, here, tick, options.rainAt?.(s.home, tick));
        if (sky === s.sky) return s;
        tellOfSky(s, s.sky, sky, here.storm, tick);
        return viewOf({ ...recordOf(s), sky }, tick);
      });
      if (next.some((s, i) => s !== settlements[i])) settlements = Object.freeze(next);
    },
    rainedOn({ center, radius }, tick) {
      let any = false;
      const next = settlements.map((s) => {
        if (!s.home || !isWithin(s.home, center, radius * PLANET_RADIUS_M)) return s;
        any = true;
        tellOfRain(s, Author.God, tick);
        if (s.sky.rain !== null) return s;
        return viewOf({ ...recordOf(s), sky: Object.freeze({ ...s.sky, rain: tick }) }, tick);
      });
      if (next.some((s, i) => s !== settlements[i])) settlements = Object.freeze(next);
      return any;
    },
    take(id, resource, units) {
      const s = settlements.find((x) => x.id === id);
      if (!s) return 0;
      const taken = Math.min(units, s.stocks[resource] as number);
      const stocks = Object.freeze(s.stocks.map((u, i) => (i === resource ? u - taken : u)));
      const left = viewOf({ ...recordOf(s), stocks }, now);
      settlements = Object.freeze(settlements.map((x) => (x === s ? left : x)));
      return taken;
    },
    recheck() {
      const w = world;
      if (!w) return [];
      const gone: SettlementView[] = [];
      for (const s of settlements) {
        if (!s.home || isHomeDry(w, s.home)) continue;
        const home = findSite(search(w, s), s.home);
        const moved = viewOf(
          { ...recordOf(s), home, sky: newSky(now), cutOff: null, lost: null, cold: null },
          now,
        );
        settlements = Object.freeze(settlements.map((x) => (x === s ? moved : x)));
        gone.push(moved);
      }
      return gone;
    },
    change,
    fade(tick) {
      const find = eventFinder(chronicle.chronicle);
      change((p) => fadeBeliefs(p, find, dayOf(tick)));
    },
    forget(before, tick) {
      const kept = new Set(chronicle.chronicle.events.map((e) => e.id));
      const isGone = (id: EventId): boolean => !kept.has(id);
      change((p) =>
        forgetEvents(
          letBeliefsGo(p, (b) => isGone(b.event), eventFinder(before), dayOf(tick)),
          (id) => !isGone(id),
        ),
      );
    },
  };
}

const isDrySummer = ({ dryUntil }: Settlement, tick: Tick): boolean =>
  dryUntil !== null && tick < dryUntil;

/** What is saved of a settlement. */
export function recordOf(s: Settlement): Settlement {
  const { id, stage, home, founded, members, stocks, sky, dryUntil, won, cutOff, lost, cold } = s;
  return { id, stage, home, founded, members, stocks, sky, dryUntil, won, cutOff, lost, cold };
}
