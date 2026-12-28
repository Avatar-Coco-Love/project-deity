/**
 * Map overlays of the wildlife (M3-07), one per guild in the species registry: animals per km2 on
 * a log scale, from the region populations of the moment. The colours are baked into chunks, so an
 * overlay is a still of the moment it was picked.
 */

import { PLANET_RADIUS_M } from '../../shared/scale';
import type { OverlayChoice, OverlaySpec } from '../../world/overlay';
import type { PlanetGrid } from '../../world/planetGrid';
import { GUILD_NAMES, SPECIES, type SpeciesInfo } from './species';
import type { WildlifeView } from './view';

const PREFIX = 'wildlife:';
export const isWildlifeOverlay = (id: string): boolean => id.startsWith(PREFIX);
/** Densities down to 1 / this of the maximum are shown; sparser regions keep the terrain colour. */
const RANGE = 300;

/** Overlay choices, one per guild with species. */
export function wildlifeOverlayChoices(species: readonly SpeciesInfo[] = SPECIES): OverlayChoice[] {
  return GUILD_NAMES.flatMap((name, guild) => {
    if (!species.some((s) => s.guild === guild)) return [];
    const id = `${PREFIX}${guild}`;
    const label = `Wildlife: ${name}`;
    // Predators have no density of their own: at most ~1 kg of hunter per 15 kg of prey.
    const max = Math.max(
      ...species.filter((s) => s.guild === guild).map((s) => s.densityPerKm2),
      5,
    );
    const spec: OverlaySpec = {
      id,
      label,
      source: 'field',
      field: id,
      ramp: 'viridis',
      scale: 'log',
      min: max / RANGE,
      max,
      units: 'per km\u00b2',
    };
    return [{ id, label, spec: () => spec }];
  });
}

type Triple = readonly [number, number, number];

/** Where each planet cell samples the region grid; `rest` = cells near region-grid face edges. */
interface Stencils {
  readonly base: Int32Array;
  readonly weights: Float32Array;
  readonly rest: readonly number[];
}

const stencils = new WeakMap<PlanetGrid, Stencils>();

/** Built once per planet (when the first wildlife overlay is picked). */
function stencilsFor(planetGrid: PlanetGrid, grid: PlanetGrid): Stencils {
  const hit = stencils.get(planetGrid);
  if (hit) return hit;
  const n = planetGrid.cellCount;
  const base = new Int32Array(n);
  const weights = new Float32Array(2 * n);
  const rest: number[] = [];
  const at = new Float64Array(2);
  const { centers } = planetGrid;
  for (let c = 0; c < n; c++) {
    const b = grid.stencilOf(
      centers[3 * c] as number,
      centers[3 * c + 1] as number,
      centers[3 * c + 2] as number,
      at,
    );
    base[c] = b;
    if (b < 0) rest.push(c);
    else weights.set(at, 2 * c);
  }
  const out = { base, weights, rest };
  stencils.set(planetGrid, out);
  return out;
}

/**
 * Planet-grid field (animals per km2) of a wildlife overlay, or null for other overlays. Region
 * values are interpolated, so region borders do not show as steps.
 */
export function wildlifeOverlayField(
  overlayId: string,
  view: WildlifeView | null,
  planetGrid: PlanetGrid,
  species: readonly SpeciesInfo[] = SPECIES,
): Float32Array | null {
  if (!view || !isWildlifeOverlay(overlayId)) return null;
  const guild = Number(overlayId.slice(PREFIX.length));
  const { grid, current } = view;
  const density = new Float32Array(grid.cellCount);
  species.forEach((s, id) => {
    if (s.guild !== guild) return;
    for (let r = 0; r < density.length; r++) {
      density[r] =
        (density[r] as number) + (current.populations[id * density.length + r] as number);
    }
  });
  const km2 = (PLANET_RADIUS_M / 1000) ** 2;
  for (let r = 0; r < density.length; r++) {
    density[r] = (density[r] as number) / ((grid.areas[r] as number) * km2);
  }
  const { base, weights, rest } = stencilsFor(planetGrid, grid);
  const field = new Float32Array(planetGrid.cellCount);
  for (let c = 0; c < field.length; c++) {
    const b = base[c] as number;
    if (b < 0) continue;
    field[c] = grid.sampleStencil(
      density,
      b,
      weights[2 * c] as number,
      weights[2 * c + 1] as number,
    );
  }
  for (const c of rest) {
    const [x, y, z] = planetGrid.centers.subarray(3 * c, 3 * c + 3) as unknown as Triple;
    field[c] = grid.sampleField(density, x, y, z);
  }
  return field;
}
