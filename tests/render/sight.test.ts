import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createBuildingLayer } from '../../src/render/buildings';
import { DEFAULT_CAMERA_SETTINGS, FOLLOW } from '../../src/render/cameraFeel';
import { OrbitCamera } from '../../src/render/orbitCamera';
import { OrbitController } from '../../src/render/orbitController';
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
      ...{
        budget: 1e6,
        show: true,
        sight: { dir, clearM: way * M - 1, watched: 1, isLeaving: false },
      },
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

  const phone = new THREE.PerspectiveCamera(88, 0.48);
  const orbit = new OrbitCamera(phone, 1);
  orbit.setSurface(() => 0);
  const hut = layout.huts[0]?.at ?? home;
  const store = layout.store?.at ?? home;
  /** How much is drawn of the building at `of`, from the camera as it is. */
  const shown = (of: Vec3): number => {
    phone.updateMatrixWorld();
    const frame = { camera: phone, focal: focalPx(phone, 860), width: 412, height: 860, nowS: 1 };
    // One finds its floor per frame.
    for (let i = 0; i < 8; i++) {
      layer.update({ ...frame, budget: 1e6, show: true, sight: orbit.structureSight });
    }
    const { geometry } = layer.object.children[0] as THREE.Mesh;
    const at = geometry.getAttribute('iPos').array;
    const facing = geometry.getAttribute('iFacing').array;
    const eye = phone.position;
    for (let i = 0; i < layer.stats.buildings; i++) {
      const off = [of.x - eye.x, of.y - eye.y, of.z - eye.z].map(
        (d, k) => d * M - (at[4 * i + k] as number),
      );
      if (Math.hypot(...off) < 0.5) return facing[4 * i + 3] as number;
    }
    throw new Error('not drawn');
  };
  /** Looks at the place `[east, north]` metres off `of`, `deg` from straight down. */
  const look = (of: Vec3, off: readonly [number, number], rangeM: number, deg?: number): void => {
    const t = localPlane(of).at(...off);
    orbit.state = {
      ...{ yaw: Math.atan2(t.x, t.z), pitch: Math.asin(t.y), distance: 1 + rangeM / M },
      ...(deg === undefined ? {} : { tilt: (deg * Math.PI) / 180 }),
    };
  };
  const watch = (on: boolean): void => {
    orbit.watch(on);
    orbit.update(1);
  };

  it('stay while the camera passes over them and nobody is followed', () => {
    watch(false);
    for (const of of [hut, store]) {
      for (const deg of [undefined, 0, 30, 55]) {
        for (let north = -12; north <= 10; north += 0.5) {
          look(of, [0, north], 25, deg);
          expect(shown(of), `${deg} degrees, ${north} m`).toBe(1);
        }
      }
      // Only a camera in it sees through it.
      look(of, [0, 8], 8);
      expect(shown(of)).toBe(0);
    }
  });

  it('are seen through while somebody behind them is followed', () => {
    watch(true);
    for (const of of [hut, store]) {
      for (const [rangeM, deg] of [
        [25, 55],
        [25, 76],
        [8, 76],
        [80, 76],
      ] as const) {
        look(of, [0, 5], rangeM, deg);
        expect(shown(of), `${rangeM} m, ${deg} degrees`).toBe(0);
      }
    }
  });

  it('are seen through while somebody close behind them is followed from high up', () => {
    watch(true);
    for (const [of, wide] of [
      [hut, 4.48],
      [store, 3.08],
    ] as const) {
      for (const rangeM of [18, 25]) {
        for (const deg of [30, 40, 45]) {
          for (const behind of [1.08 * wide, 1.35 * wide]) {
            // Past its shadow they are seen over it.
            if (deg === 30 && behind > 1.1 * wide) continue;
            look(of, [0, behind], rangeM, deg);
            expect(shown(of), `${deg} degrees, ${behind} m`).toBeLessThan(0.05);
          }
        }
      }
    }
  });

  it('stay while whoever is followed stands beside them, seen from above', () => {
    watch(true);
    for (const rangeM of [18, 25, 50]) {
      for (const [east, north] of [
        [3.3, 0],
        [-3.3, 0],
        [0, 3.3],
        [0, -3.3],
        [4, 0],
      ] as const) {
        look(store, [east, north], rangeM, 0);
        expect(shown(store), `${rangeM} m, ${east} ${north}`).toBeGreaterThan(0.99);
      }
      // Before it, from any height.
      for (const deg of [15, 30, 45]) {
        look(store, [0, -3.3], rangeM, deg);
        expect(shown(store), `${rangeM} m, ${deg} degrees`).toBeGreaterThan(0.99);
      }
    }
  });

  /** The camera as the player has it. */
  const ctl = new OrbitController(orbit, {
    screen: () => ({ left: 0, top: 0, width: 412, height: 860 }),
  });
  ctl.settings = DEFAULT_CAMERA_SETTINGS;
  let clock = 0;
  /** How much of the store is drawn, by the frame. */
  const watchStore = (s: number): number[] =>
    Array.from({ length: Math.round(s * 60) }, () => {
      clock += 1000 / 60;
      ctl.update(1 / 60, clock);
      orbit.update(1 / 60);
      return shown(store);
    });
  /** The same after following who stands `[east, north]` of it. */
  const follow = (off: readonly [number, number], s = 2.5): number[] => {
    const who = localPlane(store).at(...off);
    ctl.follow(() => who);
    return watchStore(s);
  };
  const start = (off: readonly [number, number], rangeM: number, deg?: number): void => {
    ctl.stop();
    orbit.update(1);
    look(store, off, rangeM, deg);
  };

  it('are not swept away by the flight to whom is followed, from afar or from another', () => {
    start([-9, 5], 18, 55);
    expect(Math.min(...follow([-9, 5]))).toBe(1);
    expect(Math.min(...follow([9, 5]))).toBe(1);
    expect(Math.min(...follow([-9, 5]))).toBe(1);
    // A second switch before the first flight is over.
    expect(Math.min(...follow([9, 5], 0.3), ...follow([-9, 5]))).toBe(1);
    for (const rangeM of [60, 150, 400]) {
      start([-30, 0], rangeM);
      expect(Math.min(...follow([14, 10])), `from ${rangeM} m`).toBe(1);
    }
  });

  it('stay cleared while the compass turns the view or changes its height about whom is followed', () => {
    start([0, 5], 18, 55);
    orbit.twist(0.4);
    expect(follow([0, 5]).at(-1)).toBe(0);
    ctl.flyTo({ heading: 0 });
    expect(Math.max(...watchStore(2.5))).toBe(0);
    expect(orbit.state.heading).toBeCloseTo(0, 6);
    ctl.flyTo({ range: 25 / M });
    expect(Math.max(...watchStore(2.5))).toBe(0);
    expect(orbit.altitudeRatio() * M).toBeCloseTo(25, 3);
  });

  it('are not swept away when the compass is tapped on the way to whom is followed', () => {
    for (const goal of [{ heading: 0 }, { range: 25 / M }]) {
      start([-9, 5], 18, 55);
      follow([-9, 5]);
      const way = follow([9, 5], 0.2);
      ctl.flyTo(goal);
      expect(Math.min(...way, ...watchStore(2.5))).toBe(1);
      // Once there, who is behind it is seen.
      expect(follow([0, 5]).at(-1)).toBe(0);
    }
  });

  it('come back softly when the view goes over to somebody else, and go once it is there', () => {
    start([0, 5], 18, 55);
    const steps = (a: readonly number[]): number =>
      Math.max(...a.slice(1).map((x, i) => Math.abs(x - (a[i] as number))));
    const first = follow([0, 5]);
    expect([first[0], first.at(-1)]).toEqual([1, 0]);
    expect(steps(first)).toBeLessThan(0.08);
    // To somebody free, and back.
    const over = [0, ...follow([9, 5])];
    expect(over.at(-1)).toBe(1);
    expect(steps(over)).toBeLessThan(0.08);
    for (const [i, x] of over.slice(1).entries()) {
      expect(x).toBeGreaterThanOrEqual(over[i] as number);
    }
    const back = [1, ...follow([0, 5])];
    expect(back.at(-1)).toBe(0);
    expect(steps(back)).toBeLessThan(0.08);
    // And when the player moves the ground.
    ctl.stopFollowing();
    const end = [0];
    for (let i = 0; i < 40; i++) {
      orbit.update(1 / 60);
      look(store, [0.2 * i, 5], 18, 55);
      end.push(shown(store));
    }
    expect(end.at(-1)).toBe(1);
    expect(steps(end)).toBeLessThan(0.08);
  });

  it('stay while whoever is followed is in them, from any side and from above', () => {
    watch(true);
    for (const of of [hut, store]) {
      for (const rangeM of [8, 12, 25, 50]) {
        for (const deg of [0, 15, 30, 55, 76]) {
          // From 8 m the camera itself may be too near.
          if (rangeM === 8 && deg !== 0) continue;
          for (const north of [-1.6, 0, 1.6]) {
            look(of, [0, north], rangeM, deg);
            expect(shown(of), `${rangeM} m, ${deg} degrees, ${north} m`).toBeGreaterThan(0.99);
          }
        }
      }
    }
  });

  it('go and come back softly when following begins and ends', () => {
    watch(false);
    look(hut, [0, 6], 25, 55);
    expect(shown(hut)).toBe(1);
    const dt = 1 / 60;
    for (const on of [true, false]) {
      orbit.watch(on);
      let last = shown(hut);
      expect(last).toBe(on ? 1 : 0);
      for (let s = 0; s < FOLLOW.sightS + dt; s += dt) {
        orbit.update(dt);
        const now = shown(hut);
        expect(Math.abs(now - last)).toBeLessThan(0.08);
        last = now;
      }
      expect(last).toBe(on ? 0 : 1);
    }
    // Following again at once goes on from there.
    orbit.watch(true);
    orbit.update(FOLLOW.sightS / 2);
    const half = shown(hut);
    orbit.watch(false);
    expect(shown(hut)).toBeCloseTo(half, 6);
  });
});

describe('plants', () => {
  it('in the way are seen through near the ground, whether or not anybody is followed', () => {
    const orbit = new OrbitCamera(new THREE.PerspectiveCamera(88, 0.48), 1);
    orbit.setSurface(() => 0);
    const seenFrom = (rangeM: number): number => {
      orbit.state = { yaw: 0, pitch: 0, distance: 1 + rangeM / M, tilt: 1 };
      orbit.update(1);
      const { sight } = orbit;
      // A crown half way to the place looked at.
      const way = (rangeM / 2) * Math.sin(1);
      const at = v(0, way, -(rangeM / 2) * Math.cos(1));
      return seenShare(sight, at, v(0, 0, 1), 2, 3);
    };
    for (const rangeM of [8, 15, 25]) expect(seenFrom(rangeM), `${rangeM} m`).toBe(0);
    expect(orbit.structureSight.watched).toBe(0);
    expect(seenFrom(80)).toBe(1);
    orbit.watch(true);
    expect(seenFrom(80)).toBe(0);
  });

  it('are thrown away by pixel only near the ground, and both materials follow the quality', () => {
    const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const layer = createVegetationLayer({ radius: 1, uniforms });
    const materials = (): THREE.ShaderMaterial[] =>
      layer.object.children.map((c) => (c as THREE.Mesh).material as THREE.ShaderMaterial);
    const isNear = (): boolean[] => materials().map((m) => 'NEAR_VIEW' in m.defines);
    layer.setSight({ ...ahead, clearM: 0 }, 300);
    expect(isNear()).toEqual([false, false, false, false]);
    layer.setSight({ ...ahead, clearM: 0 }, Infinity);
    expect(isNear()).toEqual([false, false, false, false]);
    layer.setSight({ ...ahead, clearM: 0 }, 20);
    expect(isNear()).toEqual([true, true, true, true]);
    layer.setSight(ahead, 100);
    expect(isNear()).toEqual([true, true, true, true]);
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
