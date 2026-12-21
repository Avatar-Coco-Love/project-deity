/** Coasts (M3-02): see docs/ARCHITECTURE.md, "Coasts". */
export { COAST_PRIORITY, classifyCoast, type CoastInputs } from './classify';
export {
  computeCoasts,
  oceanMask,
  shapeShelf,
  seasonalWaveExposure,
  waveExposure,
  type CoastFieldInputs,
  type CoastResult,
} from './computeCoasts';
export { COAST_NAMES, CoastType, DEFAULT_COAST_PARAMS, type CoastParams } from './params';
