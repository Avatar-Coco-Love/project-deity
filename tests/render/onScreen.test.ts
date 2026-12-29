import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { newScreenPlace, toScreen } from '../../src/render/onScreen';
import { localPlane } from '../../src/shared/localPlane';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import type { SurfacePoint } from '../../src/shared/types';

const [WIDTH, HEIGHT] = [412, 860];
const HERE: SurfacePoint = { x: 0, y: 0, z: 1 };
/** Metres east and north of the place looked at. */
const { at } = localPlane(HERE);
const M = 1 / PLANET_RADIUS_M;

/** Seen from 100 m to the south and 80 m up; `turn`: radians to the east, `up`: metres. */
function seen(
  place: SurfacePoint,
  turn = 0,
  up = 0,
  fov = 50,
  ground?: (x: number, y: number, z: number) => number,
) {
  const camera = new THREE.PerspectiveCamera(fov, WIDTH / HEIGHT, 1e-5, 10);
  const from = at(-100 * Math.sin(turn), -100 * Math.cos(turn));
  camera.position.set(from.x, from.y, from.z).multiplyScalar(1 + 80 * M);
  camera.up.set(HERE.x, HERE.y, HERE.z);
  camera.lookAt(HERE.x, HERE.y, HERE.z);
  camera.updateMatrixWorld();
  const clip = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
  const { position, matrixWorld } = camera;
  return toScreen(
    place,
    1 + up * M,
    {
      ...{ position, world: matrixWorld.elements, clip: clip.elements, lookAt: HERE },
      ...{ width: WIDTH, height: HEIGHT, ...(ground && { ground }) },
    },
    newScreenPlace(),
  );
}

describe('a place on the screen (M5-45)', () => {
  it('is where it is drawn', () => {
    const middle = seen(HERE);
    expect(middle.isInSight).toBe(true);
    expect(middle.x).toBeCloseTo(WIDTH / 2, 0);
    expect(middle.y).toBeCloseTo(HEIGHT / 2, 0);
    const east = seen(at(15, 0));
    expect(east.isInSight).toBe(true);
    expect(east.x).toBeGreaterThan(middle.x + 40);
    expect(seen(at(0, 30)).y).toBeLessThan(middle.y - 40);
    // The head of a person is over their feet.
    expect(seen(HERE, 0, 2).y).toBeLessThan(middle.y - 5);
  });

  it('has a direction when it is off the frame or behind the camera', () => {
    const [right, left, behind] = [seen(at(400, 0)), seen(at(-400, 0)), seen(at(0, -400))];
    expect([right, left, behind].map((p) => p.isInSight)).toEqual([false, false, false]);
    expect(right.dx).toBeGreaterThan(0.9);
    expect(left.dx).toBeLessThan(-0.9);
    expect(behind.dy).toBeGreaterThan(0.9);
    // The camera looks east: what was behind is to the right, as it has to turn that way.
    expect(seen(at(0, -400), Math.PI / 2).dx).toBeGreaterThan(0.9);
    for (const { dx, dy } of [right, left, behind]) expect(Math.hypot(dx, dy)).toBeCloseTo(1);
  });

  it('is not in sight beyond the horizon, though it lies in the frame', () => {
    // From 80 m the ground is seen for a kilometre; this wide a view holds the sky as well.
    const wide = (north: number, up = 0) => seen(at(0, north), 0, up, 100);
    expect(wide(800).isInSight).toBe(true);
    const far = wide(2000);
    expect(far.isInSight).toBe(false);
    expect(far.dy).toBeLessThan(-0.9);
    expect(seen(at(2500, 0)).dx).toBeGreaterThan(0.9);
    // The top of a mountain is seen from farther off.
    expect(wide(2000, 500).isInSight).toBe(true);
    // The other side of the planet has some direction too.
    const under = seen({ x: 0, y: 0, z: -1 });
    expect(under.isInSight).toBe(false);
    expect(Math.hypot(under.dx, under.dy)).toBeCloseTo(1);
  });

  it('is in sight on a rise over lower ground, and hidden by a hill (M5-58)', () => {
    // A village 78 m up, nearly as high as the camera, 300 m off: a planet as high as it would hide it.
    const place = at(0, 200);
    const land = (hill: number) => (x: number, y: number, z: number) => {
      const north = Math.asin(y / Math.hypot(x, y, z)) * PLANET_RADIUS_M;
      return 1 + (north > 190 ? 78 : north > 0 && north < 60 ? hill : 0) * M;
    };
    expect(seen(place, 0, 78, 100).isInSight).toBe(false);
    expect(seen(place, 0, 78, 100, land(0)).isInSight).toBe(true);
    expect(seen(place, 0, 78, 100, land(120)).isInSight).toBe(false);
    // The other side of the planet stays there.
    expect(seen({ x: 0, y: 0, z: -1 }, 0, 0, 100, land(0)).isInSight).toBe(false);
  });
});
