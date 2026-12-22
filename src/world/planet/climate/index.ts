/** Planet climate and biomes: see docs/ARCHITECTURE.md, "Climate". */
export { DEFAULT_CLIMATE_PARAMS, type ClimateParams } from './params';
export { computeClimate, type ClimateResult, type ClimateWinds } from './computeClimate';
export {
  SEASON_COUNT,
  annualMeanInsolation,
  annualTemperatureFromInsolation,
  climateAltitudeKm,
  computeTemperatures,
} from './temperature';
export { computeWind, prevailingWind, seasonBandShift } from './wind';
export { computeContinentality, distanceToOcean } from './continentality';
export {
  computeSeasonPrecipitation,
  createPrecipScratch,
  latitudeRainRate,
  smoothField,
  type PrecipScratch,
  type SeasonPrecipitationInput,
} from './precipitation';
export {
  TRANSPORT_MAX_SWEEPS,
  createTransportScratch,
  createUpwindGeometry,
  createUpwindStencil,
  solveTransport,
  upwindStencil,
  upwindValue,
  type TransportScratch,
  type UpwindGeometry,
  type UpwindStencil,
} from './transport';
export {
  BEACH_MIN_MEAN_C,
  BOREAL_MEAN_C,
  ICE_CAP_WARMEST_C,
  RAINFOREST_MM,
  SEA_ICE_MEAN_C,
  TREELINE_WARMEST_C,
  TROPICAL_MEAN_C,
  aridityThreshold,
  classifyClimateBiome,
  computeBiomes,
} from './biome';
export { CLIMATE_RIVER_MIN_DISCHARGE, landMeanPrecipitation, precipitationWeights } from './runoff';
