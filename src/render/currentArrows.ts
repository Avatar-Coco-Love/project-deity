/**
 * Vector overlay arrows (M3-03): the ocean currents (and since M3-15 the winds) drawn as arrows.
 * One `LineSegments` draw call (shaft + two barbs per arrow) on an equal-area latitude-longitude
 * lattice, lifted slightly above sea level, depth-tested (hidden behind the planet), unlit.
 * M3-15: the lattice thins out with zoom (levels of 10, 5, 2.5 and 1.25 degrees, the finest whose
 * spacing stays >= {@link ARROW_MIN_SPACING_PX} on screen, built lazily), so the arrows stay
 * readable from orbit to close-ups. M3-23: a level is built a few lattice rows per frame
 * ({@link ArrowBuild}) while the previous one stays on screen. {@link ArrowBuild} and
 * {@link arrowLevelFor} are pure (tested); {@link createVectorArrows} wraps them in three.js.
 * See docs/ARCHITECTURE.md, "Ocean currents".
 */

import * as THREE from 'three';
import type { PlanetGrid } from '../world/planetGrid';
import { FOG_GLSL } from './fog';
import type { PlanetUniforms } from './planetMaterials';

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

type ArrowLayout = VectorArrowOptions &
  Required<Pick<VectorArrowOptions, keyof typeof VECTOR_ARROW_DEFAULTS>>;

/**
 * A resumable build of the arrows of one level (M3-23: 26k arrows do not fit one frame): lattice
 * row after row of {@link vectorArrowPositions}, stopping whenever the caller says so. The result
 * does not depend on how it was split.
 */
export class ArrowBuild {
  readonly #grid: PlanetGrid;
  readonly #east: Float32Array;
  readonly #north: Float32Array;
  readonly #options: ArrowLayout;
  /** Lattice spacing (radians) and number of rows, pole to pole. */
  readonly #step: number;
  readonly #rows: number;
  /** Next row to build. */
  #row = 0;
  readonly #out: Float32Array;
  #length = 0;

  constructor(
    grid: PlanetGrid,
    east: Float32Array,
    north: Float32Array,
    options: VectorArrowOptions = {},
  ) {
    this.#grid = grid;
    this.#east = east;
    this.#north = north;
    this.#options = { ...VECTOR_ARROW_DEFAULTS, ...options };
    this.#step = (this.#options.spacingDeg * Math.PI) / 180;
    this.#rows = Math.round(Math.PI / this.#step);
    let points = 0;
    for (let r = 0; r < this.#rows; r++) points += this.#columns(r);
    this.#out = new Float32Array(points * 3 * ARROW_VERTICES);
  }

  get done(): boolean {
    return this.#row >= this.#rows;
  }

  /** The vertex positions built so far (all of them once {@link done}). */
  get positions(): Float32Array {
    return this.#out.subarray(0, this.#length);
  }

  /** Builds lattice rows (at least one) until done or `stop()`; returns {@link done}. */
  run(stop: () => boolean = () => false): boolean {
    while (this.#row < this.#rows) {
      const any = this.#columns(this.#row) > 0;
      if (any) this.#buildRow(this.#row);
      this.#row++;
      if (any && stop()) break;
    }
    return this.done;
  }

  #latitude(r: number): number {
    return -Math.PI / 2 + (r + 0.5) * (Math.PI / this.#rows);
  }

  /** Lattice points in row `r`: 0 beyond the latitude limit. */
  #columns(r: number): number {
    const lat = this.#latitude(r);
    if (Math.abs(lat) > (this.#options.maxLatDeg * Math.PI) / 180) return 0;
    return Math.max(1, Math.round((2 * Math.PI * Math.cos(lat)) / this.#step));
  }

  #buildRow(r: number): void {
    const o = this.#options;
    const grid = this.#grid;
    const step = this.#step;
    const out = this.#out;
    const lat = this.#latitude(r);
    const cl = Math.cos(lat);
    const cols = this.#columns(r);
    // Stagger alternate rows by half a column (a less regular, more readable field).
    const offset = (r % 2) * 0.5;
    for (let k = 0; k < cols; k++) {
      const lon = -Math.PI + ((k + offset) * 2 * Math.PI) / cols;
      const px = cl * Math.sin(lon);
      const py = Math.sin(lat);
      const pz = cl * Math.cos(lon);
      const u = grid.sampleField(this.#east, px, py, pz);
      const v = grid.sampleField(this.#north, px, py, pz);
      const speed = Math.sqrt(u * u + v * v);
      if (!(speed >= o.minSpeed)) continue;
      const radius = o.lift
        ? o.radius + Math.max(0, grid.sampleField(o.lift.field, px, py, pz)) * o.lift.scale
        : o.radius;
      // Tangent basis: east = (cos lon, 0, -sin lon), north = (-sin lat sin lon, cos lat, ...).
      const ex = Math.cos(lon);
      const ez = -Math.sin(lon);
      const nx = -Math.sin(lat) * Math.sin(lon);
      const ny = cl;
      const nz = -Math.sin(lat) * Math.cos(lon);
      // The point moved by (a, b) radians along east / north and normalized, at `radius`.
      const push = (a: number, b: number): void => {
        const x = px + a * ex + b * nx;
        const y = py + b * ny;
        const z = pz + a * ez + b * nz;
        const s = radius / Math.sqrt(x * x + y * y + z * z);
        out[this.#length++] = x * s;
        out[this.#length++] = y * s;
        out[this.#length++] = z * s;
      };
      const len = 0.9 * step * Math.sqrt(Math.min(1, speed / o.refSpeed));
      const du = u / speed;
      const dv = v / speed;
      const h = len / 2;
      // Shaft.
      push(-h * du, -h * dv);
      push(h * du, h * dv);
      // Barbs from the head, rotated +-BARB_ANGLE back from the shaft.
      const b = BARB_SHARE * len;
      for (const sgn of [1, -1]) {
        const c = Math.cos(BARB_ANGLE);
        const s = sgn * Math.sin(BARB_ANGLE);
        const bu = -(du * c - dv * s);
        const bv = -(du * s + dv * c);
        push(h * du, h * dv);
        push(h * du + b * bu, h * dv + b * bv);
      }
    }
  }
}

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
  const build = new ArrowBuild(grid, east, north, options);
  build.run();
  return build.positions;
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

/** Main-thread time (ms) spent on building arrows per frame, give or take one lattice row. */
export const ARROW_BUILD_MS = 2;

/** The vector field an arrow layer draws, and how (the zoom picks the spacing). */
export interface VectorArrowSource {
  readonly grid: PlanetGrid;
  readonly east: Float32Array;
  readonly north: Float32Array;
  readonly options?: Omit<VectorArrowOptions, 'spacingDeg'>;
}

/** An arrow layer: one draw call, whatever the source and the zoom level. */
export interface VectorArrows {
  readonly object: THREE.LineSegments;
  /** Number of arrows drawn. */
  readonly count: number;
  /** Zoom level drawn (index into {@link ARROW_LEVEL_SPACING_DEG}); -1 before the first one. */
  readonly level: number;
  /** True while the level for the current view is being built (see {@link setView}). */
  readonly building: boolean;
  /**
   * Replaces the field. With `keepShown`, the arrows on screen stay until the new ones are built;
   * otherwise (another planet, a hidden layer) nothing is drawn until then.
   */
  setSource(source: VectorArrowSource | null, keepShown?: boolean): void;
  /**
   * Call once per frame while visible: picks the zoom level for the camera ({@link arrowLevelFor})
   * and builds it for at most about {@link ARROW_BUILD_MS}. The previous level stays on screen
   * until the new one is complete; a level the zoom has left is not worked on.
   */
  setView(distance: number, fovYDeg: number, heightPx: number): void;
  dispose(): void;
}

/** Arrow colour: dark, so it reads on the light centre of the diverging ramp too. */
export const VECTOR_ARROW_COLOR = 0x10141c;

/** One zoom level of a source: under construction, or finished (`geometry`). */
interface ArrowLevel {
  build: ArrowBuild | null;
  geometry: THREE.BufferGeometry | null;
}

/**
 * Creates an empty arrow layer; `now` is the clock (ms) of the per-frame build budget. With the
 * planet's `uniforms` the arrows end at the fog of war (M4-01).
 */
export function createVectorArrows(
  now: () => number = () => performance.now(),
  uniforms: PlanetUniforms | null = null,
): VectorArrows {
  const material = new THREE.LineBasicMaterial({
    color: VECTOR_ARROW_COLOR,
    transparent: true,
    opacity: 0.8,
  });
  if (uniforms) {
    const { uFogMap, uFogOn, uFogMix } = uniforms.values;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { uFogMap, uFogOn, uFogMix });
      // The vertices are in planet coordinates.
      shader.vertexShader = shader.vertexShader.replace(
        'void main() {',
        'varying highp vec3 vFogPos;\nvoid main() {\n  vFogPos = position;',
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        `varying highp vec3 vFogPos;\n${FOG_GLSL}\nvoid main() {
  if (fogLife(fogValue(normalize(vFogPos))) < 0.5) discard;`,
      );
    };
  }
  const empty = new THREE.BufferGeometry();
  empty.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  const object = new THREE.LineSegments(empty, material);
  object.name = 'vector-arrows';
  object.frustumCulled = false;

  let source: VectorArrowSource | null = null;
  let levels: ArrowLevel[] = [];
  let level = -1;
  let building = false;
  /** Shown geometry of an earlier source, kept until the new source has one. */
  let stale: THREE.BufferGeometry | null = null;

  const show = (geometry: THREE.BufferGeometry, k: number): void => {
    object.geometry = geometry;
    level = k;
    stale?.dispose();
    stale = null;
  };
  /** Drops the levels of the current source, except the geometry `keep`. */
  const release = (keep: THREE.BufferGeometry | null): void => {
    for (const l of levels) if (l.geometry !== keep) l.geometry?.dispose();
    levels = [];
  };

  return {
    object,
    get count() {
      return object.geometry.getAttribute('position').count / ARROW_VERTICES;
    },
    get level() {
      return level;
    },
    get building() {
      return building;
    },
    setSource(next, keepShown = false) {
      const shown = object.geometry;
      if (next && keepShown && shown !== empty) {
        release(shown);
        stale = shown;
      } else {
        release(null);
        show(empty, -1);
      }
      source = next;
      building = next !== null;
      if (next) levels = ARROW_LEVEL_SPACING_DEG.map(() => ({ build: null, geometry: null }));
    },
    setView(distance, fovYDeg, heightPx) {
      if (!source) return;
      const k = arrowLevelFor(distance, fovYDeg, heightPx);
      const l = levels[k] as ArrowLevel;
      if (!l.geometry) {
        const end = now() + ARROW_BUILD_MS;
        building = true;
        l.build ??= new ArrowBuild(source.grid, source.east, source.north, {
          ...source.options,
          spacingDeg: ARROW_LEVEL_SPACING_DEG[k] as number,
        });
        if (!l.build.run(() => now() >= end)) return;
        l.geometry = new THREE.BufferGeometry();
        l.geometry.setAttribute('position', new THREE.BufferAttribute(l.build.positions, 3));
        l.build = null;
      }
      building = false;
      if (object.geometry !== l.geometry) show(l.geometry, k);
    },
    dispose() {
      release(null);
      stale?.dispose();
      stale = null;
      source = null;
      building = false;
      object.geometry = empty;
      level = -1;
      empty.dispose();
      material.dispose();
    },
  };
}
