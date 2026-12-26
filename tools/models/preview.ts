/**
 * Shows the settlement models in the light, sky and haze of the game, at true size on a flat piece
 * of the planet. Development only: `npm run dev`, then /project-deity/tools/models/preview.html.
 * The production build starts from index.html and never sees it.
 *
 * Query: `models` (names, comma separated; default all of the settlement), `sun` (height in
 * degrees, negative at night), `turn`, `pitch` (degrees), `distance` (m), `gap` (m between models),
 * `spread` (m each piece moves away from the middle), `without` (parts left out), `back` (1: faces
 * seen from behind are magenta, so holes and turned faces show).
 */

import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from '../../src/render/atmosphere';
import { modelGeometry } from '../../src/render/models';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { Model } from '../../src/shared/models/model';
import { SETTLEMENT_MODELS } from '../../src/shared/models/settlement';
import { TRIAL_MODELS } from '../../src/shared/models/trials';

const query = new URLSearchParams(location.search);
const number = (name: string, otherwise: number): number =>
  Number(query.get(name) ?? otherwise) || 0;
const names = (name: string): string[] => query.get(name)?.split(',') ?? [];

const ALL: Readonly<Record<string, Model>> = { ...SETTLEMENT_MODELS, ...TRIAL_MODELS };
const GRASS = [0.09, 0.16, 0.04] as const;

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setSize(innerWidth, innerHeight, false);
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 20_000);

// Metres round the foot of the models; the shader puts them on top of the planet (unit sphere).
const sun = (number('sun', 45) * Math.PI) / 180;
const uniforms = {
  uSunDir: { value: new THREE.Vector3(0.6 * Math.cos(sun), Math.sin(sun), 0.8 * Math.cos(sun)) },
  uGround: { value: 1 },
  uEye: { value: camera.position },
  uBack: { value: number('back', 0) },
};
const shader = (name: string, color: string): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    name,
    uniforms,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
attribute vec4 tint;
varying highp vec3 vAt;
varying mediump vec4 vTint;
void main() {
  vAt = (modelMatrix * vec4(position, 1.0)).xyz;
  vTint = tint;
  gl_Position = projectionMatrix * viewMatrix * vec4(vAt, 1.0);
}`,
    // Two steps from the game's surfaces: `cameraPosition` is in metres here, so the haze gets the
    // place on the planet by a macro, and the up vector is that of the middle.
    fragmentShader: `
uniform highp vec3 uEye;
uniform float uBack;
varying highp vec3 vAt;
varying mediump vec4 vTint;
const highp float M = ${PLANET_RADIUS_M}.0;
#define cameraPosition (vec3(0.0, 1.0, 0.0) + uEye / M)
${ATMOSPHERE_GLSL}
void main() {
  vec3 up = vec3(0.0, 1.0, 0.0);
  highp vec3 toEye = uEye - vAt;
  float cosSun = uSunDir.y;
  vec3 col;
  ${color}
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`,
  });

const surface = shader(
  'preview-surface',
  /* glsl */ `
  vec3 n = normalize(cross(dFdx(vAt), dFdy(vAt)));
  if (dot(n, toEye) < 0.0) n = -n;
  col = vTint.rgb * (sunlightColor(cosSun) * max(dot(n, uSunDir), 0.0) +
    ambientColor(cosSun) * (0.75 + 0.25 * dot(n, up)));
  col = mix(col, vTint.rgb * 1.6, vTint.a);
  if (uBack > 0.5 && !gl_FrontFacing) col = vec3(1.0, 0.0, 1.0);
  col = applyHaze(col, vec3(0.0, 1.0, 0.0) + vAt / M, 1.0, M, skyColor(cosSun),
    hazeAmount(dot(up, normalize(toEye))));`,
);
const sky = shader('preview-sky', 'col = groundSky(normalize(-toEye), up);');

const scene = new THREE.Scene();
const ground = new THREE.CircleGeometry(5000, 64).rotateX(-Math.PI / 2).toNonIndexed();
ground.setAttribute(
  'tint',
  new THREE.BufferAttribute(
    Float32Array.from({ length: 4 * ground.getAttribute('position').count }, (_, i) =>
      i % 4 === 3 ? 0 : (GRASS[(i % 4) as 0 | 1 | 2] ?? 0),
    ),
    4,
  ),
);
scene.add(new THREE.Mesh(ground, surface));
const dome = new THREE.Mesh(new THREE.SphereGeometry(9000, 24, 12), sky);
scene.add(dome);

const shown = names('models').length > 0 ? names('models') : Object.keys(SETTLEMENT_MODELS);
const without = new Set(names('without'));
const spread = number('spread', 0);
const row = new THREE.Group();
let z = 0;
for (const name of shown) {
  const model = ALL[name];
  if (!model) throw new Error(`no model "${name}"`);
  const geometry = modelGeometry(model);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox as THREE.Box3;
  const position = geometry.getAttribute('position');
  const part = geometry.getAttribute('part');
  const centre = box.getCenter(new THREE.Vector3());
  const middles = model.parts.map((_, k) => {
    const b = new THREE.Box3();
    for (let i = 0; i < part.count; i++) {
      if (part.getX(i) === k) b.expandByPoint(new THREE.Vector3().fromBufferAttribute(position, i));
    }
    return b.getCenter(new THREE.Vector3()).sub(centre).multiplyScalar(spread);
  });
  for (let i = 0; i < position.count; i++) {
    const k = part.getX(i);
    const m = middles[k] as THREE.Vector3;
    const gone = without.has(model.parts[k]?.name ?? '');
    position.setXYZ(
      i,
      gone ? 0 : position.getX(i) + m.x,
      gone ? 0 : position.getY(i) + Math.max(0, m.y),
      gone ? 0 : position.getZ(i) + m.z,
    );
  }
  const mesh = new THREE.Mesh(geometry, surface);
  mesh.frustumCulled = false;
  mesh.position.z = z - box.min.z;
  z += box.max.z - box.min.z + number('gap', 1);
  row.add(mesh);
}
row.position.z = -(z - number('gap', 1)) / 2;
scene.add(row);

const turn = (number('turn', 25) * Math.PI) / 180;
const pitch = (number('pitch', 20) * Math.PI) / 180;
const distance = number('distance', 12);
const target = new THREE.Vector3(0, number('height', 1), 0);
camera.position
  .set(Math.cos(pitch) * Math.cos(turn), Math.sin(pitch), Math.cos(pitch) * Math.sin(turn))
  .multiplyScalar(distance)
  .add(target);
camera.lookAt(target);
camera.updateMatrixWorld();
renderer.render(scene, camera);
document.title = 'ready';
