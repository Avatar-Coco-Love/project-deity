/**
 * Close-up shadows (M3-32, quality `high` only): one map of the depth toward the sun around the
 * camera's target, drawn once a frame before the picture, and soft blobs on the ground under what
 * stands too far off for it. What casts is drawn by the vertex shader of the visible thing
 * ({@link shadowMaterial}), so it moves as that does. The rules are in `shadowFormulas.ts`.
 */

import * as THREE from 'three';
import type { Vec3 } from '../shared/math';
import { PLANET_RADIUS_M } from '../shared/scale';
import { glslFloat as f } from './atmosphere';
import { CLOUD_SHADOW_GLSL } from './cloudField';
import { FOG_GLSL } from './fog';
import { type InstanceAttributeSpec, InstancePool } from './instancing';
import { type PlanetUniforms, cloudFieldUniforms } from './planetMaterials';
import { QUALITY_DEFINE } from './quality';
import {
  BLOB_GLSL,
  BLOB_TRIANGLES,
  SHADOW_CAST_FRAGMENT,
  SHADOW_DEFINE,
  SHADOW_MAP_SIZE,
  SHADOW_PLACE_GLSL,
  SHADOW_TRIANGLES,
  blobLight,
  blobDrawn,
  easeReach,
  lightAxes,
  shadowExtent,
  shadowRings,
  shadowStrength,
  snapShadowCentre,
} from './shadowFormulas';
import type { ShapeTable } from './shadowShapes';

/** The uniforms of `SHADOW_GLSL` and `SHADOW_PLACE_GLSL`, for every material that takes or throws shadows. */
export function shadowUniforms({
  values,
}: PlanetUniforms): Pick<
  PlanetUniforms['values'],
  'uShadowMap' | 'uShadowAt' | 'uShadowView' | 'uShadow'
> {
  const { uShadowMap, uShadowAt, uShadowView, uShadow } = values;
  return { uShadowMap, uShadowAt, uShadowView, uShadow };
}

const shapeTexture = ({ texels, vertexCount, rows }: ShapeTable): THREE.DataTexture => {
  const t = new THREE.DataTexture(texels, vertexCount, 2 * rows, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
};

/**
 * The material that draws the shadow of what `visible` draws: the same vertex shader and uniforms, but
 * with the vertices of `shape` in place of its table, if there is one.
 */
export function shadowMaterial(
  visible: THREE.ShaderMaterial,
  shape: ShapeTable | null = null,
): THREE.ShaderMaterial {
  const defines = Object.entries(visible.defines ?? {}).filter(([k]) => k !== QUALITY_DEFINE);
  const table = shape && shapeTexture(shape);
  const material = new THREE.ShaderMaterial({
    name: `${visible.name}-shadow`,
    defines: { ...Object.fromEntries(defines), [SHADOW_DEFINE]: '' },
    uniforms: table ? { ...visible.uniforms, uMesh: { value: table } } : visible.uniforms,
    vertexShader: visible.vertexShader,
    fragmentShader: SHADOW_CAST_FRAGMENT,
    side: THREE.DoubleSide,
  });
  if (table) material.userData.table = table;
  return material;
}

/** Numbers per thing in {@link ShadowCaster.places}. */
export const PLACE_STRIDE = 4;

/** One kind of thing that throws shadows. */
export interface ShadowCaster {
  /** Those drawn into the map, with a {@link shadowMaterial}. */
  readonly pool: InstancePool;
  /** Per thing: where it stands (world units) and the radius of its blob (metres). */
  readonly places: Float64Array;
  /** Fills {@link places} with what is there within `reachM` of `at`, or more; returns how many. */
  gather(at: Vec3, reachM: number, camera: Vec3): number;
  /** Puts the `i`-th of them into {@link pool} (between its `begin` and `end`). */
  take(i: number): void;
}

/** What {@link drawnCaster} needs to know of a pool on screen. */
export interface DrawnCasterOptions {
  readonly name: string;
  /** The pools on screen; their `iPos` is metres from the camera and the size. */
  readonly from: readonly InstancePool[];
  /**
   * Its shape in the map, asked for once there are shadows: `low` does not work it out. With a `table`,
   * which takes the place of the `uMesh` of the material, the numbers of its vertices.
   */
  readonly shape: () => { readonly geometry: THREE.BufferGeometry; readonly table?: ShapeTable };
  readonly material: THREE.ShaderMaterial;
  readonly attributes: readonly InstanceAttributeSpec[];
  readonly isShown: () => boolean;
  /** Radius of its blob (metres). */
  readonly blobM: (pool: InstancePool, i: number) => number;
  /** Set to 1 in the shadow: what the camera looks through still stands there. */
  readonly whole?: { readonly name: string; readonly itemSize: number; readonly at: number };
}

/** What a layer draws in pools near the camera, as casters. */
export function drawnCaster(options: DrawnCasterOptions, radius: number): ShadowCaster {
  const { from, attributes, whole } = options;
  const toWorld = radius / PLANET_RADIUS_M;
  let made: InstancePool | null = null;
  const make = (): InstancePool => {
    const { geometry, table } = options.shape();
    const pool = new InstancePool({
      ...{ name: options.name, geometry, attributes, capacity: 32 },
      material: shadowMaterial(options.material, table),
    });
    pool.begin();
    pool.end();
    return pool;
  };
  let places = new Float64Array(PLACE_STRIDE * 64);
  return {
    get pool() {
      return (made ??= make());
    },
    get places() {
      return places;
    },
    gather(_at, _reachM, camera) {
      if (!options.isShown()) return 0;
      let n = 0;
      const count = from.reduce((sum, p) => sum + p.count, 0);
      if (places.length < PLACE_STRIDE * count) places = new Float64Array(2 * PLACE_STRIDE * count);
      for (const p of from) {
        const iPos = p.array('iPos');
        for (let i = 0; i < p.count; i++, n++) {
          const o = PLACE_STRIDE * n;
          places[o] = camera.x + (iPos[4 * i] as number) * toWorld;
          places[o + 1] = camera.y + (iPos[4 * i + 1] as number) * toWorld;
          places[o + 2] = camera.z + (iPos[4 * i + 2] as number) * toWorld;
          places[o + 3] = options.blobM(p, i);
        }
      }
      return n;
    },
    take(i) {
      let k = i;
      const p = from.find((q) => k < q.count || ((k -= q.count), false)) as InstancePool;
      const pool = this.pool;
      const to = pool.reserve(1);
      for (const { name, itemSize } of attributes) {
        const source = p.array(name);
        const target = pool.array(name);
        for (let c = 0; c < itemSize; c++) {
          target[itemSize * to + c] = source[itemSize * k + c] as number;
        }
      }
      if (whole) pool.array(whole.name)[whole.itemSize * to + whole.at] = 1;
    },
  };
}

const BLOB_VERTEX = /* glsl */ `
uniform float uPlanetRadius;
uniform highp vec4 uShadow;
uniform highp vec2 uBlob;
uniform highp vec2 uLight;
attribute highp vec4 iPos;
attribute mediump float iCover;
varying mediump vec2 vAt;
varying mediump float vDark;
${SHADOW_PLACE_GLSL}
${FOG_GLSL}
${CLOUD_SHADOW_GLSL}
${BLOB_GLSL}
void main() {
  float toWorld = uPlanetRadius / ${f(PLANET_RADIUS_M)};
  vec3 up = normalize(iPos.xyz);
  highp float away = distance(iPos.xyz, uShadowAt) / toWorld;
  float dark = blobDarkness(uLight.x * (1.0 - cloudShade(iPos.xyz)), uLight.y, uShadow.x, iCover);
  // As much as the map leaves, up to where they end themselves.
  vDark = smoothstep(uShadow.y, uShadow.z, away) *
    (1.0 - smoothstep(uBlob.x, uBlob.y, away)) * fogLife(fogValue(up)) * dark;
  vAt = position.xy;
  // Drawn out away from the sun as the real shadow is.
  float high = dot(up, uSunDir);
  vec3 from = (uSunDir - up * high) / max(sqrt(1.0 - high * high), 0.001);
  float drawn = blobDrawn(high);
  vec3 off = -from * ((position.x * (1.0 + drawn) + drawn) * iPos.w) +
    cross(up, from) * (position.y * iPos.w);
  vec3 at = iPos.xyz + off * toWorld;
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
  // The ground is not level: it lies over what is up to this much nearer.
  vec4 lifted = projectionMatrix * viewMatrix *
    vec4(at + normalize(cameraPosition - at) * (0.6 * iPos.w * toWorld), 1.0);
  gl_Position.z = lifted.z / lifted.w * gl_Position.w;
}
`;

const BLOB_FRAGMENT = /* glsl */ `
varying mediump vec2 vAt;
varying mediump float vDark;
void main() {
  mediump float t = max(0.0, 1.0 - dot(vAt, vAt));
  gl_FragColor = vec4(0.0, 0.0, 0.0, vDark * smoothstep(0.0, 0.8, t));
}
`;

/** What the shadows of a frame cost and where they are. */
export interface ShadowStats {
  /** Share of the sunlight they take; 0 = no pass. */
  readonly strength: number;
  /** Things and triangles in the map, and its draw calls. */
  readonly casters: number;
  readonly triangles: number;
  readonly drawCalls: number;
  readonly blobs: number;
  /** Triangles that were over for them. */
  readonly left: number;
  /** How far from the target they reach, and half the side of the map (metres). */
  readonly reachM: number;
  readonly blobReachM: number;
  readonly extentM: number;
  readonly updateMs: number;
}

const NO_STATS: ShadowStats = {
  ...{ strength: 0, casters: 0, triangles: 0, drawCalls: 0, blobs: 0 },
  ...{ left: 0, reachM: 0, blobReachM: 0, extentM: 0, updateMs: 0 },
};

/** One frame, for {@link ShadowLayer.update}. */
export interface ShadowFrame {
  /** What the camera looks at (world units), and how far it is from it (metres). */
  readonly target: Vec3;
  readonly rangeM: number;
  /** False: nothing that casts is on screen (an overlay, before the world is shown). */
  readonly show: boolean;
  readonly camera: Vec3;
  /** Seconds since the last frame. */
  readonly dt: number;
  /** Triangles that everything else leaves of the frame's budget; asked for only if there are shadows. */
  readonly left: () => number;
}

export interface ShadowLayer {
  /** The blobs, for the scene. */
  readonly object: THREE.Object3D;
  /** Chooses what casts, once everything has its place for this frame. */
  update(frame: ShadowFrame): void;
  /** Draws the map, or does nothing at all if there are no shadows now. */
  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void;
  /** Compiles the shaders of the pass, if they are needed at this quality. */
  compile(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void;
  readonly stats: ShadowStats;
  dispose(): void;
}

/** How far beyond the map's half-side things get blobs. */
const BLOB_REACH = 2;
/** How far toward the sun the choice is made at most (metres). */
const ASIDE_M = 16;
/** What the shadow map covers beyond the last shadow that may be seen in it. */
const MAP_ROOM = 0.98;
/** Share of their triangles they aim at: on the way there things come and go. */
const AIM = 0.94;
/** Room before and behind the ground in the map (metres), for what is higher or lower. */
const DEPTH_ROOM_M = 90;

/** Side of the cells (metres) in which overlapping blobs are counted, and how many cells are kept. */
const CROWD_CELL_M = 16;
const crowding = new Float32Array(4096);
/** The cell of a place; two far ones can share a number, which only makes their blobs lighter. */
const crowdCell = (places: Float64Array, o: number, toWorld: number): number => {
  const s = 1 / (CROWD_CELL_M * toWorld);
  const x = Math.floor((places[o] as number) * s);
  const y = Math.floor((places[o + 1] as number) * s);
  const z = Math.floor((places[o + 2] as number) * s);
  return (Math.imul(x, 73_856_093) ^ Math.imul(y, 19_349_663) ^ Math.imul(z, 83_492_791)) & 4095;
};

export function createShadowLayer(options: {
  readonly radius: number;
  readonly uniforms: PlanetUniforms;
  readonly casters: () => readonly ShadowCaster[];
}): ShadowLayer {
  const { radius, uniforms, casters } = options;
  const shared = uniforms.values;
  const toWorld = radius / PLANET_RADIUS_M;
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const distanceM = (a: Vec3, b: Vec3): number =>
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / toWorld;
  let map: THREE.WebGLRenderTarget | null = null;

  const quad = new THREE.BufferGeometry();
  quad.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
  );
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  /** How bright the ground is by the sun and by the sky. */
  const light = { value: new THREE.Vector2() };
  const blobFade = { value: new THREE.Vector2(0, 1) };
  const blobs = new InstancePool({
    name: 'shadow-blobs',
    geometry: quad,
    material: new THREE.ShaderMaterial({
      name: 'shadow-blobs',
      uniforms: {
        uPlanetRadius: shared.uPlanetRadius,
        uSunDir: shared.uSunDir,
        ...shadowUniforms(uniforms),
        ...cloudFieldUniforms(uniforms),
        uBlob: blobFade,
        uLight: light,
        uFogMap: shared.uFogMap,
        uFogOn: shared.uFogOn,
        uFogMix: shared.uFogMix,
      },
      vertexShader: BLOB_VERTEX,
      fragmentShader: BLOB_FRAGMENT,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
    }),
    attributes: [
      { name: 'iPos', itemSize: 4, type: 'float32' },
      { name: 'iCover', itemSize: 1, type: 'float32' },
    ],
    capacity: BLOB_TRIANGLES / 2,
  });
  blobs.begin();
  blobs.end();

  let strength = 0;
  let extentM = 0;
  /** How far things are in the map, and blobs beyond it (metres from the middle of the choice). */
  let reachM = NaN;
  let blobReachM = NaN;
  let centre: Vec3 | null = null;
  let stats = NO_STATS;
  /** Distance of every thing from the middle (metres), per caster; kept from frame to frame. */
  const distances = new Map<ShadowCaster, Float64Array>();
  const awayOf = (c: ShadowCaster, count: number): Float64Array => {
    let a = distances.get(c);
    if (!a || a.length < count) distances.set(c, (a = new Float64Array(2 * count + 16)));
    return a;
  };

  const release = (): void => {
    map?.depthTexture?.dispose();
    map?.dispose();
    map = null;
    shared.uShadowMap.value = null;
  };
  const allocate = (): THREE.WebGLRenderTarget => {
    const depthTexture = new THREE.DepthTexture(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    depthTexture.type = THREE.UnsignedShortType;
    depthTexture.compareFunction = THREE.LessEqualCompare;
    depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
    // The colour is never read: the smallest there is.
    return new THREE.WebGLRenderTarget(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, {
      ...{ depthTexture, format: THREE.RedFormat, generateMipmaps: false },
    });
  };
  /** No shadows in this frame: nothing is drawn, read or kept in the pools. */
  const none = (): void => {
    strength = shared.uShadow.value.x = 0;
    blobs.mesh.visible = false;
    centre = null;
    reachM = blobReachM = NaN;
    stats = NO_STATS;
  };
  /** Those that ever were in the pass. */
  const attached = new Set<InstancePool>();
  const attach = (): void => {
    for (const { pool } of casters()) {
      attached.add(pool);
      if (!pool.mesh.parent) scene.add(pool.mesh);
    }
  };

  return {
    object: blobs.mesh,
    get stats() {
      return stats;
    },
    update({ target, rangeM, show, camera, dt, left }) {
      const t0 = performance.now();
      if (uniforms.quality.level !== 'high') {
        if (map) release();
        none();
        return;
      }
      const l = Math.hypot(target.x, target.y, target.z) || 1;
      const { x, y, z } = shared.uSunDir.value;
      strength = show
        ? shadowStrength((target.x * x + target.y * y + target.z * z) / l, rangeM)
        : 0;
      if (strength === 0) {
        none();
        return;
      }
      // A smaller map only once nothing is left beyond it.
      const wantM = shadowExtent(rangeM, extentM);
      if (!(wantM < extentM && reachM > wantM)) extentM = wantM;
      const most = left();
      // Elsewhere all at once: there is nothing to keep steady.
      if (centre && distanceM(centre, target) > extentM) {
        reachM = blobReachM = NaN;
        extentM = wantM;
      }
      const all = casters();
      attach();
      const sun = shared.uSunDir.value;
      const texelM = (2 * extentM) / SHADOW_MAP_SIZE;
      centre = snapShadowCentre(centre, target, sun, texelM * toWorld);
      // What stands toward the sun throws its shadow this way: the choice is made a little that way.
      const high = (target.x * sun.x + target.y * sun.y + target.z * sun.z) / l;
      const flat = Math.sqrt(Math.max(1e-6, 1 - high * high));
      const asideM = Math.min(ASIDE_M, (8 * flat) / high);
      const k = (asideM * toWorld) / flat;
      const from = {
        x: centre.x + k * (sun.x - (high * target.x) / l),
        y: centre.y + k * (sun.y - (high * target.y) / l),
        z: centre.z + k * (sun.z - (high * target.z) / l),
      };
      const farM = BLOB_REACH * extentM;
      // What is on its way in from a wider view is still there.
      const gatherM = Math.max(farM, blobReachM || 0);
      shadowRings.clear();
      const near = all.map((c) => {
        const count = c.gather(from, gatherM, camera);
        const { places } = c;
        const tris = c.pool.trianglesPerInstance;
        const awayM = awayOf(c, count);
        for (let i = 0; i < count; i++) {
          const o = PLACE_STRIDE * i;
          const dx = (places[o] as number) - from.x;
          const dy = (places[o + 1] as number) - from.y;
          const dz = (places[o + 2] as number) - from.z;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) / toWorld;
          awayM[i] = d;
          shadowRings.add(d / extentM, tris);
        }
        return { c, count, awayM };
      });
      const goalM = extentM * shadowRings.reach(AIM * (SHADOW_TRIANGLES - BLOB_TRIANGLES));
      reachM = Math.min(
        easeReach(reachM, Math.min(MAP_ROOM * wantM, goalM), dt),
        // At once only where there is nothing left to draw them with.
        extentM * shadowRings.reach(most - Math.min(BLOB_TRIANGLES, most / 4)),
      );
      const endM = Math.max(1, reachM - asideM);
      // Blobs begin where the map starts to fade.
      const startM = Math.max(0, 0.7 * endM - asideM);
      let inMap = 0;
      shadowRings.clear();
      for (const { c, count, awayM } of near) {
        for (let i = 0; i < count; i++) {
          const d = awayM[i] as number;
          if (d < reachM) inMap += c.pool.trianglesPerInstance;
          if (d >= startM && (c.places[PLACE_STRIDE * i + 3] as number) > 0)
            shadowRings.add(d / gatherM, blobs.trianglesPerInstance);
        }
      }
      blobReachM = Math.min(
        easeReach(
          blobReachM,
          Math.min(farM, gatherM * shadowRings.reach(AIM * BLOB_TRIANGLES)),
          dt,
        ),
        gatherM * shadowRings.reach(most - inMap),
      );

      // Where many blobs lie on each other, in a wood, each is lighter: together no darker than one.
      const isBlob = (d: number, sizeM: number): boolean =>
        d >= startM && d < blobReachM && sizeM > 0;
      const longer = 1 + blobDrawn(high);
      crowding.fill(0);
      for (const { c, count, awayM } of near) {
        for (let i = 0; i < count; i++) {
          const sizeM = c.places[PLACE_STRIDE * i + 3] as number;
          if (!isBlob(awayM[i] as number, sizeM)) continue;
          const cell = crowdCell(c.places, PLACE_STRIDE * i, toWorld);
          crowding[cell] =
            (crowding[cell] as number) + (Math.PI * sizeM * sizeM * longer) / CROWD_CELL_M ** 2;
        }
      }
      const { sun: bySun, sky: bySky } = blobLight(high);
      light.value.set(bySun, bySky);
      blobs.begin();
      let cast = 0;
      for (const { c, count, awayM } of near) {
        c.pool.begin();
        for (let i = 0; i < count; i++) {
          const d = awayM[i] as number;
          if (d < reachM) {
            c.take(i);
            cast++;
          }
          const o = PLACE_STRIDE * i;
          // Birds have no blob.
          if (!isBlob(d, c.places[o + 3] as number)) continue;
          const b = blobs.reserve(1);
          const iPos = blobs.array('iPos');
          for (let q = 0; q < 4; q++) iPos[4 * b + q] = c.places[o + q] as number;
          blobs.array('iCover')[b] = crowding[crowdCell(c.places, o, toWorld)] as number;
        }
        c.pool.end();
      }
      blobs.end();

      shared.uShadow.value.set(strength, 0.7 * endM, endM, texelM);
      const blobEndM = Math.max(1, blobReachM - asideM);
      blobFade.value.set(0.6 * blobEndM, blobEndM);
      shared.uShadowAt.value.set(centre.x, centre.y, centre.z);
      const { across: a, along: b } = lightAxes(sun);
      const s = 1 / (extentM * toWorld);
      const d = -1 / ((extentM + DEPTH_ROOM_M) * toWorld);
      const rows = [a.x * s, a.y * s, a.z * s, 0, b.x * s, b.y * s, b.z * s, 0];
      rows.push(sun.x * d, sun.y * d, sun.z * d, 0, 0, 0, 0, 1);
      shared.uShadowView.value.fromArray(rows).transpose();
      stats = {
        strength,
        casters: cast,
        triangles: all.reduce((sum, c) => sum + c.pool.triangles, 0),
        drawCalls: all.filter((c) => c.pool.count > 0).length,
        blobs: blobs.count,
        left: most,
        reachM: endM,
        blobReachM: blobEndM,
        extentM,
        updateMs: performance.now() - t0,
      };
    },
    render(renderer, camera) {
      if (strength === 0) return;
      map ??= allocate();
      shared.uShadowMap.value = map.depthTexture;
      renderer.setRenderTarget(map);
      // By the camera of the picture: the vertex shaders place things from it, only the last step differs.
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
    },
    compile(renderer, camera) {
      if (uniforms.quality.level !== 'high') return;
      attach();
      map ??= allocate();
      renderer.setRenderTarget(map);
      renderer.compile(scene, camera);
      renderer.setRenderTarget(null);
    },
    dispose() {
      release();
      for (const pool of attached) {
        const material = pool.mesh.material as THREE.ShaderMaterial;
        (material.userData.table as THREE.Texture | undefined)?.dispose();
        material.dispose();
        pool.dispose();
      }
      blobs.dispose();
      (blobs.mesh.material as THREE.Material).dispose();
      quad.dispose();
    },
  };
}
