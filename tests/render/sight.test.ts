import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createBuildingLayer } from '../../src/render/buildings';
import { focalPx } from '../../src/render/people/layer';
import { createPlanetUniforms } from '../../src/render/planetMaterials';
import { SIGHT_GLSL, type Sight, seenShare } from '../../src/render/sight';
import { createVegetationLayer } from '../../src/render/vegetation';
import { localPlane } from '../../src/shared/localPlane';
import type { Vec3 } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { EntityId } from '../../src/shared/types';
import { layoutVillage } from '../../src/sim/settlements';
import { glslFunction } from './glslEval';

// What stands in the way of the camera (M5-65).

const M = PLANET_RADIUS_M;
const up = { x: 0, y: 1, z: 0 };
const ahead: Sight = { dir: { x: 0, y: 0, z: -1 }, clearM: 7 };
const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

describe('seen through', () => {
  it('what is around the camera or in the way is, what is beside or behind it is not', () => {
    // A trunk 1 m wide and 12 m high.
    const tree = (x: number, z: number): number => seenShare(ahead, v(x, 4, z), up, 0.5, 6);
    expect(tree(0, -4)).toBe(0);
    expect(tree(0.5, 0)).toBe(0);
    expect(tree(3, -4)).toBe(1);
    expect(tree(0, -9)).toBe(1);
    expect(tree(0, 2)).toBe(1);
    // A crown over the way is there, one the camera is in is not.
    expect(seenShare(ahead, v(0, 9, -4), up, 4, 3)).toBe(1);
    expect(seenShare(ahead, v(0, 2, 1), up, 4, 3)).toBe(0);
    // Without a way there is the place of the camera alone.
    const here = { ...ahead, clearM: 0 };
    expect(seenShare(here, v(0, 4, -4), up, 0.5, 6)).toBe(1);
    expect(seenShare(here, v(0.3, 4, 0), up, 0.5, 6)).toBe(0);
  });

  it('goes over softly while the camera passes', () => {
    let last = seenShare(ahead, v(-8, 1, -4), up, 2, 4);
    expect(last).toBe(1);
    let least = 1;
    for (let x = -8; x < 8; x += 0.05) {
      const now = seenShare(ahead, v(x, 1, -4), up, 2, 4);
      expect(Math.abs(now - last)).toBeLessThan(0.12);
      last = now;
      least = Math.min(least, now);
    }
    expect([least, last]).toEqual([0, 1]);
  });

  it('is the same in the shader', () => {
    const shader = glslFunction(SIGHT_GLSL, 'seenShare');
    const u = 1 / Math.sqrt(3);
    for (let i = 0; i < 300; i++) {
      const a = 2.4 * i;
      const at = v(3 * Math.cos(a), (i % 9) - 4, -0.03 * i);
      const [wide, tall] = [0.3 + (i % 5), 0.5 + (i % 7)];
      const tilted = { x: u, y: u, z: u };
      expect(
        shader(
          [ahead.dir.x, ahead.dir.y, ahead.dir.z, i % 11],
          [at.x, at.y, at.z],
          [u, u, u],
          wide,
          tall,
        ),
      ).toBeCloseTo(seenShare({ ...ahead, clearM: i % 11 }, at, tilted, wide, tall), 9);
    }
  });
});

describe('huts in the way', () => {
  const home = v(0, 0, 1);
  const plane = localPlane(home);
  const layout = layoutVillage({
    world: { standingWaterAt: () => 'none', elevationM: () => 0 },
    settlement: 1 as EntityId,
    home,
    houses: Array.from({ length: 5 }, (_, i) => (i + 1) as EntityId),
  });
  const layer = createBuildingLayer({
    radius: 1,
    uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    surfaceAt(_x, _y, _z, _season, _rise, out) {
      out.r = 1;
      return true;
    },
    surfaceHeight: () => 0,
  });
  layer.setVillages([layout]);
  const camera = new THREE.PerspectiveCamera(88, 0.48);
  const spot: [number, number] = [0, 0];
  /** A person `behind` metres north of the first hut's middle, seen from 8 m south of them. */
  const fades = (behind: number, rangeM = 8): number[] => {
    const hut = layer.shown().find((b) => b.model === 'home')?.at ?? layout.huts[0]?.at ?? home;
    plane.locate(hut, spot);
    const [x, y] = spot;
    const who = plane.at(x, y + behind);
    const eye = plane.at(x, y + behind - rangeM * 0.97);
    const r = 1 + 3 / M;
    camera.position.set(eye.x * r, eye.y * r, eye.z * r);
    const to = new THREE.Vector3(who.x, who.y, who.z).multiplyScalar(1 + 1 / M);
    const dir = to.sub(camera.position);
    const way = dir.length();
    dir.normalize();
    const frame = {
      ...{ camera, focal: focalPx(camera, 860), width: 412, height: 860, nowS: 1 },
      ...{ budget: 1e6, show: true, sight: { dir, clearM: way * M - 1 } },
    };
    for (let i = 0; i < 20; i++) layer.update(frame);
    const mesh = layer.object.children[0] as THREE.Mesh;
    const n = layer.stats.buildings;
    const facing = mesh.geometry.getAttribute('iFacing').array;
    return Array.from({ length: n }, (_, i) => facing[4 * i + 3] as number).sort((a, b) => a - b);
  };

  it('are seen through between the camera and the person, or around the camera, no others', () => {
    fades(0);
    // Just behind the hut.
    expect(fades(5)[0]).toBe(0);
    expect(fades(5)[1]).toBe(1);
    // Before its door: the hut is behind them.
    expect(fades(-5)[0]).toBe(1);
    // The camera would stand in it.
    expect(fades(8)[0]).toBe(0);
    // Whoever is in it is looked at from outside.
    expect(fades(0)[0]).toBeGreaterThan(0.9);
  });
});

describe('plants', () => {
  it('are thrown away by pixel only near the ground, and both materials follow the quality', () => {
    const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const layer = createVegetationLayer({ radius: 1, uniforms });
    const materials = (): THREE.ShaderMaterial[] =>
      layer.object.children.map((c) => (c as THREE.Mesh).material as THREE.ShaderMaterial);
    const isNear = (): boolean[] => materials().map((m) => 'NEAR_VIEW' in m.defines);
    layer.setSight({ ...ahead, clearM: 0 }, 300);
    expect(isNear()).toEqual([false, false, false]);
    layer.setSight({ ...ahead, clearM: 0 }, Infinity);
    expect(isNear()).toEqual([false, false, false]);
    layer.setSight({ ...ahead, clearM: 0 }, 20);
    expect(isNear()).toEqual([true, true, true]);
    layer.setSight(ahead, 100);
    expect(isNear()).toEqual([true, true, true]);
    for (const m of materials()) {
      expect(m.uniforms.uSight?.value).toMatchObject({ z: -1, w: 7 });
      expect(m.fragmentShader).toMatch(/#ifdef NEAR_VIEW[^#]*discard;\s*#endif/);
      expect(m.fragmentShader.match(/discard/g)).toHaveLength(1);
    }
    uniforms.quality.set('high');
    for (const m of materials()) expect(m.defines).toHaveProperty('QUALITY_HIGH');
    const seen: boolean[] = [];
    layer.compileAll(() => seen.push(isNear()[0] as boolean));
    expect(seen).toEqual([true, false]);
    layer.dispose();
  });
});
