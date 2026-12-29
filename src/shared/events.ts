/**
 * Facts emitted by the sim after it advances (`Sim.on(type, handler)`); render and UI react to them.
 *
 * Rule: events are plain JSON-serializable data (no classes, functions, Maps, or three.js
 * objects) so they can be logged, replayed and posted across workers. Discriminated on `type`.
 * Skeletons only; fields will grow as systems are built.
 */

import type { ChronicleEvent, EventId, Reading } from './chronicle';
import type { Command, TimeSpeed } from './commands';
import type { Rank } from './rank';
import type { EntityId, SurfacePoint, Tick } from './types';

/** An effigy finished construction. */
export interface EffigyBuiltEvent {
  readonly type: 'EffigyBuilt';
  readonly effigyId: EntityId;
  readonly position: SurfacePoint;
  readonly tick: Tick;
}

/** Fog of war was lifted around a point. */
export interface FogRevealedEvent {
  readonly type: 'FogRevealed';
  readonly center: SurfacePoint;
  /** Angular (great-circle) radius in radians. */
  readonly radius: number;
  readonly tick: Tick;
}

/** A group of people found a place to live (M5-03): the first to come, or one that had lost its home. */
export interface PeopleSettledEvent {
  readonly type: 'PeopleSettled';
  readonly settlementId: EntityId;
  /** Unit direction of the middle of the settlement. */
  readonly position: SurfacePoint;
  /** How many they are. */
  readonly count: number;
  /** False for a group that had lived elsewhere before. */
  readonly newcomers: boolean;
  readonly tick: Tick;
}

/** The god's power led to a higher rank (M5-39). Once per rank and world: a rank is never lost. */
export interface RankRoseEvent {
  readonly type: 'RankRose';
  readonly rank: Rank;
  readonly tick: Tick;
}

/** A village believes in the god for the first time (M5-40): it is theirs from now on. */
export interface VillageWonEvent {
  readonly type: 'VillageWon';
  readonly settlementId: EntityId;
  readonly tick: Tick;
}

/** The god raised or lowered land (M4-04): one dab of the brush. */
export interface TerrainEditedEvent {
  readonly type: 'TerrainEdited';
  /** Unit direction. */
  readonly center: SurfacePoint;
  /** Angular (great-circle) radius in radians: nothing farther away changed. */
  readonly radius: number;
  /** Height the dab adds at the centre (negative = lowered); near water the ground moves less. */
  readonly metres: number;
  readonly tick: Tick;
}

/**
 * Lightning struck (M5-37). It does not say whether it came with a storm or from the god: nobody who
 * sees it can tell.
 */
export interface LightningStruckEvent {
  readonly type: 'LightningStruck';
  /** Unit direction. */
  readonly at: SurfacePoint;
  /** The house whose hut it hit, or null. */
  readonly house: EntityId | null;
  readonly tick: Tick;
}

/**
 * Why the sim refused a command (M4-02):
 * - `invalid`: malformed (no direction);
 * - `notReady`: the planet is not generated yet;
 * - `fog`: outside the revealed ground;
 * - `ocean`, `lake`, `river`: under water;
 * - `steep`: the ground is too steep;
 * - `occupied`: too close to an effigy or a settlement;
 * - `noEffigy`: no effigy stands yet (M4-04, miracles);
 * - `limit`: the land there cannot be raised or lowered any further (M4-04), or a shower is over it
 *   already (M5-37);
 * - `full`: the world holds as many terrain edits, or showers, as it can;
 * - `faith`: the place is good, but it costs more faith than there is (M4-03).
 */
export type CommandRejectionReason =
  | 'invalid'
  | 'notReady'
  | 'fog'
  | 'ocean'
  | 'lake'
  | 'river'
  | 'steep'
  | 'occupied'
  | 'noEffigy'
  | 'rank'
  | 'limit'
  | 'full'
  | 'faith'
  /** They are nowhere to be seen (M5-58). */
  | 'gone'
  /** Too far from their home, or nobody finds the way there from that place (M5-58). */
  | 'far'
  | 'cutOff';

/**
 * Something happened that people could still tell tomorrow (M5-32), for notices and effects. Not
 * sent again when a later report is added to the event, nor for the past that a group arrives with.
 */
export interface EventRecordedEvent {
  readonly type: 'EventRecorded';
  readonly event: ChronicleEvent;
}

/** One person told another of an event (M5-34): what they believe about it is in their records. */
export interface StoryToldEvent {
  readonly type: 'StoryTold';
  readonly teller: EntityId;
  readonly listener: EntityId;
  readonly event: EventId;
  /** What the teller believes. */
  readonly reading: Reading;
  /**
   * What came of it: `new` = the listener had no belief about it, `turned` = changed their mind,
   * `surer` = believed the same, `unmoved` = nothing, `doubted` = they do not trust the teller.
   */
  readonly heard: 'new' | 'turned' | 'surer' | 'unmoved' | 'doubted';
  readonly tick: Tick;
}

/** A command was refused; it changed nothing. */
export interface CommandRejectedEvent {
  readonly type: 'CommandRejected';
  readonly command: Command;
  readonly reason: CommandRejectionReason;
  readonly tick: Tick;
}

/** A new solar day started at longitude 0 (the tick is the first tick of the day). */
export interface DayStartedEvent {
  readonly type: 'DayStarted';
  /** 0-based day index since tick 0 (`WorldClock.dayIndex`). */
  readonly day: number;
  readonly tick: Tick;
}

/** The northern-hemisphere season changed (`sim/clock` `Season` id: Spring 0 .. Winter 3). */
export interface SeasonChangedEvent {
  readonly type: 'SeasonChanged';
  readonly season: 0 | 1 | 2 | 3;
  /** 0-based year of the tick (`WorldClock.year`). */
  readonly year: number;
  readonly tick: Tick;
}

/** The time speed changed (a `SetTimeSpeed` command was applied); 0 = paused. */
export interface TimeSpeedChangedEvent {
  readonly type: 'TimeSpeedChanged';
  readonly speed: TimeSpeed;
  readonly previous: TimeSpeed;
  readonly tick: Tick;
}

/**
 * A storm system became strong (M2-10 weather): its storm intensity at the center reached the
 * start threshold. `stormId` is unique per world (the storm's spawn slot).
 */
export interface StormStartedEvent {
  readonly type: 'StormStarted';
  readonly stormId: number;
  readonly position: SurfacePoint;
  /** Storm intensity at the center, 0..1. */
  readonly intensity: number;
  /** Tick of the weather step that detected it. */
  readonly tick: Tick;
}

/** A storm weakened below the end threshold or dissipated (M2-10). */
export interface StormEndedEvent {
  readonly type: 'StormEnded';
  readonly stormId: number;
  readonly position: SurfacePoint;
  readonly tick: Tick;
}

/** Snow started falling over an area where none was falling (M2-10; weather-cell center). */
export interface SnowfallStartedEvent {
  readonly type: 'SnowfallStarted';
  readonly position: SurfacePoint;
  readonly tick: Tick;
}

/** A drought began over a normally watered land area (M2-10; weather-cell center). */
export interface DroughtStartedEvent {
  readonly type: 'DroughtStarted';
  readonly position: SurfacePoint;
  readonly tick: Tick;
}

/** A river stretch started flooding (M2-10; the planet-grid cell at its downstream end). */
export interface FloodStartedEvent {
  readonly type: 'FloodStarted';
  readonly position: SurfacePoint;
  /** Flow relative to the annual mean (the river's flow factor). */
  readonly flowFactor: number;
  readonly tick: Tick;
}

/** Weather events (M2-10), a subset of {@link GameEvent}. */
export type WeatherEvent =
  | StormStartedEvent
  | StormEndedEvent
  | SnowfallStartedEvent
  | DroughtStartedEvent
  | FloodStartedEvent;

/** Any game event. */
export type GameEvent =
  | EffigyBuiltEvent
  | FogRevealedEvent
  | PeopleSettledEvent
  | RankRoseEvent
  | VillageWonEvent
  | TerrainEditedEvent
  | LightningStruckEvent
  | EventRecordedEvent
  | StoryToldEvent
  | CommandRejectedEvent
  | DayStartedEvent
  | SeasonChangedEvent
  | TimeSpeedChangedEvent
  | WeatherEvent;

/** The `type` tag of any event. */
export type GameEventType = GameEvent['type'];

/** The event variant with tag `T`. */
export type EventOf<T extends GameEventType> = Extract<GameEvent, { type: T }>;

/** Handler for events of type `T`, as passed to `Sim.on(type, handler)`. */
export type EventHandler<T extends GameEventType> = (event: EventOf<T>) => void;
