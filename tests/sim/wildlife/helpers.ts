import { TICKS_PER_YEAR } from '../../../src/sim/clock';
import {
  DEFAULT_WILDLIFE_PARAMS,
  type WildlifeModel,
  type WildlifePlanetFields,
  type WildlifePlanetInputs,
  createWildlifeModel,
  wildlifePlanetInputs,
} from '../../../src/sim/wildlife';
import { Biome } from '../../../src/world/biomes';
import { generatePlanet } from '../../../src/world/planet';
import { createPlanetGrid } from '../../../src/world/planetGrid';

/** Small region grid for fast tests (planet grid 32 -> 16). */
export const TEST_PARAMS = { ...DEFAULT_WILDLIFE_PARAMS, regionN: 16 };
export const STEPS_PER_YEAR = TICKS_PER_YEAR / TEST_PARAMS.stepTicks;

const DEG = 180 / Math.PI;

/**
 * A continent from the equator to 75 N (lon 0..80), an ice cap north of 68 N, a lake at 40 N, and
 * a shallow sea around it. Biomes and temperatures follow the latitude; cover is uniform, so
 * forage changes with the season only.
 */
export function syntheticFields(): { gridN: number; fields: WildlifePlanetFields } {
  const gridN = 32;
  const grid = createPlanetGrid(gridN);
  const n = grid.cellCount;
  const f32 = (v = 0): Float32Array => new Float32Array(n).fill(v);
  const fields = {
    elevation: f32(-0.1),
    lakeId: new Int32Array(n).fill(-1),
    river: new Uint8Array(n),
    biome: new Uint8Array(n).fill(Biome.Ocean),
    coast: new Uint8Array(n),
    vegetationCover: f32(),
    treeCover: f32(),
    sstAnomaly: f32(),
    temperatureSpring: f32(),
    temperatureSummer: f32(),
    temperatureAutumn: f32(),
    temperatureWinter: f32(),
    precipitationSpring: f32(200),
    precipitationSummer: f32(200),
    precipitationAutumn: f32(200),
    precipitationWinter: f32(200),
  };
  for (let c = 0; c < n; c++) {
    const [x, y, z] = grid.centers.subarray(3 * c, 3 * c + 3) as unknown as number[];
    const lat = Math.asin(y as number) * DEG;
    const lon = Math.atan2(x as number, z as number) * DEG;
    const mean = 28 - 45 * (y as number) ** 2;
    const swing = 16 * (y as number);
    fields.temperatureSpring[c] = mean;
    fields.temperatureSummer[c] = mean + swing;
    fields.temperatureAutumn[c] = mean;
    fields.temperatureWinter[c] = mean - swing;
    if (!(lat > 0 && lat < 75 && lon > 0 && lon < 80)) {
      if (mean < -10) fields.biome[c] = Biome.SeaIce;
      continue;
    }
    fields.elevation[c] = 0.1;
    fields.biome[c] =
      lat > 68
        ? Biome.Snow
        : lat > 56
          ? Biome.Tundra
          : lat > 48
            ? Biome.Taiga
            : lat > 28
              ? Biome.Grassland
              : Biome.Savanna;
    if (lat > 36 && lat < 44 && lon > 30 && lon < 50) fields.lakeId[c] = 0;
    else if (lat <= 68) fields.vegetationCover[c] = 0.8;
  }
  return { gridN, fields };
}

export function syntheticInputs(): WildlifePlanetInputs {
  const { gridN, fields } = syntheticFields();
  return wildlifePlanetInputs(gridN, fields);
}

/** A generated planet at n = 32. */
export function planetInputs(seed: string | number): WildlifePlanetInputs {
  const data = generatePlanet(seed, { gridN: 32 });
  return wildlifePlanetInputs(data.gridN, data.fields);
}

export function modelOf(
  planet: WildlifePlanetInputs,
  seed: string | number = 'deity',
  startStep = STEPS_PER_YEAR / 4,
): WildlifeModel {
  return createWildlifeModel({ seed, planet, startStep, params: TEST_PARAMS });
}

export function run(model: WildlifeModel, steps: number): void {
  for (let k = 0; k < steps; k++) model.advance();
}

/** Total animals of a species. */
export function total(model: WildlifeModel, species: number): number {
  let sum = 0;
  for (let r = 0; r < model.grid.cellCount; r++) sum += model.population(species, r);
  return sum;
}
