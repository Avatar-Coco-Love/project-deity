import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { AMBIENT_WRAP_S } from '../../../src/render/ambient/kinds';
import {
  AMBIENT_RANGE_M,
  AMBIENT_TRIANGLES,
  type AmbientFrame,
  type AmbientLayer,
  createAmbientLayer,
} from '../../../src/render/ambient/layer';
import type { AmbientWorld } from '../../../src/render/ambient/population';
import { createPlanetUniforms } from '../../../src/render/planetMaterials';
import { PLANET_RADIUS_M } from '../../../src/shared/scale';
import { flat, meadow } from './helpers';

const M = PLANET_RADIUS_M;
const NOON = { sun: 0.8, precipitationMm: 0, snow: 0, windMps: 3, airC: 20 };
const NIGHT = { ...NOON, sun: -0.6 };

interface Harness {
  readonly layer: AmbientLayer;
  /** Runs frames; `east`: metres the camera has moved. */
  run(seconds: number, over?: Partial<AmbientFrame>, east?: number, dt?: number): void;
  attribute(name: string): THREE.InstancedBufferAttribute;
  uniform<T>(name: string): T;
  /** Positions relative to the camera, metres, sorted by distance. */
  positions(): number[][];
}

function harness(world: AmbientWorld | null = meadow(), heightM = 20): Harness {
  const layer = createAmbientLayer({
    radius: 1,
    seed: 'deity',
    uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    surfaceAt: flat(heightM),
    surfaceHeight: () => Math.max(0, heightM) / M,
  });
  layer.setWorld(world);
  const camera = new THREE.PerspectiveCamera(50, 0.5, 1e-5, 10);
  const mesh = layer.object as THREE.Mesh;
  const uniform = <T>(name: string): T =>
    (mesh.material as THREE.ShaderMaterial).uniforms[name]?.value as T;
  const attribute = (name: string): THREE.InstancedBufferAttribute =>
    mesh.geometry.getAttribute(name) as THREE.InstancedBufferAttribute;
  return {
    layer,
    attribute,
    uniform,
    run(seconds, over = {}, east = 0, dt = 1 / 30) {
      const up = new THREE.Vector3(east / M, 0, 1).normalize();
      camera.up.copy(up);
      camera.position.copy(up).multiplyScalar(1 + (heightM + 15) / M);
      camera.lookAt(up.clone().add(new THREE.Vector3(0, 60 / M, 0)));
      camera.updateMatrixWorld();
      for (let n = Math.round(seconds / dt); n > 0; n--) {
        layer.update({
          camera,
          height: 800,
          rangeM: 60,
          dt,
          paused: false,
          yearFraction: 0.25,
          moment: NOON,
          wind: new THREE.Vector3(3, 0, 0),
          show: true,
          ...over,
        });
      }
    },
    positions() {
      const a = attribute('iPos').array;
      const o = uniform<THREE.Vector3>('uAnchor');
      const n = (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;
      return Array.from({ length: n }, (_, i) => [
        (a[4 * i] as number) + o.x,
        (a[4 * i + 1] as number) + o.y,
        (a[4 * i + 2] as number) + o.z,
      ]).sort((p, q) => Math.hypot(...p) - Math.hypot(...q));
    },
  };
}

describe('ambient layer', () => {
  it('fills the surroundings over frames, within a fixed number of instances', () => {
    const h = harness();
    h.run(1 / 30);
    const { cells } = h.layer.stats;
    expect(cells).toBeLessThanOrEqual(2);
    h.run(3);
    const { stats } = h.layer;
    expect(stats.counts.butterfly).toBeGreaterThan(40);
    expect(stats.counts.firefly).toBe(0);
    expect(stats.drawCalls).toBe(1);
    expect(stats.triangles).toBeLessThanOrEqual(AMBIENT_TRIANGLES);
    expect(h.layer.reservedTriangles).toBe(AMBIENT_TRIANGLES);
    // The densest place there could be still keeps to the limit.
    const full = harness(meadow({ water: 'lake', coast: 1, tree: 1, grass: 1 }), -1.5);
    full.run(5);
    expect(full.layer.stats.triangles).toBeLessThanOrEqual(AMBIENT_TRIANGLES);
  });

  it('costs nothing from orbit, over an overlay or without a planet', () => {
    const world = meadow();
    const asked = vi.fn(world.waterAt);
    const h = harness({ ...world, waterAt: asked });
    for (const over of [{ rangeM: AMBIENT_RANGE_M }, { rangeM: 5 * M }, { show: false }]) {
      h.run(0.5, over);
      expect(asked).not.toHaveBeenCalled();
      expect(h.layer.object.visible).toBe(false);
      expect(h.layer.reservedTriangles).toBe(0);
      expect(h.layer.stats.drawCalls).toBe(0);
    }
    const none = harness(null);
    none.run(0.5);
    expect(none.layer.object.visible).toBe(false);
    // Coming down and going back up: gone again.
    h.run(1);
    expect(h.layer.object.visible).toBe(true);
    h.run(1 / 30, { rangeM: 5 * M });
    expect(h.layer.object.visible).toBe(false);
  });

  it('is the same again for the same way there', () => {
    const [a, b] = [harness(), harness()];
    for (const h of [a, b]) {
      h.run(2);
      h.run(2, {}, 60);
    }
    expect(b.positions()).toEqual(a.positions());
    expect(b.uniform<Float32Array>('uActivity')).toEqual(a.uniform<Float32Array>('uActivity'));
  });

  it('fades newcomers and leavers, and follows the camera without moving anyone', () => {
    const h = harness();
    const opacity = (): number[] => {
      const n = h.layer.stats.instances;
      return Array.from({ length: n }, (_, i) => h.attribute('iState').getY(i));
    };
    h.run(0.1);
    expect(Math.max(...opacity())).toBeLessThan(0.3);
    h.run(3);
    expect(Math.min(...opacity())).toBe(1);
    const before = h.positions();
    // 20 m on: those still there are where they were, others are on their way in or out.
    h.run(1 / 30, {}, 20);
    const after = h.positions().map((p) => [(p[0] as number) + 20, p[1], p[2]] as number[]);
    const same = before.filter((p) =>
      after.some((q) => Math.hypot(...p.map((v, i) => v - (q[i] as number))) < 0.2),
    );
    expect(same.length).toBeGreaterThan(0.9 * before.length);
    // Far enough for a new anchor, in steps: still no more than the limit, all solid at rest.
    for (let east = 40; east <= 700; east += 20) h.run(0.1, {}, east);
    h.run(3, {}, 700);
    expect(h.layer.stats.counts.butterfly).toBeGreaterThan(40);
    expect(Math.min(...opacity())).toBe(1);
    expect(Math.max(...h.positions().map((p) => Math.hypot(...p)))).toBeLessThan(900);
    // A jump: nobody is carried along.
    h.run(1 / 30, {}, 5000);
    expect(Math.max(0, ...opacity())).toBeLessThan(0.1);
  });

  it('eases kinds in and out with the moment, day and night sharing the places', () => {
    const h = harness();
    h.run(3);
    const share = (key: string): number => h.layer.stats.activity[key] as number;
    expect(share('butterfly')).toBe(1);
    h.run(1 / 30, { moment: { ...NOON, precipitationMm: 9 } });
    expect(share('butterfly')).toBeGreaterThan(0.9);
    h.run(2, { moment: { ...NOON, precipitationMm: 9 } });
    expect(share('butterfly')).toBe(0);
    expect(h.layer.stats.counts.butterfly).toBe(0);
    h.run(4, { moment: NIGHT });
    expect(share('bird')).toBe(0);
    expect(share('firefly')).toBe(1);
    expect(h.layer.stats.counts.firefly).toBeGreaterThan(40);
    // Days that flip several times a second never make anything jump.
    let last = share('butterfly');
    for (let i = 0; i < 60; i++) {
      h.run(1 / 30, { moment: i % 6 < 3 ? NOON : NIGHT });
      expect(Math.abs(share('butterfly') - last)).toBeLessThan(0.05);
      last = share('butterfly');
    }
  });

  it('stops the motion while paused, never faster than real time, and wraps the clock', () => {
    const h = harness();
    const clock = (): THREE.Vector2 => h.uniform<THREE.Vector2>('uClock').clone();
    h.run(1);
    const a = clock();
    h.run(1);
    expect((clock().x - a.x) * AMBIENT_WRAP_S).toBeCloseTo(1, 2);
    h.run(3, { paused: true });
    const b = clock();
    h.run(1, { paused: true });
    expect(clock().x).toBeCloseTo(b.x, 6);
    expect(clock().y).toBeGreaterThan(b.y);
    h.run(3 * AMBIENT_WRAP_S, {}, 0, 0.25);
    const c = clock();
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.x).toBeLessThan(1);
    expect(c.y).toBeLessThan(1);
  });

  it('forgets the old planet', () => {
    const h = harness();
    h.run(2);
    h.layer.setWorld(meadow({ grass: 0, biome: 4 }));
    expect(h.layer.object.visible).toBe(false);
    h.run(2);
    expect(h.layer.stats.counts.butterfly).toBe(0);
    h.layer.dispose();
  });

  it('draws its program once in the warm-up and leaves nothing behind', () => {
    const [h, cold] = [harness(), harness()];
    const draw = vi.fn((object: THREE.Object3D) => {
      expect(object.visible).toBe(true);
      expect((object as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry.instanceCount).not.toBe(
        0,
      );
    });
    let calls = 1;
    while (!h.layer.warmUp(new THREE.Vector3(0, 0, 1.01), draw)) {
      calls++;
      expect(h.layer.object.visible).toBe(false);
      expect(h.layer.reservedTriangles).toBe(0);
    }
    expect(calls).toBeLessThanOrEqual(12);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(h.layer.object.visible).toBe(false);
    expect(h.layer.stats.instances).toBe(0);
    // The real place afterwards is as if it had never run.
    h.run(2);
    cold.run(2);
    expect(h.positions()).toEqual(cold.positions());
  });

  it('can give up its warm-up, without a draw, and starts clean', () => {
    const [h, cold] = [harness(), harness()];
    const draw = vi.fn();
    let now = 0;
    const slow = vi.spyOn(performance, 'now').mockImplementation(() => (now += 5));
    expect(h.layer.warmUp(new THREE.Vector3(0, 0, 1.01), () => draw())).toBe(false);
    slow.mockRestore();
    h.layer.stopWarmUp();
    expect(h.layer.object.visible).toBe(false);
    expect(h.layer.stats.instances).toBe(0);
    expect(h.layer.warmUp(new THREE.Vector3(0, 0, 1.01), () => draw())).toBe(true);
    expect(draw).not.toHaveBeenCalled();
    h.run(2);
    cold.run(2);
    expect(h.positions()).toEqual(cold.positions());
  });

  it('shows only what the new weather allows after a jump', () => {
    const h = harness();
    h.run(3);
    h.run(1 / 30, { moment: { ...NOON, precipitationMm: 9 } }, 5000);
    expect(h.layer.stats.activity.butterfly).toBe(0);
    expect(h.layer.stats.counts.butterfly).toBe(0);
    h.run(1 / 30, {}, 10_000);
    expect(h.layer.stats.activity.butterfly).toBe(1);
  });
});
