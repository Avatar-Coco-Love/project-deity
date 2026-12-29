import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_MAX_PITCH,
  MIN_DISTANCE_FACTOR,
  OrbitCamera,
  clipPlanesForDistance,
  clampOrbitState,
  orbitLimitsForRadius,
  orbitPosition,
  rotateOrbit,
  wrapAngle,
  zoomOrbit,
  type OrbitState,
  parseViewParam,
  MIN_RANGE_M,
  groundClearanceM,
  lookUpM,
  MAX_TILT,
  TILT_FULL_RANGE,
  TILT_START_RANGE,
  ZOOM_KNEE_FACTOR,
  autoTilt,
  clipPlanesForView,
  groundBlend,
  orbitPose,
  turnAboutCamera,
} from '../../src/render/orbitCamera';
import { latLonToVec3 } from '../../src/shared/cubeSphere';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { dragToRotation, wheelToZoomFactor } from '../../src/render/orbitController';

const limits = orbitLimitsForRadius(2);

describe('orbit camera math', () => {
  it('derives distance limits from the planet radius', () => {
    expect(limits.minDistance).toBeCloseTo(2 * MIN_DISTANCE_FACTOR);
    // M3-06: the camera may come down to MIN_RANGE_M from its target.
    expect((MIN_DISTANCE_FACTOR - 1) * PLANET_RADIUS_M).toBeCloseTo(MIN_RANGE_M, 9);
    expect(limits.maxDistance).toBeCloseTo(12);
    expect(limits.maxPitch).toBeLessThan(Math.PI / 2);
  });

  it('wraps yaw to (-pi, pi]', () => {
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(3 * Math.PI + 0.5)).toBeCloseTo(-Math.PI + 0.5);
    expect(wrapAngle(-0.25 - 4 * Math.PI)).toBeCloseTo(-0.25);
  });

  it('clamps pitch short of the poles and distance to the limits', () => {
    const s = clampOrbitState({ yaw: 7, pitch: 3, distance: 100 }, limits);
    expect(s.pitch).toBe(DEFAULT_MAX_PITCH);
    expect(s.distance).toBe(limits.maxDistance);
    expect(s.yaw).toBeCloseTo(7 - 2 * Math.PI);
    const t = clampOrbitState({ yaw: 0, pitch: -3, distance: 0 }, limits);
    expect(t.pitch).toBe(-DEFAULT_MAX_PITCH);
    expect(t.distance).toBe(limits.minDistance);
  });

  it('falls back on non-finite values', () => {
    const s = clampOrbitState({ yaw: NaN, pitch: Infinity, distance: NaN }, limits);
    expect(s).toEqual({ yaw: 0, pitch: 0, distance: limits.maxDistance });
  });

  it('rotates and zooms within limits', () => {
    let s: OrbitState = { yaw: 0, pitch: 0, distance: 6 };
    s = rotateOrbit(s, 0.3, 10, limits);
    expect(s.yaw).toBeCloseTo(0.3);
    expect(s.pitch).toBe(DEFAULT_MAX_PITCH);
    s = zoomOrbit(s, 0.8, limits);
    expect(s.distance).toBeCloseTo(4.8); // above the knee (2R = 4): proportional, as before
    s = zoomOrbit(s, 0.01, limits);
    expect(s.distance).toBe(limits.minDistance);
    expect(zoomOrbit(s, -1, limits)).toBe(s);
    expect(zoomOrbit(s, 0, limits)).toBe(s);
  });

  it('converts spherical state to cartesian (lat/lon conventions)', () => {
    const p0 = orbitPosition({ yaw: 0, pitch: 0, distance: 3 });
    expect(p0.x).toBeCloseTo(0);
    expect(p0.y).toBeCloseTo(0);
    expect(p0.z).toBeCloseTo(3);
    const p1 = orbitPosition({ yaw: Math.PI / 2, pitch: 0, distance: 3 });
    expect(p1.x).toBeCloseTo(3);
    expect(p1.z).toBeCloseTo(0);
    const p2 = orbitPosition({ yaw: 1.1, pitch: 0.7, distance: 4 });
    expect(Math.hypot(p2.x, p2.y, p2.z)).toBeCloseTo(4);
    expect(p2.y).toBeCloseTo(4 * Math.sin(0.7));
  });

  it('maps drags and wheel to rotations and zoom factors', () => {
    const r = dragToRotation(10, -20, 1);
    expect(r.dYaw).toBeLessThan(0);
    expect(r.dPitch).toBeLessThan(0);
    const near = dragToRotation(10, 0, 0.01);
    expect(Math.abs(near.dYaw)).toBeLessThan(Math.abs(r.dYaw));
    expect(wheelToZoomFactor(100)).toBeGreaterThan(1);
    expect(wheelToZoomFactor(-100)).toBeLessThan(1);
    expect(wheelToZoomFactor(0)).toBe(1);
  });
});

describe('clip planes', () => {
  it('keeps the near plane in front of the highest terrain and scales it with altitude', () => {
    const h = 0.04;
    let prevNear = 0;
    for (const d of [1.07, 1.1, 1.5, 3, 6]) {
      const { near, far } = clipPlanesForDistance(d, 1, h);
      expect(near).toBeGreaterThan(0);
      expect(near).toBeLessThan(d - 1 - h); // highest possible terrain is never clipped
      expect(near).toBeGreaterThan(prevNear);
      expect(far).toBeGreaterThanOrEqual(d); // the whole visible hemisphere is in range
      expect(far / near).toBeLessThan(200); // depth precision
      prevNear = near;
    }
    // Degenerate: inside the terrain band, near stays positive.
    expect(clipPlanesForDistance(1.01, 1, h).near).toBeGreaterThan(0);
  });
});

describe('OrbitCamera', () => {
  it('drives a PerspectiveCamera looking at the planet center', () => {
    const cam = new THREE.PerspectiveCamera();
    const orbit = new OrbitCamera(cam, 1, { yaw: 0, pitch: 0, distance: 3 });
    expect(cam.position.z).toBeCloseTo(3);
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    expect(dir.z).toBeCloseTo(-1);
    orbit.zoom(100);
    expect(cam.position.length()).toBeCloseTo(orbit.limits.maxDistance);
    orbit.rotate(0, 10);
    expect(orbit.state.pitch).toBe(DEFAULT_MAX_PITCH);
    expect(cam.near).toBeGreaterThan(0);
    expect(cam.far).toBeGreaterThan(orbit.limits.maxDistance + 0.5);
    // Clip planes follow the distance.
    const farNear = cam.near;
    orbit.zoom(0.5);
    expect(cam.near).toBeLessThan(farNear);
    expect(cam.near).toBeLessThan(orbit.state.distance - 1 - orbit.maxSurfaceHeight);
    expect(cam.projectionMatrix.elements[10]).toBeCloseTo(
      new THREE.PerspectiveCamera(cam.fov, cam.aspect, cam.near, cam.far).projectionMatrix
        .elements[10] as number,
    );
  });
});

describe('parseViewParam', () => {
  it('parses ?view=lat,lon[,distance] in degrees and planet radii', () => {
    const v = parseViewParam('?seed=x&view=10,-40,2.5', 2);
    expect(v?.pitch).toBeCloseTo((10 * Math.PI) / 180, 12);
    expect(v?.yaw).toBeCloseTo((-40 * Math.PI) / 180, 12);
    expect(v?.distance).toBe(5);
    const noDist = parseViewParam('?view=1,2', 1);
    expect(noDist).not.toBeNull();
    expect(noDist && 'distance' in noDist).toBe(false);
  });

  it('ignores a missing or malformed parameter', () => {
    expect(parseViewParam('', 1)).toBeNull();
    expect(parseViewParam('?view=', 1)).toBeNull();
    expect(parseViewParam('?view=1', 1)).toBeNull();
    expect(parseViewParam('?view=a,b', 1)).toBeNull();
    expect(parseViewParam('?view=1,2,3,4,5,6', 1)).toBeNull();
  });
});

describe('ground view (M3-06)', () => {
  const R = 1;
  const lim = orbitLimitsForRadius(R);
  const angle = (a: THREE.Vector3, b: THREE.Vector3): number =>
    Math.acos(Math.min(1, Math.max(-1, a.dot(b) / (a.length() * b.length()))));

  it('blends the tilt in smoothly below 1.5R, up to the full tilt near the ground', () => {
    expect(groundBlend(TILT_START_RANGE)).toBe(0);
    expect(groundBlend(2)).toBe(0);
    expect(groundBlend(TILT_FULL_RANGE)).toBe(1);
    expect(groundBlend(MIN_DISTANCE_FACTOR - 1)).toBe(1);
    expect(autoTilt(0.001)).toBe(MAX_TILT);
    let prev = 0;
    for (let k = 0; k <= 400; k++) {
      const range = TILT_START_RANGE * (TILT_FULL_RANGE / TILT_START_RANGE) ** (k / 400);
      const g = groundBlend(range);
      expect(g).toBeGreaterThanOrEqual(prev);
      expect(g - prev).toBeLessThan(0.006); // no jumps
      prev = g;
    }
  });

  it('places the camera: untilted it is the M1-05 orbit camera, tilted it looks at the target', () => {
    const s = { yaw: 0.4, pitch: 0.3, distance: 2 };
    const pose = orbitPose(s, R);
    const p = orbitPosition(s);
    expect(pose.position.x).toBeCloseTo(p.x, 12);
    expect(pose.position.y).toBeCloseTo(p.y, 12);
    expect(pose.position.z).toBeCloseTo(p.z, 12);
    expect(pose.tilt).toBe(0);
    // Screen up is north (the old camera.up = +Y projected).
    const d = latLonToVec3(0.3, 0.4);
    expect(pose.up.y).toBeGreaterThan(0);
    expect(pose.up.x * d.x + pose.up.y * d.y + pose.up.z * d.z).toBeCloseTo(0, 12);
    // Tilted: the camera is `range` from the target, at the tilt from the local up, behind it
    // along the heading.
    for (const heading of [0, 1, -2.5]) {
      const t = orbitPose({ yaw: 0.4, pitch: 0.3, distance: 1.02, heading }, R, 0.01);
      const tp = new THREE.Vector3(t.target.x, t.target.y, t.target.z);
      const cp = new THREE.Vector3(t.position.x, t.position.y, t.position.z);
      expect(tp.length()).toBeCloseTo(1.01, 12);
      expect(cp.distanceTo(tp)).toBeCloseTo(0.02, 12);
      const upT = tp.clone().normalize();
      expect(angle(cp.clone().sub(tp), upT)).toBeCloseTo(t.tilt, 9);
      expect(t.tilt).toBeCloseTo(autoTilt(0.02), 12);
      // Screen up is orthogonal to the view direction and points away from the ground.
      const v = tp.clone().sub(cp).normalize();
      const u = new THREE.Vector3(t.up.x, t.up.y, t.up.z);
      expect(u.dot(v)).toBeCloseTo(0, 12);
      expect(u.dot(upT)).toBeGreaterThan(0);
    }
    // Heading 90 degrees looks east: the camera sits west of its target.
    const east = orbitPose({ yaw: 0, pitch: 0, distance: 1.02, heading: Math.PI / 2 }, R);
    expect(east.position.x).toBeLessThan(0);
  });

  it('keeps orbit views (>= 1.5R) exactly as before, with or without a ground surface', () => {
    for (const s of [
      { yaw: 0.4, pitch: 0.3, distance: 3 },
      { yaw: -2, pitch: -1.2, distance: 1.5 },
      { yaw: 1, pitch: 1.4, distance: 6 },
    ]) {
      const a = new THREE.PerspectiveCamera(50, 1.6, 0.1, 100);
      const b = new THREE.PerspectiveCamera(50, 1.6, 0.1, 100);
      new OrbitCamera(a, R, s);
      const ob = new OrbitCamera(b, R, s);
      ob.setSurface(() => 0.03);
      ob.update(1 / 60);
      expect(b.position.toArray()).toEqual(a.position.toArray());
      expect(b.quaternion.toArray()).toEqual(a.quaternion.toArray());
      expect([b.near, b.far]).toEqual([a.near, a.far]);
    }
  });

  it('never clips into the ground or water, with clip planes for the ground view', () => {
    // A bumpy synthetic surface (hills up to 0.03 R, lakes at 0.01 R) under a descent and a walk.
    const surface = (x: number, y: number, z: number): number =>
      Math.max(0.015 + 0.015 * Math.sin(40 * x) * Math.cos(37 * z + 3 * y), 0.01);
    const cam = new THREE.PerspectiveCamera(50, 1.6, 0.1, 100);
    const orbit = new OrbitCamera(cam, R, { yaw: 0.2, pitch: 0.1, distance: 3 });
    orbit.setSurface(surface);
    const check = (): void => {
      // Nearer than 40 m less is enough (M5-65).
      const clearance = groundClearanceM(orbit.altitudeRatio() * PLANET_RADIUS_M) / PLANET_RADIUS_M;
      const p = cam.position;
      const r = p.length();
      const ground = surface(p.x / r, p.y / r, p.z / r);
      expect(r - R - ground).toBeGreaterThanOrEqual(clearance * 0.999);
      expect(cam.near).toBeGreaterThan(0);
      expect(cam.near).toBeLessThan(r - R - ground);
      expect(cam.far / cam.near).toBeLessThan(5000);
    };
    for (let k = 0; k < 60; k++) {
      orbit.zoom(0.85);
      orbit.update(1 / 30);
      check();
    }
    expect(orbit.state.distance).toBe(lim.minDistance);
    // Zooming keeps looking straight down (M5-64): lean, so that the hills come near.
    orbit.lean(MAX_TILT);
    for (let k = 0; k < 300; k++) {
      orbit.rotate(0.0004, 0.0003);
      orbit.turn(0.01);
      orbit.update(1 / 30);
      check();
    }
    // Over the ground the far plane reaches the horizon of the highest terrain, not the far side.
    expect(cam.far).toBeLessThan(0.6);
  });

  it('descends smoothly from orbit to the ground view (no jumps in position or direction)', () => {
    const cam = new THREE.PerspectiveCamera(50, 1.6, 0.1, 100);
    const orbit = new OrbitCamera(cam, R, { yaw: 0.2, pitch: 0.1, distance: 3, heading: 0.5 });
    orbit.setSurface(() => 0.004);
    orbit.update(0);
    const dir = new THREE.Vector3();
    const prevDir = new THREE.Vector3();
    cam.getWorldDirection(prevDir);
    let prevPos = cam.position.clone();
    for (let k = 0; k < 400; k++) {
      orbit.zoom(0.985);
      orbit.update(1 / 60);
      cam.updateMatrixWorld();
      cam.getWorldDirection(dir);
      expect(angle(dir, prevDir)).toBeLessThan(0.02);
      expect(cam.position.distanceTo(prevPos)).toBeLessThan(0.04 * (prevPos.length() - 1) + 0.002);
      prevDir.copy(dir);
      prevPos = cam.position.clone();
    }
    // At the bottom: still looking straight down (M5-64), and leaning goes to the horizon.
    const up = cam.position.clone().normalize();
    expect(-dir.dot(up)).toBeCloseTo(1, 6);
    orbit.lean(MAX_TILT);
    cam.getWorldDirection(dir);
    expect(-dir.dot(cam.position.clone().normalize())).toBeLessThan(Math.cos(MAX_TILT) + 0.05);
  });

  it('turns about the camera and zooms continuously across the knee', () => {
    const cam = new THREE.PerspectiveCamera(50, 1.6, 0.1, 100);
    const orbit = new OrbitCamera(cam, R, { yaw: 0.2, pitch: 0.1, distance: 1.012 });
    const before = cam.position.clone();
    orbit.turn(1.2);
    // The view turns by 1.2 at the camera. The state's heading is measured at the target, whose
    // north converges with the camera's by a small angle that the turn accounts for.
    expect(cameraAzimuth(cam)).toBeCloseTo(1.2, 9);
    expect(Math.abs((orbit.state.heading ?? 0) - 1.2)).toBeLessThan(0.002);
    expect(cam.position.distanceTo(before) * PLANET_RADIUS_M).toBeLessThan(1e-6);
    const s = turnAboutCamera({ yaw: 0, pitch: 0, distance: 2 }, { x: 0, y: 0, z: 1 }, 0.3, lim);
    expect(s.yaw).toBe(0);
    expect(s.heading).toBeCloseTo(0.3, 12);
    // Zoom: proportional above the knee, continuous at it, reaching the minimum.
    const knee = ZOOM_KNEE_FACTOR;
    const above = zoomOrbit({ yaw: 0, pitch: 0, distance: knee * 1.0001 }, 0.999, lim).distance;
    const below = zoomOrbit({ yaw: 0, pitch: 0, distance: knee * 0.9999 }, 0.999, lim).distance;
    expect(above / (knee * 1.0001)).toBeCloseTo(0.999, 6);
    expect(below / (knee * 0.9999)).toBeCloseTo(0.999, 4);
    expect(zoomOrbit({ yaw: 0, pitch: 0, distance: 1.5 }, 1e-3, lim).distance).toBe(
      lim.minDistance,
    );
    // Below the knee the range scales by a power of the factor.
    const r1 = zoomOrbit({ yaw: 0, pitch: 0, distance: 1.1 }, 0.5, lim).distance - 1;
    expect(r1).toBeCloseTo(0.1 * 0.5 ** (knee / (knee - 1)), 9);
  });

  it('parses heading and tilt from ?view and clamps them', () => {
    const v = parseViewParam('?view=10,20,1.01,90,60', 1);
    expect(v?.heading).toBeCloseTo(Math.PI / 2, 12);
    expect(v?.tilt).toBeCloseTo(Math.PI / 3, 12);
    const c = clampOrbitState({ yaw: 0, pitch: 0, distance: 2, heading: 7, tilt: 3 }, lim);
    expect(c.heading).toBeCloseTo(7 - 2 * Math.PI, 12);
    expect(c.tilt).toBe(MAX_TILT);
    expect(clampOrbitState({ yaw: 0, pitch: 0, distance: 2 }, lim)).toEqual({
      yaw: 0,
      pitch: 0,
      distance: 2,
    });
  });

  it('clip planes for any view direction stay in front of the ground and behind the horizon', () => {
    const { near, far } = clipPlanesForView(1.003, 1, 0.04, 0.002);
    expect(near).toBeCloseTo(0.0008, 12);
    expect(far).toBeGreaterThan(Math.sqrt(1.003 ** 2 - 1) + Math.sqrt(1.04 ** 2 - 1));
    expect(far).toBeLessThan(0.5);
    // Without a ground sample, the orbit rule (above the highest terrain) applies.
    const o = clipPlanesForView(1.5, 1, 0.04, Infinity);
    expect(o.near).toBeCloseTo(0.8 * 0.46, 12);
    expect(o.far).toBeLessThanOrEqual(2.5);
  });
});

/** Compass azimuth (radians, 0 = north, + east) of the view direction at the camera. */
function cameraAzimuth(cam: THREE.PerspectiveCamera): number {
  cam.updateMatrixWorld();
  const v = cam.getWorldDirection(new THREE.Vector3());
  const up = cam.position.clone().normalize();
  const east = new THREE.Vector3(0, 1, 0).cross(up).normalize();
  const north = up.clone().cross(east);
  return Math.atan2(v.dot(east), v.dot(north));
}

describe('turning about the camera keeps it in place (M3-06)', () => {
  const DEG = Math.PI / 180;
  /** Ranges in planet radii: the lowest (60 m), 127 m, 319 m (1.05R) and 1.2R. */
  const RANGES = [MIN_RANGE_M / PLANET_RADIUS_M, 0.02, 0.05, 0.2];
  const TOL_M = 1e-5;

  function setup(
    latDeg: number,
    range: number,
    headingDeg = 90,
    yaw = 0.4,
  ): { cam: THREE.PerspectiveCamera; orbit: OrbitCamera; moved: () => number } {
    const cam = new THREE.PerspectiveCamera(50, 1.6, 0.1, 100);
    const orbit = new OrbitCamera(cam, 1, {
      yaw,
      pitch: latDeg * DEG,
      distance: 1 + range,
      heading: headingDeg * DEG,
    });
    const start = cam.position.clone();
    return { cam, orbit, moved: () => cam.position.distanceTo(start) * PLANET_RADIUS_M };
  }

  it('over a full circle of small steps and there and back, at 45-80 degrees, both hemispheres', () => {
    for (const lat of [45, 46, 60, 70, 80, -45, -60, -80]) {
      for (const range of RANGES) {
        const { cam, orbit, moved } = setup(lat, range);
        const azimuth = cameraAzimuth(cam);
        const s0 = orbit.state;
        let worst = 0;
        for (let i = 0; i < 360; i++) {
          orbit.turn(DEG);
          worst = Math.max(worst, moved());
        }
        for (let i = 0; i < 100; i++) orbit.turn(-0.004);
        worst = Math.max(worst, moved());
        expect(wrapAngle(cameraAzimuth(cam) - azimuth + 0.4)).toBeCloseTo(0, 8);
        for (let i = 0; i < 100; i++) orbit.turn(0.004);
        worst = Math.max(worst, moved());
        expect(worst).toBeLessThan(TOL_M);
        // Back to the same view.
        expect(orbit.state.pitch).toBeCloseTo(s0.pitch, 10);
        expect(orbit.state.yaw).toBeCloseTo(s0.yaw, 10);
        expect(orbit.state.heading).toBeCloseTo(s0.heading as number, 9);
      }
    }
  });

  it('whatever the number of events, and across the date line', () => {
    for (const lat of [46, -65]) {
      for (const range of RANGES) {
        const states = [1, 7, 500].map((n) => {
          // The target circles across yaw = pi.
          const { orbit, moved } = setup(lat, range, 90, -Math.PI + 1e-5);
          for (let i = 0; i < n; i++) orbit.turn(3.5 / n);
          expect(moved()).toBeLessThan(TOL_M);
          return orbit.state;
        });
        expect(states[0]?.yaw).toBeGreaterThan(0);
        const a = states[0] as OrbitState;
        for (const b of states.slice(1)) {
          expect(wrapAngle(b.yaw - a.yaw)).toBeCloseTo(0, 9);
          expect(b.pitch).toBeCloseTo(a.pitch, 9);
          expect(wrapAngle((b.heading ?? 0) - (a.heading ?? 0))).toBeCloseTo(0, 9);
        }
      }
    }
    const { orbit } = setup(46, 0.05, 90, -Math.PI + 1e-3);
    const signs = new Set<number>();
    for (let i = 0; i < 360; i++) {
      orbit.turn(DEG);
      signs.add(Math.sign(orbit.state.yaw));
    }
    expect(signs.size).toBe(2);
  });

  it('is never blocked at the 85 degree limit, in either direction (M3-23)', () => {
    for (const hemisphere of [1, -1]) {
      // Headings around the circle, among them away from the pole: the camera is then nearer to
      // the pole than its target, and any turn swings the target past the limit.
      for (const headingDeg of [0, 45, 90, 135, 180, -90]) {
        for (const range of RANGES) {
          for (const dir of [1, -1]) {
            const { cam, orbit, moved } = setup(85 * hemisphere, range, headingDeg);
            const azimuth = cameraAzimuth(cam);
            const s0 = orbit.state;
            for (let i = 1; i <= 36; i++) {
              orbit.turn(dir * 10 * DEG);
              expect(wrapAngle(cameraAzimuth(cam) - azimuth - dir * i * 10 * DEG)).toBeCloseTo(
                0,
                6,
              );
            }
            expect(moved()).toBeLessThan(TOL_M);
            // A full circle ends at the same view.
            expect(orbit.state.pitch).toBeCloseTo(s0.pitch, 9);
            expect(wrapAngle(orbit.state.yaw - s0.yaw)).toBeCloseTo(0, 8);
          }
        }
      }
    }
  });

  it('a target turned past the limit does not jump back, and may only leave the pole', () => {
    for (const hemisphere of [1, -1]) {
      // Looking away from the pole at the limit, then turned around: the target is past it.
      const { cam, orbit } = setup(85 * hemisphere, 0.05, hemisphere > 0 ? 180 : 0);
      orbit.turn(Math.PI);
      const lat = (): number => orbit.state.pitch * hemisphere;
      const past = lat();
      expect(past).toBeGreaterThan(DEFAULT_MAX_PITCH + 0.01);
      const before = cam.position.clone();
      orbit.rotate(0, 1e-4 * hemisphere);
      expect(lat()).toBe(past);
      orbit.rotate(0, 0);
      orbit.state = { ...orbit.state };
      expect(cam.position.distanceTo(before)).toBeLessThan(1e-12);
      orbit.rotate(0, -1e-4 * hemisphere);
      expect(lat()).toBeCloseTo(past - 1e-4, 12);
      // Zooming out to orbit takes it back to the limit smoothly.
      let prev = lat();
      while (orbit.groundBlend() > 0) {
        orbit.zoom(1.01);
        expect(lat()).toBeLessThanOrEqual(prev);
        expect(prev - lat()).toBeLessThan(0.003);
        prev = lat();
      }
      expect(prev).toBeCloseTo(DEFAULT_MAX_PITCH, 12);
    }
  });

  it('over uneven ground, then follows the ground again when it moves', () => {
    const surface = (x: number, y: number, z: number): number =>
      0.012 + 0.006 * Math.sin(300 * x) * Math.cos(280 * z + 100 * y);
    for (const range of RANGES.slice(0, 3)) {
      const { cam, orbit } = setup(50, range);
      orbit.setSurface(surface);
      for (let i = 0; i < 60; i++) orbit.update(1 / 60);
      const start = cam.position.clone();
      const moved = (): number => cam.position.distanceTo(start) * PLANET_RADIUS_M;
      for (let i = 0; i < 360; i++) {
        orbit.turn(DEG);
        orbit.update(1 / 60);
        expect(moved()).toBeLessThan(1e-4);
      }
      orbit.turn(2);
      for (let i = 0; i < 60; i++) orbit.update(1 / 60);
      expect(moved()).toBeLessThan(1e-4);
      // The first small move after a turn does not jolt the camera onto the new ground.
      const step = 1e-3 * range;
      const p = cam.position.clone();
      orbit.rotate(0, step);
      for (let i = 0; i < 60; i++) orbit.update(1 / 60);
      expect(cam.position.distanceTo(p)).toBeLessThan(20 * step);
      // After walking a few ranges the target rides on the ground.
      for (let i = 0; i < 400; i++) {
        orbit.rotate(0, 0.02 * range * (i < 200 ? 1 : -1));
        orbit.update(1 / 60);
      }
      for (let i = 0; i < 120; i++) orbit.update(1 / 60);
      const d = latLonToVec3(orbit.state.pitch, orbit.state.yaw);
      const t = orbit.pose.target;
      const height = Math.hypot(t.x, t.y, t.z) - 1;
      const ground = groundBlend(range);
      // Near by the camera looks at the body of a person, not at the ground (M5-65).
      const up = lookUpM(range * PLANET_RADIUS_M) / PLANET_RADIUS_M;
      expect(Math.abs(height - up - surface(d.x, d.y, d.z) * ground)).toBeLessThan(1e-5);
    }
  });

  it('counts how much of the zooming out its limit keeps back (M5-45)', () => {
    const orbit = new OrbitCamera(new THREE.PerspectiveCamera(50, 0.5), 1);
    orbit.zoom(0.1);
    orbit.zoom(1.5);
    expect(orbit.heldBack).toBe(0);
    orbit.rangeLimit = orbit.state.distance - 1;
    orbit.zoom(1.5);
    const once = orbit.heldBack;
    expect(once).toBeGreaterThan(0.2);
    orbit.zoom(0.5);
    expect(orbit.heldBack).toBe(once);
    for (let i = 0; i < 4; i++) orbit.zoom(1.5);
    expect(orbit.heldBack).toBeGreaterThan(2 * once);
  });
});
