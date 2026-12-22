/**
 * Where groups may stand and move (M3-07), on the planet grid (~78 m cells): land animals stay on
 * dry ground off the ice caps, sea fish in open sea, lake fish in open lakes, birds anywhere. Pure
 * lookups, no randomness.
 */

import { type Face, faceUvToSphere } from '../../shared/cubeSphere';
import { metresToElevation } from '../../shared/scale';
import { seasonBlendWeights } from '../../shared/solar';
import { Biome } from '../../world/biomes';
import { createPlanetGrid } from '../../world/planetGrid';
import { parentCell } from '../weather/climate';
import type { SeasonArrays, WildlifePlanetInputs } from './habitat';
import type { Medium } from './species';

/** Land animals stay above, sea fish below this height or depth (m) off the coastline. */
export const SHORE_MARGIN_M = 1.5;
/**
 * Fish keep out of water colder than this (season air temperature, C). The sea is drawn freezing
 * from -5 C and lakes from -1 C (`render/seasons.ts`); the gap covers the cooling between steps.
 */
export const SEA_OPEN_C = -3;
export const LAKE_OPEN_C = 1;

export interface Navigation {
  /** Sets the time of year (which water is frozen). */
  setSeason(yearFraction: number): void;
  /** Whether a group of `medium` may be at the unit direction. */
  canStand(medium: Medium, x: number, y: number, z: number): boolean;
  /** Writes a good standing point in a region to `out`; false if there is none now. */
  anchor(medium: Medium, region: number, out: Float64Array): boolean;
}

const FRACTION = new Float64Array(2);

export function createNavigation(
  inputs: WildlifePlanetInputs,
  regionN: number,
  regionCenters: Float64Array,
): Navigation {
  const n = inputs.gridN;
  const nn = n * n;
  const ratio = n / regionN;
  const { elevation, lakeId, biome } = inputs;
  const margin = metresToElevation(SHORE_MARGIN_M);
  const weights = [1, 0, 0, 0];

  const temperature = (c: number): number => {
    const t: SeasonArrays = inputs.temperature;
    let v = 0;
    for (let s = 0; s < 4; s++) v += (weights[s] as number) * ((t[s] as Float32Array)[c] as number);
    return v;
  };
  /** The right kind of surface, whatever the season. */
  const suits = (medium: Medium, c: number): boolean => {
    const lake = (lakeId[c] as number) >= 0;
    if (medium === 'lake' || lake) return medium === 'lake' && lake;
    const e = elevation[c] as number;
    if (medium === 'land') return e > margin && biome[c] !== Biome.Snow;
    return e < -margin && biome[c] !== Biome.SeaIce;
  };
  const frozen = (medium: Medium, c: number): boolean =>
    medium !== 'land' && temperature(c) <= (medium === 'lake' ? LAKE_OPEN_C : SEA_OPEN_C);

  // Heights as drawn (`PlanetGrid.sampleField`), so the shoreline has no steps at face edges.
  const grid = createPlanetGrid(n);
  let heightAt = 0;
  /** Cell of the point, with the interpolated elevation there in `heightAt`. */
  const locate = (x: number, y: number, z: number): number => {
    const base = grid.stencilOf(x, y, z, FRACTION);
    if (base < 0) {
      heightAt = grid.sampleField(elevation, x, y, z);
      return grid.cellOf(x, y, z);
    }
    const [fs, ft] = FRACTION as unknown as [number, number];
    heightAt = grid.sampleStencil(elevation, base, fs, ft);
    return base + (fs >= 0.5 ? 1 : 0) + (ft >= 0.5 ? n : 0);
  };

  const canStand = (medium: Medium, x: number, y: number, z: number): boolean => {
    if (medium === 'air') return true;
    const c = locate(x, y, z);
    if (!suits(medium, c) || frozen(medium, c)) return false;
    if (medium === 'land') return heightAt > margin;
    return medium === 'lake' || heightAt < -margin;
  };

  // Best cell of every region per medium: the one with the most cells of its kind around it.
  const anchors = new Map<Medium, Int32Array>();
  const anchorsOf = (medium: Medium): Int32Array => {
    const hit = anchors.get(medium);
    if (hit) return hit;
    const ok = (c: number): boolean => suits(medium, c);
    const best = new Int32Array(6 * regionN * regionN).fill(-1);
    const score = new Float64Array(best.length);
    for (let c = 0; c < 6 * nn; c++) {
      if (!ok(c)) continue;
      const i = c % n;
      const j = Math.floor(c / n) % n;
      let v = 1;
      if (i > 0 && ok(c - 1)) v++;
      if (i < n - 1 && ok(c + 1)) v++;
      if (j > 0 && ok(c - n)) v++;
      if (j < n - 1 && ok(c + n)) v++;
      // Ties go to the cell nearest the region's middle.
      const mid = (ratio - 1) / 2;
      v -= 0.01 * (Math.abs((i % ratio) - mid) + Math.abs((j % ratio) - mid));
      const r = parentCell(n, ratio, c);
      if (v > (score[r] as number)) {
        score[r] = v;
        best[r] = c;
      }
    }
    anchors.set(medium, best);
    return best;
  };

  return {
    setSeason(yearFraction) {
      seasonBlendWeights(yearFraction, weights);
    },
    canStand,
    anchor(medium, region, out) {
      if (medium === 'air') {
        for (let k = 0; k < 3; k++) out[k] = regionCenters[3 * region + k] as number;
        return true;
      }
      const c = anchorsOf(medium)[region] as number;
      if (c < 0 || frozen(medium, c)) return false;
      const u = -1 + ((c % n) + 0.5) * (2 / n);
      const v = -1 + ((Math.floor(c / n) % n) + 0.5) * (2 / n);
      const p = faceUvToSphere(Math.floor(c / nn) as Face, u, v);
      out[0] = p.x;
      out[1] = p.y;
      out[2] = p.z;
      return true;
    },
  };
}
