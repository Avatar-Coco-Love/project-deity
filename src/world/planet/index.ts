/** Planet generation: see docs/ARCHITECTURE.md, "Planet generation". */
export {
  PLANET_FIELD_INFO,
  PLANET_FIELD_NAMES,
  PLANET_GEN_VERSION,
  SEASONAL_PRECIPITATION_FIELDS,
  SEASONAL_TEMPERATURE_FIELDS,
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
  biomeStage,
  climateStage,
  dischargeStage,
  gridStage,
  hydrologyStage,
  requireGrid,
  tectonicsStage,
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
