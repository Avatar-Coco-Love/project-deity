/** Where a person is and goes (M5-04): plain data, saved, and its check. */

import { type EntityId, type SurfacePoint, type Tick, entityId } from '../../shared/types';
import type { People } from '../people';
import type { GroundWindow } from './ground';
import { THINK } from './params';
import type { ThoughtRequest } from './thinker';
import type { Walk } from './walk';

/** A question that is open: the next walk, which begins at `due`. */
export interface Thought {
  /** The tick the answer takes effect at, one of the person's own. */
  readonly due: Tick;
  readonly request: ThoughtRequest;
  /** Of the walk that comes of it. */
  readonly speed: number;
  readonly faces: SurfacePoint | null;
}

export interface Whereabouts {
  /** The person. */
  readonly id: EntityId;
  /** Where they are at any tick (`walkPose`); whoever has arrived stands at the end of it. */
  readonly walk: Walk;
  /** What they look at once they stand there; null: the way they came. */
  readonly faces: SurfacePoint | null;
  readonly thought: Thought | null;
}

/** Whether `tick` is one of those at which this person is stepped. */
export function isStepOf(id: number, tick: Tick): boolean {
  return (tick + id) % THINK.stepTicks === 0;
}

/** The name of a request, never used twice: a person has one thought due at a time. */
export const thoughtId = (person: EntityId, due: Tick): string => `${person}@${due}`;

/** Far more than any walk needs. */
const MAX_POINTS = 1000;
const MAX_CELLS = 1000;
const MAX_SPEED = 100;
/** No thought is asked for longer ahead (ticks). */
const MAX_AHEAD = 100_000;

function fail(what: string): never {
  throw new RangeError(what);
}

type Raw = Readonly<Record<string, unknown>>;
const object = (x: unknown, what: string): Raw =>
  typeof x === 'object' && x !== null ? (x as Raw) : fail(what);

function whole(x: unknown, min: number, max: number, what: string): number {
  return typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : fail(what);
}

function readPoint(raw: unknown, what: string): SurfacePoint {
  const { x, y, z } = object(raw, what);
  const ok =
    typeof x === 'number' &&
    typeof y === 'number' &&
    typeof z === 'number' &&
    Math.abs(Math.hypot(x, y, z) - 1) < 1e-6;
  return ok ? Object.freeze({ x, y, z }) : fail(what);
}

function readSpeed(x: unknown): number {
  return typeof x === 'number' && x > 0 && x <= MAX_SPEED ? x : fail('speed');
}

function readWalk(raw: unknown, now: Tick): Walk {
  const w = object(raw, 'walk');
  const path = w['path'];
  if (!Array.isArray(path) || path.length < 1 || path.length > MAX_POINTS) return fail('path');
  const by = w['by'];
  if (by !== undefined && by !== 'climb' && by !== 'escape') return fail('walk');
  return Object.freeze({
    ...(by && { by }),
    path: Object.freeze(Array.from(path as unknown[], (p) => readPoint(p, 'path'))),
    startTick: whole(w['startTick'], 0, now, 'start of a walk'),
    speed: readSpeed(w['speed']),
  });
}

function readWindow(raw: unknown): GroundWindow {
  const g = object(raw, 'ground');
  const width = whole(g['width'], 1, MAX_CELLS, 'ground');
  const height = whole(g['height'], 1, MAX_CELLS, 'ground');
  const cells = g['cells'];
  if (!(cells instanceof Uint8Array) || cells.length !== width * height) return fail('ground');
  return Object.freeze({
    middle: readPoint(g['middle'], 'ground'),
    east0: whole(g['east0'], -MAX_CELLS, MAX_CELLS, 'ground'),
    north0: whole(g['north0'], -MAX_CELLS, MAX_CELLS, 'ground'),
    width,
    height,
    cells,
  });
}

function readThought(raw: unknown, id: EntityId, now: Tick): Thought | null {
  if (raw === null) return null;
  const t = object(raw, 'thought');
  const due = whole(t['due'], now + 1, now + MAX_AHEAD, 'thought');
  const r = object(t['request'], 'request');
  // Else it would be answered at a tick at which nobody listens.
  if (!isStepOf(id, due) || r['kind'] !== 'path' || r['id'] !== thoughtId(id, due)) {
    return fail('request');
  }
  return Object.freeze({
    due,
    request: Object.freeze({
      kind: 'path' as const,
      id: thoughtId(id, due),
      from: readPoint(r['from'], 'request'),
      to: readPoint(r['to'], 'request'),
      ground: readWindow(r['ground']),
    }),
    speed: readSpeed(t['speed']),
    faces: t['faces'] === null ? null : readPoint(t['faces'], 'faces'),
  });
}

/**
 * Checked, frozen copy of what a save holds, for `readSave`; throws on the first fault. Living
 * persons without an entry are fine: they get a place at the next step.
 */
export function readWhereabouts(raw: unknown, people: People, now: Tick): readonly Whereabouts[] {
  if (!Array.isArray(raw) || raw.length > people.persons.length) return fail('whereabouts');
  const living = new Set<number>(people.persons.map((p) => p.id));
  return Object.freeze(
    Array.from(raw as unknown[], (item): Whereabouts => {
      const w = object(item, 'whereabouts');
      const id = whole(w['id'], 1, Number.MAX_SAFE_INTEGER, 'whereabouts');
      if (!living.delete(id)) return fail('whereabouts of nobody, or twice');
      return Object.freeze({
        id: entityId(id),
        walk: readWalk(w['walk'], now),
        faces: w['faces'] === null ? null : readPoint(w['faces'], 'faces'),
        thought: readThought(w['thought'], entityId(id), now),
      });
    }),
  );
}
