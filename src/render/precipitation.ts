/**
 * Rain and snow close to the surface (M2-10): one full-screen triangle (1 draw call) drawn only
 * when the camera is near the surface ({@link precipitationVisibility}) over a place where it
 * precipitates. The fragment shader draws two layers of falling streaks (rain) or drifting flakes
 * (snow) procedurally from screen position and time, plus a dimming veil, lit by the local sun.
 * The intensity comes from the weather at the view centre (`sampleWeather`), so it costs a few
 * field samples per frame on the CPU and nothing when it is dry or zoomed out.
 */

import * as THREE from 'three';
import { CLOUD_FADE_FAR, CLOUD_FADE_NEAR } from './clouds';
import { ambientColor, sunlightColor } from './atmosphere';

/** Precipitation (mm/day) for full intensity (sqrt ramp from `VISIBLE_PRECIP_MM`). */
export const PRECIP_FULL_MM = 30;
/** Most screen dimming (veil opacity) in heavy rain. */
const PRECIP_DIM = 0.28;

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** How visible ground-level precipitation is for a camera at `distance` (radii): 1 close, 0 far. */
export function precipitationVisibility(distance: number): number {
  return 1 - smoothstep(CLOUD_FADE_NEAR, CLOUD_FADE_FAR, distance);
}

/** Effect intensity in [0, 1] for a precipitation rate (mm/day), 0 below `minMm`. */
export function precipitationIntensity(mmPerDay: number, minMm = 1): number {
  if (!(mmPerDay > minMm)) return 0;
  return Math.min(1, Math.sqrt((mmPerDay - minMm) / (PRECIP_FULL_MM - minMm)));
}

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform float uIntensity;
uniform float uSnow;
uniform float uTime;
uniform float uAspect;
uniform vec3 uLight;
varying vec2 vUv;
highp float hash2(highp vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
mediump float rainLayer(highp vec2 uv, highp float scale, highp float speed, highp float seed) {
  highp vec2 s = vec2(uv.x * uAspect * scale + uv.y * 3.0, uv.y * scale * 0.12 + uTime * speed);
  // Each column falls with its own phase, so drops do not line up in rows.
  s.y += hash2(vec2(floor(s.x), seed)) * 7.0;
  highp vec2 cell = floor(s);
  mediump vec2 f = fract(s);
  mediump float r = hash2(cell + seed);
  mediump float on = step(1.0 - (0.25 + 0.6 * uIntensity), hash2(cell.yx + seed * 1.7));
  mediump float x = 1.0 - smoothstep(0.0, 0.06, abs(f.x - r));
  mediump float y = smoothstep(0.0, 0.25, f.y) * (1.0 - smoothstep(0.55, 1.0, f.y));
  return x * y * on;
}
mediump float snowLayer(highp vec2 uv, highp float scale, highp float speed, highp float seed) {
  highp vec2 s = vec2(uv.x * uAspect * scale, uv.y * scale + uTime * speed);
  s.y += hash2(vec2(floor(s.x), seed)) * 5.0;
  s.x += sin(s.y * 0.7 + uTime * 0.8 + seed) * 0.35;
  highp vec2 cell = floor(s);
  mediump vec2 f = fract(s);
  mediump vec2 c = vec2(hash2(cell + seed), hash2(cell.yx - seed));
  mediump float on = step(1.0 - (0.35 + 0.6 * uIntensity), hash2(cell * 1.3 + seed));
  return (1.0 - smoothstep(0.05, 0.12, length(f - (0.2 + 0.6 * c)))) * on;
}
void main() {
  mediump float rain = max(rainLayer(vUv, 70.0, 9.0, 1.0), 0.7 * rainLayer(vUv, 120.0, 6.0, 5.0));
  mediump float snow = max(snowLayer(vUv, 22.0, 1.4, 2.0), 0.7 * snowLayer(vUv, 38.0, 1.0, 9.0));
  mediump float streak = mix(rain * 0.55, snow * 0.9, uSnow) * uIntensity;
  mediump float veil = ${String(PRECIP_DIM)} * uIntensity * (1.0 - 0.5 * uSnow);
  mediump float a = streak + veil * (1.0 - streak);
  if (a < 0.003) discard;
  mediump vec3 streakCol = uLight * mix(0.75, 1.0, uSnow);
  mediump vec3 veilCol = uLight * 0.25;
  gl_FragColor = vec4((streakCol * streak + veilCol * veil * (1.0 - streak)) / a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface PrecipitationEffect {
  readonly mesh: THREE.Mesh;
  /**
   * Per frame: `intensity` in [0, 1] (0 hides the pass), snow or rain, the local sun elevation
   * (sine) at the view centre for lighting, the viewport aspect, an animation time (seconds) and the
   * light of a flash of lightning (`uFlash`).
   */
  update(
    intensity: number,
    snow: boolean,
    cosSun: number,
    aspect: number,
    time: number,
    flash?: THREE.Color,
  ): void;
  dispose(): void;
}

export function createPrecipitationEffect(): PrecipitationEffect {
  const geometry = new THREE.BufferGeometry();
  // One triangle covering the screen.
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  );
  const added = new THREE.Vector3();
  const uniforms = {
    uIntensity: { value: 0 },
    uSnow: { value: 0 },
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uLight: { value: new THREE.Vector3(1, 1, 1) },
  };
  const material = new THREE.ShaderMaterial({
    name: 'precipitation',
    uniforms,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'precipitation';
  mesh.frustumCulled = false;
  mesh.renderOrder = 30;
  mesh.visible = false;
  return {
    mesh,
    update(intensity, snow, cosSun, aspect, time, flash) {
      mesh.visible = intensity > 0.01;
      if (!mesh.visible) return;
      uniforms.uIntensity.value = intensity;
      uniforms.uSnow.value = snow ? 1 : 0;
      uniforms.uAspect.value = aspect;
      uniforms.uTime.value = time % 1000;
      const s = sunlightColor(cosSun);
      const a = ambientColor(cosSun);
      uniforms.uLight.value.set(
        0.6 * s[0] + 1.4 * a[0],
        0.6 * s[1] + 1.4 * a[1],
        0.6 * s[2] + 1.4 * a[2],
      );
      if (flash) {
        const { r, g, b } = flash;
        uniforms.uLight.value.add(added.set(r, g, b));
      }
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
