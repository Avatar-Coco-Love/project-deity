/**
 * World inspector data (M2-04): everything known at one surface direction, from the terrain and,
 * once generated, every PlanetData field in the registry. Pure, no DOM; formatting lives in
 * `ui/inspectorFormat.ts`. See docs/ARCHITECTURE.md, "World inspector and overlays".
 */

import { radToDeg } from '../shared/math';
import { elevationToMetres } from '../shared/scale';
import { BIOME_NAMES } from './biomes';
import {
  PLANET_FIELD_INFO,
  type PlanetFieldArray,
  type PlanetFieldInfo,
  type PlanetFieldName,
  type PlanetFloatFieldName,
} from './planet/planetData';
import type { PlanetView } from './planet/planetView';
import { isPlanetTerrain } from './planetTerrain';
import type { Terrain } from './terrain';

/** Lake or river water over an inspected point (M2-09). */
export interface WaterReading {
  /** `lake` where the point's cell is a lake cell, else `river` (channels, outlets, mouths). */
  readonly kind: 'lake' | 'river';
  /** Water surface in metres above sea level. */
  readonly levelM: number;
  /** Water depth over the ground, metres (> 0). */
  readonly depthM: number;
}

/** One PlanetData field at the inspected point. */
export interface FieldReading {
  readonly name: string;
  readonly info: PlanetFieldInfo;
  /** Value, or null when the field is missing from the data or not finite there. */
  readonly value: number | null;
  /**
   * True for Float32 fields (interpolated with `sample`, or the cell's value where interpolation
   * meets NaN cells); integer fields use the cell's value.
   */
  readonly interpolated: boolean;
}

/** Everything the inspector shows for one point. */
export interface PointInspection {
  /** Unit direction. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly latDeg: number;
  /** Longitude in degrees, (-180, 180], east positive. */
  readonly lonDeg: number;
  /** Terrain normalized elevation (sea level 0). */
  readonly elevation: number;
  /** {@link elevation} in metres (negative = below sea level). */
  readonly elevationM: number;
  readonly biome: string;
  /** Where {@link biome} came from: the planet's `biome` field when present, else the terrain. */
  readonly biomeSource: 'planet' | 'terrain';
  /** Planet-grid cell, or null before the planet data exists. */
  readonly cell: number | null;
  /** Readings in registry order, or null before the planet data exists. */
  readonly fields: readonly FieldReading[] | null;
  /** Lake or river water over the point (M2-09), absent or null where dry or in the sea. */
  readonly water?: WaterReading | null;
}

/** Name of the PlanetData field holding biome ids (M2-06), if a stage provides it. */
export const BIOME_FIELD = 'biome';

/** Biome id -> display name (`#id` for ids outside `BIOME_NAMES`). */
export function biomeName(id: number): string {
  return BIOME_NAMES[id] ?? `#${id}`;
}

/** A field registry (name -> info), {@link PLANET_FIELD_INFO} by default. */
export type FieldRegistry = Readonly<Record<string, PlanetFieldInfo>>;

/**
 * Inspects the unit direction (x, y, z). `view` is the planet data, null before it arrives.
 * Every field in `registry` is reported (in order): Float32 fields interpolated with
 * `view.sample`, integer fields as the cell's value (`view.cellValue`), missing ones as null.
 */
export function inspectPoint(
  x: number,
  y: number,
  z: number,
  terrain: Terrain,
  view: PlanetView | null,
  registry: FieldRegistry = PLANET_FIELD_INFO,
): PointInspection {
  const latDeg = radToDeg(Math.atan2(y, Math.hypot(x, z)));
  const lonDeg = x === 0 && z === 0 ? 0 : radToDeg(Math.atan2(x, z));
  const elevation = terrain.elevationAt(x, y, z);
  let biome = biomeName(terrain.biomeAt(x, y, z));
  let biomeSource: PointInspection['biomeSource'] = 'terrain';
  let cell: number | null = null;
  let fields: FieldReading[] | null = null;

  if (view) {
    cell = view.grid.cellOf(x, y, z);
    const data = view.data.fields as unknown as Readonly<
      Record<string, PlanetFieldArray | undefined>
    >;
    fields = [];
    for (const key of Object.keys(registry)) {
      // Names come from the registry; the view accepts any field present in the data.
      const name = key as PlanetFieldName;
      const info = registry[key] as PlanetFieldInfo;
      const arr = data[name];
      const interpolated = arr instanceof Float32Array;
      let value: number | null = null;
      if (arr && arr.length === view.data.cellCount) {
        // Interpolation next to NaN cells (e.g. `lakeLevel` at a lake shore) is NaN: fall back to
        // the containing cell's own value.
        let v = interpolated ? view.sample(name as PlanetFloatFieldName, x, y, z) : NaN;
        if (!Number.isFinite(v)) v = view.cellValue(name, x, y, z);
        if (Number.isFinite(v)) value = v;
      }
      fields.push({ name, info, value, interpolated });
    }
    const biomeField = data[BIOME_FIELD];
    if (biomeField && !(biomeField instanceof Float32Array) && cell < biomeField.length) {
      biome = biomeName(biomeField[cell] as number);
      biomeSource = 'planet';
    }
  }

  let water: WaterReading | null = null;
  if (isPlanetTerrain(terrain)) {
    const level = terrain.waterLevelAt(x, y, z);
    if (level === level) {
      // As `standingWaterAt`: the cell alone misses the rim of a lake.
      const lake =
        (view !== null && view.cellValue('lakeId', x, y, z) >= 0) ||
        terrain.lakeShoreDistanceAt(x, y, z) > 0;
      water = {
        kind: lake ? 'lake' : 'river',
        levelM: elevationToMetres(level),
        depthM: elevationToMetres(level - elevation),
      };
    }
  }

  return {
    water,
    x,
    y,
    z,
    latDeg,
    lonDeg,
    elevation,
    elevationM: elevationToMetres(elevation),
    biome,
    biomeSource,
    cell,
    fields,
  };
}
