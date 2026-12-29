/**
 * What a saved world holds (M4-05), how it is taken from the running sim and how one from storage
 * is checked. Pure, no DOM. See docs/ARCHITECTURE.md, "Save system".
 */

import { type TimeSpeed, isTimeSpeed } from '../../shared/commands';
import { MAX_SEED_LENGTH } from '../../shared/seed';
import { type EntityId, type Tick, entityId } from '../../shared/types';
import { PLANET_GEN_VERSION, PLANET_GROUND_VERSION } from '../../world/planet';
import {
  TERRAIN_EDIT_STRIDE,
  packTerrainEdits,
  terrainEditList,
  unpackTerrainEdits,
} from '../../world/terrainEdits';
import {
  type Chronicle,
  type EventPart,
  type PackedChronicle,
  eventInfo,
  packChronicle,
  readChronicle,
} from '../chronicle';
import { type Effigy, effigyList } from '../effigies';
import { FAITH_UNITS, effigyCost } from '../faith';
import { FOG_GRID_N, FOG_HIDDEN, FOG_REVEALED, createFogGrid, fogCellCount } from '../fog';
import { type IdCounters, readIds } from '../ids';
import { SHAPE_LAND, type Scorch, type Shower, readScorches, readShowers } from '../miracles';
import { type Whereabouts, readWhereabouts } from '../movement';
import {
  type People,
  type SavedPeople,
  packBeliefs,
  readBeliefs,
  readFavourites,
  readPeople,
  withBeliefs,
  withoutBeliefs,
} from '../people';
import { type Rank, type WorldRules, isRank, readRules } from '../rank';
import { GUIDE_STEPS, type Guidance, NEW_GUIDANCE, readGuidance } from '../../shared/guidance';
import { type Settlement, readSettlements, recordOf } from '../settlements';
import { type Trees, readTrees } from '../trees';
import { type SavedPrayer, type Worship, readPrayers, readWorships } from '../worship';
import { DEFAULT_WEATHER_PARAMS } from '../weather/params';
import { REPORT_DELAY_TICKS, type WeatherMemory } from '../weather/report';
import { TICKS_PER_HOUR } from '../clock';
import { type SimOptions, type SimView, createSim } from '../sim';
import { type RawSave, SAVE_VERSION, migrateSave } from './migrations';

/** Where the player was looking: view state beside the sim's, never needed to resume. */
export interface SavedCamera {
  /** The point looked at, radians. */
  readonly lat: number;
  readonly lon: number;
  /** Planet radii: 1 + the camera's range to that point. */
  readonly distance: number;
  /** Radians, 0 = north. */
  readonly heading: number;
  /** The player's own tilt, on top of the one of that height (radians). None: that alone. */
  readonly lean?: number;
}

/** A saved world of version {@link SAVE_VERSION}: plain data and typed arrays. */
export interface SaveData {
  readonly version: number;
  readonly seed: number | string;
  /** `PLANET_GEN_VERSION` of the planet it was played on. */
  readonly planetGenVersion: number;
  readonly tick: Tick;
  readonly timeSpeed: TimeSpeed;
  /** `FaithView.units`. */
  readonly faithUnits: number;
  readonly effigies: readonly Effigy[];
  /** `FogView` without its version, which only counts changes. */
  readonly fog: { readonly n: number; readonly cells: Uint8Array };
  /** `packTerrainEdits(SimView.terrainEdits)`. */
  readonly terrainEdits: Float64Array;
  /** Since version 2 (M5-03). */
  readonly people: SavedPeople;
  readonly settlements: readonly Settlement[];
  /** Since version 3 (M5-04): the walks under way and the thoughts still open. */
  readonly whereabouts: readonly Whereabouts[];
  /** Since version 5 (M5-32): `packChronicle(SimView.chronicle)`, and `SimView.nextIds`. */
  readonly chronicle: PackedChronicle;
  readonly nextIds: IdCounters;
  /** Since version 6 (M5-33): `packBeliefs(SimView.people)`, which `people` here are without. */
  readonly beliefs: Int32Array;
  /**
   * Since version 7 (M5-36): what the weather goes on from, `SimView.weatherMemory`; null: it begins
   * anew.
   */
  readonly weather: WeatherMemory | null;
  /** Since version 8 (M5-37): `SimView.showers` and `SimView.scorches`. */
  readonly showers: readonly Shower[];
  readonly scorches: readonly Scorch[];
  /** Since version 9 (M5-38): `SimView.worships`, and `SimView.prayers` without what their events say. */
  readonly worships: readonly Worship[];
  readonly prayers: readonly SavedPrayer[];
  /** Since version 10 (M5-39): the highest rank reached, and what the world was made with. */
  readonly rank: Rank;
  readonly rules: WorldRules;
  /**
   * Since version 11 (M5-40): `SimView.believer`; with it `Settlement.won` and `cutOff`, and effigies of
   * level 0, which are of straw.
   */
  readonly believer: EntityId | null;
  /**
   * Since version 12 (M5-45): what the player was told of the first minutes; like the camera beside
   * the sim's state. Version 13 (M5-58) added `Settlement.lost`. Whom the god's hand holds is not
   * there: in `whereabouts` they stand where they were.
   */
  readonly guidance: Guidance;
  /** Since version 14 (M5-59), with `Settlement.cold`: the trees the hand has pulled up. */
  readonly trees: Trees;
  /** Since version 15 (M5-09): `SimView.favourites`. */
  readonly favourites: readonly EntityId[];
  readonly camera?: SavedCamera;
}

/** What a save is taken from. `view` is an immutable snapshot, so always one whole tick. */
export interface SaveSource {
  readonly view: SimView;
  readonly camera: SavedCamera | null;
  /** None: a player who has yet to be told anything. */
  readonly guidance?: Guidance;
}

/** Whether saves of both would be the same. Compares references and a few numbers: free. */
export function sameSave(a: SaveSource, b: SaveSource): boolean {
  const { view: v, camera: c } = a;
  const { view: w, camera: d } = b;
  return (
    v.seed === w.seed &&
    v.tick === w.tick &&
    v.timeSpeed === w.timeSpeed &&
    v.faith.units === w.faith.units &&
    v.effigies === w.effigies &&
    v.fog === w.fog &&
    v.terrainEdits === w.terrainEdits &&
    v.showers === w.showers &&
    v.scorches === w.scorches &&
    v.worships === w.worships &&
    v.prayers === w.prayers &&
    v.rank === w.rank &&
    v.rules === w.rules &&
    v.believer === w.believer &&
    v.favourites === w.favourites &&
    v.people === w.people &&
    v.settlements === w.settlements &&
    v.trees === w.trees &&
    v.weatherMemory === w.weatherMemory &&
    v.whereabouts === w.whereabouts &&
    v.chronicle === w.chronicle &&
    v.nextIds === w.nextIds &&
    (a.guidance ?? NEW_GUIDANCE) === (b.guidance ?? NEW_GUIDANCE) &&
    c?.lat === d?.lat &&
    c?.lon === d?.lon &&
    c?.distance === d?.distance &&
    c?.heading === d?.heading &&
    c?.lean === d?.lean
  );
}

/** The save of a moment of the game. It shares the view's (immutable) arrays. */
export function captureSave({ view, camera, guidance = NEW_GUIDANCE }: SaveSource): SaveData {
  if (!view.fog) throw new RangeError('a world without fog of war is not saved');
  return {
    version: SAVE_VERSION,
    seed: view.seed,
    planetGenVersion: PLANET_GEN_VERSION,
    tick: view.tick,
    timeSpeed: view.timeSpeed,
    faithUnits: view.faith.units,
    effigies: view.effigies,
    fog: { n: view.fog.n, cells: view.fog.cells },
    terrainEdits: packTerrainEdits(view.terrainEdits),
    people: withoutBeliefs(view.people),
    settlements: view.settlements.map(recordOf),
    whereabouts: view.whereabouts,
    chronicle: packChronicle(view.chronicle),
    nextIds: view.nextIds,
    beliefs: packBeliefs(view.people),
    weather: view.weatherMemory,
    showers: view.showers,
    scorches: view.scorches,
    worships: view.worships,
    prayers: view.prayers.map(({ event, until }) => ({ event, until })),
    rank: view.rank,
    rules: view.rules,
    believer: view.believer,
    trees: view.trees,
    favourites: view.favourites,
    guidance,
    ...(camera ? { camera } : {}),
  };
}

/** The save of a world nobody has seen yet: loading it plays the opening. */
export function newWorldSave(seed: number | string): SaveData {
  return captureSave({ view: createSim({ seed, fog: createFogGrid() }).getView(), camera: null });
}

/** Whether the opening of this world is still to come (see {@link newWorldSave}). */
export function isUnopened(save: SaveData): boolean {
  return save.effigies.length === 0 && save.fog.cells.every((c) => c === FOG_HIDDEN);
}

/**
 * Whether a world saved on this planet version finds other ground and water now: its effigies are
 * checked and the player is told. Changes that only add to the planet pass unnoticed.
 */
export function isGroundRemade(planetGenVersion: number): boolean {
  return planetGenVersion < PLANET_GROUND_VERSION;
}

/** The options that make a sim go on from `save`. */
export function savedSimOptions(save: SaveData): SimOptions {
  const chronicle = readChronicle(save.chronicle, save.tick);
  const beliefs = readBeliefs(save.beliefs, save.people, chronicle, save.tick);
  // Without an effigy there is no income, so there is always enough for the first one.
  const least = save.effigies.length > 0 ? 0 : effigyCost(0) * FAITH_UNITS;
  return {
    seed: save.seed,
    startTick: save.tick,
    timeSpeed: save.timeSpeed,
    fog: createFogGrid(save.fog.n, save.fog.cells),
    faithUnits: Math.max(least, save.faithUnits),
    effigies: save.effigies,
    terrainEdits: unpackTerrainEdits(save.terrainEdits),
    people: withBeliefs(save.people, beliefs),
    settlements: save.settlements,
    whereabouts: save.whereabouts,
    chronicle,
    nextIds: save.nextIds,
    weatherMemory: save.weather,
    showers: save.showers,
    scorches: save.scorches,
    worships: save.worships,
    prayers: save.prayers,
    rank: save.rank,
    rules: save.rules,
    believer: save.believer,
    trees: save.trees,
    favourites: save.favourites,
  };
}

/**
 * The time speed to go on at: as saved, but not faster than 1x. Whoever comes back first looks
 * around, and a minute of that is a quarter of a day of the world at 4x and six days at 100x.
 */
export function resumeSpeed(saved: TimeSpeed): TimeSpeed {
  return saved > 1 ? 1 : saved;
}

export type SaveReading =
  | { readonly kind: 'ok'; readonly save: SaveData }
  /** Written by a later version of the game. */
  | { readonly kind: 'newer' }
  | { readonly kind: 'unreadable'; readonly why: string };

/** Far more than anyone can reach, and still exact with fractions of a tick. */
const MAX_TICK = 1e12;
const MAX_FAITH_UNITS = 1e15;
/** More effigies than fit on the planet at their least spacing. */
const MAX_EFFIGIES = 100_000;
/** Smallest radius (radians, ~1 m) and largest height (metres) believed of an edit. */
const MIN_EDIT_RADIUS = 1.6e-4;
const MAX_EDIT_METRES = 1e6;

const isObject = (x: unknown): x is RawSave => typeof x === 'object' && x !== null;

function fail(what: string): never {
  throw new RangeError(what);
}

function whole(x: unknown, min: number, max: number, what: string): number {
  return typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : fail(what);
}

function readSeed(x: unknown): number | string {
  if (typeof x === 'string') return x !== '' && x.length <= MAX_SEED_LENGTH ? x : fail('seed');
  return whole(x, 0, Number.MAX_SAFE_INTEGER, 'seed');
}

function readEffigies(x: unknown, tick: Tick): readonly Effigy[] {
  if (!Array.isArray(x) || x.length > MAX_EFFIGIES) return fail('effigies');
  const list = effigyList(x as Effigy[]);
  return list.every((e) => e.tick <= tick) ? list : fail('effigy from the future');
}

function readFog(x: unknown): SaveData['fog'] {
  if (!isObject(x)) return fail('fog');
  const { n, cells } = x;
  const ok =
    n === FOG_GRID_N &&
    cells instanceof Uint8Array &&
    cells.length === fogCellCount(n) &&
    cells.every((c) => c === FOG_HIDDEN || c === FOG_REVEALED);
  return ok ? { n, cells } : fail('fog');
}

function readEdits(x: unknown): Float64Array {
  const ok =
    x instanceof Float64Array &&
    x.length % TERRAIN_EDIT_STRIDE === 0 &&
    x.length <= SHAPE_LAND.maxEdits * TERRAIN_EDIT_STRIDE;
  if (!ok) return fail('terrain edits');
  const list = terrainEditList(unpackTerrainEdits(x));
  const believable = list.every(
    (e) => e.radius >= MIN_EDIT_RADIUS && Math.abs(e.metres) <= MAX_EDIT_METRES,
  );
  return believable ? x : fail('terrain edits');
}

/** Events may speak of what is gone, but not of what is still to come: it would be mistaken for it. */
function checkNames({ events }: Chronicle, { persons }: People, nextIds: IdCounters): void {
  for (const { kind, who } of events) {
    const parts = eventInfo(kind).who;
    if (who.some((id, i) => id !== null && id >= nextIds[(parts[i] as EventPart).is])) {
      fail('event about someone to come');
    }
  }
  if (persons.some((p) => p.beliefs.some((b) => b.from !== null && b.from >= nextIds.person))) {
    fail('told by someone to come');
  }
}

/**
 * Any fault only loses the weather, not the world: it begins anew. So does one that is too old, as
 * after some time without a weather; that of a sim is never older than an hour and its report.
 */
function readWeather(x: unknown, now: Tick): WeatherMemory | null {
  if (!isObject(x)) return null;
  const { tick, cells } = x;
  const { gridN } = DEFAULT_WEATHER_PARAMS;
  const isRecent =
    typeof tick === 'number' &&
    Number.isInteger(tick) &&
    tick >= 0 &&
    tick <= now &&
    now - tick <= TICKS_PER_HOUR + REPORT_DELAY_TICKS;
  if (!isRecent) return null;
  if (cells === null) return { tick, cells };
  const fits =
    cells instanceof Int16Array &&
    cells.length === 2 * 6 * gridN * gridN &&
    tick % TICKS_PER_HOUR === 0;
  return fits ? { tick, cells } : null;
}

/** Any fault only loses the view, not the world. */
function readCamera(x: unknown): SavedCamera | null {
  if (!isObject(x)) return null;
  const { lat, lon, distance, heading, lean } = x;
  const within = (v: unknown, min: number, max: number): v is number =>
    typeof v === 'number' && v >= min && v <= max;
  return within(lat, -Math.PI / 2, Math.PI / 2) &&
    within(lon, -4, 4) &&
    within(distance, 1, 100) &&
    within(heading, -4, 4) &&
    (lean === undefined || within(lean, -2, 2))
    ? { lat, lon, distance, heading, ...(lean !== undefined && { lean }) }
    : null;
}

/**
 * Checks everything about a save from storage, whatever it is, and brings it up to
 * {@link SAVE_VERSION}. Never throws.
 */
export function readSave(raw: unknown): SaveReading {
  try {
    if (!isObject(raw)) return fail('not a save');
    const version = whole(raw['version'], 1, Number.MAX_SAFE_INTEGER, 'version');
    if (version > SAVE_VERSION) return { kind: 'newer' };
    const s = migrateSave(raw);
    const planetGenVersion = whole(
      s['planetGenVersion'],
      1,
      Number.MAX_SAFE_INTEGER,
      'planet version',
    );
    // Going back to an older planet could cost effigies that the newer game would still have.
    if (planetGenVersion > PLANET_GEN_VERSION) return { kind: 'newer' };
    const tick = whole(s['tick'], 0, MAX_TICK, 'tick');
    const timeSpeed = s['timeSpeed'];
    const camera = readCamera(s['camera']);
    const chronicle = readChronicle(s['chronicle'], tick);
    // Missing is a fault, not the default of `readPeople`.
    const people = readPeople(s['people'], tick, chronicle, s['beliefs'] ?? null);
    const effigies = readEffigies(s['effigies'], tick);
    const settlements = readSettlements(s['settlements'], people, tick);
    const nextIds = readIds(s['nextIds'], { effigies, settlements, people });
    checkNames(chronicle, people, nextIds);
    const scorches = readScorches(s['scorches'], tick);
    if (scorches.some((x) => x.house !== null && x.house >= nextIds.house)) {
      fail('lightning at a house to come');
    }
    return {
      kind: 'ok',
      save: {
        version: SAVE_VERSION,
        seed: readSeed(s['seed']),
        planetGenVersion,
        tick,
        timeSpeed: isTimeSpeed(timeSpeed) ? timeSpeed : fail('time speed'),
        faithUnits: whole(s['faithUnits'], 0, MAX_FAITH_UNITS, 'faith'),
        effigies,
        fog: readFog(s['fog']),
        terrainEdits: readEdits(s['terrainEdits']),
        people: withoutBeliefs(people),
        settlements,
        whereabouts: readWhereabouts(s['whereabouts'], people, tick),
        chronicle: packChronicle(chronicle),
        nextIds,
        beliefs: packBeliefs(people),
        weather: readWeather(s['weather'], tick),
        showers: readShowers(s['showers'], tick),
        scorches,
        worships: readWorships(s['worships'], tick, (id) => settlements.some((x) => x.id === id)),
        prayers: readPrayers(s['prayers'], chronicle, tick).map(({ event, until }) => ({
          event,
          until,
        })),
        rank: isRank(s['rank']) ? s['rank'] : fail('rank'),
        rules: readRules(s['rules']),
        believer:
          s['believer'] === null
            ? null
            : entityId(whole(s['believer'], 1, nextIds.person - 1, 'believer')),
        trees: readTrees(s['trees']),
        favourites: readFavourites(s['favourites'], people),
        // Not worth a world: whoever comes back to it has begun it.
        guidance: readGuidance(s['guidance']) ?? { done: GUIDE_STEPS, isWonSeen: false },
        ...(camera ? { camera } : {}),
      },
    };
  } catch (err) {
    return { kind: 'unreadable', why: err instanceof Error ? err.message : String(err) };
  }
}
