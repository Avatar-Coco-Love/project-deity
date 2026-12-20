/**
 * Facts emitted by the sim after it advances (`Sim.on(type, handler)`); render and UI react to them.
 *
 * Rule: events are plain JSON-serializable data (no classes, functions, Maps, or three.js
 * objects) so they can be logged, replayed and posted across workers. Discriminated on `type`.
 * Skeletons only; fields will grow as systems are built.
 */

import type { TimeSpeed } from './commands';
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

/** Any game event. */
export type GameEvent =
  | EffigyBuiltEvent
  | FogRevealedEvent
  | DayStartedEvent
  | SeasonChangedEvent
  | TimeSpeedChangedEvent;

/** The `type` tag of any event. */
export type GameEventType = GameEvent['type'];

/** The event variant with tag `T`. */
export type EventOf<T extends GameEventType> = Extract<GameEvent, { type: T }>;

/** Handler for events of type `T`, as passed to `Sim.on(type, handler)`. */
export type EventHandler<T extends GameEventType> = (event: EventOf<T>) => void;
