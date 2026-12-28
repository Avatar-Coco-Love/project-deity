import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createPlanetUniforms } from '../../src/render/planetMaterials';
import {
  SKY_MIRACLE_TRIANGLES,
  createSkyMiracleLayer,
  flashAt,
  rainOnCamera,
  showerShare,
} from '../../src/render/skyMiracles';
import { localPlane } from '../../src/shared/localPlane';
import type { Vec3 } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { Shower } from '../../src/sim/miracles';

const RADIUS = 1;
const UP: Vec3 = { x: 0, y: 1, z: 0 };
const spot = (east: number, north = 0): Vec3 => localPlane(UP).at(east, north);
const shower = (east: number, until = 5000): Shower => ({
  center: spot(east),
  radius: 300 / PLANET_RADIUS_M,
  from: 0,
  until,
});

function setup() {
  const uniforms = createPlanetUniforms(RADIUS, { x: 0, y: 1, z: 0 });
  const layer = createSkyMiracleLayer({
    radius: RADIUS,
    uniforms,
    surfaceAt: () => false,
    surfaceHeight: () => 0,
  });
  const camera = new THREE.PerspectiveCamera(50, 0.5, 0.0001, 10);
  camera.position.set(0, RADIUS + 500 / PLANET_RADIUS_M, 0.02);
  camera.lookAt(0, RADIUS, 0);
  camera.updateMatrixWorld();
  const frame = (nowS: number, more: { renderTick?: number; show?: boolean } = {}) =>
    layer.update({
      ...{ camera, focal: 900, renderTick: 100, nowS, dt: 0.05, rainS: nowS },
      ...{ snow: false, show: true, ...more },
    });
  return { layer, frame, flash: uniforms.values.uFlash.value };
}

describe('showers and bolts (M5-37)', () => {
  it('a shower thins out at its end, a flash is over in a breath', () => {
    expect([showerShare({ until: 500 }, 100), showerShare({ until: 500 }, 500)]).toEqual([1, 0]);
    expect(showerShare({ until: 500 }, 450)).toBeCloseTo(0.5);
    expect([flashAt(-1), flashAt(0), flashAt(2)]).toEqual([0, 1, 0]);
    for (let t = 0; t < 1; t += 0.05) expect(flashAt(t + 0.05)).toBeLessThanOrEqual(flashAt(t));
  });

  it('rains on the camera only within the shower and not far over its cloud', () => {
    expect(rainOnCamera(0, 50, 300)).toBe(1);
    expect(rainOnCamera(400, 50, 300)).toBe(0);
    expect(rainOnCamera(0, 500, 300)).toBe(0);
  });

  it('never draws more than its share, however much is there', () => {
    const { layer, frame } = setup();
    layer.setShowers(Array.from({ length: 32 }, (_, i) => shower(i * 700)));
    layer.setScorches(
      Array.from({ length: 32 }, (_, i) => ({ at: spot(i * 20, 40), tick: 0, house: null })),
    );
    for (let i = 0; i < 8; i++) layer.strike(spot(i * 30));
    frame(0.01);
    expect(layer.stats.showers).toBeGreaterThanOrEqual(8);
    expect(layer.stats.bolts).toBe(3);
    expect(layer.stats.triangles).toBeGreaterThan(500);
    expect(layer.stats.triangles).toBeLessThanOrEqual(SKY_MIRACLE_TRIANGLES);
  });

  it('costs nothing when nothing is there', () => {
    const { layer, frame } = setup();
    frame(0);
    expect([layer.object.visible, layer.stats.triangles]).toEqual([false, 0]);
  });

  it('those of a loaded world rain at once, a new one begins', () => {
    const { layer, frame } = setup();
    const old = shower(0);
    layer.setShowers([old]);
    const at = spot(0);
    const camera = { x: at.x * 1.0001, y: at.y * 1.0001, z: at.z * 1.0001 };
    frame(0);
    expect(layer.rainAt(camera)).toBe(1);
    layer.setShowers([shower(0)]);
    frame(0.05);
    expect(layer.rainAt(camera)).toBeLessThan(0.1);
    frame(1, { renderTick: 5000 });
    expect(layer.rainAt(camera)).toBe(0);
  });

  it('flashes at most twice a second, and not at all when hidden', () => {
    const { layer, frame, flash } = setup();
    let flashes = 0;
    let last = 0;
    for (let i = 0; i < 60; i++) {
      const now = i / 30;
      if (i % 3 === 0) layer.strike(UP);
      frame(now);
      if (flash.b > last + 0.05) flashes++;
      last = flash.b;
    }
    expect(flashes).toBeGreaterThan(1);
    expect(flashes).toBeLessThanOrEqual(4);
    layer.strike(UP);
    frame(5, { show: false });
    expect(flash.b).toBe(0);
  });
});
