/** Ocean currents (M3-03): see docs/ARCHITECTURE.md, "Ocean currents". */
export { coarseOceanMask, computeCurrents, type CurrentsResult } from './computeCurrents';
export {
  bandGridWinds,
  columnLongitude,
  oceanGridShape,
  rowLatitude,
  solveOceanCurrents,
  windStress,
  type OceanCurrentsResult,
  type OceanGridShape,
  type SeasonalGridWinds,
} from './oceanCurrents';
export {
  DEFAULT_CURRENTS_PARAMS,
  EARTH_OMEGA,
  EARTH_RADIUS_M,
  type CurrentsParams,
} from './params';
