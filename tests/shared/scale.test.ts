import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAND_RELIEF,
  PLANET_RADIUS_M,
  elevationToMetres,
  metresToElevation,
  metresToRenderUnits,
  renderUnitsToMetres,
} from '../../src/shared/scale';
import { DEFAULT_TERRAIN_PARAMS } from '../../src/world/terrain';

describe('scale', () => {
  it('uses a 6,371 m planet radius', () => {
    expect(PLANET_RADIUS_M).toBe(6371);
    expect(renderUnitsToMetres(1)).toBe(6371);
    expect(metresToRenderUnits(6371)).toBe(1);
  });

  it('terrain default landRelief is the shared constant', () => {
    expect(DEFAULT_TERRAIN_PARAMS.landRelief).toBe(DEFAULT_LAND_RELIEF);
  });

  it('converts normalized elevation to metres', () => {
    expect(elevationToMetres(1)).toBeCloseTo(0.04 * 6371, 9);
    expect(elevationToMetres(0)).toBe(0);
    expect(elevationToMetres(-0.5)).toBeCloseTo(-0.5 * 0.04 * 6371, 9);
    expect(elevationToMetres(1, 0.08)).toBeCloseTo(2 * elevationToMetres(1), 9);
  });

  it('elevation in metres matches the render displacement in metres', () => {
    const e = 0.37;
    expect(elevationToMetres(e)).toBeCloseTo(renderUnitsToMetres(e * DEFAULT_LAND_RELIEF), 9);
  });

  it('round-trips', () => {
    for (const v of [-1, -0.25, 0, 0.001, 0.5, 1, 3.7]) {
      expect(metresToRenderUnits(renderUnitsToMetres(v))).toBeCloseTo(v, 12);
      expect(metresToElevation(elevationToMetres(v))).toBeCloseTo(v, 12);
      expect(metresToElevation(elevationToMetres(v, 0.1), 0.1)).toBeCloseTo(v, 12);
      expect(renderUnitsToMetres(metresToRenderUnits(v * 1000))).toBeCloseTo(v * 1000, 9);
    }
  });
});
