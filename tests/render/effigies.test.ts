import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  EFFIGY_MAX_STATUES,
  EFFIGY_STATUE_RANGE_M,
  createEffigyLayer,
  effigyGeometry,
  overHorizon,
} from '../../src/render/effigies';
import { geometryTriangles } from '../../src/render/instancing';
import { createPlanetUniforms } from '../../src/render/planetMaterials';
import { VEGETATION_TRIANGLE_RESERVE } from '../../src/render/vegetation';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { entityId } from '../../src/shared/types';
import { SETTLEMENT_MODELS } from '../../src/shared/models/settlement';
import { type Effigy, STRAW_LEVEL } from '../../src/sim';

const effigy = (id: number, lat: number, lon: number): Effigy => ({
  id: entityId(id),
  position: latLonToVec3(lat, lon),
  level: 1,
  tick: 0,
});

function setup() {
  const layer = createEffigyLayer({
    radius: 1,
    uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    surfaceHeight: () => 0.01,
    groundShare: () => 1,
  });
  /** Camera over (0, 0) at `distance` radii, looking down. */
  const look = (distance: number, budget = 10_000, nowS = 100, show = true): void => {
    const camera = new THREE.PerspectiveCamera(60, 0.5, 1e-4, 100);
    camera.position.set(0, 0, distance);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    layer.update({ camera, width: 400, height: 800, nowS, budget, show });
  };
  const array = (mesh: number, name: string): Float32Array =>
    ((layer.object.children[mesh] as THREE.Mesh).geometry.getAttribute(name)?.array ??
      []) as Float32Array;
  return { layer, look, array };
}

describe('effigy layer', () => {
  it('draws everything in 2 calls: statues near, a beacon of readable size from any height', () => {
    const { layer, look, array } = setup();
    layer.setEffigies([effigy(1, 0, 0), effigy(2, 0.02, 0.01)]);
    expect(layer.object.children).toHaveLength(2);
    look(1.1);
    const per = geometryTriangles(effigyGeometry());
    expect(layer.stats).toEqual({ statues: 2, beacons: 2 });
    expect(layer.triangles).toBe(2 * per);
    for (const distance of [1.3, 3, 6]) {
      look(distance);
      expect(layer.stats).toEqual({ statues: 0, beacons: 2 });
      expect(layer.triangles).toBe(0);
      expect(array(1, 'iPos')[3]).toBeGreaterThanOrEqual(12);
    }
    look(1.1, 10_000, 100, false);
    expect(layer.stats).toEqual({ statues: 0, beacons: 0 });
  });

  it('hides those behind the planet and outside the view', () => {
    const { layer, look } = setup();
    layer.setEffigies([effigy(1, 0, Math.PI), effigy(2, 0, 1.5)]);
    look(3);
    expect(layer.stats.beacons).toBe(0);
    const p = { x: 0, y: 0, z: -1.001 };
    expect(overHorizon({ x: 0, y: 0, z: 3 }, p, 1)).toBe(false);
    expect(overHorizon({ x: 0, y: 0, z: -3 }, p, 1)).toBe(true);
    expect(overHorizon({ x: 0, y: 3, z: 0 }, { x: 1.2, y: 0, z: 0 }, 1)).toBe(true);
  });

  it('stays within the triangles it is given, the nearest statues first', () => {
    const { layer, look, array } = setup();
    const many = Array.from({ length: 60 }, (_, i) => effigy(i + 1, 0.001 * i, 0));
    layer.setEffigies(many);
    look(1.1, 1e6);
    expect(layer.stats.statues).toBe(EFFIGY_MAX_STATUES);
    const per = layer.triangles / EFFIGY_MAX_STATUES;
    look(1.1, 3.5 * per);
    expect(layer.stats).toEqual({ statues: 3, beacons: 60 });
    // Straight below: the first in the list is the nearest.
    expect(Math.abs(array(0, 'iPos')[1] as number)).toBeLessThan(1);
    look(1.1, -5);
    expect(layer.triangles).toBe(0);
    // All beacons fit in the reserve with room for the other passes.
    layer.setEffigies(Array.from({ length: 1000 }, (_, i) => effigy(i + 1, 0.0002 * i, 0)));
    look(1.1);
    expect(2 * layer.stats.beacons).toBeLessThan(VEGETATION_TRIANGLE_RESERVE / 2);
  });

  it('a new effigy rises; those there when the world appears stand', () => {
    const { layer, look, array } = setup();
    layer.setEffigies([effigy(1, 0, 0)]);
    look(1.05, 10_000, 1);
    expect(array(0, 'iPos')[3]).toBe(1);
    layer.setEffigies([effigy(1, 0, 0), effigy(2, 0.03, 0)]);
    look(1.05, 10_000, 1.3);
    expect(array(0, 'iPos')[3]).toBe(1);
    expect(array(0, 'iPos')[7]).toBeLessThan(1);
    look(1.05, 10_000, 9);
    expect(array(0, 'iPos')[7]).toBe(1);
  });

  it('marks a held place, refused or not', () => {
    const { layer, look, array } = setup();
    layer.setMark({ dirX: 0, dirY: 0, dirZ: 1, refused: false });
    look(1.5);
    expect(layer.stats).toEqual({ statues: 0, beacons: 1 });
    expect(array(1, 'iKind')[0]).toBe(1);
    layer.setMark({ dirX: 0, dirY: 0, dirZ: 1, refused: true });
    look(1.5);
    expect(array(1, 'iKind')[0]).toBe(2);
    layer.setMark(null);
    look(1.5);
    expect(layer.stats.beacons).toBe(0);
  });

  it('marks settlements with a sign of their own from any height (M5-03)', () => {
    const { layer, look, array } = setup();
    layer.setHomes([latLonToVec3(0, 0.005), latLonToVec3(0, Math.PI)]);
    for (const distance of [1.05, 3, 6]) {
      look(distance);
      // The one behind the planet is not drawn.
      expect(layer.stats).toEqual({ statues: 0, beacons: 1 });
      expect(array(1, 'iKind')[0]).toBe(3);
      expect(array(1, 'iPos')[3]).toBeGreaterThanOrEqual(12);
      // East of the middle of the 400 x 800 view, by what it is off at that distance.
      const px =
        (400 / Math.tan(Math.PI / 6)) * (Math.sin(0.005) / (distance - 1.01 - 8 / PLANET_RADIUS_M));
      const near = layer.signNear(200 + px, 403);
      expect(near?.home).toEqual(latLonToVec3(0, 0.005));
      expect(near?.px).toBeCloseTo(3, 0);
    }
    expect(layer.triangles).toBe(0);
    layer.setMark({ dirX: 0, dirY: 0, dirZ: 1, refused: false });
    layer.setEffigies(Array.from({ length: 300 }, (_, i) => effigy(i + 1, 0.0002 * i, 0)));
    look(1.1);
    // Room is kept for both homes and the mark.
    expect(layer.stats.beacons).toBe(255);
    layer.setMark(null);
    layer.setEffigies([]);
    layer.setHomes([]);
    look(1.1);
    expect(layer.signNear(200, 400)).toBeNull();
    expect(layer.stats.beacons).toBe(0);
  });

  it('lets the sign of a settlement give way to its people, for the eye and the finger (M5-04)', () => {
    const { layer, array } = setup();
    layer.setHomes([latLonToVec3(0, 0)]);
    const camera = new THREE.PerspectiveCamera(60, 0.5, 1e-4, 100);
    camera.position.set(0, 0, 1.05);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const frame = { camera, width: 400, height: 800, nowS: 1, budget: 0, show: true };
    let asked = 0;
    layer.update({ ...frame, campShare: (m) => ((asked = m), 0.7) });
    expect(asked).toBeCloseTo((1.05 - 1.01) * PLANET_RADIUS_M - 8, 0);
    expect(array(1, 'iKind')[1]).toBeCloseTo(0.7, 5);
    expect(layer.signNear(200, 400)).not.toBeNull();
    layer.update({ ...frame, campShare: () => 0.1 });
    expect(layer.stats.beacons).toBe(1);
    expect(layer.signNear(200, 400)).toBeNull();
    layer.update({ ...frame, campShare: () => 0 });
    expect(layer.stats.beacons).toBe(0);
  });

  it('a statue looked at is there, one in the way is not', () => {
    const { layer, array } = setup();
    layer.setEffigies([effigy(1, 0, 0)]);
    /** Seen from `rangeM`, `deg` off straight down, looking at a place `behindM` past the statue. */
    const seen = (rangeM: number, deg: number, behindM: number, watched = 1): number => {
      const lean = (deg * Math.PI) / 180;
      const target = new THREE.Vector3(0, behindM / PLANET_RADIUS_M, 1.01 + 1 / PLANET_RADIUS_M);
      const dir = new THREE.Vector3(0, Math.sin(lean), -Math.cos(lean));
      const camera = new THREE.PerspectiveCamera(60, 0.5, 1e-5, 100);
      camera.position.copy(target).addScaledVector(dir, -rangeM / PLANET_RADIUS_M);
      camera.up.set(0, 0, 1);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      const sight = { dir, clearM: rangeM - 1, watched, isLeaving: false };
      const frame = { camera, width: 400, height: 800, nowS: 100, budget: 10_000, show: true };
      layer.update({ ...frame, sight });
      expect(layer.stats.statues).toBe(1);
      return array(0, 'iSeen')[0] as number;
    };
    for (const rangeM of [60, 40, 25])
      for (const deg of [76, 60, 45, 30]) expect(seen(rangeM, deg, 0)).toBeGreaterThan(0.95);
    // Somebody behind it is seen through it, while they are followed.
    for (const behindM of [15, 25]) {
      expect(seen(60, 76, behindM)).toBe(0);
      expect(seen(60, 76, behindM, 0)).toBe(1);
    }
  });

  it('the statue reaches into the ground on the steepest slope and has a glowing flame', () => {
    const g = effigyGeometry();
    g.computeBoundingBox();
    const box = g.boundingBox as THREE.Box3;
    expect(-box.min.y).toBeGreaterThan(0.4 * box.max.x);
    expect(box.max.y).toBeGreaterThan(40);
    expect(Array.from(g.getAttribute('tint').array).filter((_, i) => i % 4 === 3)).toContain(1);
    expect(geometryTriangles(g)).toBeLessThan(200);
    expect(EFFIGY_STATUE_RANGE_M).toBeLessThan(0.5 * PLANET_RADIUS_M);
  });

  it('draws one of straw as a model of its own: small, no flame, a sign only from afar (M5-40)', () => {
    const { layer, look, array } = setup();
    const straw = { ...effigy(1, 0, 0), level: STRAW_LEVEL };
    layer.setEffigies([straw]);
    // One call more, and only once there is one.
    expect(layer.object.children).toHaveLength(3);
    const metres = (m: number) => 1.01 + m / PLANET_RADIUS_M;
    look(metres(150));
    expect(layer.stats).toEqual({ statues: 1, beacons: 0 });
    expect(layer.triangles).toBe(SETTLEMENT_MODELS.effigy_straw.triangles);
    // Its foot is on the ground, or a hand's breadth below, whatever it is measured from.
    expect(-(array(2, 'iPos')[2] ?? 0)).toBeCloseTo(150.4, 0);
    look(metres(900));
    expect(layer.stats).toEqual({ statues: 1, beacons: 1 });
    look(3);
    expect(layer.stats).toEqual({ statues: 0, beacons: 1 });
    // Beside one of stone, out of the same budget: the nearest first.
    layer.setEffigies([straw, effigy(2, 0.02, 0.01)]);
    look(1.1);
    const all = layer.triangles;
    expect(all).toBe(
      geometryTriangles(effigyGeometry()) + SETTLEMENT_MODELS.effigy_straw.triangles,
    );
    look(1.1, all - 1);
    expect(layer.stats.statues).toBe(1);
    look(1.1, all, 100, false);
    expect(layer.stats).toEqual({ statues: 0, beacons: 0 });
    layer.dispose();
  });
});
