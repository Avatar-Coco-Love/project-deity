/**
 * The weather display texture (M2-10): an equirectangular RGBA8 image of the weather grid for the
 * cloud shader (R cloud cover, G precipitation intensity, B storm intensity, A snow share), built
 * in the worker for every snapshot. Texel (i, j): longitude `-pi + (i + 0.5) 2pi / W` (lon 0 along
 * +Z, east toward +X), latitude `-pi/2 + (j + 0.5) pi / H` (row 0 = south). Values are the
 * seam-free `PlanetGrid.sampleField` interpolation; because it is linear in the field, its weights
 * per texel are extracted once (from indicator fields over the containing cell and its 8
 * neighbours) and every later build is a sparse dot product (~0.1 ms for 128 x 64).
 */

import { NO_NEIGHBOUR, type PlanetGrid } from '../../world/planetGrid';

export const WEATHER_TEXTURE_WIDTH = 128;
export const WEATHER_TEXTURE_HEIGHT = 64;

/** Precipitation (mm/day) at which the G channel saturates (sqrt-mapped). */
export const TEXTURE_PRECIP_MAX = 40;

export interface TextureStencil {
  readonly width: number;
  readonly height: number;
  /** Per texel: start offset into `cells`/`weights` (length texels + 1). */
  readonly offsets: Int32Array;
  readonly cells: Int32Array;
  readonly weights: Float32Array;
}

export function buildTextureStencil(
  grid: PlanetGrid,
  width = WEATHER_TEXTURE_WIDTH,
  height = WEATHER_TEXTURE_HEIGHT,
): TextureStencil {
  const indicator = new Float32Array(grid.cellCount);
  const offsets = new Int32Array(width * height + 1);
  const cells: number[] = [];
  const weights: number[] = [];
  const cand: number[] = [];
  for (let j = 0; j < height; j++) {
    const lat = -Math.PI / 2 + ((j + 0.5) * Math.PI) / height;
    for (let i = 0; i < width; i++) {
      const lon = -Math.PI + ((i + 0.5) * 2 * Math.PI) / width;
      const x = Math.cos(lat) * Math.sin(lon);
      const y = Math.sin(lat);
      const z = Math.cos(lat) * Math.cos(lon);
      const c = grid.cellOf(x, y, z);
      cand.length = 0;
      cand.push(c);
      for (let k = 0; k < 8; k++) {
        const nb = grid.neighbours[8 * c + k] as number;
        if (nb !== NO_NEIGHBOUR) cand.push(nb);
      }
      // Second ring (neighbours of neighbours): face corners may reach one cell further.
      const ring = cand.slice();
      for (const a of ring) {
        for (let k = 0; k < 8; k++) {
          const nb = grid.neighbours[8 * a + k] as number;
          if (nb !== NO_NEIGHBOUR && !cand.includes(nb)) cand.push(nb);
        }
      }
      for (const a of cand) {
        indicator[a] = 1;
        const wgt = grid.sampleField(indicator, x, y, z);
        indicator[a] = 0;
        if (Math.abs(wgt) > 1e-7) {
          cells.push(a);
          weights.push(wgt);
        }
      }
      offsets[j * width + i + 1] = cells.length;
    }
  }
  return {
    width,
    height,
    offsets,
    cells: Int32Array.from(cells),
    weights: Float32Array.from(weights),
  };
}

const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));

/** Interpolates `field` at every texel. */
export function sampleTexels(st: TextureStencil, field: Float32Array, out: Float32Array): void {
  const { offsets, cells, weights } = st;
  for (let t = 0; t < out.length; t++) {
    let v = 0;
    for (let k = offsets[t] as number; k < (offsets[t + 1] as number); k++) {
      v += (weights[k] as number) * (field[cells[k] as number] as number);
    }
    out[t] = v;
  }
}

/** RGBA8 texture of cloud (0..1), precipitation (mm/day), storm (0..1) and temperature (C). */
export function buildWeatherTexture(
  st: TextureStencil,
  cloud: Float32Array,
  precip: Float32Array,
  storm: Float32Array,
  temperature: Float32Array,
  out: Uint8Array = new Uint8Array(st.width * st.height * 4),
): Uint8Array {
  const n = st.width * st.height;
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  const c = new Float32Array(n);
  const d = new Float32Array(n);
  sampleTexels(st, cloud, a);
  sampleTexels(st, precip, b);
  sampleTexels(st, storm, c);
  sampleTexels(st, temperature, d);
  for (let t = 0; t < n; t++) {
    out[4 * t] = byte(a[t] as number);
    out[4 * t + 1] = byte(Math.sqrt(Math.max(0, b[t] as number) / TEXTURE_PRECIP_MAX));
    out[4 * t + 2] = byte(c[t] as number);
    // Snow share: 1 below -1 C, 0 above +1 C.
    out[4 * t + 3] = byte(Math.min(1, Math.max(0, (1 - (d[t] as number)) / 2)));
  }
  return out;
}
