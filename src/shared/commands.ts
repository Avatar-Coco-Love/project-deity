/**
 * Player/AI intents sent into the sim (`Sim.enqueue(command)`), processed at the start of a tick.
 *
 * Rule: commands are plain JSON-serializable data (no classes, functions, Maps, or three.js
 * objects) so they can be saved, replayed and sent to workers. Discriminated on `type`.
 * Skeletons only; fields will grow as systems are built.
 */

import type { EntityId, SurfacePoint } from './types';

/** The miracles that shape the land (M4-04): one dab of a round brush at the target. */
export type ShapeLandKind = 'raiseLand' | 'lowerLand';

/** True for the miracles of {@link ShapeLandKind} (commands may arrive as untyped JSON). */
export function isShapeLand(kind: unknown): kind is ShapeLandKind {
  return kind === 'raiseLand' || kind === 'lowerLand';
}

/** The miracles that come from the sky (M5-37): a shower over the target, a bolt that strikes it. */
export type SkyMiracleKind = 'rain' | 'lightning';

/** True for the miracles of {@link SkyMiracleKind}. */
export function isSkyMiracle(kind: unknown): kind is SkyMiracleKind {
  return kind === 'rain' || kind === 'lightning';
}

/** Kinds of miracle a god can cast. */
export type MiracleKind = SkyMiracleKind | ShapeLandKind;

/** Raise an effigy at a surface point (M4-02; any non-zero length). */
export interface PlaceEffigyCommand {
  readonly type: 'PlaceEffigy';
  readonly position: SurfacePoint;
}

/** Cast a miracle at a surface point. */
export interface CastMiracleCommand {
  readonly type: 'CastMiracle';
  readonly miracle: MiracleKind;
  readonly target: SurfacePoint;
}

/**
 * Time speeds players get (M5-48), in sim ticks per real second / `SIM_TICKS_PER_SECOND`, slowest
 * first (0 = paused, 1 = a 960 s day, 4 = a 240 s day). 2 and 4 are trial values, set only here. See
 * "Time" in docs/DESIGN.md.
 */
export const PLAYER_TIME_SPEEDS = [0, 1, 2, 4] as const;

/** Besides those, for developer mode and `?speed=` (100 = a 9.6 s day and a 77 s year). */
export const DEVELOPER_TIME_SPEEDS = [10, 100] as const;

/** Every speed the sim takes, slowest first. */
export const TIME_SPEEDS = [...PLAYER_TIME_SPEEDS, ...DEVELOPER_TIME_SPEEDS] as const;

/** One of {@link TIME_SPEEDS}. */
export type TimeSpeed = (typeof TIME_SPEEDS)[number];

/** True if `x` is one of {@link TIME_SPEEDS} (commands may arrive as untyped JSON). */
export function isTimeSpeed(x: unknown): x is TimeSpeed {
  return (TIME_SPEEDS as readonly unknown[]).includes(x);
}

/** Change how fast the world clock runs (0 = pause). Applied at the start of the next tick. */
export interface SetTimeSpeedCommand {
  readonly type: 'SetTimeSpeed';
  readonly speed: TimeSpeed;
}

/** The god's hand takes hold of somebody (M5-58). Time stands still for them until they are set down. */
export interface LiftPersonCommand {
  readonly type: 'LiftPerson';
  readonly person: EntityId;
}

/** The hand sets down whom it holds; `position` null: back where they were, as if nothing had been. */
export interface SetDownPersonCommand {
  readonly type: 'SetDownPerson';
  readonly position: SurfacePoint | null;
}

/**
 * The god's hand pulls up a tree, or lifts one that lies on the ground (M5-59). `tree`: its cell of the
 * plant lattice (`World.treeAt`).
 */
export interface LiftTreeCommand {
  readonly type: 'LiftTree';
  readonly tree: number;
}

/** The hand sets the tree down: at the store of a village it is firewood. `position` as for a person. */
export interface SetDownTreeCommand {
  readonly type: 'SetDownTree';
  readonly position: SurfacePoint | null;
}

/** The player marks somebody, living or dead, as a favourite, or no longer (M5-09). */
export interface SetFavouriteCommand {
  readonly type: 'SetFavourite';
  readonly person: EntityId;
  readonly on: boolean;
}

/** Any command. */
export type Command =
  | PlaceEffigyCommand
  | CastMiracleCommand
  | SetTimeSpeedCommand
  | LiftPersonCommand
  | SetDownPersonCommand
  | LiftTreeCommand
  | SetDownTreeCommand
  | SetFavouriteCommand;

/** The `type` tag of any command. */
export type CommandType = Command['type'];

/** The command variant with tag `T`. */
export type CommandOf<T extends CommandType> = Extract<Command, { type: T }>;
