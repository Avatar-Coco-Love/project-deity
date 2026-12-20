/**
 * Continentality: how far a land cell is from the ocean's moderating influence, in [0, 1]
 * (0 = ocean or open coast, 1 = deep interior). Combines an isotropic coastal term (great-circle
 * distance to the nearest ocean cell) with maritime air carried downwind over land, so coasts
 * facing the prevailing wind are maritime and lee coasts are not. See docs/ARCHITECTURE.md,
 * "Climate".
 */

import { NO_NEIGHBOUR, type PlanetGrid } from '../../planetGrid';
import { chordToAngle } from './geometry';
import type { ClimateParams } from './params';
import { type TransportScratch, type UpwindStencil, solveTransport } from './transport';

/**
 * Distance in metres (along the cell graph, edge length = great-circle distance between centers
 * at `radiusM`) from every cell to the nearest ocean cell; 0 for ocean cells. Cells further than
 * `maxM` (or with no ocean at all) get `Infinity`. Multi-source Dijkstra from the coastal ocean
 * cells with a typed-array binary heap.
 */
export function distanceToOcean(
  grid: PlanetGrid,
  isOcean: Uint8Array,
  radiusM: number,
  maxM = Infinity,
): Float64Array {
  const { cellCount, centers, neighbours } = grid;
  const dist = new Float64Array(cellCount).fill(Infinity);
  // Binary min-heap of (key, cell); lazy deletion (a cell may appear more than once).
  let cap = cellCount * 2;
  let keys = new Float64Array(cap);
  let cells = new Int32Array(cap);
  let size = 0;
  const push = (key: number, cell: number): void => {
    if (size === cap) {
      cap *= 2;
      const k2 = new Float64Array(cap);
      k2.set(keys);
      keys = k2;
      const c2 = new Int32Array(cap);
      c2.set(cells);
      cells = c2;
    }
    let i = size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((keys[parent] as number) <= key) break;
      keys[i] = keys[parent] as number;
      cells[i] = cells[parent] as number;
      i = parent;
    }
    keys[i] = key;
    cells[i] = cell;
  };
  const pop = (): number => {
    const top = cells[0] as number;
    size--;
    const key = keys[size] as number;
    const cell = cells[size] as number;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= size) break;
      if (child + 1 < size && (keys[child + 1] as number) < (keys[child] as number)) child++;
      if ((keys[child] as number) >= key) break;
      keys[i] = keys[child] as number;
      cells[i] = cells[child] as number;
      i = child;
    }
    keys[i] = key;
    cells[i] = cell;
    return top;
  };

  for (let c = 0; c < cellCount; c++) {
    if (!isOcean[c]) continue;
    dist[c] = 0;
    // Only ocean cells next to land can improve a neighbour.
    for (let k = 0; k < 8; k++) {
      const m = neighbours[c * 8 + k] as number;
      if (m !== NO_NEIGHBOUR && !isOcean[m]) {
        push(0, c);
        break;
      }
    }
  }
  while (size > 0) {
    const key = keys[0] as number;
    const c = pop();
    if (key > (dist[c] as number)) continue;
    const x = centers[3 * c] as number;
    const y = centers[3 * c + 1] as number;
    const z = centers[3 * c + 2] as number;
    for (let k = 0; k < 8; k++) {
      const m = neighbours[c * 8 + k] as number;
      if (m === NO_NEIGHBOUR) continue;
      const nd =
        key +
        chordToAngle(
          (centers[3 * m] as number) - x,
          (centers[3 * m + 1] as number) - y,
          (centers[3 * m + 2] as number) - z,
        ) *
          radiusM;
      if (nd < (dist[m] as number) && nd <= maxM) {
        dist[m] = nd;
        push(nd, m);
      }
    }
  }
  return dist;
}

/**
 * Continentality per cell in [0, 1]: 0 over the ocean; over land
 * `1 - max(exp(-d / coastInfluenceKm), maritime)`, where `d` is the distance to the ocean (km of
 * climate distance = game metres) and `maritime` is ocean air carried along the (annual) upwind
 * stencil (M3-12), decaying as `exp(-step / maritimeReachKm)` per land step.
 */
export function computeContinentality(
  isOcean: Uint8Array,
  distM: Float64Array,
  stencil: UpwindStencil,
  params: ClimateParams,
  scratch: TransportScratch,
): Float32Array {
  const n = isOcean.length;
  const { up0, stepM } = stencil;
  const a = new Float64Array(n);
  const b = new Float64Array(n);
  for (let c = 0; c < n; c++) {
    if (isOcean[c]) {
      b[c] = 1;
    } else if ((up0[c] as number) !== c) {
      a[c] = Math.exp(-(stepM[c] as number) / params.maritimeReachKm);
    }
  }
  const maritime = new Float64Array(n);
  solveTransport(stencil, a, b, maritime, scratch);
  const out = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    if (isOcean[c]) continue;
    const coast = Math.exp(-(distM[c] as number) / params.coastInfluenceKm);
    out[c] = 1 - Math.max(coast, maritime[c] as number);
  }
  return out;
}
