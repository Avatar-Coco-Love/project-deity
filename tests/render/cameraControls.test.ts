import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CAMERA_STOPS,
  type CameraSettings,
  DEFAULT_CAMERA_SETTINGS,
  FLIGHT,
  FOLLOW,
  OWN_TILT,
  stopsWithin,
} from '../../src/render/cameraFeel';
import type { GestureIntent } from '../../src/render/gestures';
import {
  DEFAULT_MAX_PITCH,
  GROUND_CLEARANCE_M,
  MAX_TILT,
  OrbitCamera,
  type OrbitState,
  type SurfaceHeightFn,
  MIN_RANGE_M,
  autoTilt,
  groundClearanceM,
  lookUpM,
  wrapAngle,
} from '../../src/render/orbitCamera';
import { OrbitController } from '../../src/render/orbitController';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { type Vec3, degToRad } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { raycastSurface } from '../../src/world/surfaceRaycast';

// Camera controls (M5-53): whole gestures, from the pointers to the camera, on a phone held upright.

const [W, H] = [412, 860];
const M = PLANET_RADIUS_M;
const flat: SurfaceHeightFn = () => 0;
const hills: SurfaceHeightFn = (x, y, z) =>
  (25 + 12 * Math.sin(60 * x + 2) * Math.cos(55 * z + 40 * y)) / M;

function phone(
  view: Partial<OrbitState> = {},
  surface: SurfaceHeightFn = flat,
  settings: Partial<CameraSettings> = {},
) {
  // As the scene has it: 50 degrees across.
  const fov = (2 * Math.atan(Math.tan(degToRad(25)) / (W / H)) * 180) / Math.PI;
  const camera = new THREE.PerspectiveCamera(fov, W / H, 0.1, 100);
  const orbit = new OrbitCamera(camera, 1, view);
  orbit.setSurface(surface);
  const intents: GestureIntent[] = [];
  const under = (x: number, y: number): Vec3 | null => {
    camera.updateMatrixWorld();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((2 * x) / W - 1, 1 - (2 * y) / H), camera);
    const { origin: o, direction: d } = ray.ray;
    const hit = raycastSurface(o.x, o.y, o.z, d.x, d.y, d.z, {
      radius: 1,
      maxHeight: 0.04,
      heightFn: surface,
      steps: 2000,
    });
    return hit && { x: hit.dirX, y: hit.dirY, z: hit.dirZ };
  };
  const ctl = new OrbitController(orbit, {
    onIntent: (i) => intents.push(i),
    screen: () => ({ left: 0, top: 0, width: W, height: H }),
    placeAt: under,
  });
  ctl.settings = { ...DEFAULT_CAMERA_SETTINGS, ...settings };
  let t = 0;
  const frame = (dt = 1 / 60): void => {
    t += dt * 1000;
    ctl.update(dt, t);
    orbit.update(dt);
  };
  const wait = (s: number): void => {
    for (let i = 0; i < Math.round(s * 60); i++) frame();
  };
  type Way = (s: number) => readonly [number, number];
  /** Fingers along their ways, one frame per step; `after` looks at each. */
  const move = (ways: Record<number, Way>, steps: number, after?: () => void): void => {
    for (let i = 1; i <= steps; i++) {
      for (const [id, way] of Object.entries(ways)) ctl.pointerMove(+id, ...way(i / steps), t);
      frame();
      after?.();
    }
  };
  const down = (id: number, x: number, y: number): void => ctl.pointerDown(id, x, y, t);
  const up = (id: number, x: number, y: number): void => ctl.pointerUp(id, x, y, t);
  const tap = (x: number, y: number): void => {
    down(1, x, y);
    wait(0.05);
    up(1, x, y);
    wait(0.1);
  };
  const look = (): THREE.Vector3 => camera.getWorldDirection(new THREE.Vector3());
  /** Where a place is seen (px). */
  const seenAt = (p: Vec3): [number, number] => {
    camera.updateMatrixWorld();
    const r = 1 + surface(p.x, p.y, p.z);
    const v = new THREE.Vector3(p.x * r, p.y * r, p.z * r).project(camera);
    return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
  };
  wait(1);
  return { orbit, ctl, camera, intents, under, seenAt, frame, wait, move, down, up, tap, look };
}

const line =
  (x0: number, y0: number, x1: number, y1: number) =>
  (s: number): [number, number] => [x0 + (x1 - x0) * s, y0 + (y1 - y0) * s];
const metres = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * M;
const targetOf = (o: OrbitCamera): Vec3 => latLonToVec3(o.state.pitch, o.state.yaw);
const at = (rangeM: number, rest: Partial<OrbitState> = {}): Partial<OrbitState> => ({
  yaw: 0.4,
  pitch: 0.5,
  distance: 1 + rangeM / M,
  ...rest,
});

describe('one finger moves the ground (M5-53)', () => {
  it('the point under the finger stays under it from above, at every height and heading', () => {
    for (const rangeM of [60, 180, 600, 2000, 6000, 12_742, 18_000]) {
      for (const heading of [0, 2]) {
        const p = phone(at(rangeM, { heading }));
        // Near the ground: looking straight down. Tilted, the strokes are even (M5-64, below).
        if (rangeM < 2000) p.orbit.lean(-MAX_TILT);
        const [x, y] = [180, 470];
        const held = p.under(x, y) as Vec3;
        p.down(1, x, y);
        p.move({ 1: line(x, y, 250, 520) }, 12, () => undefined);
        const [sx, sy] = p.seenAt(held);
        expect(Math.hypot(sx - 250, sy - 520)).toBeLessThan(0.5);
        // It is moved, not turned.
        expect(p.orbit.state.heading ?? 0).toBeCloseTo(heading, 9);
      }
    }
  });

  it('keeps to the finger over uneven ground too', () => {
    const p = phone(at(120, { heading: 1 }), hills);
    p.orbit.lean(-MAX_TILT);
    p.wait(0.5);
    const held = p.under(200, 560) as Vec3;
    p.down(1, 200, 560);
    p.move({ 1: line(200, 560, 260, 640) }, 30);
    const [sx, sy] = p.seenAt(held);
    expect(Math.hypot(sx - 260, sy - 640)).toBeLessThan(12);
  });

  /** Metres over the ground for a stroke of (dx, dy) px from (x, y): dragged, and glided after. */
  const stroke = (
    p: ReturnType<typeof phone>,
    [x, y]: readonly [number, number],
    [dx, dy]: readonly [number, number],
  ): { drag: number; glide: number; heldM: number } => {
    const from = targetOf(p.orbit);
    p.down(1, x, y);
    p.move({ 1: line(x, y, x + dx, y + dy) }, 12);
    const then = targetOf(p.orbit);
    p.up(1, x + dx, y + dy);
    p.wait(3);
    const glide = metres(then, targetOf(p.orbit));
    return { drag: metres(from, then), glide, heldM: p.orbit.altitudeRatio() * M };
  };

  it('equal strokes go equally far, forward and back, wherever they start, and glide so (M5-64)', () => {
    for (const rangeM of [60, 90, 180, 600, 1800]) {
      for (const heading of [0, 2.3]) {
        const all = [250, 430, 600].flatMap((y) =>
          [200, -200].map((dy) => {
            const p = phone(at(rangeM, { heading }));
            // The full tilt, where the same px on the exact ground is up to 9 times as far.
            p.orbit.lean(MAX_TILT);
            return stroke(p, [206, y], [0, dy]);
          }),
        );
        for (const { drag, glide } of all) {
          expect(drag / (all[0]?.drag ?? 0)).toBeCloseTo(1, 1);
          expect(glide / (all[0]?.glide ?? 0)).toBeCloseTo(1, 1);
          // ~55 m for 200 px at 60 m of range, growing with it.
          expect(drag / rangeM).toBeGreaterThan(0.8);
          expect(drag / rangeM).toBeLessThan(1);
        }
      }
    }
  });

  it('the glide begins at the speed of the finger, also toward the horizon (M5-64)', () => {
    // At 600 px/s, and with a quick flick of ~2,000.
    for (const dy of [100, -100, 330, -330]) {
      const p = phone(at(60));
      p.down(1, 206, 430);
      let last = targetOf(p.orbit);
      let step = 0;
      p.move({ 1: line(206, 430, 206, 430 + dy) }, 10, () => {
        step = metres(last, targetOf(p.orbit));
        last = targetOf(p.orbit);
      });
      p.up(1, 206, 430 + dy);
      p.frame();
      const first = metres(last, targetOf(p.orbit));
      expect(first / step).toBeGreaterThan(0.95);
      expect(first / step).toBeLessThan(1.05);
    }
  });

  it('even strokes go over into the exact ground with no jump, by tilt and by range (M5-64)', () => {
    const way = (rangeM: number, tilt: number): number => {
      const p = phone(at(rangeM));
      p.orbit.lean(tilt - p.orbit.pose.tilt);
      return stroke(p, [206, 430], [0, 200]).drag / rangeM;
    };
    let last = way(300, 0);
    for (let deg = 2; deg <= 76; deg += 2) {
      const next = way(300, degToRad(deg));
      expect(Math.abs(next - last)).toBeLessThan(0.06);
      last = next;
    }
    last = way(1000, 0.6);
    for (let rangeM = 1050; rangeM < 5000; rangeM *= 1.05) {
      const next = way(rangeM, 0.6);
      expect(Math.abs(next - last)).toBeLessThan(0.06);
      last = next;
    }
  });

  it('there and back returns to the start, however fast, over hills and near the date line', () => {
    for (const rangeM of [60, 300, 3000, 12_742]) {
      for (const steps of [1, 7, 60]) {
        // At -1.35 the ball rolls. At 1.45 the whole planet in sight would reach
        // the limit of 85 degrees, where the ground slips.
        for (const pitch of rangeM > M ? [0.5, -1.35] : [0.5, -1.35, 1.45]) {
          const p = phone(at(rangeM, { yaw: Math.PI - 1e-3, pitch, heading: 0.7 }), hills);
          const [pos, dir] = [p.camera.position.clone(), p.look()];
          p.down(1, 200, 500);
          const way = line(200, 500, 330, 380);
          p.move({ 1: way }, steps);
          expect(p.camera.position.distanceTo(pos) * M).toBeGreaterThan(0.1 * rangeM);
          p.move({ 1: (s) => way(1 - s) }, steps);
          p.wait(1.5);
          expect(p.camera.position.distanceTo(pos) / (rangeM / M)).toBeLessThan(5e-3);
          expect(p.look().angleTo(dir)).toBeLessThan(5e-3);
        }
      }
    }
  });

  it('the middle mouse button moves the ground as a finger does, with Raise on too (M5-54)', () => {
    const [finger, mouse] = [phone(at(300)), phone(at(300))];
    finger.down(1, 200, 500);
    finger.move({ 1: line(200, 500, 330, 440) }, 10);
    mouse.ctl.tracker.holdDrags = true;
    for (let i = 1; i <= 10; i++) mouse.ctl.pan(200 + 13 * i, 500 - 6 * i, 13, -6);
    expect(metres(targetOf(mouse.orbit), targetOf(phone(at(300)).orbit))).toBeGreaterThan(20);
    expect(metres(targetOf(mouse.orbit), targetOf(finger.orbit))).toBeLessThan(0.5);
  });

  it('near the horizon and in the sky it goes on calmly', () => {
    const p = phone(at(60));
    p.down(1, 200, 20);
    let last = targetOf(p.orbit);
    p.move({ 1: line(200, 20, 200, 840) }, 82, () => {
      const now = targetOf(p.orbit);
      expect(metres(now, last)).toBeLessThan(45);
      // Always onward.
      expect(p.orbit.state.pitch).toBeGreaterThanOrEqual(Math.asin(last.y) - 1e-12);
      last = now;
    });
    expect(p.orbit.state.pitch - 0.5).toBeLessThan(600 / M);
  });

  it('no jump and no wild spin at the poles, the target stays within the limit', () => {
    for (const rangeM of [60, 400, 3000, 12_742]) {
      for (const side of [1, -1]) {
        const p = phone(at(rangeM, { pitch: side * degToRad(83.5) }));
        let [pos, dir] = [p.camera.position.clone(), p.look()];
        const check = (): void => {
          expect(Math.abs(p.orbit.state.pitch)).toBeLessThanOrEqual(DEFAULT_MAX_PITCH + 1e-12);
          // A step of the finger is ~11 px.
          expect(p.camera.position.distanceTo(pos) / (rangeM / M)).toBeLessThan(0.5);
          expect(p.look().angleTo(dir)).toBeLessThan(0.5);
          [pos, dir] = [p.camera.position.clone(), p.look()];
        };
        for (let k = 0; k < 6; k++) {
          p.down(1, 206, 430 - side * 150);
          p.move({ 1: line(206, 430 - side * 150, 206, 430 + side * 150) }, 28, check);
          p.move({ 1: line(206, 430 + side * 150, 350, 430 + side * 150) }, 14, check);
          p.up(1, 350, 430 + side * 150);
          p.wait(0.5);
          [pos, dir] = [p.camera.position.clone(), p.look()];
        }
      }
    }
  });

  it('the setting brings the turning back: sideways turns about the camera', () => {
    const p = phone(at(60), flat, { oneFinger: 'turns' });
    const pos = p.camera.position.clone();
    p.down(1, 100, 500);
    p.move({ 1: line(100, 500, 200, 500) }, 10);
    expect(p.orbit.state.heading).toBeCloseTo(-0.4, 2);
    expect(p.camera.position.distanceTo(pos) * M).toBeLessThan(0.01);
  });

  it('glides on after a flick at any height, but not beyond a few ranges, and not at all if off', () => {
    for (const rangeM of [60, 1000, 12_742]) {
      for (const [y0, y1] of [
        [300, 700],
        [700, 100],
      ] as const) {
        const flick = (glide: boolean): number => {
          const p = phone(at(rangeM), hills, { glide });
          p.down(1, 200, y0);
          p.move({ 1: line(200, y0, 200, y1) }, 4);
          p.up(1, 200, y1);
          const from = targetOf(p.orbit);
          p.wait(3);
          expect(p.ctl.inertia.active).toBe(false);
          return metres(from, targetOf(p.orbit));
        };
        expect(flick(false)).toBe(0);
        const way = flick(true);
        expect(way).toBeGreaterThan(0.1 * Math.min(rangeM, M));
        expect(way).toBeLessThan(4 * rangeM);
      }
    }
  });
});

describe('two fingers (M5-53)', () => {
  const [a, b] = [
    [150, 520],
    [270, 400],
  ] as const;
  const both = (p: ReturnType<typeof phone>): void => {
    p.down(1, ...a);
    p.down(2, ...b);
  };

  it('a pinch keeps the ground between the fingers, and zooms only', () => {
    for (const rangeM of [200, 2000, 9000]) {
      const p = phone(at(rangeM, { heading: 0.4 }));
      const { tilt } = p.orbit.pose;
      both(p);
      p.move({ 1: line(...a, a[0] - 20, a[1] + 20), 2: line(...b, b[0] + 20, b[1] - 20) }, 10);
      const held = p.under(210, 460) as Vec3;
      p.move(
        {
          1: line(a[0] - 20, a[1] + 20, a[0] - 60, a[1] + 60),
          2: line(b[0] + 20, b[1] - 20, b[0] + 60, b[1] - 60),
        },
        10,
      );
      expect(p.orbit.altitudeRatio() * M).toBeLessThan(0.7 * rangeM);
      const [x, y] = p.seenAt(held);
      expect(Math.hypot(x - 210, y - 460)).toBeLessThan(2);
      expect(p.orbit.state.heading).toBeCloseTo(0.4, 9);
      // The angle too (M5-64); at 2 km it is already on the way to straightening.
      expect(p.orbit.pose.tilt).toBeCloseTo(tilt, 3);
    }
  });

  it('no tilt zooms, turns or moves the ground, whatever the hand trembles (M5-64)', () => {
    let seed = 5;
    const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let k = 0; k < 60; k++) {
      const p = phone(at([60, 180, 600][k % 3] as number, { heading: k }), hills);
      p.orbit.lean(-0.3);
      const { yaw, pitch, distance, heading } = p.orbit.state;
      const tilt = p.orbit.pose.tilt;
      const [apart, phase, speed] = [30 * random(), 6.28 * random(), 4 + 4 * random()];
      // Down and up again, the fingers drifting apart and together, the second a little later.
      const late = 0.02 * random();
      const down = (s: number): number => 75 * (1 - Math.cos(4 * Math.PI * Math.max(0, s)));
      const drift = (s: number): number =>
        (apart / 2) * (Math.sin(phase + speed * s) - Math.sin(phase)) + random() - 0.5;
      p.down(1, 140, 380);
      p.down(2, 270, 340);
      let most = 0;
      p.move(
        {
          1: (s) => [140 - drift(s), 380 + down(s)],
          2: (s) => [270 + drift(s), 340 + down(s - late)],
        },
        120,
        () => (most = Math.max(most, Math.abs(p.orbit.pose.tilt - tilt))),
      );
      expect(most).toBeGreaterThan(0.3);
      expect(p.orbit.state).toMatchObject({ yaw, pitch, distance, heading });
    }
  });

  it('a twist turns the ground with the fingers and leaves height and tilt', () => {
    const p = phone(at(300));
    both(p);
    const tilt = p.orbit.pose.tilt;
    const round = (s: number, half: 1 | -1): [number, number] => {
      const w = Math.atan2(-60, 60) + s * 1.2;
      return [210 + half * 84.85 * Math.cos(w), 460 + half * 84.85 * Math.sin(w)];
    };
    p.move({ 1: (s) => round(s, -1), 2: (s) => round(s, 1) }, 40);
    // Clockwise fingers: north goes to the right, so the view looks west of it.
    expect(p.orbit.state.heading).toBeLessThan(-0.9);
    expect(p.orbit.state.heading).toBeGreaterThan(-1.2);
    expect(p.orbit.altitudeRatio() * M).toBeCloseTo(300, 6);
    expect(p.orbit.pose.tilt).toBeCloseTo(tilt, 9);
  });

  it('both up tilts to the horizon, or to the ground if set so; the place stays', () => {
    for (const [tiltUp, sign] of [
      ['horizon', 1],
      ['ground', -1],
    ] as const) {
      const p = phone(at(1000), flat, { tiltUp });
      const before = { ...p.orbit.state };
      const tilt = p.orbit.pose.tilt;
      both(p);
      p.move({ 1: line(...a, a[0], a[1] - 90), 2: line(...b, b[0], b[1] - 90) }, 20);
      expect((p.orbit.pose.tilt - tilt) * sign).toBeGreaterThan(sign > 0 ? 0.3 : 0.05);
      expect(p.orbit.state).toMatchObject({ yaw: before.yaw, pitch: before.pitch });
    }
  });

  it('the camera stays above the ground and the tilt within its limits', () => {
    const p = phone(at(60), hills);
    for (const dy of [-300, 900]) {
      p.down(1, 150, 400);
      p.down(2, 260, 400);
      p.move({ 1: line(150, 400, 150, 400 + dy), 2: line(260, 400, 260, 400 + dy) }, 40, () => {
        const { x, y, z } = p.camera.position;
        const r = Math.hypot(x, y, z);
        expect((r - 1 - hills(x / r, y / r, z / r)) * M).toBeGreaterThan(GROUND_CLEARANCE_M - 0.01);
      });
      expect(p.orbit.pose.tilt).toBeCloseTo(dy < 0 ? MAX_TILT : 0, 6);
      p.up(1, 150, 400 + dy);
      p.up(2, 260, 400 + dy);
      p.wait(0.2);
    }
  });

  it('zooming keeps the tilt; far out the view straightens, and comes back down so (M5-64)', () => {
    for (const lean of [-0.5, 0, 0.3]) {
      const p = phone(at(400));
      p.orbit.lean(lean);
      const { tilt } = p.orbit.pose;
      const full = 1 + OWN_TILT.fullRange;
      for (const factor of [0.9, 1.02]) {
        while (p.orbit.state.distance < full / 1.03 && p.orbit.altitudeRatio() * M > 61) {
          p.orbit.zoom(factor);
          expect(p.orbit.pose.tilt).toBeCloseTo(tilt, 9);
        }
        p.orbit.zoom(1.5);
      }
      // Up to `fullRange` and beyond, as far as half way to where it is gone, and back.
      while (p.orbit.altitudeRatio() < 0.6) p.orbit.zoom(1.02);
      expect(p.orbit.pose.tilt).toBeLessThan(0.7 * tilt);
      while (p.orbit.altitudeRatio() * M > 300) p.orbit.zoom(0.97);
      expect(p.orbit.pose.tilt).toBeCloseTo(tilt, 9);
      let last = p.orbit.pose.tilt;
      while (p.orbit.altitudeRatio() < 1.5) {
        p.orbit.zoom(1.02);
        expect(p.orbit.pose.tilt).toBeLessThanOrEqual(last + 1e-9);
        expect(last - p.orbit.pose.tilt).toBeLessThan(0.05);
        last = p.orbit.pose.tilt;
      }
      expect(p.orbit.altitudeRatio()).toBeGreaterThan(OWN_TILT.goneRange);
      expect(p.orbit.state.lean).toBeUndefined();
      p.orbit.zoom(0.1);
      p.orbit.zoom(0.1);
      expect(p.orbit.altitudeRatio() * M).toBeLessThan(500);
      expect(p.orbit.pose.tilt).toBeCloseTo(0, 9);
    }
  });

  it('wheel and slide zoom keep the tilt too, and an override stays one (M5-64)', () => {
    const p = phone(at(900));
    p.orbit.lean(0.2);
    const { tilt } = p.orbit.pose;
    p.ctl.wheel(-400);
    p.tap(250, 480);
    p.down(1, 250, 480);
    p.move({ 1: line(250, 480, 250, 560) }, 20);
    p.up(1, 250, 560);
    expect(p.orbit.altitudeRatio() * M).toBeLessThan(500);
    expect(p.orbit.pose.tilt).toBeCloseTo(tilt, 9);
    const fixed = phone(at(900, { tilt: 0.7 }));
    fixed.ctl.wheel(-400);
    expect(fixed.orbit.state.tilt).toBe(0.7);
    expect(fixed.orbit.state.lean).toBeUndefined();
  });

  it('the view never jumps when fingers come, go, swap or are lost', () => {
    const p = phone(at(150), hills);
    let [pos, dir] = [p.camera.position.clone(), p.look()];
    const calm = (): void => {
      p.frame();
      expect(p.camera.position.distanceTo(pos) * M).toBeLessThan(6);
      expect(p.look().angleTo(dir)).toBeLessThan(0.05);
      [pos, dir] = [p.camera.position.clone(), p.look()];
    };
    p.down(1, 120, 600);
    calm();
    p.move({ 1: line(120, 600, 150, 560) }, 12, calm);
    p.down(2, 300, 300);
    calm();
    p.move({ 1: line(150, 560, 120, 600), 2: line(300, 300, 340, 260) }, 30, calm);
    p.up(1, 120, 600);
    calm();
    p.move({ 2: line(340, 260, 330, 290) }, 10, calm);
    p.down(3, 60, 800);
    calm();
    p.move({ 2: line(330, 290, 330, 260), 3: line(60, 800, 62, 770) }, 20, calm);
    p.ctl.pointerCancel(2, 1e6);
    calm();
    p.move({ 3: line(62, 770, 80, 740) }, 10, calm);
    p.ctl.pointerCancel(3, 1e6);
    p.wait(0.2);
    calm();
  });
});

describe('double tap (M5-53)', () => {
  it('flies to the place and closer, keeps the heading, and a touch stops it', () => {
    for (const rangeM of [200, 5000, 12_742]) {
      const p = phone(at(rangeM, { heading: 1 }), hills);
      const goal = p.under(250, 560) as Vec3;
      p.tap(250, 560);
      expect(p.ctl.flying).toBe(false);
      p.tap(250, 560);
      expect(p.ctl.flying).toBe(true);
      expect(p.intents.map((i) => i.type).filter((t) => t === 'tap')).toHaveLength(1);
      p.wait(FLIGHT.maxS);
      expect(p.ctl.flying).toBe(false);
      expect(metres(targetOf(p.orbit), goal)).toBeLessThan(0.01);
      const expected = Math.max(60, rangeM * FLIGHT.tapCloser);
      expect(p.orbit.altitudeRatio() * M).toBeCloseTo(expected, 6);
      expect(p.orbit.state.heading).toBe(1);
    }
    const p = phone(at(3000));
    p.tap(200, 500);
    p.tap(200, 500);
    p.wait(0.1);
    p.down(1, 200, 400);
    const { distance } = p.orbit.state;
    p.wait(0.3);
    expect(p.orbit.state.distance).toBe(distance);
  });

  it('tilts as the height has it, but never flattens a view tilted farther (M5-64)', () => {
    for (const lean of [-0.6, 0.35]) {
      const p = phone(at(1500));
      p.orbit.lean(lean);
      const { tilt } = p.orbit.pose;
      p.tap(206, 430);
      p.tap(206, 430);
      p.wait(FLIGHT.maxS);
      const auto = autoTilt(p.orbit.altitudeRatio());
      expect(p.orbit.altitudeRatio() * M).toBeCloseTo(600, 6);
      expect(p.orbit.pose.tilt).toBeCloseTo(Math.max(auto, tilt), 9);
      p.tap(206, 430);
      p.tap(206, 430);
      p.wait(FLIGHT.maxS);
      expect(p.orbit.pose.tilt).toBeGreaterThanOrEqual(tilt);
    }
  });

  it('does nothing in the sky', () => {
    const p = phone(at(12_742));
    p.tap(10, 10);
    p.tap(10, 10);
    expect(p.ctl.flying).toBe(false);
  });

  it('and slide zooms about the place, down = closer', () => {
    for (const dir of [1, -1]) {
      const p = phone(at(900));
      p.tap(250, 480);
      const held = p.under(250, 480) as Vec3;
      p.down(1, 250, 480);
      p.move({ 1: line(250, 480, 252, 480 + dir * 100) }, 20);
      p.up(1, 252, 480 + dir * 100);
      p.wait(1);
      if (dir > 0) expect(p.orbit.altitudeRatio() * M).toBeLessThan(500);
      else expect(p.orbit.altitudeRatio() * M).toBeGreaterThan(1600);
      const [x, y] = p.seenAt(held);
      expect(Math.hypot(x - 250, y - 480)).toBeLessThan(3);
      expect(p.intents.some((i) => i.type === 'doubleTap' || i.type === 'hold')).toBe(false);
    }
  });
});

describe('the compass (M5-53)', () => {
  it('its stops are in order, and a limit by rank leaves out the higher ones', () => {
    const ranges = CAMERA_STOPS.map((s) => s.rangeM);
    expect(ranges).toEqual([...ranges].sort((a, b) => a - b));
    expect(CAMERA_STOPS.map((s) => s.label)).toEqual(['Ground', 'Village', 'Valley', 'World']);
    expect(stopsWithin()).toEqual(CAMERA_STOPS);
    expect(stopsWithin(500).map((s) => s.id)).toEqual(['ground', 'village']);
  });

  it('flies up and down over the same place and turns the short way to north', () => {
    const p = phone(at(60, { heading: -3 }), hills);
    p.orbit.lean(-0.4);
    const place = targetOf(p.orbit);
    for (const { rangeM } of [...CAMERA_STOPS, ...[...CAMERA_STOPS].reverse()]) {
      p.ctl.flyTo({ range: rangeM / M });
      let last = p.orbit.pose.tilt;
      for (let i = 0; i < FLIGHT.maxS * 60; i++) {
        p.frame();
        expect(Math.abs(p.orbit.pose.tilt - last)).toBeLessThan(0.12);
        last = p.orbit.pose.tilt;
      }
      expect(p.orbit.altitudeRatio() * M).toBeCloseTo(rangeM, 6);
      expect(metres(targetOf(p.orbit), place)).toBeLessThan(1e-3);
      expect(p.orbit.state.heading).toBe(-3);
    }
    // From the world the automatic tilt is back.
    expect(p.orbit.state.lean).toBeUndefined();
    p.ctl.flyTo({ heading: 0 });
    let least = 3;
    for (let i = 0; i < 60; i++) {
      p.frame();
      least = Math.min(least, Math.abs(p.orbit.state.heading ?? 0));
    }
    expect(least).toBe(0);
    expect(p.orbit.altitudeRatio() * M).toBeCloseTo(
      (CAMERA_STOPS[0] as { rangeM: number }).rangeM,
      6,
    );
  });
});

describe('flights to a height tilt as that height has it (M5-64)', () => {
  it('compass stops and Follow, after zooming straight down; north leaves the tilt', () => {
    for (const { rangeM } of CAMERA_STOPS) {
      const p = phone(at(400));
      p.orbit.lean(-MAX_TILT);
      p.orbit.zoom(0.5);
      expect(p.orbit.pose.tilt).toBeCloseTo(0, 9);
      p.ctl.flyTo({ heading: 1 });
      p.wait(FLIGHT.maxS);
      expect(p.orbit.pose.tilt).toBeCloseTo(0, 9);
      p.ctl.flyTo({ range: rangeM / M });
      p.wait(FLIGHT.maxS);
      expect(p.orbit.pose.tilt).toBeCloseTo(autoTilt(rangeM / M), 9);
      expect(p.orbit.state.lean).toBeUndefined();
    }
    const p = phone(at(3000));
    p.ctl.follow(() => latLonToVec3(0.5, 0.41));
    p.wait(FLIGHT.maxS + 0.1);
    expect(p.orbit.pose.tilt).toBeCloseTo(autoTilt(FOLLOW.toM / M), 9);
    // Then the player zooms about them, and the angle stays.
    p.ctl.wheel(300);
    p.wait(0.5);
    expect(p.orbit.pose.tilt).toBeCloseTo(autoTilt(FOLLOW.toM / M), 9);
  });
});

describe('over hills (M5-64)', () => {
  it('the camera rises early and softly, and never into the ground', () => {
    // 40 m in 250 m of way, about as steep as the land gets, and a hollow after it.
    const ridges: SurfaceHeightFn = (x, y, z) => {
      const lat = Math.asin(y / Math.hypot(x, y, z));
      return (30 + 20 * Math.sin((lat * M) / 80)) / M;
    };
    for (const rangeM of [60, 90, 180]) {
      for (const dy of [5, -5]) {
        const p = phone(at(rangeM), ridges);
        const eye = (): number => p.camera.position.length() * M;
        p.wait(1);
        let [last, speed] = [eye(), 0];
        let most = 0;
        let highest = 0;
        for (let k = 0; k < 4; k++) {
          const y0 = 430 - dy * 40;
          p.down(1, 206, y0);
          p.move({ 1: line(206, y0, 206, y0 + dy * 80) }, 80, () => {
            const { x, y, z } = p.camera.position;
            const r = p.camera.position.length();
            const ground = 1 + ridges(x / r, y / r, z / r);
            expect((r - ground) * M).toBeGreaterThan(GROUND_CLEARANCE_M - 0.01);
            most = Math.max(most, Math.abs(eye() - last - speed));
            [speed, last] = [eye() - last, eye()];
            highest = Math.max(highest, Math.abs(speed));
          });
          p.wait(0.2);
          p.up(1, 206, y0 + dy * 80);
          p.wait(0.5);
          [last, speed] = [eye(), 0];
        }
        // It rises and falls (m per frame), but gains that speed little by little.
        if (rangeM === 60) expect(highest).toBeGreaterThan(0.2);
        expect(most).toBeLessThan(0.0025 * rangeM);
      }
    }
  });
});

describe('following a person (M5-53)', () => {
  /** Somebody who walks east at `mps` from ~40 m off the middle of the view. */
  function walker(p: ReturnType<typeof phone>, mps: number) {
    const { pitch, yaw } = p.orbit.state;
    const w = { s: 0, gone: false };
    const place = (): Vec3 | null =>
      w.gone ? null : latLonToVec3(pitch, yaw + (40 + mps * w.s) / (M * Math.cos(pitch)));
    const walk = (s: number, each?: () => void): void => {
      for (let i = 0; i < s * 60; i++) {
        w.s += 1 / 60;
        p.frame();
        each?.();
      }
    };
    return { w, place, walk };
  }
  const off = (p: ReturnType<typeof phone>, place: Vec3 | null): number =>
    metres(targetOf(p.orbit), place as Vec3);

  it('comes near from afar and stays with them, at any time speed', () => {
    for (const mps of [1.3, 13, 130]) {
      const p = phone(at(3000), hills);
      const { place, walk } = walker(p, mps);
      p.ctl.follow(place);
      walk(FLIGHT.maxS + 0.5);
      expect(p.orbit.altitudeRatio() * M).toBeCloseTo(FOLLOW.toM, 6);
      walk(3, () => {
        expect(off(p, place())).toBeLessThan(FOLLOW.leash * FOLLOW.toM + 0.01);
        // The look stays at the body on the way up and down the hills (M5-65).
        const { x, y, z } = p.orbit.pose.target;
        const r = Math.hypot(x, y, z);
        expect(Math.abs((r - 1 - hills(x / r, y / r, z / r)) * M - 1)).toBeLessThan(0.6);
      });
      expect(p.ctl.following).toBe(true);
    }
    // From near it keeps its height.
    const p = phone(at(15));
    p.ctl.follow(walker(p, 1).place);
    p.wait(2);
    expect(p.orbit.altitudeRatio() * M).toBeCloseTo(15, 6);
  });

  it('waits while the camera is to be still (the ring, M5-55), and then goes on', () => {
    const p = phone(at(90));
    const { place, walk } = walker(p, 1.3);
    p.ctl.follow(place);
    walk(2);
    p.ctl.isStill = true;
    const before = p.orbit.state;
    walk(5);
    expect(p.orbit.state).toEqual(before);
    p.ctl.isStill = false;
    walk(2);
    expect(p.ctl.following).toBe(true);
    expect(off(p, place())).toBeLessThan(2);
  });

  it('goes on through taps, zoom, twist, tilt and the compass; moving the ground ends it', () => {
    const p = phone(at(90));
    const { place, walk } = walker(p, 1.3);
    p.ctl.follow(place);
    walk(2);
    p.down(1, 200, 300);
    p.ctl.pointerMove(1, 204, 303, 0);
    p.up(1, 204, 303);
    expect(p.ctl.following).toBe(true);
    p.wait(0.5);
    p.down(1, 150, 500);
    p.down(2, 250, 400);
    p.move({ 1: line(150, 500, 120, 530), 2: line(250, 400, 280, 370) }, 10);
    p.up(1, 120, 530);
    p.up(2, 280, 370);
    p.ctl.wheel(-50);
    expect(p.orbit.altitudeRatio() * M).toBeLessThan(80);
    p.ctl.flyTo({ range: 180 / M });
    walk(2);
    expect(p.orbit.altitudeRatio() * M).toBeCloseTo(180, 6);
    expect(off(p, place())).toBeLessThan(2);
    expect(p.ctl.following).toBe(true);
    p.wait(0.5);
    const pos = p.camera.position.clone();
    p.down(1, 200, 500);
    p.move({ 1: line(200, 500, 220, 500) }, 10);
    expect(p.ctl.following).toBe(false);
    expect(p.camera.position.distanceTo(pos) * M).toBeLessThan(15);
    p.up(1, 220, 500);
    p.ctl.follow(place);
    p.wait(1);
    p.tap(100, 600);
    p.tap(100, 600);
    expect(p.ctl.following).toBe(false);
  });

  it('ends where they are lost: gone, dead or under the fog, also on the way there', () => {
    for (const s of [0.2, 2]) {
      const p = phone(at(500));
      const { w, place, walk } = walker(p, 1.3);
      p.ctl.follow(place);
      walk(s);
      w.gone = true;
      p.frame();
      expect([p.ctl.following, p.ctl.flying]).toEqual([false, false]);
      const state = p.orbit.state;
      p.wait(1);
      expect(p.orbit.state).toEqual(state);
      // Whoever is not there cannot be followed.
      p.ctl.follow(place);
      expect(p.ctl.following).toBe(false);
    }
  });

  it('across the date line', () => {
    const p = phone(at(90, { yaw: Math.PI - 45 / M }));
    const { place, walk } = walker(p, 13);
    p.ctl.follow(place);
    walk(4);
    expect(p.orbit.state.yaw).toBeLessThan(0);
    expect(off(p, place())).toBeLessThan(FOLLOW.leash * 90);
    expect(Math.abs(wrapAngle(p.orbit.state.yaw - Math.PI))).toBeLessThan(0.05);
  });
});

describe('a hold and a flight never outlive what they were for (M5-53)', () => {
  /** How far a drag of 2 px moves the target. */
  const nudge = (p: ReturnType<typeof phone>, x: number, y: number): number => {
    const from = targetOf(p.orbit);
    p.down(1, x, y);
    p.move({ 1: line(x, y, x + 2, y) }, 1);
    const way = metres(from, targetOf(p.orbit));
    p.up(1, x + 2, y);
    p.wait(0.5);
    return way;
  };

  it('a press where the last drag ended takes the ground anew, whatever moved the view between', () => {
    const between: Record<string, (p: ReturnType<typeof phone>) => void> = {
      wheel: (p) => p.ctl.wheel(-600),
      stop: (p) => p.ctl.flyTo({ range: 300 / M }),
      stopFar: (p) => p.ctl.flyTo({ range: 4000 / M }),
    };
    for (const glide of [true, false]) {
      for (const move of Object.values(between)) {
        const p = phone(at(500), flat, { glide });
        p.down(1, 150, 500);
        p.move({ 1: line(150, 500, 250, 560) }, 6);
        p.wait(0.5);
        p.up(1, 250, 560);
        move(p);
        p.wait(2);
        const again = nudge(p, 250, 560);
        const control = nudge(p, 280, 560);
        expect(again).toBeLessThan(1.5 * control);
      }
    }
  });

  it('nor does a press in the middle of the screen after a drag from elsewhere', () => {
    const p = phone(at(4000));
    p.down(1, 100, 200);
    p.move({ 1: line(100, 200, 160, 260) }, 6);
    p.wait(0.5);
    p.up(1, 160, 260);
    p.wait(0.5);
    expect(nudge(p, W / 2, H / 2)).toBeLessThan(1.5 * nudge(p, W / 2 + 20, H / 2));
  });

  it('a zoom from elsewhere in the middle of a drag does not make the next move jump', () => {
    for (const zoom of ['wheel', 'stop', 'follow'] as const) {
      const p = phone(at(500));
      p.down(1, 150, 500);
      p.move({ 1: line(150, 500, 250, 560) }, 6);
      if (zoom === 'wheel') p.ctl.wheel(-600);
      if (zoom === 'stop') p.ctl.flyTo({ range: 200 / M });
      if (zoom === 'follow') p.ctl.follow(() => latLonToVec3(0.5, 0.41));
      p.wait(2);
      const from = targetOf(p.orbit);
      p.move({ 1: line(250, 560, 252, 560) }, 1);
      expect(metres(from, targetOf(p.orbit))).toBeLessThan(0.03 * p.orbit.altitudeRatio() * M);
    }
  });

  it('pinch, twist and wheel win at once over the flight to whom the camera follows', () => {
    const goal = latLonToVec3(0.5, 0.4 + 400 / M);
    const pinch = (p: ReturnType<typeof phone>): void => {
      p.down(1, 150, 500);
      p.down(2, 250, 400);
      p.move({ 1: line(150, 500, 100, 550), 2: line(250, 400, 300, 350) }, 8);
    };
    const twist = (p: ReturnType<typeof phone>): void => {
      p.down(1, 150, 430);
      p.down(2, 270, 430);
      p.move({ 1: line(150, 430, 160, 370), 2: line(270, 430, 260, 490) }, 8);
    };
    for (const act of [pinch, twist, (p: ReturnType<typeof phone>) => p.ctl.wheel(300)]) {
      const p = phone(at(2000));
      p.ctl.follow(() => goal);
      p.wait(0.2);
      act(p);
      const { distance, heading } = p.orbit.state;
      expect(distance === 1 + 2000 / M && !heading).toBe(false);
      let last = targetOf(p.orbit);
      for (let i = 0; i < 120; i++) {
        p.frame();
        // The player's height and heading stay, and the way there has no jump.
        expect(p.orbit.state.distance).toBe(distance);
        expect(p.orbit.state.heading).toBe(heading);
        expect(metres(targetOf(p.orbit), last)).toBeLessThan(40);
        last = targetOf(p.orbit);
      }
      expect(p.ctl.following).toBe(true);
      expect(metres(targetOf(p.orbit), goal)).toBeLessThan(0.1);
    }
  });

  it('a second press that rests is no hold, and still zooms when it slides', () => {
    const p = phone(at(900));
    p.tap(200, 500);
    p.down(1, 200, 500);
    p.wait(1.5);
    p.move({ 1: line(200, 500, 200, 600) }, 10);
    p.up(1, 200, 600);
    expect(p.intents.some((i) => i.type === 'hold')).toBe(false);
    expect(p.orbit.altitudeRatio() * M).toBeLessThan(600);
  });
});

describe('close to a person (M5-65)', () => {
  /** Steep and near: 5 m in 25 m of way, all over. */
  const bumps: SurfaceHeightFn = (x, y, z) => {
    const lat = Math.asin(y / Math.hypot(x, y, z));
    return (30 + 5 * Math.sin((lat * M) / 8) * Math.cos((Math.atan2(x, z) * M) / 9)) / M;
  };
  const eyeOver = (p: ReturnType<typeof phone>, surface: SurfaceHeightFn): number => {
    const { x, y, z } = p.camera.position;
    const r = Math.hypot(x, y, z);
    return (r - 1 - surface(x / r, y / r, z / r)) * M;
  };

  it('zooms to 8 m anywhere, at any angle, and not nearer', () => {
    for (const tilt of [0, 0.7, MAX_TILT]) {
      const p = phone(at(1800), hills);
      p.orbit.lean(tilt - p.orbit.pose.tilt);
      const angle = p.orbit.pose.tilt;
      for (let i = 0; i < 40; i++) {
        p.ctl.wheel(-300);
        p.wait(0.05);
        expect(p.orbit.pose.tilt).toBeCloseTo(angle, 6);
      }
      expect(p.orbit.altitudeRatio() * M).toBeCloseTo(MIN_RANGE_M, 9);
      expect(MIN_RANGE_M).toBe(8);
    }
  });

  it('the way there is even: no jump, no turn, never into the ground, also low over steep land', () => {
    for (const surface of [hills, bumps]) {
      for (const tilt of [0.2, 0.9, MAX_TILT]) {
        for (const heading of [0, 1.9]) {
          const p = phone(at(400, { heading }), surface);
          p.orbit.lean(tilt - p.orbit.pose.tilt);
          p.wait(1);
          const step = 0.02;
          let [last, dir] = [p.camera.position.clone(), p.look()];
          for (let i = 0; i < 220; i++) {
            p.orbit.zoom(Math.exp(-step / 2));
            p.frame();
            const rangeM = p.orbit.altitudeRatio() * M;
            // A step of the zoom moves the camera by about that share of what is left.
            expect(p.camera.position.distanceTo(last) * M).toBeLessThan(0.05 * rangeM + 0.03);
            expect(p.look().angleTo(dir)).toBeLessThan(0.04);
            const over = eyeOver(p, surface);
            expect(over).toBeGreaterThan(groundClearanceM(rangeM) - 0.01);
            expect(p.camera.near * M).toBeLessThan(over);
            expect(p.camera.far / p.camera.near).toBeLessThan(12_000);
            [last, dir] = [p.camera.position.clone(), p.look()];
          }
          expect(p.orbit.altitudeRatio() * M).toBeCloseTo(MIN_RANGE_M, 9);
        }
      }
    }
  });

  it('strokes, glide and a pinch keep to the scale of the view', () => {
    const wayOf = (rangeM: number): number => {
      const p = phone(at(rangeM));
      const from = targetOf(p.orbit);
      p.down(1, 206, 430);
      p.move({ 1: line(206, 430, 206, 530) }, 10);
      p.wait(0.2);
      p.up(1, 206, 530);
      return metres(from, targetOf(p.orbit));
    };
    expect(wayOf(8) / 8).toBeCloseTo(wayOf(60) / 60, 2);
    // The ground between two fingers stays there while the look goes over to the body.
    const p = phone(at(60), flat);
    const held = p.under(150, 500) as Vec3;
    p.down(1, 100, 500);
    p.down(2, 200, 500);
    p.move({ 1: line(100, 500, 20, 500), 2: line(200, 500, 280, 500) }, 30);
    expect(p.orbit.altitudeRatio() * M).toBeLessThan(35);
    const [x, y] = p.seenAt(held);
    expect(Math.hypot(x - 150, y - 500)).toBeLessThan(1);
    // Moving on over steep land it never dips into it.
    const q = phone(at(8), bumps);
    for (let k = 0; k < 6; k++) {
      q.down(1, 206, 300);
      q.move({ 1: line(206, 300, 260, 600) }, 20, () =>
        expect(eyeOver(q, bumps)).toBeGreaterThan(groundClearanceM(8) - 0.01),
      );
      q.up(1, 260, 600);
      q.wait(0.4);
    }
  });

  it('Follow comes to 8 m and looks at the body, which stays in the middle', () => {
    const p = phone(at(3000), hills);
    const who = latLonToVec3(0.5, 0.41);
    p.ctl.follow(() => who);
    p.wait(FLIGHT.maxS + 1);
    expect(p.orbit.altitudeRatio() * M).toBeCloseTo(8, 6);
    const seen = (up: number): number => {
      const r = 1 + hills(who.x, who.y, who.z) + up / M;
      p.camera.updateMatrixWorld();
      const v = new THREE.Vector3(who.x * r, who.y * r, who.z * r).project(p.camera);
      expect(Math.abs(v.x)).toBeLessThan(0.01);
      return ((1 - v.y) / 2) * H;
    };
    expect(seen(1)).toBeCloseTo(H / 2, 0);
    expect(seen(0) - seen(1.65)).toBeGreaterThan(80);
    expect(lookUpM(8)).toBe(1);
    expect(lookUpM(60)).toBe(0);
    // The whole way to them is kept clear, on the way out too.
    expect(p.orbit.sight.clearM).toBeCloseTo(7, 1);
    p.orbit.zoom(3);
    p.wait(0.2);
    expect(p.orbit.sight.clearM).toBeGreaterThan(50);
  });

  it('sees whom it follows over a slope between, and letting go moves nothing', () => {
    // A bank 4 m high between the camera, south of them, and the person.
    const bank: SurfaceHeightFn = (_x, y) => {
      const north = (Math.asin(y) - 0.5) * M;
      return (20 + 4 * Math.exp(-(((north + 5) / 1.8) ** 2))) / M;
    };
    const isHidden = (p: ReturnType<typeof phone>, who: Vec3): boolean => {
      const [o, r] = [p.camera.position, 1 + bank(who.x, who.y, who.z) + 1 / M];
      for (let s = 0.02; s < 1; s += 0.02) {
        const q = new THREE.Vector3(who.x * r, who.y * r, who.z * r).lerp(o, s);
        const l = q.length();
        if (l < 1 + bank(q.x / l, q.y / l, q.z / l)) return true;
      }
      return false;
    };
    const who = latLonToVec3(0.5, 0.4);
    const free = phone(at(11), bank);
    expect(isHidden(free, who)).toBe(true);

    const p = phone(at(11), bank);
    p.ctl.follow(() => who);
    const dir = p.look();
    for (let i = 0; i < 90; i++) {
      p.frame();
      // It goes up over the bank, it does not jump.
      expect(p.look().angleTo(dir)).toBeLessThan(0.1);
      dir.copy(p.look());
    }
    expect(isHidden(p, who)).toBe(false);
    const range = p.camera.position.distanceTo(
      new THREE.Vector3(who.x, who.y, who.z).multiplyScalar(1 + 21 / M),
    );
    expect(range * M).toBeCloseTo(11, 0);
    const pos = p.camera.position.clone();
    p.ctl.stopFollowing();
    p.wait(1);
    expect(p.camera.position.distanceTo(pos) * M).toBeLessThan(0.05);
    // On flat ground nothing is tilted.
    const q = phone(at(8));
    q.ctl.follow(() => who);
    q.wait(2);
    expect(q.orbit.pose.tilt).toBeCloseTo(MAX_TILT, 6);
  });
});

describe('the height limit by rank (M5-39)', () => {
  const LIMIT = 120;
  const rangeM = (p: ReturnType<typeof phone>): number => p.orbit.altitudeRatio() * M;
  const limited = (from = 60, rest: Partial<OrbitState> = {}) => {
    const p = phone(at(from, rest), hills);
    p.ctl.limitRange(LIMIT / M);
    return p;
  };
  /** Two fingers that close to zoom out; the most the range came to on the way. */
  const pinchOut = (p: ReturnType<typeof phone>): number => {
    let most = 0;
    p.down(1, 206, 230);
    p.down(2, 206, 630);
    p.move({ 1: line(206, 230, 206, 415), 2: line(206, 630, 206, 445) }, 20, () => {
      most = Math.max(most, rangeM(p));
    });
    p.up(1, 206, 415);
    p.up(2, 206, 445);
    p.wait(1);
    return Math.max(most, rangeM(p));
  };

  it('is not passed by pinch, wheel, slide zoom, flights or by setting a view', () => {
    const p = limited();
    for (let i = 0; i < 4; i++) expect(pinchOut(p)).toBeLessThanOrEqual(LIMIT + 1e-6);
    expect(rangeM(p)).toBeGreaterThan(0.98 * LIMIT);
    for (let i = 0; i < 30; i++) p.ctl.wheel(500);
    expect(rangeM(p)).toBeLessThanOrEqual(LIMIT + 1e-6);
    p.tap(200, 400);
    p.down(1, 200, 400);
    p.move({ 1: line(200, 400, 200, 80) }, 20);
    p.up(1, 200, 80);
    p.wait(1);
    expect(rangeM(p)).toBeLessThanOrEqual(LIMIT + 1e-6);
    p.ctl.flyTo({ range: 5000 / M, heading: 1 });
    p.wait(2);
    expect(rangeM(p)).toBeCloseTo(LIMIT, 6);
    expect(p.orbit.state.heading).toBe(1);
    p.orbit.state = { ...p.orbit.state, distance: 3 };
    expect(rangeM(p)).toBeCloseTo(LIMIT, 6);
  });

  it('leaves the way down free at once, without winding back', () => {
    const p = limited(119);
    for (let i = 0; i < 30; i++) p.ctl.wheel(500);
    const top = rangeM(p);
    p.ctl.wheel(-100);
    const free = phone(at(top), hills);
    free.ctl.wheel(-100);
    expect(rangeM(p)).toBeCloseTo(rangeM(free), 6);
  });

  it('keeps the ground between the fingers and the tilt, also at the limit', () => {
    const p = limited(110);
    p.orbit.lean(-MAX_TILT);
    p.wait(0.5);
    const held = p.under(206, 430) as Vec3;
    pinchOut(p);
    const [x, y] = p.seenAt(held);
    expect(Math.hypot(x - 206, y - 430)).toBeLessThan(6);
    expect(p.orbit.pose.tilt).toBeLessThan(0.05);
  });

  it('comes down by itself from above, once no finger is on the world', () => {
    const p = phone(at(3000), hills);
    p.wait(0.2);
    p.down(1, 206, 400);
    const place = latLonToVec3(0.51, 0.41);
    p.ctl.limitRange(LIMIT / M, { at: place, heading: 0.5, tilt: 1 });
    p.wait(1);
    expect(rangeM(p)).toBeCloseTo(3000, 6);
    p.up(1, 206, 400);
    let last = rangeM(p);
    for (let i = 0; i < 120; i++) {
      p.frame();
      expect(rangeM(p)).toBeLessThanOrEqual(last + 1e-9);
      last = rangeM(p);
    }
    expect(last).toBeCloseTo(LIMIT, 6);
    expect(metres(targetOf(p.orbit), place)).toBeLessThan(1e-3);
    expect(p.orbit.state.heading).toBe(0.5);
    expect(p.orbit.pose.tilt).toBeCloseTo(1, 6);
    // It stays with the player from then on.
    p.wait(1);
    expect(p.ctl.flying).toBe(false);
  });

  it('a touch on the way down stops it, and it goes on afterwards', () => {
    const p = phone(at(3000));
    p.ctl.limitRange(LIMIT / M);
    p.wait(0.4);
    p.down(1, 206, 400);
    const held = rangeM(p);
    p.wait(0.4);
    expect(rangeM(p)).toBe(held);
    expect(held).toBeGreaterThan(LIMIT);
    p.up(1, 206, 400);
    p.wait(2);
    expect(rangeM(p)).toBeCloseTo(LIMIT, 6);
  });

  it('a resumed view is under it from the first moment', () => {
    const p = phone(at(3000));
    p.ctl.limitRange(LIMIT / M, {}, true);
    expect(rangeM(p)).toBeCloseTo(LIMIT, 6);
    p.orbit.state = { yaw: 1, pitch: 0.2, distance: 2.5, heading: 0.3 };
    expect(rangeM(p)).toBeCloseTo(LIMIT, 6);
    expect(p.orbit.state).toMatchObject({ yaw: 1, pitch: 0.2, heading: 0.3 });
    p.frame();
    expect(p.ctl.flying).toBe(false);
  });

  it('opens without moving the view, and then lets it rise', () => {
    const p = limited();
    for (let i = 0; i < 30; i++) p.ctl.wheel(500);
    p.wait(0.5);
    const before = { ...p.orbit.state };
    p.ctl.limitRange(350 / M);
    p.wait(1);
    expect(p.orbit.state).toEqual(before);
    for (let i = 0; i < 30; i++) p.ctl.wheel(500);
    expect(rangeM(p)).toBeGreaterThan(340);
    expect(rangeM(p)).toBeLessThanOrEqual(350 + 1e-6);
  });

  it('goes on following somebody while it comes down', () => {
    const p = phone(at(15));
    const place = latLonToVec3(0.5, 0.4);
    p.ctl.follow(() => place);
    p.wait(1);
    p.ctl.limitRange(10 / M);
    p.wait(2);
    expect(p.ctl.following).toBe(true);
    expect(rangeM(p)).toBeCloseTo(10, 6);
  });

  it.each<[string, (p: ReturnType<typeof phone>) => void]>([
    [
      'a swipe',
      (p) => {
        p.down(1, 330, 400);
        p.move({ 1: line(330, 400, 80, 400) }, 6);
        p.up(1, 80, 400);
      },
    ],
    ['a tap', (p) => p.tap(300, 300)],
    [
      'a double tap',
      (p) => {
        p.tap(300, 300);
        p.tap(300, 300);
      },
    ],
    ['the wheel', (p) => p.ctl.wheel(-300)],
    ['the wheel up', (p) => p.ctl.wheel(300)],
    [
      'a pinch',
      (p) => {
        p.down(1, 206, 380);
        p.down(2, 206, 460);
        p.move({ 1: line(206, 380, 206, 150), 2: line(206, 460, 206, 690) }, 10);
        p.up(1, 206, 150);
        p.up(2, 206, 690);
      },
    ],
    ['north', (p) => p.ctl.flyTo({ heading: 0 })],
  ])('%s on the way down does not leave the camera elsewhere', (_name, touch) => {
    const home = latLonToVec3(0.2, 1.4);
    // Early, midway and just before it arrives.
    for (const s of [0.05, 0.25, 0.9]) {
      const p = phone(at(9000), hills);
      p.ctl.limitRange(LIMIT / M, { at: home, heading: 0.5, tilt: 1 });
      p.wait(s);
      expect(p.ctl.flying).toBe(true);
      touch(p);
      p.wait(4);
      expect(metres(targetOf(p.orbit), home)).toBeLessThan(1e-3);
      expect(rangeM(p)).toBeCloseTo(LIMIT, 6);
      expect(p.orbit.pose.tilt).toBeCloseTo(1, 6);
      // Then it is over: the player goes where they like.
      p.down(1, 330, 400);
      p.move({ 1: line(330, 400, 80, 400) }, 6);
      p.up(1, 80, 400);
      p.wait(3);
      expect(metres(targetOf(p.orbit), home)).toBeGreaterThan(20);
    }
  });

  it('whoever chooses another place on the way, or ends the limit, is not taken back', () => {
    const [home, other] = [latLonToVec3(0.2, 1.4), latLonToVec3(0.3, 1.3)];
    const p = phone(at(9000), hills);
    p.ctl.limitRange(LIMIT / M, { at: home });
    p.wait(0.3);
    p.ctl.flyTo({ at: other, range: 50 / M });
    p.wait(4);
    expect(metres(targetOf(p.orbit), other)).toBeLessThan(1e-3);
    expect(rangeM(p)).toBeCloseTo(50, 6);
    const q = phone(at(9000), hills);
    q.ctl.limitRange(LIMIT / M, { at: home });
    q.wait(0.3);
    q.ctl.limitRange(Infinity);
    const { state } = q.orbit;
    q.wait(2);
    expect(q.orbit.state).toEqual(state);
  });
});
