/** Planet generation: see docs/ARCHITECTURE.md, "Planet generation". */
export {
  PLANET_FIELD_INFO,
  PLANET_FIELD_NAMES,
  PLANET_GEN_VERSION,
  PLANET_GROUND_VERSION,
  SEASONAL_PRECIPITATION_FIELDS,
  SEASONAL_TEMPERATURE_FIELDS,
  SEASONAL_WIND_EAST_FIELDS,
  SEASONAL_WIND_NORTH_FIELDS,
  hashPlanetField,
  planetTransferables,
  type PlanetData,
  type PlanetFieldArray,
  type PlanetFieldInfo,
  type PlanetFieldName,
  type PlanetFloatFieldName,
  type PlanetFields,
} from './planetData';
export {
  generatePlanet,
  type GeneratePlanetOptions,
  type PlanetProgressFn,
} from './generatePlanet';
export {
  PLANET_STAGES,
  gridStage,
  requireGrid,
  type PlanetBuildContext,
  type PlanetStage,
} from './stages';
export { createPlanetView, type PlanetView } from './planetView';
export {
  DEFAULT_HYDROLOGY_PARAMS,
  NO_FLOW,
  NO_LAKE,
  RIVER_MIN_DISCHARGE,
  classifyRivers,
  computeDischarge,
  runHydrology,
  type HydrologyParams,
  type HydrologyResult,
} from './hydrology';
export {
  BOUNDARY_NAMES,
  BoundaryType,
  CRUST_NAMES,
  Crust,
  DEFAULT_TECTONICS_PARAMS,
  LANDFORM_NAMES,
  Landform,
  NOISE_DETAIL,
  computeTectonics,
  createNoiseDetail,
  noiseDetail,
  type NoiseDetailFn,
  type Plate,
  type TectonicsParams,
  type TectonicsResult,
} from './tectonics';
export {
  COAST_NAMES,
  CoastType,
  DEFAULT_COAST_PARAMS,
  classifyCoast,
  computeCoasts,
  shapeShelf,
  seasonalWaveExposure,
  waveExposure,
  type CoastInputs,
  type CoastParams,
} from './coasts';
export {
  DEFAULT_CURRENTS_PARAMS,
  computeCurrents,
  solveOceanCurrents,
  type CurrentsParams,
  type CurrentsResult,
  type OceanCurrentsResult,
} from './currents';
export {
  DEFAULT_WINDS_PARAMS,
  computeWinds,
  solvePressureWinds,
  zonalPressure,
  type CoarseWinds,
  type WindsParams,
  type WindsResult,
} from './winds';
export {
  DEPOSIT_NAMES,
  DEPOSITS,
  DepositType,
  computeDeposits,
  depositTonnes,
  type DepositInfo,
  type DepositInputs,
  type DepositSite,
} from './deposits';
