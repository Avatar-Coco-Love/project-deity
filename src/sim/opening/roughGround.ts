/**
 * The ground around a place as far as a few heights tell (M5-40): one per 16 m instead of 25, and
 * dabs of the god's hand only on paper. For looking at many places in a moment; what is found is then
 * checked on the ground people really walk on. See docs/systems/simulation.md, "The opening".
 */

import { localPlane } from '../../shared/localPlane';
import type { SurfacePoint } from '../../shared/types';
import { type TerrainEdit, editMetresAt } from '../../world/terrainEdits';
import type { World } from '../../world/worldQuery';
import { CLOSED, FLAT, STEEP, type WalkGround } from '../movement/ground';
import { WALK_GROUND, WATER_WAY } from '../movement/params';

const { cellM, slopeCost, maxSlope } = WALK_GROUND;
/** Corners of cells to each side. */
const R = Math.ceil(WATER_WAY.reachM / cellM) + 1;
const SIDE = 2 * R + 1;

export type RoughGround = (dab?: TerrainEdit) => Pick<WalkGround, 'plane' | 'cell'>;

export function createRoughGround(
  world: Pick<World, 'standingWaterAt' | 'elevationM'>,
  middle: SurfacePoint,
): RoughGround {
  const plane = localPlane(middle);
  /** By corner; NaN: water. */
  const heights = new Float64Array(SIDE * SIDE);
  const known = new Uint8Array(SIDE * SIDE);
  const heightAt = (east: number, north: number): number => {
    const k = (north + R) * SIDE + east + R;
    if (!known[k]) {
      known[k] = 1;
      const { x, y, z } = plane.at(east * cellM, north * cellM);
      heights[k] = world.standingWaterAt(x, y, z) === 'none' ? world.elevationM(x, y, z) : NaN;
    }
    return heights[k] as number;
  };
  return (dab) => {
    const cells = new Uint8Array(SIDE * SIDE);
    const done = new Uint8Array(SIDE * SIDE);
    const height = (east: number, north: number): number => {
      const h = heightAt(east, north);
      if (!dab) return h;
      const { x, y, z } = plane.at(east * cellM, north * cellM);
      return h + editMetresAt(dab, x, y, z);
    };
    return {
      plane,
      cell(east, north) {
        const k = (north + R) * SIDE + east + R;
        if (done[k]) return cells[k] as number;
        done[k] = 1;
        const [a, b] = [height(east, north), height(east + 1, north)];
        const [c, d] = [height(east, north + 1), height(east + 1, north + 1)];
        const slope = Math.hypot(b - a + d - c, c - a + d - b) / (2 * cellM);
        return (cells[k] = Number.isNaN(slope)
          ? CLOSED
          : slope <= maxSlope
            ? Math.round(FLAT * (1 + slopeCost * slope))
            : STEEP);
      },
    };
  };
}
