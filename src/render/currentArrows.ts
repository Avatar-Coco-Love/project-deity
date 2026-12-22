/**
 * Vector overlay arrows (M3-03): the ocean currents (and since M3-15 the winds) drawn as arrows.
 * One `LineSegments` draw call (shaft + two barbs per arrow) on an equal-area latitude-longitude
 * lattice, lifted slightly above sea level, depth-tested (hidden behind the planet), unlit.
 * M3-15: the lattice thins out with zoom (levels of 10, 5, 2.5 and 1.25 degrees, the finest whose
 * spacing stays >= {@link ARROW_MIN_SPACING_PX} on screen, built lazily), so the arrows stay
 * readable from orbit to close-ups. {@link vectorArrowPositions} and {@link arrowLevelFor} are
 * pure (tested); {@link createVectorArrows} wraps them in three.js.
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
  /**
   * Lift each arrow by `max(0, field) * scale` above `radius` (M3-15: winds over land, the
   * planet `elevation` field and the terrain's land relief), so land does not hide it.
   */
  readonly lift?: { readonly field: Float32Array; readonly scale: number };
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
  let radius: number = o.radius;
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
    const s = radius / Math.sqrt(x * x + y * y + z * z);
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
      radius = o.lift
        ? o.radius + Math.max(0, grid.sampleField(o.lift.field, px, py, pz)) * o.lift.scale
        : o.radius;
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

/** Lattice spacings (degrees) of the zoom levels, coarse to fine (M3-15). */
export const ARROW_LEVEL_SPACING_DEG: readonly number[] = [10, 5, 2.5, 1.25];

/** Smallest on-screen spacing (CSS pixels) between arrows: finer levels are not drawn. */
export const ARROW_MIN_SPACING_PX = 40;

/**
 * The zoom level (index into {@link ARROW_LEVEL_SPACING_DEG}) for a camera at `distance` planet
 * radii from the centre with a vertical field of view `fovYDeg` on a `heightPx` tall viewport:
 * the finest level whose spacing, seen from the surface point under the camera (`distance - 1`
 * radii away), is at least {@link ARROW_MIN_SPACING_PX} pixels; the coarsest if none is.
 */
export function arrowLevelFor(distance: number, fovYDeg: number, heightPx: number): number {
  const focalPx = heightPx / (2 * Math.tan((fovYDeg * Math.PI) / 360));
  const range = Math.max(1e-3, distance - 1);
  for (let k = ARROW_LEVEL_SPACING_DEG.length - 1; k > 0; k--) {
    const px = (((ARROW_LEVEL_SPACING_DEG[k] as number) * Math.PI) / 180 / range) * focalPx;
    if (px >= ARROW_MIN_SPACING_PX) return k;
  }
  return 0;
}

/** A built arrow layer. */
export interface VectorArrows {
  readonly object: THREE.LineSegments;
  /** Number of arrows drawn (at the current level). */
  readonly count: number;
  /** Current zoom level (index into {@link ARROW_LEVEL_SPACING_DEG}). */
  readonly level: number;
  /** Picks the zoom level for the camera (see {@link arrowLevelFor}); cheap when unchanged. */
  setView(distance: number, fovYDeg: number, heightPx: number): void;
  dispose(): void;
}

/** Arrow colour: dark, so it reads on the light centre of the diverging ramp too. */
export const VECTOR_ARROW_COLOR = 0x10141c;

/**
 * Builds the arrow layer for a vector field (see {@link vectorArrowPositions}). It starts at the
 * level of `options.spacingDeg` (default 2.5 degrees) until {@link VectorArrows.setView} picks
 * one; each level's geometry is built the first time it is shown.
 */
export function createVectorArrows(
  grid: PlanetGrid,
  east: Float32Array,
  north: Float32Array,
  options: VectorArrowOptions = {},
): VectorArrows {
  const levels: (THREE.BufferGeometry | null)[] = ARROW_LEVEL_SPACING_DEG.map(() => null);
  const counts = ARROW_LEVEL_SPACING_DEG.map(() => 0);
  const geometryOf = (k: number): THREE.BufferGeometry => {
    let g = levels[k];
    if (!g) {
      const positions = vectorArrowPositions(grid, east, north, {
        ...options,
        spacingDeg: ARROW_LEVEL_SPACING_DEG[k] as number,
      });
      g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      levels[k] = g;
      counts[k] = positions.length / (3 * ARROW_VERTICES);
    }
    return g;
  };
  const wanted = options.spacingDeg ?? VECTOR_ARROW_DEFAULTS.spacingDeg;
  let level = ARROW_LEVEL_SPACING_DEG.indexOf(wanted);
  if (level < 0) level = ARROW_LEVEL_SPACING_DEG.length - 2;
  const material = new THREE.LineBasicMaterial({
    color: VECTOR_ARROW_COLOR,
    transparent: true,
    opacity: 0.8,
  });
  const object = new THREE.LineSegments(geometryOf(level), material);
  object.name = 'vector-arrows';
  object.frustumCulled = false;
  return {
    object,
    get count() {
      return counts[level] as number;
    },
    get level() {
      return level;
    },
    setView(distance, fovYDeg, heightPx) {
      const k = arrowLevelFor(distance, fovYDeg, heightPx);
      if (k === level) return;
      level = k;
      object.geometry = geometryOf(k);
    },
    dispose() {
      for (const g of levels) g?.dispose();
      material.dispose();
    },
  };
}
