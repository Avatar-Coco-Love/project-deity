import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  createPlanetUniforms,
  createSkyMesh,
  createTerrainMaterial,
  skyQuadHalfSize,
  updateSkyCamera,
} from '../../src/render/planetMaterials';
import { ATMOSPHERE_HEIGHT } from '../../src/render/atmosphere';

describe('planet materials', () => {
  it('sky quad covers the silhouette of the atmosphere (tangent cone through the centre)', () => {
    // Camera at distance 2 from a unit sphere: tangent half-angle 30 deg, radius 2 tan 30.
    expect(skyQuadHalfSize(2, 1)).toBeCloseTo(1.02 * 2 * Math.tan(Math.PI / 6), 12);
    expect(skyQuadHalfSize(1, 1)).toBe(Infinity);
    expect(skyQuadHalfSize(6, 1.06)).toBeLessThan(skyQuadHalfSize(1.07, 1.06));
  });

  it('shares one uniform set: the sun is normalized, the overlay flag toggles', () => {
    const u = createPlanetUniforms(1, { x: 0, y: 0, z: 3 });
    expect(u.values.uSunDir.value.toArray()).toEqual([0, 0, 1]);
    u.setSunDirection({ x: 2, y: 0, z: 0 });
    expect(u.values.uSunDir.value.toArray()).toEqual([1, 0, 0]);
    u.setOverlay(true);
    expect(u.values.uOverlay.value).toBe(1);
    const terrain = createTerrainMaterial(u);
    const sky = createSkyMesh(u);
    expect(terrain.uniforms).toBe(u.values);
    expect((sky.material as THREE.ShaderMaterial).uniforms).toBe(u.values);
    expect(terrain.vertexColors).toBe(true);
    expect(sky.geometry.index?.count).toBe(6); // 2 triangles, 1 draw call
    expect(sky.frustumCulled).toBe(false);
  });

  it('orients the sky quad to the camera and sizes it to the rim', () => {
    const u = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
    camera.position.set(0, 0, 3);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    updateSkyCamera(u, camera);
    const half = skyQuadHalfSize(3, 1 + ATMOSPHERE_HEIGHT);
    expect(u.values.uSkyRight.value.x).toBeCloseTo(half, 9);
    expect(u.values.uSkyUp.value.y).toBeCloseTo(half, 9);
    expect(u.values.uSkyRight.value.z).toBeCloseTo(0, 9);
  });
});
