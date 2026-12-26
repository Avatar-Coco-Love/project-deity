/**
 * Slow thinking as jobs (M5-04): a question is asked ahead of time and its answer used at a fixed
 * tick, so that a worker can take over the work without changing any outcome (M5-42). See
 * docs/ARCHITECTURE.md, "Where people think".
 */

import type { SurfacePoint } from '../../shared/types';
import { type PathRequest, findPath } from './path';
import type { Walk } from './walk';

/** Every kind of question; more come with the choice of jobs. */
export type ThoughtRequest = PathRequest;

export interface PathAnswer {
  readonly kind: 'path';
  /** Null: no way leads there. */
  readonly path: readonly SurfacePoint[] | null;
  readonly by?: Walk['by'];
}
export type ThoughtAnswer = PathAnswer;

/** The answer: a pure function of the request, in whatever thread. */
export function think(request: ThoughtRequest): ThoughtAnswer {
  return { kind: 'path', path: null, ...findPath(request) };
}

export interface Thinker {
  ask(request: ThoughtRequest): void;
  /**
   * The answer, or undefined while it is not there: the sim then waits for it. So a thinker whose
   * worker has failed has to answer in some other way.
   */
  answer(id: string): ThoughtAnswer | undefined;
  /** Nobody needs the answer (any more). */
  forget(id: string): void;
}

/** Thinks at once, in the thread it is asked in. `work` is {@link think}, or measures it. */
export function createThinker(work: typeof think = think): Thinker {
  const answers = new Map<string, ThoughtAnswer>();
  return {
    ask: (request) => void answers.set(request.id, work(request)),
    answer: (id) => answers.get(id),
    forget: (id) => void answers.delete(id),
  };
}
