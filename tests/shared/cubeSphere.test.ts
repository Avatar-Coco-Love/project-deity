import { describe, expect, it } from 'vitest';
import {
  FACES,
  FACE_BASES,
  Face,
  cubeToSphere,
  faceBasis,
  faceOf,
  faceUvToCube,
  faceUvToSphere,
  latLonToVec3,
  localEastNorth,
  sphereToFaceUv,
  vec3ToLatLon,
} from '../../src/shared/cubeSphere';
import { cross, distance, dot, length, normalize, vec3, type Vec3 } from '../../src/shared/math';
import { fastExpect } from '../support/fastExpect';

/** Grid of n+1 samples over [-1, 1], including both edges. */
function grid(n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) => -1 + (2 * i) / n);
}

/** Solid angle of the spherical triangle (a, b, c) of unit vectors (Van Oosterom-Strackee). */
function triangleSolidAngle(a: Vec3, b: Vec3, c: Vec3): number {
  const num = Math.abs(dot(a, cross(b, c)));
  const den = 1 + dot(a, b) + dot(b, c) + dot(c, a);
  return 2 * Math.atan2(num, den);
}

/** max/min solid angle over an n x n grid of cells on one face, for a given mapping. */
function areaRatio(map: (u: number, v: number) => Vec3, n: number): number {
  const at = (i: number): number => -1 + (2 * i) / n;
  let min = Infinity;
  let max = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const p00 = map(at(i), at(j));
      const p10 = map(at(i + 1), at(j));
      const p11 = map(at(i + 1), at(j + 1));
      const p01 = map(at(i), at(j + 1));
      const area = triangleSolidAngle(p00, p10, p11) + triangleSolidAngle(p00, p11, p01);
      min = Math.min(min, area);
      max = Math.max(max, area);
    }
  }
  return max / min;
}

describe('face bases', () => {
  it('has six faces in id order', () => {
    expect(FACES).toEqual([0, 1, 2, 3, 4, 5]);
    expect(FACE_BASES).toHaveLength(6);
  });

  it('every basis is orthonormal and right-handed (uAxis x vAxis = normal)', () => {
    for (const face of FACES) {
      const { normal, uAxis, vAxis } = faceBasis(face);
      expect(dot(uAxis, vAxis)).toBe(0);
      expect(dot(uAxis, normal)).toBe(0);
      const c = cross(uAxis, vAxis);
      expect(c.x).toBeCloseTo(normal.x, 15);
      expect(c.y).toBeCloseTo(normal.y, 15);
      expect(c.z).toBeCloseTo(normal.z, 15);
    }
  });

  it('normals match face names', () => {
    expect(faceBasis(Face.PX).normal).toEqual({ x: 1, y: 0, z: 0 });
    expect(faceBasis(Face.NY).normal).toEqual({ x: 0, y: -1, z: 0 });
    expect(faceBasis(Face.NZ).normal).toEqual({ x: 0, y: 0, z: -1 });
  });

  it('face centers map to the face normal', () => {
    for (const face of FACES) {
      expect(faceUvToCube(face, 0, 0)).toEqual(faceBasis(face).normal);
      const s = faceUvToSphere(face, 0, 0);
      expect(distance(s, faceBasis(face).normal)).toBeLessThan(1e-15);
      expect(faceOf(s)).toBe(face);
    }
  });
});

describe('cube -> sphere', () => {
  it('every faceUvToSphere output has unit length', () => {
    for (const face of FACES) {
      for (const u of grid(32)) {
        for (const v of grid(32)) {
          expect(Math.abs(length(faceUvToSphere(face, u, v)) - 1)).toBeLessThan(1e-12);
        }
      }
    }
  });

  it('cube corners map to normalized corners', () => {
    const s = cubeToSphere(vec3(1, 1, 1));
    expect(distance(s, normalize(vec3(1, 1, 1)))).toBeLessThan(1e-12);
  });

  it('seams are continuous: shared cube edges map to the same sphere points', () => {
    // Collect sphere points along every face edge; each must coincide with a point from
    // a different face's edge (the neighbor), since both come from the same cube edge point.
    const edgePoints: { face: Face; p: Vec3 }[] = [];
    for (const face of FACES) {
      for (const t of grid(16)) {
        for (const [u, v] of [
          [t, -1],
          [t, 1],
          [-1, t],
          [1, t],
        ] as const) {
          edgePoints.push({ face, p: faceUvToSphere(face, u, v) });
        }
      }
    }
    for (const { face, p } of edgePoints) {
      const match = edgePoints.some((o) => o.face !== face && distance(o.p, p) < 1e-14);
      expect(match).toBe(true);
    }
  });

  it('spherified mapping has much more uniform cell areas than plain normalization', () => {
    const spherified = areaRatio((u, v) => faceUvToSphere(Face.PZ, u, v), 16);
    const normalized = areaRatio((u, v) => normalize(faceUvToCube(Face.PZ, u, v)), 16);
    expect(spherified).toBeLessThan(1.5);
    expect(normalized).toBeGreaterThan(3);
  });
});

describe('sphere -> face uv (inverse)', () => {
  it('round-trips uv -> sphere -> uv on a grid including edges and corners', () => {
    let worst = 0;
    for (const face of FACES) {
      for (const u of grid(40)) {
        for (const v of grid(40)) {
          const p = faceUvToSphere(face, u, v);
          const back = sphereToFaceUv(p);
          if (back.face === face) {
            worst = Math.max(worst, Math.abs(back.u - u), Math.abs(back.v - v));
          } else {
            // On an exact edge/corner the neighbor face may be chosen; the 3D point must agree.
            expect(Math.max(Math.abs(u), Math.abs(v))).toBe(1);
          }
          const p2 = faceUvToSphere(back.face, back.u, back.v);
          fastExpect(distance(p, p2)).toBeLessThan(1e-12);
        }
      }
    }
    expect(worst).toBeLessThan(1e-12);
  });

  it('round-trips just inside edges and corners', () => {
    const near = [-1, -1 + 1e-7, -0.999, 0, 0.999, 1 - 1e-7, 1];
    for (const face of FACES) {
      for (const u of near) {
        for (const v of near) {
          const back = sphereToFaceUv(faceUvToSphere(face, u, v));
          if (Math.abs(u) < 1 && Math.abs(v) < 1) {
            expect(back.face).toBe(face);
            expect(Math.abs(back.u - u)).toBeLessThan(1e-12);
            expect(Math.abs(back.v - v)).toBeLessThan(1e-12);
          }
        }
      }
    }
  });

  it('round-trips random sphere directions sphere -> uv -> sphere', () => {
    // Deterministic lattice of directions (no Math.random).
    for (let i = 0; i < 500; i++) {
      const lat = Math.asin(-1 + (2 * (i + 0.5)) / 500);
      const lon = i * 2.399963229728653; // golden angle
      const p = latLonToVec3(lat, lon);
      const { face, u, v } = sphereToFaceUv(p);
      expect(Math.abs(u)).toBeLessThanOrEqual(1);
      expect(Math.abs(v)).toBeLessThanOrEqual(1);
      expect(distance(faceUvToSphere(face, u, v), p)).toBeLessThan(1e-12);
    }
  });
});

describe('lat/lon', () => {
  it('follows the documented conventions', () => {
    const at = (lat: number, lon: number) => latLonToVec3(lat, lon);
    expect(distance(at(0, 0), vec3(0, 0, 1))).toBeLessThan(1e-15);
    expect(distance(at(0, Math.PI / 2), vec3(1, 0, 0))).toBeLessThan(1e-15);
    expect(distance(at(Math.PI / 2, 0), vec3(0, 1, 0))).toBeLessThan(1e-15);
    expect(distance(at(-Math.PI / 2, 1), vec3(0, -1, 0))).toBeLessThan(1e-15);
  });

  it('round-trips away from the poles', () => {
    for (let lat = -1.5; lat <= 1.5; lat += 0.1) {
      for (let lon = -3.1; lon <= 3.1; lon += 0.1) {
        const back = vec3ToLatLon(latLonToVec3(lat, lon));
        expect(back.lat).toBeCloseTo(lat, 12);
        expect(back.lon).toBeCloseTo(lon, 12);
      }
    }
  });

  it('handles the poles without NaN', () => {
    expect(vec3ToLatLon(vec3(0, 1, 0))).toEqual({ lat: Math.PI / 2, lon: 0 });
    expect(vec3ToLatLon(vec3(0, -2, 0))).toEqual({ lat: -Math.PI / 2, lon: 0 });
    const p = vec3ToLatLon(latLonToVec3(Math.PI / 2, 1.2));
    expect(Number.isNaN(p.lat) || Number.isNaN(p.lon)).toBe(false);
    expect(p.lat).toBeCloseTo(Math.PI / 2, 12);
  });

  it('does not depend on vector length', () => {
    const a = vec3ToLatLon(vec3(1, 2, 3));
    const b = vec3ToLatLon(vec3(10, 20, 30));
    expect(a.lat).toBeCloseTo(b.lat, 14);
    expect(a.lon).toBeCloseTo(b.lon, 14);
  });
});

describe('localEastNorth (M3-18)', () => {
  const b = new Float64Array(6);
  const e = (): Vec3 => vec3(b[0] as number, b[1] as number, b[2] as number);
  const n = (): Vec3 => vec3(b[3] as number, b[4] as number, b[5] as number);

  it('is orthonormal, tangent, east toward +lon and north toward +lat in both hemispheres', () => {
    const h = 1e-6;
    for (const latDeg of [-89.9, -75, -60, -50, -45, -20, 0, 20, 45, 50, 60, 75, 89.9]) {
      for (const lonDeg of [-170, -90, -30, 0, 45, 120, 180]) {
        const lat = (latDeg * Math.PI) / 180;
        const lon = (lonDeg * Math.PI) / 180;
        const p = latLonToVec3(lat, lon);
        localEastNorth(p.x, p.y, p.z, b);
        expect(length(e())).toBeCloseTo(1, 12);
        expect(length(n())).toBeCloseTo(1, 12);
        expect(dot(e(), n())).toBeCloseTo(0, 12);
        expect(dot(e(), p)).toBeCloseTo(0, 12);
        expect(dot(n(), p)).toBeCloseTo(0, 12);
        // Right-handed: east x north = up (the outward normal).
        expect(distance(cross(e(), n()), p)).toBeLessThan(1e-12);
        // Finite differences of the lat / lon parametrisation.
        const dLat = normalize(
          vec3(
            latLonToVec3(lat + h, lon).x - p.x,
            latLonToVec3(lat + h, lon).y - p.y,
            latLonToVec3(lat + h, lon).z - p.z,
          ),
        );
        const dLon = normalize(
          vec3(
            latLonToVec3(lat, lon + h).x - p.x,
            latLonToVec3(lat, lon + h).y - p.y,
            latLonToVec3(lat, lon + h).z - p.z,
          ),
        );
        expect(dot(n(), dLat)).toBeGreaterThan(1 - 1e-6);
        expect(dot(e(), dLon)).toBeGreaterThan(1 - 1e-6);
      }
    }
  });

  it('gives a finite orthonormal tangent basis at the poles', () => {
    for (const y of [1, -1]) {
      localEastNorth(0, y, 0, b);
      expect(length(e())).toBeCloseTo(1, 15);
      expect(length(n())).toBeCloseTo(1, 15);
      expect(dot(e(), n())).toBe(0);
      expect(b[4]).toBe(0);
      expect(b[1]).toBe(0);
    }
  });
});
