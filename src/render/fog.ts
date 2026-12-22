/**
 * Fog of war rendering (M4-01): the sim's {@link FogView} as a small cube texture that every
 * planet shader looks up by direction, and the cloud layer drawn over hidden ground. See
 * docs/ARCHITECTURE.md, "Fog of war".
 *
 * A cube texture because WebGL2 filters it across face edges and corners in hardware, so one fetch
 * is continuous everywhere, and because its faces have the layout of the planet grid: `fogCubeDir`
 * undoes the spherified mapping, after which texel centres are cell centres. The cells are blurred
 * twice (3 x 3) per upload, which rounds the cell steps of a revealed disc.
 *
 * The looked-up value v goes 0 (hidden) .. 1 (revealed), about 0.5 on the rim of a revealed disc.
 * Going out over the rim, plants and animals are gone (0.45) before the ground sinks (0.4) from
 * under them, and it is flat (0.08) soon after the cloud is solid (0.15 whatever the wisps).
 *
 * A reveal lifts over {@link FOG_LIFT_MS} (M4-02): the texture holds the fog after (red) and before
 * (green) the last change, blended by a uniform, so it is still one upload and one fetch.
 */

import * as THREE from 'three';
import { type FogView, fogGeometry } from '../sim/fog';
import { PLANET_RADIUS_M } from '../shared/scale';
import { NO_NEIGHBOUR } from '../world/planetGrid';
import { OVERLAY_HAZE, glslFloat as f } from './atmosphere';
import type { PlanetUniforms } from './planetMaterials';

/** Value at which the cloud over the ground is solid / gone, before the wisps move it. */
export const FOG_SOLID = 0.3;
export const FOG_CLEAR = 0.75;
/** How far the wisps along the edge shift the value, at most. */
export const FOG_WISP = 0.15;
/** Values at which relief starts to sink and is drawn flat at sea level. */
export const FOG_SINK_START = 0.4;
export const FOG_SINK_FULL = 0.08;
/** Value at which plants, animals, weather and arrows are gone / fully there. */
export const FOG_LIFE_NONE = 0.45;
export const FOG_LIFE_FULL = 0.8;
/** Time (ms, real time) the fog takes to lift after a reveal. */
export const FOG_LIFT_MS = 1400;

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** How far the relief at fog value `v` is sunk to sea level: 0 = drawn as it is, 1 = flat. */
export function fogSink(v: number): number {
  return 1 - smoothstep(FOG_SINK_FULL, FOG_SINK_START, v);
}

/** Share of plants, animals and weather shown at fog value `v`. */
export function fogLife(v: number): number {
  return smoothstep(FOG_LIFE_NONE, FOG_LIFE_FULL, v);
}

/** The cells blurred twice with their neighbours, 0..255 per cell. */
export function smoothFog(view: FogView): Uint8Array {
  const { neighbours } = fogGeometry(view.n);
  return blur(blur(view.cells, neighbours), neighbours);
}

/** Weights 4, 2 beside, 1 diagonal; the missing diagonal at a cube corner is left out. */
function blur(cells: Uint8Array, neighbours: Int32Array): Uint8Array {
  const out = new Uint8Array(cells.length);
  for (let c = 0; c < cells.length; c++) {
    let sum = 4 * (cells[c] as number);
    let weight = 4;
    for (let k = 0; k < 8; k++) {
      const at = neighbours[8 * c + k] as number;
      if (at === NO_NEIGHBOUR) continue;
      const w = k % 2 === 0 ? 2 : 1;
      sum += w * (cells[at] as number);
      weight += w;
    }
    out[c] = Math.round(sum / weight);
  }
  return out;
}

/**
 * Copies a face of a cell field into channel `channel` of `channels` interleaved ones, in
 * cube-texture order. The faces and u match those of WebGL; its rows run against v.
 */
export function writeFogFace(
  field: Uint8Array,
  n: number,
  face: number,
  out: Uint8Array,
  channel = 0,
  channels = 1,
): void {
  for (let row = 0; row < n; row++) {
    const from = face * n * n + (n - 1 - row) * n;
    for (let i = 0; i < n; i++) {
      out[channels * (row * n + i) + channel] = field[from + i] as number;
    }
  }
}

/** The fog on the GPU, and the same field for the few lookups on the main thread. */
export interface FogMap {
  /**
   * Shows a fog (null = none, everything visible). Uploads only when the version changed; the
   * first fog is there at once, later changes lift as {@link update} advances.
   */
  setView(view: FogView | null): void;
  /** Advances the lifting to `nowMs` (a render clock); call every frame. */
  update(nowMs: number): void;
  /** The value the shaders see at a unit direction, 0 hidden .. 1 revealed. */
  valueAt(x: number, y: number, z: number): number;
  /** Texture uploads so far. */
  readonly uploads: number;
  dispose(): void;
}

export function createFogMap(uniforms: PlanetUniforms): FogMap {
  const { uFogMap, uFogOn, uFogMix } = uniforms.values;
  let shown: FogView | null = null;
  let texture: THREE.CubeTexture | null = null;
  let faces: Uint8Array[] = [];
  /** Blurred cells after and before the last change, 0..1 (for `PlanetGrid.sampleField`). */
  let after = new Float32Array(0);
  let before = new Float32Array(0);
  /** Start of the lifting (ms), NaN = at the next `update`, null = done. */
  let liftStart: number | null = null;
  let uploads = 0;

  const allocate = (n: number): THREE.CubeTexture => {
    texture?.dispose();
    faces = Array.from({ length: 6 }, () => new Uint8Array(2 * n * n));
    const images = faces.map((data) => new THREE.DataTexture(data, n, n, THREE.RGFormat));
    const t = new THREE.CubeTexture(images);
    t.format = THREE.RGFormat;
    t.type = THREE.UnsignedByteType;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    t.unpackAlignment = 1;
    return t;
  };

  return {
    setView(view) {
      if (view === shown) return;
      const same = view !== null && shown?.n === view.n;
      if (same && shown?.version === view.version && shown.cells === view.cells) return;
      shown = view;
      uFogOn.value = view ? 1 : 0;
      if (!view) return;
      if (!texture || !same) texture = allocate(view.n);
      const smooth = smoothFog(view);
      // What is on screen now, so a reveal during another's lifting goes on from there.
      const m = uFogMix.value;
      before = after.map((v, c) => (before[c] as number) * (1 - m) + v * m);
      after = Float32Array.from(smooth, (v) => v / 255);
      if (!same) before = after;
      const old = same ? Uint8Array.from(before, (v) => Math.round(255 * v)) : smooth;
      uFogMix.value = same ? 0 : 1;
      liftStart = same ? NaN : null;
      faces.forEach((data, face) => {
        writeFogFace(smooth, view.n, face, data, 0, 2);
        writeFogFace(old, view.n, face, data, 1, 2);
      });
      texture.needsUpdate = true;
      uFogMap.value = texture;
      uploads++;
    },
    update(nowMs) {
      if (liftStart === null) return;
      if (Number.isNaN(liftStart)) liftStart = nowMs;
      const t = (nowMs - liftStart) / FOG_LIFT_MS;
      uFogMix.value = smoothstep(0, 1, t);
      if (t >= 1) liftStart = null;
    },
    valueAt(x, y, z) {
      if (!shown) return 1;
      const grid = fogGeometry(shown.n);
      const m = uFogMix.value;
      const a = grid.sampleField(after, x, y, z);
      return m < 1 ? grid.sampleField(before, x, y, z) * (1 - m) + a * m : a;
    },
    get uploads() {
      return uploads;
    },
    dispose() {
      texture?.dispose();
      texture = null;
      shown = null;
      uFogOn.value = 0;
      uFogMap.value = null;
    },
  };
}

/**
 * Lookup for any planet shader, vertex or fragment (needs the uniforms `uFogMap`, `uFogOn` and `uFogMix`):
 * `fogValue(dir)` (1 without fog; `dir` a unit direction), `fogSink`, `fogLife`.
 */
export const FOG_GLSL = /* glsl */ `
uniform mediump samplerCube uFogMap;
uniform float uFogOn;
uniform float uFogMix;
// The point of the cube that the spherified mapping sends to p (shared/cubeSphere.ts).
highp vec3 fogCubeDir(highp vec3 p) {
  highp vec3 a = abs(p);
  bool mx = a.x >= a.y && a.x >= a.z;
  bool my = !mx && a.y >= a.z;
  highp vec3 q = mx ? p : my ? p.yzx : p.zxy;
  highp vec2 s2 = q.yz * q.yz;
  highp float d = 2.0 * (s2.x - s2.y);
  highp float root = sqrt(max(0.0, (3.0 + d) * (3.0 + d) - 24.0 * s2.x));
  highp vec2 uv = min(sqrt(12.0 * s2 / (vec2(3.0 + d, 3.0 - d) + root)), 1.0) * sign(q.yz);
  highp vec3 c = vec3(sign(q.x), uv);
  return mx ? c : my ? c.zxy : c.yzx;
}
mediump float fogValue(highp vec3 dir) {
  if (uFogOn < 0.5) return 1.0;
  mediump vec2 v = textureLod(uFogMap, fogCubeDir(dir), 0.0).rg;
  return mix(v.g, v.r, uFogMix);
}
mediump float fogSink(mediump float v) {
  return 1.0 - smoothstep(${f(FOG_SINK_FULL)}, ${f(FOG_SINK_START)}, v);
}
mediump float fogLife(mediump float v) {
  return smoothstep(${f(FOG_LIFE_NONE)}, ${f(FOG_LIFE_FULL)}, v);
}
`;

/**
 * The cloud over hidden ground (needs `ATMOSPHERE_GLSL` and {@link FOG_GLSL}):
 * - `fogPoint(p, R)`: where the view ray to `p` meets the visible surface: the sea in front of a
 *   sea floor, else `p`.
 * - `fogHidden(dir)`: cloud cover there, 0..1, wispy along the edge.
 * - `fogLayer(p, R, pxM, flat)`: its final colour, haze included. `pxM` = metres per pixel, `flat`
 *   = 1 over data overlays (no day and night). Drawn alike by the terrain and by the sky pass,
 *   which fills in where no terrain chunk was drawn.
 */
export const FOG_SURFACE_GLSL = /* glsl */ `
highp float fogHash(highp vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
// Value noise in [0, 1].
mediump float fogNoise(highp vec3 x) {
  highp vec3 i = floor(x);
  mediump vec3 u = fract(x);
  u = u * u * (3.0 - 2.0 * u);
  return mix(
    mix(mix(fogHash(i), fogHash(i + vec3(1.0, 0.0, 0.0)), u.x),
        mix(fogHash(i + vec3(0.0, 1.0, 0.0)), fogHash(i + vec3(1.0, 1.0, 0.0)), u.x), u.y),
    mix(mix(fogHash(i + vec3(0.0, 0.0, 1.0)), fogHash(i + vec3(1.0, 0.0, 1.0)), u.x),
        mix(fogHash(i + vec3(0.0, 1.0, 1.0)), fogHash(i + vec3(1.0, 1.0, 1.0)), u.x), u.y),
    u.z);
}
highp vec3 fogPoint(highp vec3 p, highp float R) {
  if (dot(p, p) < R * R) {
    highp vec3 rd = normalize(p - cameraPosition);
    highp float b = dot(cameraPosition, rd);
    highp float h = b * b - dot(cameraPosition, cameraPosition) + R * R;
    highp float t = h > 0.0 ? -b - sqrt(h) : 0.0;
    if (t > 0.0) return cameraPosition + rd * t;
  }
  return p;
}
mediump float fogHidden(highp vec3 dir) {
  mediump float v = fogValue(dir);
  if (v <= ${f(FOG_SOLID - FOG_WISP)}) return 1.0;
  if (v >= ${f(FOG_CLEAR + FOG_WISP)}) return 0.0;
  v += ${f(2 * FOG_WISP)} * (fogNoise(dir * 70.0) - 0.5);
  return 1.0 - smoothstep(${f(FOG_SOLID)}, ${f(FOG_CLEAR)}, v);
}
mediump vec3 fogLayer(highp vec3 p, highp float R, highp float pxM, mediump float flat_) {
  highp vec3 dir = normalize(p);
  // Billows, each octave on a turned lattice (hides the grid) and pushed around by the one before
  // (reads as drifting cloud, not as ground): ~1300, 500 and 210 m wide, near the camera 70 and
  // 20 m too. An octave narrower than a few pixels is left out.
  const mat3 T = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
  highp vec3 q = dir * ${f(PLANET_RADIUS_M / 1300)} + 3.7;
  mediump float d = fogNoise(q);
  q = T * q * 2.6 + 1.6 * d;
  mediump float o = fogNoise(q);
  d = 0.55 * d + 0.45 * o;
  mediump float w = 1.0 - smoothstep(30.0, 55.0, pxM);
  if (w > 0.0) {
    q = T * q * 2.4 + 1.4 * o;
    o = fogNoise(q);
    d += 0.3 * w * (o - 0.5);
    w = 1.0 - smoothstep(8.0, 16.0, pxM);
    if (w > 0.0) {
      q = T * q * 3.0 + 1.2 * o;
      o = fogNoise(q);
      d += 0.28 * w * (o - 0.5);
      w = 1.0 - smoothstep(2.0, 5.0, pxM);
      if (w > 0.0) d += 0.25 * w * (fogNoise(T * q * 3.5 + o) - 0.5);
    }
  }
  d = smoothstep(0.15, 0.85, d);
  mediump vec3 albedo = mix(vec3(0.022, 0.025, 0.034), vec3(0.085, 0.092, 0.11), d);
  mediump float cosSun = dot(dir, uSunDir);
  mediump vec3 light = mix(sunlightColor(cosSun) * (0.25 + 0.75 * max(cosSun, 0.0)) +
    ambientColor(cosSun), vec3(0.8), flat_);
  mediump vec3 V = normalize(cameraPosition - p);
  return applyHaze(albedo * light, p, R, ${f(PLANET_RADIUS_M)} / R, skyColor(cosSun),
    hazeAmount(dot(dir, V)) * mix(1.0, ${f(OVERLAY_HAZE)}, flat_));
}
`;
