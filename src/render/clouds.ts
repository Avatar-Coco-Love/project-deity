/**
 * Cloud layer (M2-10): one camera-facing quad (2 triangles, 1 draw call) covering the silhouette
 * of a cloud shell at `CLOUD_ALTITUDE` above the radius (above the highest terrain, so the shell
 * is always in front of the surface and needs no depth test). Per pixel the fragment shader
 * intersects the view ray with the shell, reads the cloud field (`cloudField.ts`: the weather texture (equirect RGBA8: cloud,
 * precipitation, storm, snow share) of the last two snapshots blended by `uBlend`, its coarse cover
 * broken up with 3D value-noise detail), and lights it with the planet's sun and ambient
 * (dark at night, reddened at the terminator). It fades out as the camera comes close to the
 * surface ({@link cloudFade}) so close-ups stay clear. From the ground view (M3-06, the camera
 * below the shell) the clouds come back overhead: the ray's exit point through the shell, drawn
 * behind the terrain (far plane, depth tested), darker underneath and hazed toward the horizon
 * sky. See docs/ARCHITECTURE.md, "Weather".
 */

import * as THREE from 'three';
import type { WeatherSnapshot, WeatherView } from '../sim/weather/view';
import { ATMOSPHERE_GLSL, glslFloat as f } from './atmosphere';
import {
  CLOUD_ALTITUDE,
  CLOUD_FIELD_GLSL,
  CLOUD_FINE_WEIGHTS,
  CLOUD_MIN_COVER,
} from './cloudField';
import { FOG_GLSL } from './fog';
import { cloudShare, rainShare } from './openingSky';
import { cloudFieldUniforms, placeViewQuad, type PlanetUniforms } from './planetMaterials';
import { PLANET_RADIUS_M } from '../shared/scale';

/** Camera distance (radii) below which the clouds are gone, and above which they are full. */
export const CLOUD_FADE_NEAR = 1.12;
export const CLOUD_FADE_FAR = 1.45;
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Cloud opacity multiplier for a camera at `distance` (radii) from the planet centre. */
export function cloudFade(distance: number): number {
  return smoothstep(CLOUD_FADE_NEAR, CLOUD_FADE_FAR, distance);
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
uniform float uCloudRadius;
uniform float uFade;
uniform float uBelow;
uniform float uPlanetRadius;
varying highp vec3 vWorld;
${ATMOSPHERE_GLSL}
${FOG_GLSL}
${CLOUD_FIELD_GLSL}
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
  mediump vec4 w = cloudWeather(n);
  // No cover here (clear sky, deserts): skip the noise.
  if (w.r < ${f(CLOUD_MIN_COVER)}) discard;
  // Detail: 4 octaves, the coarse two (and the warp) shared with the shadows on the ground (M3-31).
  highp vec3 q;
  mediump float d = cloudCoarse(n, q);
  q = CLOUD_TURN * q * 2.01 - 3.7;
  d += vnoise(q) * ${f(CLOUD_FINE_WEIGHTS[0])};
  q = CLOUD_TURN * q * 2.02 + 1.3;
  mediump float fine = vnoise(q);
  d += fine * ${f(CLOUD_FINE_WEIGHTS[1])};
  d = cloudContrast(d);
  mediump float cover = clamp(w.r, 0.0, 1.0);
  mediump float dens = cloudDensity(cover, d);
  mediump float alpha = dens * cloudThickness(cover, w.g, w.b) * uFade * seen;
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
    // The field itself is shared: the ground takes its shadows from it (M3-31).
    ...cloudFieldUniforms(planet),
    uBelow: { value: 0 },
    uCloudCenter: { value: new THREE.Vector3() },
    uCloudRadius: { value: radius * (1 + CLOUD_ALTITUDE) },
    uFade: { value: 1 },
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
        // No clouds, no shadows.
        uniforms.uCloudA.value = uniforms.uCloudB.value = null;
        shownA = shownB = null;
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
