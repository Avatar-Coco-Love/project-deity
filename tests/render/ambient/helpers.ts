import type { AmbientSite } from '../../../src/render/ambient/kinds';
import type { AmbientWorld, SurfaceAt } from '../../../src/render/ambient/population';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import { Biome } from '../../../src/world/biomes';
import { createSurfaceSample } from '../../../src/world/chunkSurface';
import type { WaterKind } from '../../../src/world/worldQuery';

export interface Place {
  readonly biome?: number;
  readonly water?: WaterKind;
  readonly coast?: number;
  readonly exposure?: number;
  readonly grass?: number;
  readonly tree?: number;
  /** Spring, summer, autumn, winter. */
  readonly seasonsC?: readonly [number, number, number, number];
}

/** A world that is the same everywhere: a warm meadow by default. */
export function meadow(p: Place = {}): AmbientWorld {
  const seasons = p.seasonsC ?? [15, 22, 15, 8];
  return {
    biomeAt: () => p.biome ?? Biome.Grassland,
    waterAt: () => p.water ?? 'none',
    coastAt: () => p.coast ?? 0,
    coastExposureAt: () => p.exposure ?? 0,
    temperatureC: (_x, _y, _z, season) => seasons[season ?? 0],
    vegetationAt: (_x, _y, _z, _season, out) =>
      Object.assign(out ?? {}, {
        cover: 1,
        treeCover: p.tree ?? 0.1,
        shrubCover: 0,
        grassCover: p.grass ?? 0.6,
        dominant: 0,
        woodTPerHa: 0,
        forage: 0,
      }),
  };
}

/** Flat ground at `heightM` over the sea level everywhere (below 0: a sea that deep). */
export const flat =
  (heightM: number): SurfaceAt =>
  (x, y, z, _season, _rise, out) => {
    Object.assign(out, createSurfaceSample(), {
      r: 1 + heightM / PLANET_RADIUS_M,
      nx: x,
      ny: y,
      nz: z,
      seaDepthM: -heightM,
    });
    return true;
  };

export const SITE: AmbientSite = {
  biome: Biome.Grassland,
  grass: 0.6,
  tree: 0.1,
  temperatureC: 20,
  autumn: 0,
  openWater: 0,
  freshWater: 0,
  seaside: 0,
  marsh: 0,
  exposure: 0,
};
