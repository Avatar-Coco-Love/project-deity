/** Tectonics (M3-01): see docs/ARCHITECTURE.md, "Tectonics". */
export {
  BOUNDARY_NAMES,
  BoundaryType,
  classifyBoundaries,
  classifyMotion,
  pairMotion,
  type BoundaryResult,
  type PairMotion,
} from './boundaries';
export {
  CRUST_NAMES,
  Crust,
  LANDFORM_NAMES,
  Landform,
  computeTectonics,
  type TectonicsResult,
} from './computeTectonics';
export {
  BucketQueue,
  growRegions,
  multiSourceDistance,
  neighbourAngles,
  type GrowOptions,
  type NeighbourAngles,
} from './graph';
export { DEFAULT_TECTONICS_PARAMS, type TectonicsParams } from './params';
export { createPlates, partitionPlates, plateVelocity, type Plate } from './plates';
export { NOISE_DETAIL, createNoiseDetail, noiseDetail, type NoiseDetailFn } from './detail';
