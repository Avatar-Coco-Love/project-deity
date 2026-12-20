/**
 * The planet worker's message handling, separated from the `self` binding so it is testable in
 * node. Runs `generatePlanet`, posts throttled progress, then the result with its buffers
 * transferred.
 */

import type { GeneratePlanetOptions, PlanetData } from '../world/planet';
import type { PlanetWorkerRequest, PlanetWorkerResponse } from './planetProtocol';

/** Minimum overall-progress step between progress messages (stage changes always post). */
export const PROGRESS_STEP = 0.01;

export interface PlanetHandlerDeps {
  generate(seed: number | string, options: GeneratePlanetOptions): PlanetData;
  transferables(data: PlanetData): ArrayBuffer[];
  now(): number;
}

export type PostFn = (message: PlanetWorkerResponse, transfer?: Transferable[]) => void;

export function handlePlanetRequest(
  req: PlanetWorkerRequest,
  post: PostFn,
  deps: PlanetHandlerDeps,
): void {
  if (req.type !== 'generate') return;
  const { requestId } = req;
  try {
    const t0 = deps.now();
    let lastStage = '';
    let lastOverall = -1;
    const options: GeneratePlanetOptions = {
      onProgress(stage, fraction, overall) {
        if (stage === lastStage && fraction < 1 && overall - lastOverall < PROGRESS_STEP) return;
        lastStage = stage;
        lastOverall = overall;
        post({ type: 'progress', requestId, stage, fraction, overall });
      },
    };
    if (req.gridN !== undefined) options.gridN = req.gridN;
    const data = deps.generate(req.seed, options);
    const ms = deps.now() - t0;
    post({ type: 'done', requestId, data, ms }, deps.transferables(data));
  } catch (err) {
    post({ type: 'error', requestId, message: err instanceof Error ? err.message : String(err) });
  }
}
