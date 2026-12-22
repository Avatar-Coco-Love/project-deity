import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Inertia, INERTIA_STOP_SPEED } from '../../src/render/inertia';
import {
  HOME_DISTANCE_FACTOR,
  HOME_PITCH,
  OrbitCamera,
  MAX_TILT,
  approachOrbit,
  orbitLimitsForRadius,
  zoomOrbit,
  type OrbitState,
} from '../../src/render/orbitCamera';
import {
  OrbitController,
  TURN_PER_PIXEL,
  dragToMotion,
  dragToRotation,
} from '../../src/render/orbitController';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { GestureIntent } from '../../src/render/gestures';

function makeController(initial?: Partial<OrbitState>): {
  orbit: OrbitCamera;
  ctl: OrbitController;
  intents: GestureIntent[];
} {
  const orbit = new OrbitCamera(new THREE.PerspectiveCamera(), 1, initial);
  const intents: GestureIntent[] = [];
  const ctl = new OrbitController(orbit, { onIntent: (i) => intents.push(i) });
  return { orbit, ctl, intents };
}

/** Runs `frames` frames of `dt` seconds starting at `t0` ms. */
function run(ctl: OrbitController, frames: number, dt: number, t0 = 0): void {
  for (let i = 1; i <= frames; i++) ctl.update(dt, t0 + i * dt * 1000);
}

describe('Inertia', () => {
  it('decays and stops', () => {
    const inertia = new Inertia(0.35, 15);
    inertia.start(1000, 0);
    let total = 0;
    let frames = 0;
    while (inertia.active && frames < 1000) {
      total += inertia.step(1 / 60).dx;
      frames++;
    }
    expect(inertia.active).toBe(false);
    expect(frames).toBeLessThan(200);
    // Integral of the decay: v0 * tau, minus what remained below the stop speed.
    expect(total).toBeGreaterThan(1000 * 0.35 - 15 * 0.35 - 1);
    expect(total).toBeLessThanOrEqual(1000 * 0.35);
  });

  it('is frame-rate independent', () => {
    const a = new Inertia();
    const b = new Inertia();
    a.start(1200, -500);
    b.start(1200, -500);
    let ax = 0;
    let ay = 0;
    let bx = 0;
    let by = 0;
    for (let i = 0; i < 60; i++) {
      const d = a.step(1 / 60);
      ax += d.dx;
      ay += d.dy;
    }
    for (let i = 0; i < 30; i++) {
      const d = b.step(1 / 30);
      bx += d.dx;
      by += d.dy;
    }
    expect(ax).toBeCloseTo(bx, 6);
    expect(ay).toBeCloseTo(by, 6);
    expect(Math.abs(ax)).toBeGreaterThan(100);
  });

  it('ignores slow or invalid starts', () => {
    const i = new Inertia();
    i.start(INERTIA_STOP_SPEED / 2, 0);
    expect(i.active).toBe(false);
    i.start(NaN, 1000);
    expect(i.active).toBe(false);
    expect(i.step(1 / 60)).toEqual({ dx: 0, dy: 0 });
  });
});

describe('approachOrbit', () => {
  it('converges to the target, taking the short way around in yaw', () => {
    const limits = orbitLimitsForRadius(1);
    let s: OrbitState = { yaw: 3, pitch: -1, distance: limits.maxDistance };
    const target: OrbitState = { yaw: -3, pitch: 0.3, distance: 3 };
    let done = false;
    let frames = 0;
    let minAbsYaw = Infinity;
    while (!done && frames < 600) {
      const r = approachOrbit(s, target, 1 / 60, 0.13);
      minAbsYaw = Math.min(minAbsYaw, Math.abs(r.state.yaw));
      s = r.state;
      done = r.done;
      frames++;
    }
    expect(done).toBe(true);
    expect(s).toEqual(target);
    expect(frames).toBeLessThan(120); // < 2 s
    expect(minAbsYaw).toBeGreaterThan(2.9); // went through +-pi, not through 0
  });
});

describe('OrbitController', () => {
  it('drag rotates the planet with the finger', () => {
    const { orbit, ctl } = makeController({ yaw: 0, pitch: 0, distance: 3 });
    ctl.pointerDown(1, 100, 100, 0);
    ctl.pointerMove(1, 150, 120, 50);
    expect(orbit.state.yaw).toBeLessThan(0); // drag right -> planet turns right -> camera yaw down
    expect(orbit.state.pitch).toBeGreaterThan(0);
  });

  it('a fling keeps rotating after release, decays and stops', () => {
    const { orbit, ctl } = makeController({ yaw: 0, pitch: 0, distance: 3 });
    ctl.pointerDown(1, 0, 100, 0);
    for (let i = 1; i <= 6; i++) ctl.pointerMove(1, i * 20, 100, i * 16);
    ctl.pointerUp(1, 120, 100, 96);
    const atRelease = orbit.state.yaw;
    expect(ctl.inertia.active).toBe(true);
    run(ctl, 10, 1 / 60, 100);
    const after10 = orbit.state.yaw;
    expect(after10).toBeLessThan(atRelease);
    run(ctl, 300, 1 / 60, 300);
    expect(ctl.inertia.active).toBe(false);
    const stopped = orbit.state.yaw;
    run(ctl, 10, 1 / 60, 6000);
    expect(orbit.state.yaw).toBe(stopped);
  });

  it('a pause before release and a tap give no inertia', () => {
    const { ctl } = makeController();
    ctl.pointerDown(1, 0, 0, 0);
    ctl.pointerMove(1, 100, 0, 50);
    ctl.pointerUp(1, 100, 0, 300);
    expect(ctl.inertia.active).toBe(false);
    ctl.pointerDown(1, 0, 0, 1000);
    ctl.pointerMove(1, 4, 0, 1020);
    ctl.pointerUp(1, 4, 0, 1040);
    expect(ctl.inertia.active).toBe(false);
  });

  it('a new touch stops inertia', () => {
    const { ctl } = makeController();
    ctl.pointerDown(1, 0, 0, 0);
    for (let i = 1; i <= 5; i++) ctl.pointerMove(1, i * 30, 0, i * 16);
    ctl.pointerUp(1, 150, 0, 80);
    expect(ctl.inertia.active).toBe(true);
    ctl.pointerDown(1, 150, 0, 200);
    expect(ctl.inertia.active).toBe(false);
  });

  it('pinch zooms in and out within the distance limits', () => {
    const { orbit, ctl } = makeController({ distance: 3 });
    ctl.pointerDown(1, 100, 300, 0);
    ctl.pointerDown(2, 200, 300, 0);
    ctl.pointerMove(1, 50, 300, 20);
    ctl.pointerMove(2, 250, 300, 40); // 100 -> 200 px apart: zoom by 1/2 (M3-06 zoom curve)
    expect(orbit.state.distance).toBeCloseTo(
      zoomOrbit({ yaw: 0, pitch: 0, distance: 3 }, 0.5, orbit.limits).distance,
      9,
    );
    expect(orbit.state.distance).toBeLessThan(2);
    ctl.pointerMove(1, -1000, 300, 60);
    ctl.pointerMove(2, 1300, 300, 80); // much further apart: clamped at min
    expect(orbit.state.distance).toBe(orbit.limits.minDistance);
    ctl.pointerMove(1, 140, 300, 100);
    ctl.pointerMove(2, 160, 300, 120); // 20 px apart: zoom far out, clamped at max
    expect(orbit.state.distance).toBe(orbit.limits.maxDistance);
  });

  it('lifting one finger of a pinch does not jump the camera', () => {
    const { orbit, ctl } = makeController({ yaw: 0, pitch: 0, distance: 3 });
    ctl.pointerDown(1, 100, 300, 0);
    ctl.pointerDown(2, 300, 300, 0);
    ctl.pointerMove(2, 320, 300, 20);
    ctl.pointerUp(1, 100, 300, 30);
    const before = orbit.state;
    ctl.pointerMove(2, 321, 300, 46);
    expect(Math.abs(orbit.state.yaw - before.yaw)).toBeLessThan(0.01);
    expect(orbit.state.distance).toBe(before.distance);
  });

  it('double-tap animates back to the home view keeping yaw; slow taps do not', () => {
    const { orbit, ctl, intents } = makeController({ yaw: 1, pitch: -0.8, distance: 5 });
    ctl.pointerDown(1, 10, 10, 0);
    ctl.pointerUp(1, 10, 10, 50);
    ctl.pointerDown(1, 10, 10, 800);
    ctl.pointerUp(1, 10, 10, 850);
    expect(ctl.recentering).toBe(false);
    ctl.pointerDown(1, 10, 10, 1000);
    ctl.pointerUp(1, 10, 10, 1050);
    expect(ctl.recentering).toBe(true);
    expect(intents.some((i) => i.type === 'doubleTap')).toBe(true);
    run(ctl, 18, 1 / 60, 1100); // 0.3 s: most of the way there
    expect(Math.abs(orbit.state.pitch - HOME_PITCH)).toBeLessThan(0.2);
    run(ctl, 120, 1 / 60, 1400);
    expect(ctl.recentering).toBe(false);
    expect(orbit.state).toEqual({ yaw: 1, pitch: HOME_PITCH, distance: HOME_DISTANCE_FACTOR });
  });

  it('a touch interrupts the recenter animation', () => {
    const { ctl } = makeController({ pitch: 1 });
    ctl.recenter();
    run(ctl, 3, 1 / 60);
    ctl.pointerDown(1, 0, 0, 100);
    expect(ctl.recentering).toBe(false);
  });

  it('wheel zooms', () => {
    const { orbit, ctl } = makeController({ distance: 3 });
    ctl.wheel(-100);
    expect(orbit.state.distance).toBeLessThan(3);
  });

  it('a press that catches a spinning planet stops it before it can become a hold', () => {
    const { ctl, intents } = makeController({ yaw: 0, pitch: 0, distance: 3 });
    ctl.inertia.start(900, 0);
    ctl.update(1 / 60, 0);
    expect(ctl.inertia.active).toBe(true);
    ctl.pointerDown(1, 5, 6, 100);
    expect(ctl.inertia.active).toBe(false);
    ctl.update(1 / 60, 300);
    ctl.pointerUp(1, 5, 6, 310);
    ctl.update(1 / 60, 900);
    expect(intents.map((i) => i.type)).not.toContain('hold');
  });

  it('forwards tap and hold intents', () => {
    const { ctl, intents } = makeController();
    ctl.pointerDown(1, 5, 6, 0);
    ctl.update(1 / 60, 600);
    ctl.pointerUp(1, 5, 6, 700);
    expect(intents.map((i) => i.type)).toEqual(['grab', 'hold', 'release']);
  });
});

describe('ground view input (M3-06)', () => {
  it('blends orbit rotation into look / move by the ground blend and heading', () => {
    // Orbit, heading 0: exactly the M1-05 rotation.
    const o = dragToMotion(30, -12, 0.5, 0, 0, 0.3);
    const r = dragToRotation(30, -12, 0.5);
    expect(o.dYaw).toBeCloseTo(r.dYaw, 15);
    expect(o.dPitch).toBeCloseTo(r.dPitch, 15);
    expect(o.dHeading).toBeCloseTo(0, 15);
    // Ground: a horizontal drag only turns (right = turn left), a vertical one moves along the
    // heading (down = forward).
    const turn = dragToMotion(40, 0, 0.01, 1, 0.7, 0.2);
    expect(turn.dYaw).toBeCloseTo(0, 15);
    expect(turn.dPitch).toBeCloseTo(0, 15);
    expect(turn.dHeading).toBeCloseTo(-40 * TURN_PER_PIXEL, 15);
    const east = dragToMotion(0, 20, 0.01, 1, Math.PI / 2, 0);
    expect(east.dYaw).toBeGreaterThan(0);
    expect(Math.abs(east.dPitch)).toBeLessThan(1e-15);
    const north = dragToMotion(0, 20, 0.01, 1, 0, 0);
    expect(north.dPitch).toBeGreaterThan(0);
    // Moves keep their length at high latitudes on the ground.
    const hi = dragToMotion(0, 20, 0.01, 1, Math.PI / 2, 1.2);
    expect(hi.dYaw * Math.cos(1.2)).toBeCloseTo(east.dYaw, 12);
  });

  it('pinch descends to the ground view; there a drag turns about the camera and moves forward', () => {
    const { orbit, ctl } = makeController({ yaw: 0, pitch: 0, distance: 3 });
    ctl.pointerDown(1, 100, 300, 0);
    ctl.pointerDown(2, 200, 300, 0);
    ctl.pointerMove(1, -2000, 300, 20);
    ctl.pointerMove(2, 2300, 300, 40);
    ctl.pointerUp(1, -2000, 300, 300);
    ctl.pointerUp(2, 2300, 300, 300);
    expect(orbit.state.distance).toBe(orbit.limits.minDistance);
    expect(orbit.groundBlend()).toBe(1);
    expect(orbit.pose.tilt).toBeCloseTo(MAX_TILT, 12);
    orbit.state = { ...orbit.state, heading: 0 };
    const cam = orbit.camera.position.clone();
    ctl.pointerDown(1, 100, 100, 1000);
    ctl.pointerMove(1, 160, 100, 1050);
    ctl.pointerUp(1, 160, 100, 1400);
    // (the heading is measured at the target, whose north differs a little from the camera's)
    expect(orbit.state.heading).toBeCloseTo(-60 * TURN_PER_PIXEL, 4);
    expect(orbit.camera.position.distanceTo(cam)).toBeLessThan(1e-12);
    const before = orbit.state;
    ctl.pointerDown(1, 100, 100, 2000);
    ctl.pointerMove(1, 100, 180, 2050);
    ctl.pointerUp(1, 100, 180, 2400);
    // Forward along the heading (here a little west of north).
    expect(orbit.state.pitch).toBeGreaterThan(before.pitch);
    expect(orbit.state.yaw).toBeLessThan(before.yaw);
    // Double-tap goes home, heading back to north.
    ctl.recenter();
    run(ctl, 200, 1 / 60, 3000);
    expect(orbit.state.heading ?? 0).toBe(0);
    expect(orbit.state.distance).toBe(HOME_DISTANCE_FACTOR);
  });
});

describe('ground drags do not drift (M3-06)', () => {
  /** Drags along (dx, dy) and back in moves of `step` px; camera positions at the far end and back. */
  function thereAndBack(
    view: Partial<OrbitState>,
    dx: number,
    dy: number,
    step: number,
  ): { far: THREE.Vector3; end: THREE.Vector3; start: THREE.Vector3 } {
    const { orbit, ctl } = makeController(view);
    const start = orbit.camera.position.clone();
    const n = Math.round(Math.max(Math.abs(dx), Math.abs(dy)) / step);
    ctl.pointerDown(1, 200, 300, 0);
    let t = 0;
    for (let i = 1; i <= n; i++) {
      ctl.pointerMove(1, 200 + (dx * i) / n, 300 + (dy * i) / n, (t += 16));
    }
    const far = orbit.camera.position.clone();
    for (let i = n - 1; i >= 0; i--) {
      ctl.pointerMove(1, 200 + (dx * i) / n, 300 + (dy * i) / n, (t += 16));
    }
    return { far, end: orbit.camera.position.clone(), start };
  }

  it('there and back returns the camera, and the event rate does not matter', () => {
    for (const lat of [46, -70]) {
      // The lowest view (a pure turn), and 1.02R and 1.05R, where a drag also pans.
      for (const distance of [1 + 60 / PLANET_RADIUS_M, 1.02, 1.05]) {
        for (const heading of [0, Math.PI / 2]) {
          const view = { yaw: 3.1, pitch: (lat * Math.PI) / 180, distance, heading };
          for (const dy of [0, 60]) {
            const runs = [100, 10, 1].map((step) => thereAndBack(view, 100, dy, step));
            const fine = runs[2]?.far as THREE.Vector3;
            for (const { far, end, start } of runs) {
              expect(end.distanceTo(start) * PLANET_RADIUS_M).toBeLessThan(0.2);
              expect(far.distanceTo(fine) * PLANET_RADIUS_M).toBeLessThan(0.2);
            }
          }
        }
      }
    }
  });

  it('a mixed drag ends at the same view in one event or many, however far it pans (M3-23)', () => {
    // Ranges where a drag mostly pans (little turn, so the turn angle alone would not split it).
    for (const lat of [0, 46, -75]) {
      for (const range of [0.05, 0.2, 0.3, 0.4]) {
        const view = { yaw: 1, pitch: (lat * Math.PI) / 180, distance: 1 + range, heading: 1 };
        for (const [dx, dy] of [
          [30, 100],
          [100, 300],
        ] as const) {
          const one = thereAndBack(view, dx, dy, dy);
          const fine = thereAndBack(view, dx, dy, 1);
          // Error on screen: a dragged pixel moves the view by 0.005 of the range.
          const px = (a: THREE.Vector3, b: THREE.Vector3): number =>
            a.distanceTo(b) / (0.005 * range);
          expect(px(one.far, fine.far)).toBeLessThan(0.06);
          expect(px(one.end, one.start)).toBeLessThan(0.06);
        }
      }
    }
  });

  it('a drag turns the view both ways at the 85 degree limit (M3-23)', () => {
    for (const heading of [0, 1, Math.PI, -2]) {
      for (const dir of [1, -1]) {
        const { orbit, ctl } = makeController({
          yaw: 0.5,
          pitch: orbitLimitsForRadius(1).maxPitch,
          distance: 1 + 60 / PLANET_RADIUS_M,
          heading,
        });
        const look = orbit.camera.getWorldDirection(new THREE.Vector3());
        const at = orbit.camera.position.clone();
        ctl.pointerDown(1, 300, 300, 0);
        ctl.pointerMove(1, 300 + 100 * dir, 300, 16);
        const turned = orbit.camera.getWorldDirection(new THREE.Vector3()).angleTo(look);
        expect(turned).toBeGreaterThan(0.3);
        expect(orbit.camera.position.distanceTo(at) * PLANET_RADIUS_M).toBeLessThan(0.01);
      }
    }
  });

  it('inertia turns about a fixed camera at any frame rate', () => {
    const ends = [1 / 120, 1 / 15].map((dt) => {
      const { orbit, ctl } = makeController({
        yaw: 0.3,
        pitch: 1.1,
        distance: 1 + 60 / PLANET_RADIUS_M,
        heading: 1.5,
      });
      const start = orbit.camera.position.clone();
      ctl.inertia.start(1500, 0);
      run(ctl, Math.round(3 / dt), dt);
      expect(orbit.camera.position.distanceTo(start) * PLANET_RADIUS_M).toBeLessThan(1e-5);
      return orbit.state.heading as number;
    });
    // (the coast's stop threshold alone is worth a few pixels)
    expect(Math.abs((ends[0] as number) - (ends[1] as number))).toBeLessThan(0.02);
  });

  it('goes from orbit drag to ground turn continuously', () => {
    let prev: OrbitState | null = null;
    for (let k = 0; k <= 200; k++) {
      const range = 0.55 * (0.01 / 0.55) ** (k / 200);
      const { orbit, ctl } = makeController({ yaw: 0, pitch: 0.8, distance: 1 + range });
      ctl.pointerDown(1, 100, 100, 0);
      ctl.pointerMove(1, 140, 100, 16);
      const s = orbit.state;
      if (prev) {
        expect(Math.abs(s.yaw - prev.yaw)).toBeLessThan(0.006);
        expect(Math.abs(s.pitch - prev.pitch)).toBeLessThan(0.002);
        expect(Math.abs((s.heading ?? 0) - (prev.heading ?? 0))).toBeLessThan(0.004);
      }
      prev = s;
    }
  });
});
