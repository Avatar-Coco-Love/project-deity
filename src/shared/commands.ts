/**
 * Player/AI intents sent into the sim (`Sim.enqueue(command)`), processed at the start of a tick.
 *
 * Rule: commands are plain JSON-serializable data (no classes, functions, Maps, or three.js
 * objects) so they can be saved, replayed and sent to workers. Discriminated on `type`.
 * Skeletons only; fields will grow as systems are built.
 */

import type { SurfacePoint } from './types';

/** Kinds of miracle a god can cast. Placeholder set. */
export type MiracleKind = 'rain' | 'raiseLand';

/** Ask followers to raise an effigy at a surface point. */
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

/** Any command. */
export type Command = PlaceEffigyCommand | CastMiracleCommand;

/** The `type` tag of any command. */
export type CommandType = Command['type'];

/** The command variant with tag `T`. */
export type CommandOf<T extends CommandType> = Extract<Command, { type: T }>;
