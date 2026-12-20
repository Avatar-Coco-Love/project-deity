import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { OrbitCamera } from '../../src/render/orbitCamera';
import {
  LOD_CACHE_CAPACITY,
  LOD_CHUNK_RESOLUTION,
  LOD_MAX_LEAVES,
  LOD_TRIANGLES_PER_CHUNK,
  TERRAIN_DRAW_CALL_BUDGET,
  TERRAIN_TRIANGLE_BUDGET,
  createPlanetLod,
  skirtDepthForLod,
} from '../../src/render/planetLod';
import { createRng } from '../../src/shared/rng';

const BASE_FOV = 50;

/** Camera with the scene's FOV rules (horizontal FOV >= 50 degrees on portrait). */
function makeCamera(aspect: number): THREE.PerspectiveCamera {
  const fov =
    aspect >= 1
      ? BASE_FOV
      : THREE.MathUtils.radToDeg(
          2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2)) / aspect),
        );
  return new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
}

/** Visible meshes, triangles and draw calls the renderer would see (before its frustum culling). */
function drawStats(group: THREE.Group): { meshes: number; triangles: number } {
  let meshes = 0;
  let triangles = 0;
  for (const child of group.children) {
    if (!(child instanceof THREE.Mesh) || !child.visible) continue;
    meshes++;
    triangles += (child.geometry.index?.count ?? 0) / 3;
  }
  return { meshes, triangles };
}

describe('planet LOD constants', () => {
  it('fit the triangle and draw-call budgets', () => {
    expect(LOD_TRIANGLES_PER_CHUNK).toBe(2304);
    expect(LOD_MAX_LEAVES * LOD_TRIANGLES_PER_CHUNK).toBeLessThanOrEqual(TERRAIN_TRIANGLE_BUDGET);
    expect(LOD_MAX_LEAVES).toBeLessThanOrEqual(TERRAIN_DRAW_CALL_BUDGET);
  });

  it('skirts get shallower with lod and never exceed 0.05 R', () => {
    let prev = Infinity;
    for (let lod = 0; lod <= 8; lod++) {
      const d = skirtDepthForLod(lod, LOD_CHUNK_RESOLUTION, 1);
      expect(d).toBeGreaterThan(0);
      expect(d).toBeLessThanOrEqual(0.05);
      expect(d).toBeLessThanOrEqual(prev);
      prev = d;
    }
  });
});

describe('createPlanetLod', () => {
  it('stays within budget at every sampled camera state once settled', () => {
    for (const aspect of [0.46, 1.6]) {
      const camera = makeCamera(aspect);
      const orbit = new OrbitCamera(camera, 1);
      // The app's bounds (sea floor at -oceanRelief, M1-09) and a custom shared material.
      const material = new THREE.MeshBasicMaterial();
      const planet = createPlanetLod({ radius: 1, maxHeight: 0.04, minHeight: -0.04, material });
      expect(planet.material).toBe(material);
      for (const distance of [6, 3, 1.6, 1.2, 1.1, 1.07]) {
        for (const pitch of [-1.2, 0, 0.35, 1.45]) {
          orbit.state = { yaw: pitch * 2, pitch, distance };
          let stats = planet.update(camera, 800);
          for (let i = 0; i < 100 && stats.pending > 0; i++) stats = planet.update(camera, 800);
          const draw = drawStats(planet.object);
          expect(stats.pending).toBe(0);
          expect(draw.meshes).toBe(stats.drawn);
          expect(draw.triangles).toBeLessThanOrEqual(150_000);
          expect(draw.meshes).toBeLessThanOrEqual(150);
          expect(draw.triangles).toBe(stats.drawn * LOD_TRIANGLES_PER_CHUNK);
          for (const child of planet.object.children) {
            expect((child as THREE.Mesh).material).toBe(material);
          }
        }
      }
      planet.dispose();
    }
  });

  it('disposes evicted geometry, bounds live geometry, and frees the material only on dispose', () => {
    const camera = makeCamera(0.5);
    const orbit = new OrbitCamera(camera, 1);
    const planet = createPlanetLod({ radius: 1, maxHeight: 0.04, cacheCapacity: 48 });
    let live = 0;
    let created = 0;
    const tracked = new WeakSet<THREE.BufferGeometry>();
    const track = (): void => {
      for (const child of planet.object.children) {
        const g = (child as THREE.Mesh).geometry;
        if (tracked.has(g)) continue;
        tracked.add(g);
        created++;
        live++;
        g.addEventListener('dispose', () => live--);
      }
    };
    let materialDisposed = false;
    planet.material.addEventListener('dispose', () => (materialDisposed = true));
    const rng = createRng('three-session');
    let s = { yaw: 0, pitch: 0, distance: 3 };
    for (let f = 0; f < 1500; f++) {
      if (rng.next() < 0.02) {
        s = {
          yaw: rng.float(-Math.PI, Math.PI),
          pitch: rng.float(-1.4, 1.4),
          distance: Math.exp(rng.float(Math.log(1.07), Math.log(6))),
        };
      } else {
        s = {
          yaw: s.yaw + rng.float(-0.05, 0.05),
          pitch: s.pitch + rng.float(-0.03, 0.03),
          distance: s.distance * Math.exp(rng.float(-0.05, 0.05)),
        };
      }
      orbit.state = s;
      s = orbit.state;
      planet.update(camera, 800);
      track();
      expect(live).toBe(planet.object.children.length);
      expect(live).toBeLessThanOrEqual(48 + LOD_MAX_LEAVES + 6);
      expect(drawStats(planet.object).triangles).toBeLessThanOrEqual(150_000);
    }
    expect(created).toBeGreaterThan(48 * 2);
    expect(materialDisposed).toBe(false);
    planet.dispose();
    expect(live).toBe(0);
    expect(planet.object.children).toHaveLength(0);
    expect(materialDisposed).toBe(true);
    expect(LOD_CACHE_CAPACITY).toBeGreaterThanOrEqual(LOD_MAX_LEAVES);
  });
});
