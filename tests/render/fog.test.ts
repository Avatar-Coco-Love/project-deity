import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AMBIENT_KINDS } from '../../src/render/ambient/kinds';
import { createAmbientMaterial } from '../../src/render/ambient/materials';
import { createCloudLayer } from '../../src/render/clouds';
import { createVectorArrows } from '../../src/render/currentArrows';
import {
  FOG_CLEAR,
  FOG_GLSL,
  FOG_LIFE_NONE,
  FOG_LIFT_MS,
  FOG_SINK_FULL,
  FOG_SINK_START,
  FOG_SOLID,
  FOG_WISP,
  createFogMap,
  fogLife,
  fogSink,
  smoothFog,
  writeFogFace,
} from '../../src/render/fog';
import {
  createPlanetUniforms,
  createSkyMesh,
  createTerrainMaterial,
} from '../../src/render/planetMaterials';
import { createVegetationLayer } from '../../src/render/vegetation';
import { createWildlifeLayer } from '../../src/render/wildlife/layer';
import { faceUvToCube, latLonToVec3, sphereToFaceUv } from '../../src/shared/cubeSphere';
import { createFogGrid, fogGeometry } from '../../src/sim/fog';
import { NO_NEIGHBOUR } from '../../src/world/planetGrid';
import { glslFunction } from './glslEval';

const N = 64;
const uniforms = () => createPlanetUniforms(1, { x: 0, y: 0, z: 1 });

/**
 * What a WebGL2 `samplerCube` returns for `(x, y, z)` with linear, seamless filtering: the face and
 * (s, t) of the OpenGL ES 3.0 table, texels beyond an edge from the next face, and at a cube corner
 * the mean of the three texels there.
 */
function sampleCube(faces: readonly Uint8Array[], x: number, y: number, z: number): number {
  const [ax, ay, az] = [Math.abs(x), Math.abs(y), Math.abs(z)];
  let face: number, sc: number, tc: number, ma: number;
  if (ax >= ay && ax >= az) [face, sc, tc, ma] = x > 0 ? [0, -z, -y, ax] : [1, z, -y, ax];
  else if (ay >= az) [face, sc, tc, ma] = y > 0 ? [2, x, z, ay] : [3, x, -z, ay];
  else [face, sc, tc, ma] = z > 0 ? [4, x, -y, az] : [5, -x, -y, az];
  const s = (sc / ma + 1) * 0.5 * N - 0.5;
  const t = (tc / ma + 1) * 0.5 * N - 0.5;
  const [i0, j0] = [Math.floor(s), Math.floor(t)];
  const { neighbours } = fogGeometry(N);
  const DI = [1, 1, 0, -1, -1, -1, 0, 1];
  const DV = [0, 1, 1, 1, 0, -1, -1, -1];
  const texel = (i: number, row: number): number | null => {
    const ci = Math.min(N - 1, Math.max(0, i));
    const cr = Math.min(N - 1, Math.max(0, row));
    if (ci === i && cr === row) return (faces[face] as Uint8Array)[row * N + i] as number;
    // Rows run against v.
    const k = DI.findIndex((d, q) => d === i - ci && DV[q] === cr - row);
    const at = neighbours[8 * (face * N * N + (N - 1 - cr) * N + ci) + k] as number;
    if (at === NO_NEIGHBOUR) return null;
    const v = Math.floor(at / N) % N;
    return (faces[Math.floor(at / (N * N))] as Uint8Array)[(N - 1 - v) * N + (at % N)] as number;
  };
  const four = [texel(i0, j0), texel(i0 + 1, j0), texel(i0, j0 + 1), texel(i0 + 1, j0 + 1)];
  const known = four.filter((v) => v !== null);
  const mean = known.reduce((a, v) => a + v, 0) / known.length;
  const [a, b, c, d] = four.map((v) => v ?? mean) as [number, number, number, number];
  const [fs, ft] = [s - i0, t - j0];
  return ((a * (1 - fs) + b * fs) * (1 - ft) + (c * (1 - fs) + d * fs) * ft) / 255;
}

/** Discs over a cube corner, an edge, a pole and the middle of a face. */
function testFog() {
  const fog = createFogGrid(N);
  fog.reveal({ x: 1.1, y: 1, z: 0.95 }, 0.12);
  fog.reveal({ x: -1, y: 0.2, z: 1 }, 0.15);
  fog.reveal({ x: 0.1, y: -1, z: 0 }, 0.2);
  fog.reveal(latLonToVec3(0.1, 0.1), 0.17);
  return fog;
}

const facesOf = (smooth: Uint8Array): Uint8Array[] =>
  [0, 1, 2, 3, 4, 5].map((f) => {
    const out = new Uint8Array(N * N);
    writeFogFace(smooth, N, f, out);
    return out;
  });

describe('fog texture', () => {
  it('has each cell under the texel its direction is looked up at', () => {
    // Distinct values: every cell its own (mod 251).
    const field = Uint8Array.from({ length: 6 * N * N }, (_, c) => c % 251);
    const faces = facesOf(field);
    const { centers, cellCount } = fogGeometry(N);
    for (let c = 0; c < cellCount; c += 7) {
      const [x, y, z] = centers.subarray(3 * c, 3 * c + 3) as unknown as [number, number, number];
      const { face, u, v } = sphereToFaceUv({ x, y, z });
      const d = faceUvToCube(face, u, v);
      expect(255 * sampleCube(faces, d.x, d.y, d.z)).toBeCloseTo(c % 251, 4);
    }
  });

  it('the shader looks a direction up at its place on the cube', () => {
    const fogCubeDir = glslFunction(FOG_GLSL, 'fogCubeDir');
    const { centers, cellCount } = fogGeometry(16);
    for (let c = 0; c < cellCount; c++) {
      const [x, y, z] = centers.subarray(3 * c, 3 * c + 3) as unknown as [number, number, number];
      const { face, u, v } = sphereToFaceUv({ x, y, z });
      const want = faceUvToCube(face, u, v);
      const [a, b, d] = fogCubeDir([x, y, z]) as [number, number, number];
      expect(Math.hypot(a - want.x, b - want.y, d - want.z)).toBeLessThan(1e-6);
    }
  });

  it('is blurred across cube edges as within a face', () => {
    const { neighbours, cellCount } = fogGeometry(N);
    // One revealed cell; the four beside it each get 6/16 x 4/16 of it (1 2 1 twice, per axis).
    const around = (cell: number): number[] => {
      const cells = new Uint8Array(cellCount);
      cells[cell] = 255;
      const smooth = smoothFog({ n: N, cells, version: 0 });
      return [0, 2, 4, 6].map((k) => smooth[neighbours[8 * cell + k] as number] as number);
    };
    for (let face = 0; face < 6; face++) {
      const at = (i: number, j: number): number => (face * N + j) * N + i;
      // The middle of the face and of its four edges.
      for (const cell of [at(32, 32), at(0, 32), at(63, 32), at(32, 0), at(32, 63)]) {
        for (const v of around(cell)) expect(Math.abs(v - (255 * 24) / 256)).toBeLessThan(2);
      }
    }
  });

  it('is continuous across cube edges and corners, and the main thread agrees with it', () => {
    const fog = testFog();
    const u = uniforms();
    const map = createFogMap(u);
    map.setView(fog.view);
    const faces = facesOf(smoothFog(fog.view));
    const gpu = (x: number, y: number, z: number): number => {
      const { face, u: a, v } = sphereToFaceUv({ x, y, z });
      const d = faceUvToCube(face, a, v);
      return sampleCube(faces, d.x, d.y, d.z);
    };
    let seen = 0;
    // Short arcs through points on edges and right at corners, in many directions.
    for (let p = 0; p < 240; p++) {
      const along = p % 4 === 0 ? 1 : Math.cos(p * 1.7);
      const base = [
        [1, along, 1],
        [-1, along, 1],
        [along, -1, -1],
        [1, 1, along],
      ][p % 3 === 0 ? 0 : p % 4] as [number, number, number];
      const turn = [Math.sin(p), Math.cos(2.3 * p), Math.sin(3.1 * p + 1)] as const;
      let before: number | null = null;
      for (let k = -20; k <= 20; k++) {
        const q = base.map((v, i) => v + (turn[i] as number) * k * 0.0004);
        const l = Math.hypot(...q);
        const [x, y, z] = q.map((v) => v / l) as [number, number, number];
        const v = gpu(x, y, z);
        // 0.0004 rad is 1/60 of a cell: 0.02 allows for the steepest blurred edge.
        if (before !== null) expect(Math.abs(v - before)).toBeLessThan(0.02);
        expect(Math.abs(v - map.valueAt(x, y, z))).toBeLessThan(0.12);
        before = v;
        if (v > 0.05 && v < 0.95) seen++;
      }
    }
    expect(seen).toBeGreaterThan(300);
  });

  it('is clear inside a reveal, covered outside, about half on the rim', () => {
    const fog = createFogGrid(N);
    const map = createFogMap(uniforms());
    const at = (r: number, a: number): number => {
      // From the pole, `r` along longitude `a`.
      const d = latLonToVec3(Math.PI / 2 - r, a);
      return map.valueAt(d.x, d.y, d.z);
    };
    fog.reveal({ x: 0, y: 1, z: 0 }, 0.2);
    map.setView(fog.view);
    const cell = Math.PI / 2 / N;
    for (let a = 0; a < 6.2; a += 0.1) {
      expect(at(0.2 - 3 * cell, a)).toBeGreaterThan(FOG_CLEAR + FOG_WISP);
      expect(Math.abs(at(0.2, a) - 0.5)).toBeLessThan(0.25);
      expect(at(0.2 + 3 * cell, a)).toBeLessThan(FOG_SINK_FULL);
    }
  });

  it('uploads once per change of the fog and never otherwise', () => {
    const u = uniforms();
    const map = createFogMap(u);
    expect(map.valueAt(0, 1, 0)).toBe(1);
    expect(u.values.uFogOn.value).toBe(0);
    const fog = createFogGrid(N);
    map.setView(fog.view);
    expect(u.values.uFogOn.value).toBe(1);
    expect(map.valueAt(0, 1, 0)).toBe(0);
    const texture = u.values.uFogMap.value as THREE.CubeTexture;
    expect(texture.version).toBe(1);
    for (let i = 0; i < 5; i++) map.setView(fog.view);
    fog.reveal({ x: 0, y: 1, z: 0 }, 0.2);
    for (let i = 0; i < 5; i++) map.setView(fog.view);
    expect(fog.reveal({ x: 0, y: 1, z: 0 }, 0.2)).toBe(0);
    map.setView(fog.view);
    expect(map.uploads).toBe(2);
    // The same texture, uploaded again.
    expect(u.values.uFogMap.value).toBe(texture);
    expect(texture.version).toBe(2);
    map.update(1000);
    map.update(1000 + FOG_LIFT_MS);
    expect(texture.version).toBe(2);
    expect(map.valueAt(0, 1, 0)).toBe(1);
    map.setView(null);
    expect(u.values.uFogOn.value).toBe(0);
    expect(map.valueAt(1, 0, 0)).toBe(1);
  });
});

describe('lifting fog (M4-02)', () => {
  it('goes from the old fog to the new one in both channels of one upload', () => {
    const u = uniforms();
    const map = createFogMap(u);
    const fog = createFogGrid(N);
    fog.reveal({ x: 1, y: 0, z: 0 }, 0.2);
    map.setView(fog.view);
    // The first fog is there at once.
    expect(u.values.uFogMix.value).toBe(1);
    expect(map.valueAt(1, 0, 0)).toBe(1);
    fog.reveal({ x: 0, y: 1, z: 0 }, 0.2);
    map.setView(fog.view);
    expect(map.uploads).toBe(2);
    let last = map.valueAt(0, 1, 0);
    expect(last).toBe(0);
    for (let t = 0; t <= FOG_LIFT_MS; t += FOG_LIFT_MS / 20) {
      map.update(5000 + t);
      const v = map.valueAt(0, 1, 0);
      expect(v).toBeGreaterThanOrEqual(last);
      expect(map.valueAt(1, 0, 0)).toBe(1);
      last = v;
    }
    expect(last).toBe(1);
    expect(map.uploads).toBe(2);
    // The texture: after in red, before in green (centre of the +Y face).
    const texture = u.values.uFogMap.value as THREE.CubeTexture;
    expect(texture.format).toBe(THREE.RGFormat);
    const top = (texture.images as { image: { data: Uint8Array } }[])[2]?.image.data as Uint8Array;
    const at = 2 * (32 * N + 32);
    expect([top[at], top[at + 1]]).toEqual([255, 0]);
  });

  it('a reveal during another goes on from what is on screen', () => {
    const map = createFogMap(uniforms());
    const fog = createFogGrid(N);
    map.setView(fog.view);
    fog.reveal({ x: 0, y: 1, z: 0 }, 0.2);
    map.setView(fog.view);
    map.update(0);
    map.update(FOG_LIFT_MS / 2);
    expect(map.valueAt(0, 1, 0)).toBeCloseTo(0.5, 6);
    fog.reveal({ x: 1, y: 0, z: 0 }, 0.2);
    map.setView(fog.view);
    expect(map.valueAt(0, 1, 0)).toBeCloseTo(0.5, 6);
    expect(map.valueAt(1, 0, 0)).toBe(0);
  });
});

describe('what the fog hides', () => {
  it('plants and animals go before the ground sinks, the cloud is solid before it is flat', () => {
    expect(FOG_LIFE_NONE).toBeGreaterThan(FOG_SINK_START);
    expect(fogLife(FOG_SINK_START)).toBe(0);
    expect(fogLife(1)).toBe(1);
    expect(FOG_SOLID - FOG_WISP).toBeGreaterThan(FOG_SINK_FULL);
    expect(FOG_CLEAR + FOG_WISP).toBeLessThan(1);
    expect(fogSink(1)).toBe(0);
    expect(fogSink(FOG_SINK_START)).toBe(0);
    expect(fogSink(0)).toBe(1);
  });

  it('the shaders sink the ground and fade life as the main thread does', () => {
    const sink = glslFunction(FOG_GLSL, 'fogSink');
    const life = glslFunction(FOG_GLSL, 'fogLife');
    for (let v = 0; v <= 1; v += 0.01) {
      expect(sink(v)).toBeCloseTo(fogSink(v), 9);
      expect(life(v)).toBeCloseTo(fogLife(v), 9);
    }
  });

  it('every layer looks the fog up in the one shared texture', () => {
    const u = uniforms();
    const { uFogMap, uFogOn, uFogMix } = u.values;
    const materials: THREE.ShaderMaterial[] = [
      createTerrainMaterial(u),
      createTerrainMaterial(u, true),
      createSkyMesh(u).material as THREE.ShaderMaterial,
      createCloudLayer(u).mesh.material as THREE.ShaderMaterial,
    ];
    const wildlife = createWildlifeLayer({
      radius: 1,
      uniforms: u,
      surfaceAt: () => false,
      surfaceHeight: () => 0,
    });
    for (const layer of [createVegetationLayer({ radius: 1, uniforms: u }), wildlife]) {
      layer.object.traverse((o) => {
        if (o instanceof THREE.Mesh) materials.push(o.material as THREE.ShaderMaterial);
      });
    }
    materials.push(createAmbientMaterial(AMBIENT_KINDS, u).material);
    // Terrain 2, sky, clouds, 3 plant pools, the loose trees (M5-59), 3 animal pools and the group markers, ambient life.
    expect(materials).toHaveLength(13);
    for (const m of materials) {
      expect(m.uniforms.uFogMap).toBe(uFogMap);
      expect(m.uniforms.uFogOn).toBe(uFogOn);
      expect(m.uniforms.uFogMix).toBe(uFogMix);
      expect(m.vertexShader + m.fragmentShader).toMatch(/fog(Value|Hidden)\(\w/);
    }
    // The arrows use a three.js material, patched when it is compiled.
    const arrows = createVectorArrows(undefined, u).object.material as THREE.LineBasicMaterial;
    const shader = {
      uniforms: {} as Record<string, unknown>,
      vertexShader: 'void main() {\n}',
      fragmentShader: 'void main() {\n}',
    };
    arrows.onBeforeCompile(shader as never, null as never);
    expect(shader.uniforms.uFogMap).toBe(uFogMap);
    expect(shader.uniforms.uFogMix).toBe(uFogMix);
    expect(shader.vertexShader).toContain('vFogPos = position;');
    expect(shader.fragmentShader).toContain('discard;');
  });
});
