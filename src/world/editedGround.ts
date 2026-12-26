/**
 * How far terrain edits can move the ground (M4-04). Away from water that is the general maximum;
 * near lakes and rivers it is less, so that their beds, banks and levels stay as generated, and dry
 * land never sinks under the sea. The limits are continuous in the point.
 * See docs/ARCHITECTURE.md, "Terrain edits".
 */

import { smoothstep } from '../shared/math';
import { PLANET_RADIUS_M, elevationToMetres } from '../shared/scale';
import { NO_NEIGHBOUR } from './planetGrid';
import type { PlanetDetail } from './planetTerrain';
import { RIVER_SEGMENT_STRIDE } from './riverNetwork';
import { TERRAIN_EDIT_MAX_M } from './terrainEdits';

export const EDITED_GROUND = {
  /** Dry land is lowered to this height above the sea at most (metres). */
  seaMarginM: 1,
  /** Raised ground climbs away from a river or lake at most this steeply (rise over run). */
  valleySlope: 0.75,
  /**
   * Lowered ground near a river stays this far above its water: metres, plus river depths (the
   * channel's bank starts at the bed, so low land lets the water spread over most of it).
   */
  freeboardM: 1,
  freeboardDepths: 2,
  /**
   * Lowered ground is held above the water of a river fully on its banks and not at all from this
   * distance (planet-grid cells, ~90 m); of a lake from `lakeHoldStart` to `lakeHoldEnd` cells from
   * the middle of a lake cell. Within what the 3 x 3 and 5 x 5 cells around a point surely hold.
   */
  riverHold: 1.15,
  lakeHoldStart: 1,
  lakeHoldEnd: 1.6,
} as const;

/** How far edits may move the ground at a unit direction (metres). */
export interface EditedGround {
  /**
   * Upward, >= 0. `lakeD`: signed distance to the nearest lake shoreline (metres, > 0 in the lake,
   * -Infinity far away).
   */
  highest(x: number, y: number, z: number, lakeD: number): number;
  /** Downward, <= 0. `g`: height of the generated ground (metres above sea level). */
  lowest(x: number, y: number, z: number, g: number, lakeD: number): number;
}

/** Lake shore shape (metres) of the terrain the edits are for. */
export interface LakeShoreShape {
  /** Width of the beach ramp, which no edit covers. */
  readonly beachM: number;
  /** Height of the bank above the lake. */
  readonly bankM: number;
}

export function createEditedGround(
  detail: PlanetDetail,
  landRelief: number,
  lakeShore: LakeShoreShape,
): EditedGround {
  const { grid, rivers, lakeWeight, lakeSurface } = detail;
  const { neighbours, centers } = grid;
  const { segments: seg, bucketStart, bucketSegs } = rivers;
  const M = PLANET_RADIUS_M;
  const P = EDITED_GROUND;
  const cellM = (Math.PI / 2 / grid.n) * M;
  const riverHoldM = P.riverHold * cellM;
  const toM = elevationToMetres(1, landRelief);

  // The river segment looked at last.
  let dist = 0;
  let half = 0;
  let bank = 0;
  let surface = 0;
  let depth = 0;
  const toSegment = (k: number, x: number, y: number, z: number): void => {
    const o = k * RIVER_SEGMENT_STRIDE;
    const at = (i: number): number => seg[o + i] as number;
    const abx = at(3) - at(0);
    const aby = at(4) - at(1);
    const abz = at(5) - at(2);
    const apx = x - at(0);
    const apy = y - at(1);
    const apz = z - at(2);
    const ab2 = abx * abx + aby * aby + abz * abz;
    let t = ab2 > 0 ? (apx * abx + apy * aby + apz * abz) / ab2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    dist = Math.hypot(apx - abx * t, apy - aby * t, apz - abz * t) * M;
    half = (at(8) + (at(9) - at(8)) * t) * M;
    bank = (at(10) + (at(11) - at(10)) * t) * M;
    depth = (at(12) + (at(13) - at(12)) * t) * toM;
    surface = (at(14) + (at(15) - at(14)) * t) * toM;
  };
  /** Calls `f` for the river segments within {@link EDITED_GROUND.riverHold} (some repeatedly). */
  const nearRivers = (cell: number, x: number, y: number, z: number, f: () => void): void => {
    for (let m = -1; m < 8; m++) {
      const c = m < 0 ? cell : (neighbours[8 * cell + m] as number);
      if (c === NO_NEIGHBOUR) continue;
      const end = bucketStart[c + 1] as number;
      for (let i = bucketStart[c] as number; i < end; i++) {
        toSegment(bucketSegs[i] as number, x, y, z);
        if (dist < riverHoldM) f();
      }
    }
  };

  const highest = (x: number, y: number, z: number, lakeD: number): number => {
    let rise = Math.min(TERRAIN_EDIT_MAX_M, P.valleySlope * Math.max(0, -lakeD - lakeShore.beachM));
    if (rise > 0) {
      nearRivers(grid.cellOf(x, y, z), x, y, z, () => {
        rise = Math.min(rise, P.valleySlope * Math.max(0, dist - half));
      });
    }
    return rise;
  };

  const lowest = (x: number, y: number, z: number, g: number, lakeD: number): number => {
    if (g <= P.seaMarginM) return 0;
    const low = Math.max(P.seaMarginM, g - TERRAIN_EDIT_MAX_M);
    let lift = 0;
    const cell = grid.cellOf(x, y, z);
    /** Holds the ground at `floor` (or where it was, if lower) with weight `w`. */
    const hold = (floor: number, w: number): void => {
      lift = Math.max(lift, w * (Math.min(g, floor) - low));
    };
    nearRivers(cell, x, y, z, () => {
      hold(
        surface + P.freeboardM + P.freeboardDepths * depth,
        1 - smoothstep(half + bank, riverHoldM, dist),
      );
    });
    if (lakeD > -Infinity) {
      for (let m = -1; m < 8; m++) {
        const c = m < 0 ? cell : (neighbours[8 * cell + m] as number);
        if (c === NO_NEIGHBOUR) continue;
        for (let n = -1; n < 8; n++) {
          const l = n < 0 ? c : (neighbours[8 * c + n] as number);
          if (l === NO_NEIGHBOUR || !((lakeWeight[l] as number) > 0)) continue;
          const d = Math.hypot(
            x - (centers[3 * l] as number),
            y - (centers[3 * l + 1] as number),
            z - (centers[3 * l + 2] as number),
          );
          const w = 1 - smoothstep(P.lakeHoldStart, P.lakeHoldEnd, (d * M) / cellM);
          hold((lakeSurface[l] as number) * toM + lakeShore.bankM, w);
        }
      }
    }
    return Math.min(0, low + lift - g);
  };

  return { highest, lowest };
}
