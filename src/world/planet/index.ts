/** Planet generation: see docs/ARCHITECTURE.md, "Planet generation". */
export {
  PLANET_FIELD_INFO,
  PLANET_FIELD_NAMES,
  PLANET_GEN_VERSION,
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
  elevationStage,
  gridStage,
  hydrologyStage,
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
