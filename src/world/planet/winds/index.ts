/** Pressure-driven winds and monsoons (M3-15): see docs/ARCHITECTURE.md, "Winds". */
export { computeWinds, type WindsResult } from './computeWinds';
export {
  coarseLandFraction,
  landSeaContrast,
  smoothLatLon,
  solvePressureWinds,
  windsGridShape,
  zonalPressure,
  type CoarseWinds,
} from './pressureWinds';
export { DEFAULT_WINDS_PARAMS, type WindsParams } from './params';
