/**
 * Instancing layer (M3-05): budget-aware pools of instanced low-poly meshes for small things drawn
 * by the thousand near the camera, and the shader helpers they share. Vegetation is the first user
 * (`render/vegetation.ts`); wildlife (M3-08) and ambient life (M3-16) are meant to reuse it. See
 * docs/ARCHITECTURE.md, "Vegetation rendering" (instancing interface).
 *
 * - {@link InstancePool}: one draw call. A base mesh (`BufferGeometry`, indexed or not) drawn
 *   `count` times with typed per-instance attributes (`InstancedBufferAttribute`s that grow by
 *   doubling). Fill it with `begin` / `reserve` / `array` / `end`; only the written range is
 *   uploaded. The mesh is never frustum-culled by three.js (instances are spread over many chunks);
 *   callers cull per source (chunk) before filling.
 * - {@link instanceTriangleBudget}: what is left of the frame's triangle budget after the terrain
 *   (and a reserve for the other passes): the explicit split of "Performance budgets".
 * - {@link planInstanceSources}: which sources (e.g. chunks), nearest first, fit that budget with
 *   per-pool distance limits, and where the budget cut them (callers fade out before the cut).
 * - {@link INSTANCE_GLSL}: surface frame on the planet, distance fade, wind sway.
 */

import * as THREE from 'three';

/** Typed arrays an instance attribute can use. */
export type InstanceArray = Float32Array | Int16Array | Uint16Array | Uint8Array;

/** One per-instance attribute of an {@link InstancePool}. */
export interface InstanceAttributeSpec {
  /** Attribute name in the shader. */
  readonly name: string;
  readonly itemSize: number;
  readonly type: 'float32' | 'int16' | 'uint16' | 'uint8';
  /** Read as normalized ([0, 1] / [-1, 1]) in the shader. Default false (raw values as floats). */
  readonly normalized?: boolean;
}

/** Options of {@link InstancePool}. */
export interface InstancePoolOptions {
  readonly name: string;
  /** The mesh drawn per instance (positions and whatever its material reads). */
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  readonly attributes: readonly InstanceAttributeSpec[];
  /** Initial capacity in instances (grows by doubling). Default 256. */
  readonly capacity?: number;
}

function allocate(type: InstanceAttributeSpec['type'], length: number): InstanceArray {
  switch (type) {
    case 'float32':
      return new Float32Array(length);
    case 'int16':
      return new Int16Array(length);
    case 'uint16':
      return new Uint16Array(length);
    default:
      return new Uint8Array(length);
  }
}

/** Triangles of one instance of `geometry` (indexed or not). */
export function geometryTriangles(geometry: THREE.BufferGeometry): number {
  const n = geometry.index ? geometry.index.count : (geometry.getAttribute('position')?.count ?? 0);
  return Math.floor(n / 3);
}

/**
 * A pool of instances of one base mesh: one draw call, `count * trianglesPerInstance` triangles.
 * Not thread-safe across fills: `array(name)` is valid until the next `reserve`.
 */
export class InstancePool {
  readonly mesh: THREE.Mesh;
  readonly trianglesPerInstance: number;
  readonly #base: THREE.BufferGeometry;
  readonly #specs: readonly InstanceAttributeSpec[];
  #geometry!: THREE.InstancedBufferGeometry;
  #arrays = new Map<string, InstanceArray>();
  #attrs = new Map<string, THREE.InstancedBufferAttribute>();
  #capacity = 0;
  #count = 0;
  #filling = 0;

  constructor(options: InstancePoolOptions) {
    this.#base = options.geometry;
    this.#specs = options.attributes;
    this.trianglesPerInstance = geometryTriangles(options.geometry);
    this.mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), options.material);
    this.mesh.name = options.name;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.#grow(Math.max(1, options.capacity ?? 256));
  }

  /** Instances drawn. */
  get count(): number {
    return this.#count;
  }

  /** Instances the buffers hold before they grow. */
  get capacity(): number {
    return this.#capacity;
  }

  /** Triangles drawn (what `renderer.info` counts for this pool). */
  get triangles(): number {
    return this.#count * this.trianglesPerInstance;
  }

  /** Starts a new fill (the previous instances are replaced at `end`). */
  begin(): void {
    this.#filling = 0;
  }

  /** Reserves `n` more instances of the current fill, growing the buffers; returns the first. */
  reserve(n: number): number {
    const first = this.#filling;
    const need = first + n;
    if (need > this.#capacity) {
      let cap = this.#capacity;
      while (cap < need) cap *= 2;
      this.#grow(cap, first);
    }
    this.#filling = need;
    return first;
  }

  /** The typed array of attribute `name` (`capacity * itemSize`); valid until the next `reserve`. */
  array(name: string): InstanceArray {
    const a = this.#arrays.get(name);
    if (!a) throw new Error(`InstancePool ${this.mesh.name}: no attribute '${name}'`);
    return a;
  }

  /** Ends the fill: draws the reserved instances and uploads only their range. */
  end(): void {
    this.#count = this.#filling;
    this.#geometry.instanceCount = this.#count;
    for (const spec of this.#specs) {
      const attr = this.#attrs.get(spec.name) as THREE.InstancedBufferAttribute;
      attr.clearUpdateRanges();
      if (this.#count > 0) {
        attr.addUpdateRange(0, this.#count * spec.itemSize);
        attr.needsUpdate = true;
      }
    }
    this.mesh.visible = this.#count > 0;
  }

  /** Frees the GPU buffers (the base geometry is the caller's). */
  dispose(): void {
    this.#geometry.dispose();
  }

  /** Reallocates every attribute with room for `capacity`, keeping the first `keep` instances. */
  #grow(capacity: number, keep = 0): void {
    const g = new THREE.InstancedBufferGeometry();
    g.index = this.#base.index;
    for (const [name, attr] of Object.entries(this.#base.attributes)) g.setAttribute(name, attr);
    for (const spec of this.#specs) {
      const array = allocate(spec.type, capacity * spec.itemSize);
      const old = this.#arrays.get(spec.name);
      if (old && keep > 0) array.set(old.subarray(0, keep * spec.itemSize));
      const attr = new THREE.InstancedBufferAttribute(
        array,
        spec.itemSize,
        spec.normalized ?? false,
      );
      attr.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(spec.name, attr);
      this.#arrays.set(spec.name, array);
      this.#attrs.set(spec.name, attr);
    }
    g.instanceCount = this.#count;
    // The old geometry's GPU buffers are freed (the base attributes are uploaded again, small).
    if (this.#geometry) this.#geometry.dispose();
    this.#geometry = g;
    this.mesh.geometry = g;
    this.#capacity = capacity;
  }
}

/** Split of the frame's triangle budget between the terrain and instanced layers. */
export interface InstanceBudgetOptions {
  /** The frame's budget ("Performance budgets": 150k visible triangles). */
  readonly total: number;
  /** Kept for the other passes (sky, clouds, rain, marker). */
  readonly reserve: number;
  /** Most triangles the instanced layer may use even when the terrain leaves more. */
  readonly cap: number;
}

/**
 * Triangles an instanced layer may draw this frame: what the terrain (`terrainTriangles`, the
 * triangles of the terrain pieces three.js will draw, i.e. inside the frustum) and the reserve leave
 * of the total, at most `cap`, never negative. The terrain keeps its own cap (`LOD_MAX_LEAVES`):
 * the instanced layer scales with what is left (decision in docs/ARCHITECTURE.md).
 */
export function instanceTriangleBudget(
  terrainTriangles: number,
  options: InstanceBudgetOptions,
): number {
  const left = options.total - options.reserve - terrainTriangles;
  return Math.max(0, Math.min(options.cap, left));
}

/** One source of instances (e.g. a chunk's plants), with its instance count per pool. */
export interface InstanceSource {
  /** Nearest distance from the camera (world units). */
  readonly distance: number;
  /** Instances per pool (index = pool). */
  readonly counts: readonly number[];
}

/** Result of {@link planInstanceSources}. */
export interface InstancePlan {
  /** Per source (input order), per pool: whether its instances are drawn. */
  readonly include: readonly (readonly boolean[])[];
  /** Triangles of the plan. */
  readonly triangles: number;
  /**
   * Per pool: the nearest distance of the first source the budget dropped although the pool
   * wanted it (Infinity when nothing was dropped). Fade the pool out before it.
   */
  readonly cut: readonly number[];
}

/**
 * Plans which sources to draw: nearest first, a source's instances of pool `p` are wanted when it
 * is nearer than `maxDistance[p]`; whole sources are taken while the wanted triangles fit
 * `budget`, and the first source that does not fit stops the plan for every pool (so what is
 * drawn is always the nearest part; farther sources would be the least visible). `sources` must
 * be sorted by distance.
 */
export function planInstanceSources(
  sources: readonly InstanceSource[],
  trianglesPerInstance: readonly number[],
  maxDistance: readonly number[],
  budget: number,
): InstancePlan {
  const pools = trianglesPerInstance.length;
  const include: boolean[][] = [];
  const cut = new Array<number>(pools).fill(Infinity);
  let used = 0;
  let stopped = false;
  for (const s of sources) {
    const row = new Array<boolean>(pools).fill(false);
    include.push(row);
    let need = 0;
    for (let p = 0; p < pools; p++) {
      if (s.distance < (maxDistance[p] as number) && (s.counts[p] as number) > 0) {
        need += (s.counts[p] as number) * (trianglesPerInstance[p] as number);
      }
    }
    if (need === 0) continue;
    if (stopped || used + need > budget) {
      stopped = true;
      for (let p = 0; p < pools; p++) {
        if (s.distance < (maxDistance[p] as number) && (s.counts[p] as number) > 0) {
          cut[p] = Math.min(cut[p] as number, s.distance);
        }
      }
      continue;
    }
    used += need;
    for (let p = 0; p < pools; p++) {
      row[p] = s.distance < (maxDistance[p] as number) && (s.counts[p] as number) > 0;
    }
  }
  return { include, triangles: used, cut };
}

/**
 * Frame-rate independent approach of `value` toward `target` with time constant `tau` (s).
 * Instanced layers move their fade distances with it, so a budget cut fades instead of popping.
 */
export function approach(value: number, target: number, dt: number, tau: number): number {
  if (!Number.isFinite(value)) return target;
  if (!(dt > 0)) return value;
  return target + (value - target) * Math.exp(-dt / tau);
}

/**
 * Shader helpers for instances standing on the planet (GLSL, no uniforms of its own):
 * - `surfaceFrame(up, angle)`: a right-handed tangent frame at unit `up` (columns: a horizontal
 *   axis turned by `angle` rad from east, `up`, and their cross product), so meshes modelled with
 *   y up keep their winding (stable near the poles);
 * - `distanceFade(dist, fade)`: 1 nearer than `fade.x`, 0 beyond `fade.y` (world units), smooth;
 * - `windSway(wind, h, phase, time)`: displacement (world units per unit of `wind`) of a point
 *   at height fraction `h` of an instance swaying in `wind` (world-space vector, units of the
 *   instance's height per m/s are up to the caller), a slow sway plus a quicker flutter.
 */
export const INSTANCE_GLSL = /* glsl */ `
mat3 surfaceFrame(vec3 up, float angle) {
  vec3 ref = abs(up.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 east = normalize(cross(ref, up));
  vec3 north = cross(up, east);
  vec3 x = cos(angle) * east + sin(angle) * north;
  // Right-handed: local (x, y, z) -> (x, up, x cross up).
  return mat3(x, up, cross(x, up));
}
float distanceFade(float dist, vec2 fade) {
  return 1.0 - smoothstep(fade.x, fade.y, dist);
}
vec3 windSway(vec3 wind, float h, float phase, float time) {
  float slow = sin(time * 1.3 + phase);
  float quick = sin(time * 3.7 + phase * 2.3) * 0.35;
  return wind * (h * h * (0.6 + 0.4 * slow + quick));
}
`;
