/**
 * Physical scale of the planet: the single source of truth for converting render units and
 * normalized terrain elevation to metres and back. Pure TypeScript, no three.js, no DOM.
 *
 * - Render units: the planet is the unit sphere (radius 1) in world space, so one render unit is
 *   one planet radius = {@link PLANET_RADIUS_M} metres.
 * - Normalized elevation (terrain `elevationAt`, sea level = 0, in [-1, 1]) is displaced by
 *   `elevation * landRelief` render units, so elevation 1 is `landRelief * PLANET_RADIUS_M`
 *   metres (254.84 m with the default {@link DEFAULT_LAND_RELIEF} of 0.04). Negative elevation
 *   (ocean floor) uses the same factor: the sea floor is drawn at `elevation * oceanRelief` below
 *   the water surface (M1-09) and {@link DEFAULT_OCEAN_RELIEF} equals the land relief.
 *
 * `DEFAULT_LAND_RELIEF` lives here (not in `world/`) because `shared` must not import `world`;
 * `world/terrain.ts` uses it as its default `landRelief`. See docs/ARCHITECTURE.md, "Scale and
 * world clock".
 */

/** Planet radius in metres (a 1:1000 Earth). */
export const PLANET_RADIUS_M = 6371;

/** Default render units of radial displacement at normalized elevation 1 (planet radius = 1). */
export const DEFAULT_LAND_RELIEF = 0.04;

/**
 * Default render units of radial displacement at normalized elevation -1 (the sea floor, M1-09).
 * Equal to {@link DEFAULT_LAND_RELIEF}, so {@link elevationToMetres} (one factor for both signs)
 * gives the rendered depth: elevation -1 = 254.84 m below sea level. `TerrainParams.oceanRelief`.
 */
export const DEFAULT_OCEAN_RELIEF = DEFAULT_LAND_RELIEF;

/** Render units (planet radius = 1) to metres. */
export function renderUnitsToMetres(units: number): number {
  return units * PLANET_RADIUS_M;
}

/** Metres to render units (planet radius = 1). */
export function metresToRenderUnits(metres: number): number {
  return metres / PLANET_RADIUS_M;
}

/** Normalized elevation (sea level = 0) to metres above (or below, if negative) sea level. */
export function elevationToMetres(elevation: number, landRelief = DEFAULT_LAND_RELIEF): number {
  return elevation * landRelief * PLANET_RADIUS_M;
}

/** Metres above sea level to normalized elevation. `landRelief` must be > 0. */
export function metresToElevation(metres: number, landRelief = DEFAULT_LAND_RELIEF): number {
  return metres / (landRelief * PLANET_RADIUS_M);
}
