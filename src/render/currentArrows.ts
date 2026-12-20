/**
 * Vector overlay arrows (M3-03): the ocean currents drawn as arrows over the sea. One
 * `LineSegments` draw call (shaft + two barbs per arrow) on an equal-area latitude-longitude
 * lattice, lifted slightly above sea level, depth-tested (hidden behind the planet), unlit.
 * {@link vectorArrowPositions} is pure (tested); {@link createVectorArrows} wraps it in three.js.
 * See docs/ARCHITECTURE.md, "Ocean currents".
 */

import * as THREE from 'three';
import type { PlanetGrid } from '../world/planetGrid';

/** Arrow layout options. */
export interface VectorArrowOptions {
  /** Lattice spacing (degrees of arc). */
  readonly spacingDeg?: number;
  /** Vectors slower than this (field units, m/s) get no arrow. */
  readonly minSpeed?: number;
  /** Speed of a full-length arrow (longer vectors are not drawn longer). */
  readonly refSpeed?: number;
  /** Radius of the arrows (sphere radius; the sea surface is the planet radius). */
  readonly radius?: number;
  /** Latitudes beyond this (degrees) get no arrows. */
  readonly maxLatDeg?: number;
}

export const VECTOR_ARROW_DEFAULTS = {
  spacingDeg: 2.5,
  minSpeed: 0.03,
  refSpeed: 0.3,
  radius: 1.0015,
  maxLatDeg: 82,
} as const;

/** Barb length relative to the arrow and its angle to the shaft (radians). */
const BARB_SHARE = 0.35;
const BARB_ANGLE = 0.45;

/** Vertices per arrow (3 line segments). */
export const ARROW_VERTICES = 6;

/**
 * Line-segment vertex positions (xyz, 6 per arrow) of arrows for the tangent vector field
 * (`east`, `north`, per planet cell; e.g. `currentEast` / `currentNorth`). Each lattice point
 * with speed >= `minSpeed` gets an arrow centred on it, pointing along the vector, of length
 * `0.9 x spacing x sqrt(min(1, speed / refSpeed))` (slow flow is still visible).
 */
export function vectorArrowPositions(
  grid: PlanetGrid,
  east: Float32Array,
  north: Float32Array,
  options: VectorArrowOptions = {},
): Float32Array {
  const o = { ...VECTOR_ARROW_DEFAULTS, ...options };
  const step = (o.spacingDeg * Math.PI) / 180;
  const maxLat = (o.maxLatDeg * Math.PI) / 180;
  const out: number[] = [];
  const rows = Math.round(Math.PI / step);
  // A point on the sphere moved by (a, b) radians along east / north and normalized, at radius.
  const push = (
    px: number,
    py: number,
    pz: number,
    ex: number,
    ez: number,
    nx: number,
    ny: number,
    nz: number,
    a: number,
    b: number,
  ): void => {
    const x = px + a * ex + b * nx;
    const y = py + b * ny;
    const z = pz + a * ez + b * nz;
    const s = o.radius / Math.sqrt(x * x + y * y + z * z);
    out.push(x * s, y * s, z * s);
  };
  for (let r = 0; r < rows; r++) {
    const lat = -Math.PI / 2 + (r + 0.5) * (Math.PI / rows);
    if (Math.abs(lat) > maxLat) continue;
    const cl = Math.cos(lat);
    const cols = Math.max(1, Math.round((2 * Math.PI * cl) / step));
    // Stagger alternate rows by half a column (a less regular, more readable field).
    const offset = (r % 2) * 0.5;
    for (let k = 0; k < cols; k++) {
      const lon = -Math.PI + ((k + offset) * 2 * Math.PI) / cols;
      const px = cl * Math.sin(lon);
      const py = Math.sin(lat);
      const pz = cl * Math.cos(lon);
      const u = grid.sampleField(east, px, py, pz);
      const v = grid.sampleField(north, px, py, pz);
      const speed = Math.sqrt(u * u + v * v);
      if (!(speed >= o.minSpeed)) continue;
      // Tangent basis: east = (cos lon, 0, -sin lon), north = (-sin lat sin lon, cos lat, ...).
      const ex = Math.cos(lon);
      const ez = -Math.sin(lon);
      const nx = -Math.sin(lat) * Math.sin(lon);
      const ny = cl;
      const nz = -Math.sin(lat) * Math.cos(lon);
      const len = 0.9 * step * Math.sqrt(Math.min(1, speed / o.refSpeed));
      const du = u / speed;
      const dv = v / speed;
      const h = len / 2;
      // Shaft.
      push(px, py, pz, ex, ez, nx, ny, nz, -h * du, -h * dv);
      push(px, py, pz, ex, ez, nx, ny, nz, h * du, h * dv);
      // Barbs from the head, rotated +-BARB_ANGLE back from the shaft.
      const b = BARB_SHARE * len;
      for (const sgn of [1, -1]) {
        const c = Math.cos(BARB_ANGLE);
        const s = sgn * Math.sin(BARB_ANGLE);
        const bu = -(du * c - dv * s);
        const bv = -(du * s + dv * c);
        push(px, py, pz, ex, ez, nx, ny, nz, h * du, h * dv);
        push(px, py, pz, ex, ez, nx, ny, nz, h * du + b * bu, h * dv + b * bv);
      }
    }
  }
  return new Float32Array(out);
}

/** A built arrow layer. */
export interface VectorArrows {
  readonly object: THREE.LineSegments;
  /** Number of arrows drawn. */
  readonly count: number;
  dispose(): void;
}

/** Arrow colour: dark, so it reads on the light centre of the diverging ramp too. */
export const VECTOR_ARROW_COLOR = 0x10141c;

/** Builds the arrow layer for a vector field (see {@link vectorArrowPositions}). */
export function createVectorArrows(
  grid: PlanetGrid,
  east: Float32Array,
  north: Float32Array,
  options: VectorArrowOptions = {},
): VectorArrows {
  const positions = vectorArrowPositions(grid, east, north, options);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.LineBasicMaterial({
    color: VECTOR_ARROW_COLOR,
    transparent: true,
    opacity: 0.8,
  });
  const object = new THREE.LineSegments(geometry, material);
  object.name = 'vector-arrows';
  object.frustumCulled = false;
  return {
    object,
    count: positions.length / (3 * ARROW_VERTICES),
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
