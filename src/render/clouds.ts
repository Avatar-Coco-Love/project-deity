/**
 * Cloud layer (M2-10): one camera-facing quad (2 triangles, 1 draw call) covering the silhouette
 * of a cloud shell at `CLOUD_ALTITUDE` above the radius (above the highest terrain, so the shell
 * is always in front of the surface and needs no depth test). Per pixel the fragment shader
 * intersects the view ray with the shell, reads the weather texture (equirect RGBA8: cloud,
 * precipitation, storm, snow share) of the last two snapshots blended by `uBlend`, breaks the
 * coarse cover up with 3D value-noise detail, and lights it with the planet's sun and ambient
 * (dark at night, reddened at the terminator). It fades out as the camera comes close to the
 * surface ({@link cloudFade}) so close-ups stay clear. From the ground view (M3-06, the camera
 * below the shell) the clouds come back overhead: the ray's exit point through the shell, drawn
 * behind the terrain (far plane, depth tested), darker underneath and hazed toward the horizon
 * sky. See docs/ARCHITECTURE.md, "Weather".
 */

import * as THREE from 'three';
import type { WeatherSnapshot, WeatherView } from '../sim/weather/view';
import { ATMOSPHERE_GLSL, glslFloat as f } from './atmosphere';
import { FOG_GLSL } from './fog';
import { cloudShare, rainShare } from './openingSky';
import { placeViewQuad, type PlanetUniforms } from './planetMaterials';
import { PLANET_RADIUS_M } from '../shared/scale';

/** Cloud shell altitude (planet radii): above the highest terrain (`landRelief` 0.04). */
const CLOUD_ALTITUDE = 0.045;
/** Camera distance (radii) below which the clouds are gone, and above which they are full. */
export const CLOUD_FADE_NEAR = 1.12;
export const CLOUD_FADE_FAR = 1.45;
/** Spatial frequency of the cloud detail noise on the unit sphere. */
const CLOUD_DETAIL_FREQUENCY = 13;
/** Half-width of the soft cover threshold on the detail noise (wider = softer edges). */
const CLOUD_EDGE = 0.22;
/** Opacity of a fully covered pixel before the storm and rain bonus (at most 0.95 in all). */
const CLOUD_BASE_ALPHA = 0.8;

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Cloud opacity multiplier for a camera at `distance` (radii) from the planet centre. */
export function cloudFade(distance: number): number {
  return smoothstep(CLOUD_FADE_NEAR, CLOUD_FADE_FAR, distance);
}

/**
 * Covered fraction of a pixel with cloud cover `cover` and detail noise `d` in [0, 1]: a soft
 * threshold `1 - cover` on the noise, so roughly `cover` of the area is cloudy.
 */
export function cloudDensity(cover: number, d: number): number {
  const thr = 1 - Math.min(1, Math.max(0, cover));
  return smoothstep(thr - CLOUD_EDGE, thr + CLOUD_EDGE, d);
}

const VERTEX = /* glsl */ `
uniform vec3 uCloudRight;
uniform vec3 uCloudUp;
uniform vec3 uCloudCenter;
uniform float uBelow;
varying highp vec3 vWorld;
void main() {
  vWorld = uCloudCenter + position.x * uCloudRight + position.y * uCloudUp;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  // From above: in front of everything (the shell is above all terrain). From below (M3-06):
  // on the far plane, behind the terrain (depth tested).
  gl_Position.z = uBelow > 0.5 ? gl_Position.w : 0.0;
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uCloudA;
uniform sampler2D uCloudB;
uniform float uBlend;
uniform float uCloudRadius;
uniform float uFade;
uniform vec2 uKeep;
uniform float uDrift;
uniform float uBelow;
uniform float uPlanetRadius;
varying highp vec3 vWorld;
${ATMOSPHERE_GLSL}
${FOG_GLSL}
highp float hash3(highp vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
mediump float vnoise(highp vec3 x) {
  highp vec3 i = floor(x);
  mediump vec3 u = fract(x);
  u = u * u * (3.0 - 2.0 * u);
  return mix(
    mix(mix(hash3(i), hash3(i + vec3(1.0, 0.0, 0.0)), u.x),
        mix(hash3(i + vec3(0.0, 1.0, 0.0)), hash3(i + vec3(1.0, 1.0, 0.0)), u.x), u.y),
    mix(mix(hash3(i + vec3(0.0, 0.0, 1.0)), hash3(i + vec3(1.0, 0.0, 1.0)), u.x),
        mix(hash3(i + vec3(0.0, 1.0, 1.0)), hash3(i + vec3(1.0, 1.0, 1.0)), u.x), u.y),
    u.z);
}
void main() {
  if (uFade <= 0.0) discard;
  highp vec3 ro = cameraPosition;
  highp vec3 rd = normalize(vWorld - ro);
  highp float b = dot(ro, rd);
  highp float c = dot(ro, ro) - uCloudRadius * uCloudRadius;
  highp float h = b * b - c;
  if (h < 0.0) discard;
  // The entry point from above; from below the shell (M3-06), the exit point.
  highp float t = c < 0.0 ? -b + sqrt(h) : -b - sqrt(h);
  if (t < 0.0) discard;
  highp vec3 n = normalize(ro + rd * t);
  // No weather to see over hidden ground (M4-01).
  mediump float seen = fogLife(fogValue(n));
  if (seen <= 0.0) discard;
  highp vec2 uv = vec2(atan(n.x, n.z) * ${f(1 / (2 * Math.PI))} + 0.5,
    asin(clamp(n.y, -1.0, 1.0)) * ${f(1 / Math.PI)} + 0.5);
  mediump vec4 w = mix(texture2D(uCloudA, uv), texture2D(uCloudB, uv), uBlend);
  // The sky of the opening (M4-08): shares of the cloud, and of the rain and storms, left.
  w.rgb *= uKeep.xyy;
  // No cover here (clear sky, deserts): skip the noise.
  if (w.r < 0.03) discard;
  // Detail: value noise (4 octaves, each on a rotated lattice to hide the grid), the first
  // domain-warped by 2 more samples, slowly drifting: the coarse cover reads as cloud fields with
  // soft, wispy edges. 6 noise samples per pixel.
  highp vec3 q = n * ${f(CLOUD_DETAIL_FREQUENCY)} + vec3(uDrift, 0.0, -0.6 * uDrift);
  const mat3 R = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
  highp vec3 wq = R * q * 0.4;
  q.xz += (vec2(vnoise(wq + 1.7), vnoise(wq + 9.2)) - 0.5) * 1.6;
  mediump float d = vnoise(q) * 0.52;
  q = R * q * 2.03 + 7.1;
  d += vnoise(q) * 0.27;
  q = R * q * 2.01 - 3.7;
  d += vnoise(q) * 0.14;
  q = R * q * 2.02 + 1.3;
  mediump float fine = vnoise(q);
  d += fine * 0.07;
  d = clamp((d - 0.5) * 1.7 + 0.5, 0.0, 1.0);
  mediump float cover = clamp(w.r, 0.0, 1.0);
  mediump float thr = 1.0 - cover;
  mediump float dens = smoothstep(thr - ${f(CLOUD_EDGE)}, thr + ${f(CLOUD_EDGE)}, d);
  // Thin cover is translucent; overcast, rain and storms are thick.
  mediump float alpha = dens * clamp(${f(CLOUD_BASE_ALPHA)} * (0.45 + 0.55 * cover) + 0.3 * w.b + 0.2 * w.g, 0.0, 0.95) * uFade * seen;
  if (alpha < 0.004) discard;
  mediump float cosSun = dot(n, uSunDir);
  mediump vec3 light = sunlightColor(cosSun) * (0.55 + 0.45 * max(cosSun, 0.0)) + ambientColor(cosSun) * 1.2;
  // Storms and heavy rain are thicker: greyer tops.
  mediump vec3 albedo = vec3(0.96, 0.97, 1.0) * (1.0 - 0.18 * w.b - 0.08 * w.g) *
    (0.7 + 0.18 * dens + 0.2 * d + 0.06 * fine);
  // Seen from below (M3-06) the cloud base is in its own shadow.
  mediump vec3 col = albedo * light * (1.0 - 0.3 * uBelow);
  col = applyHaze(col, ro + rd * t, uPlanetRadius, ${f(PLANET_RADIUS_M)} / uPlanetRadius,
    skyColor(cosSun), hazeAmount(max(dot(n, -rd), 0.0)) * 0.5);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function makeTexture(width: number, height: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array(width * height * 4),
    width,
    height,
    THREE.RGBAFormat,
  );
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

export interface CloudLayer {
  readonly mesh: THREE.Mesh;
  /** Uploads the view's snapshots when they changed (cheap otherwise). Null hides the layer. */
  setView(view: WeatherView | null): void;
  /** Thins the clouds as drawn (`OpeningSky.clearing`, M4-08): 0 = as they are. */
  setClearing(clearing: number): void;
  /** Per frame: quad orientation, fade by camera distance, snapshot blend and detail drift. */
  update(camera: THREE.Camera, blend: number, timeSeconds: number): void;
  dispose(): void;
}

export function createCloudLayer(planet: PlanetUniforms): CloudLayer {
  const radius = planet.values.uPlanetRadius.value;
  let texA = makeTexture(1, 1);
  let texB = makeTexture(1, 1);
  const uniforms = {
    uSunDir: planet.values.uSunDir,
    uGround: planet.values.uGround,
    uPlanetRadius: planet.values.uPlanetRadius,
    uFogMap: planet.values.uFogMap,
    uFogOn: planet.values.uFogOn,
    uFogMix: planet.values.uFogMix,
    uBelow: { value: 0 },
    uCloudCenter: { value: new THREE.Vector3() },
    uCloudA: { value: texA },
    uCloudB: { value: texB },
    uBlend: { value: 1 },
    uCloudRadius: { value: radius * (1 + CLOUD_ALTITUDE) },
    uFade: { value: 1 },
    uKeep: { value: new THREE.Vector2(1, 1) },
    uDrift: { value: 0 },
    uCloudRight: { value: new THREE.Vector3(1, 0, 0) },
    uCloudUp: { value: new THREE.Vector3(0, 1, 0) },
  };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new THREE.ShaderMaterial({
    name: 'clouds',
    uniforms,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'clouds';
  mesh.frustumCulled = false;
  mesh.renderOrder = 20;
  mesh.visible = false;

  let hasView = false;
  let shownA: WeatherSnapshot | null = null;
  let shownB: WeatherSnapshot | null = null;
  const upload = (tex: THREE.DataTexture, snap: WeatherSnapshot): THREE.DataTexture => {
    const img = tex.image as { data: Uint8Array; width: number; height: number };
    if (img.width !== snap.textureWidth || img.height !== snap.textureHeight) {
      tex.dispose();
      const t = makeTexture(snap.textureWidth, snap.textureHeight);
      (t.image as { data: Uint8Array }).data.set(snap.texture);
      return t;
    }
    img.data.set(snap.texture);
    tex.needsUpdate = true;
    return tex;
  };

  return {
    mesh,
    setView(view) {
      hasView = view !== null;
      if (!view) {
        mesh.visible = false;
        return;
      }
      if (view.previous === shownA && view.current === shownB) return;
      if (view.previous === shownB && shownB !== null) {
        // The usual case: the old "current" becomes "previous" (swap, upload one).
        const t = texA;
        texA = texB;
        texB = upload(t, view.current);
      } else {
        texA = upload(texA, view.previous);
        texB = upload(texB, view.current);
      }
      shownA = view.previous;
      shownB = view.current;
      uniforms.uCloudA.value = texA;
      uniforms.uCloudB.value = texB;
    },
    setClearing(clearing) {
      uniforms.uKeep.value.set(cloudShare(clearing), rainShare(clearing));
    },
    update(camera, blend, timeSeconds) {
      const d = camera.position.length();
      const below = d < uniforms.uCloudRadius.value;
      // From below (M3-06 ground view) the clouds come back with the ground sky.
      uniforms.uFade.value = below
        ? Math.max(cloudFade(d / radius), planet.values.uGround.value)
        : cloudFade(d / radius);
      uniforms.uBelow.value = below ? 1 : 0;
      material.depthTest = below;
      mesh.visible = hasView && uniforms.uFade.value > 0;
      uniforms.uBlend.value = blend;
      uniforms.uDrift.value = (timeSeconds * 0.004) % 1000;
      placeViewQuad(
        camera,
        uniforms.uCloudRadius.value,
        uniforms.uCloudCenter.value,
        uniforms.uCloudRight.value,
        uniforms.uCloudUp.value,
      );
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      texA.dispose();
      texB.dispose();
    },
  };
}
