/**
 * River response to the weather (M2-10), on the planet grid (n = 128): each land cell's **flow
 * factor** is its current discharge relative to its annual climate discharge,
 *
 *   flowFactor(c) = sum_{u upstream of c} w_u r(u) / sum_{u upstream of c} w_u,
 *
 * with `w_u = area_u * precipitationAnnual_u` (the M2-06 discharge weight) and `r(u)` the recent
 * rain of the weather cell containing `u` (the moving average `rainEma`, `rainMemory` 1 day)
 * over that cell's annual climate rate. So a catchment soaked by a storm runs high for about a
 * day after it, a dry spell lowers it, and the wet season raises it. Routing is instantaneous
 * along `flowTo` (the largest catchments are a few weather cells: the soil memory dominates the
 * lag). The **seasonal normal** is the same sum with `r` = seasonal / annual climate rate; a river
 * cell floods when `flowFactor > FLOOD_ON x normal` (and ends below `FLOOD_OFF x normal`).
 * Pure, typed arrays only; ~2 passes over 98k cells per update (every `riverPeriod`, 60 s).
 */

import { faceUvToSphere } from '../../shared/cubeSphere';
import type { Face } from '../../shared/cubeSphere';
import type { Vec3 } from '../../shared/math';
import { upstreamOrder } from '../../world/planet/hydrology/flowRouting';
import { parentCells } from '../../world/planetGrid';
import type { WeatherPlanetInputs } from './climate';

/** Flood starts above this multiple of the seasonal normal flow, ends below `FLOOD_OFF`. */
export const FLOOD_ON = 2.5;
const FLOOD_OFF = 1.8;

export interface RiverResponse {
  /** Planet-grid flow factor (1 = annual mean flow; 1 on the ocean). */
  readonly flowFactor: Float32Array;
  /** Seasonal-normal flow factor (climate only). */
  readonly normal: Float32Array;
  /** 1 where a river cell is flooding. */
  readonly flood: Uint8Array;
  /**
   * Recomputes from the weather-grid ratios (`recent rain / annual rate` and `seasonal /
   * annual rate`); returns the cells where a flood started (at most `maxEvents`, downstream end
   * of each newly flooded stretch, in upstream order). `silent` updates flags without events.
   */
  update(
    rainRatio: Float32Array,
    normalRatio: Float32Array,
    maxEvents: number,
    silent: boolean,
  ): number[];
  /** Unit-vector center of a planet-grid cell. */
  center(cell: number): Vec3;
}

export function createRiverResponse(inputs: WeatherPlanetInputs, weatherN: number): RiverResponse {
  const { gridN, flowTo, river, areas, precipitationAnnual } = inputs;
  const N = flowTo.length;
  const parents = parentCells(gridN, weatherN);
  const order = upstreamOrder(flowTo);
  const w = new Float64Array(N);
  for (let c = 0; c < N; c++) {
    w[c] =
      flowTo[c] === -1 && (inputs.elevation[c] as number) < 0
        ? 0
        : (areas[c] as number) * Math.max(0, precipitationAnnual[c] as number);
  }
  const ref = new Float64Array(N);
  ref.set(w);
  for (let k = 0; k < N; k++) {
    const c = order[k] as number;
    const r = flowTo[c] as number;
    if (r >= 0) ref[r] = (ref[r] as number) + (ref[c] as number);
  }
  const flowFactor = new Float32Array(N).fill(1);
  const normal = new Float32Array(N).fill(1);
  const flood = new Uint8Array(N);
  const acc = new Float64Array(N);
  const nacc = new Float64Array(N);
  const newly = new Uint8Array(N);

  return {
    flowFactor,
    normal,
    flood,
    update(rainRatio, normalRatio, maxEvents, silent) {
      for (let c = 0; c < N; c++) {
        const p = parents[c] as number;
        acc[c] = (w[c] as number) * (rainRatio[p] as number);
        nacc[c] = (w[c] as number) * (normalRatio[p] as number);
      }
      for (let k = 0; k < N; k++) {
        const c = order[k] as number;
        const r = flowTo[c] as number;
        if (r >= 0) {
          acc[r] = (acc[r] as number) + (acc[c] as number);
          nacc[r] = (nacc[r] as number) + (nacc[c] as number);
        }
      }
      for (let c = 0; c < N; c++) {
        const d = ref[c] as number;
        if (d > 0) {
          flowFactor[c] = (acc[c] as number) / d;
          normal[c] = (nacc[c] as number) / d;
        }
      }
      newly.fill(0);
      for (let c = 0; c < N; c++) {
        if (river[c] !== 1) continue;
        const ratio = (flowFactor[c] as number) / Math.max(1e-6, normal[c] as number);
        if (flood[c] === 0 && ratio > FLOOD_ON) {
          flood[c] = 1;
          newly[c] = 1;
        } else if (flood[c] === 1 && ratio < FLOOD_OFF) {
          flood[c] = 0;
        }
      }
      const out: number[] = [];
      if (silent) return out;
      for (let k = 0; k < N && out.length < maxEvents; k++) {
        const c = order[k] as number;
        if (newly[c] !== 1) continue;
        const r = flowTo[c] as number;
        if (r >= 0 && flood[r] === 1) continue; // extends a flooding stretch downstream
        out.push(c);
      }
      return out;
    },
    center(cell) {
      const nn = gridN * gridN;
      const face = Math.floor(cell / nn) as Face;
      const rem = cell - face * nn;
      const j = Math.floor(rem / gridN);
      const i = rem - j * gridN;
      const h = 2 / gridN;
      return faceUvToSphere(face, -1 + (i + 0.5) * h, -1 + (j + 0.5) * h);
    },
  };
}
