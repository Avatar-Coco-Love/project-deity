import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MIN_DISTANCE_FACTOR, OrbitCamera } from '../../src/render/orbitCamera';
import {
  LOD_CACHE_CAPACITY,
  LOD_CHUNK_RESOLUTION,
  LOD_GROUND_MAX_LEAVES,
  LOD_MAX_LEAVES,
  LOD_MORPH_MAX_PER_FRAME,
  LOD_TRIANGLES_PER_CHUNK,
  TERRAIN_DRAW_CALL_BUDGET,
  TERRAIN_TRIANGLE_BUDGET,
  createPlanetLod,
  skirtDepthForLod,
  terrainLeafCap,
} from '../../src/render/planetLod';
import { chunkKey, type ChunkId } from '../../src/shared/chunk';
import { createRng } from '../../src/shared/rng';
import type { ChunkBuilder } from '../../src/world/chunkBuilder';
import { buildChunkMesh, chunkPartIndexRange } from '../../src/world/faceMesh';
import { nodeBounds } from '../../src/world/quadtree';
import { createPlanetUniforms, createTerrainMaterial } from '../../src/render/planetMaterials';
import { evalGlsl } from './glslEval';

const BASE_FOV = 50;

/** Camera with the scene's FOV rules (horizontal FOV >= 50 degrees on portrait). */
function makeCamera(aspect: number): THREE.PerspectiveCamera {
  const fov =
    aspect >= 1
      ? BASE_FOV
      : THREE.MathUtils.radToDeg(
          2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2)) / aspect),
        );
  return new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
}

/**
 * Draw calls (`meshes`: one per whole mesh, one per geometry group of a mesh drawn in parts) and
 * triangles the renderer would see (before its frustum culling).
 */
function drawStats(group: THREE.Group): { meshes: number; triangles: number } {
  let meshes = 0;
  let triangles = 0;
  for (const child of group.children) {
    if (!(child instanceof THREE.Mesh) || !child.visible) continue;
    const geometry = child.geometry as THREE.BufferGeometry;
    if (Array.isArray(child.material)) {
      for (const g of geometry.groups) {
        meshes++;
        triangles += g.count / 3;
      }
    } else {
      meshes++;
      triangles += (geometry.index?.count ?? 0) / 3;
    }
  }
  return { meshes, triangles };
}

describe('planet LOD constants', () => {
  it('fit the triangle and draw-call budgets', () => {
    expect(LOD_TRIANGLES_PER_CHUNK).toBe(2304);
    expect(LOD_MAX_LEAVES * LOD_TRIANGLES_PER_CHUNK).toBeLessThanOrEqual(TERRAIN_TRIANGLE_BUDGET);
    expect(LOD_MAX_LEAVES).toBeLessThanOrEqual(TERRAIN_DRAW_CALL_BUDGET);
  });

  it('skirts get shallower with lod and never exceed 0.05 R', () => {
    let prev = Infinity;
    for (let lod = 0; lod <= 8; lod++) {
      const d = skirtDepthForLod(lod, LOD_CHUNK_RESOLUTION, 1);
      expect(d).toBeGreaterThan(0);
      expect(d).toBeLessThanOrEqual(0.05);
      expect(d).toBeLessThanOrEqual(prev);
      prev = d;
    }
  });
});

describe('createPlanetLod', () => {
  it.each([0.46, 1.6])(
    'stays within budget at every sampled camera state once settled (aspect %s)',
    (aspect) => {
      const camera = makeCamera(aspect);
      const orbit = new OrbitCamera(camera, 1);
      // The app's bounds (sea floor at -oceanRelief, M1-09) and a custom shared material.
      const material = new THREE.MeshBasicMaterial();
      const planet = createPlanetLod({ radius: 1, maxHeight: 0.04, minHeight: -0.04, material });
      expect(planet.material).toBe(material);
      for (const distance of [6, 3, 1.6, 1.2, 1.1, 1.07]) {
        for (const pitch of [-1.2, 0, 0.35, 1.45]) {
          orbit.state = { yaw: pitch * 2, pitch, distance };
          let stats = planet.update(camera, 800);
          for (let i = 0; i < 100 && stats.pending > 0; i++) stats = planet.update(camera, 800);
          const draw = drawStats(planet.object);
          expect(stats.pending).toBe(0);
          expect(draw.meshes).toBe(stats.drawn);
          expect(draw.triangles).toBeLessThanOrEqual(150_000);
          expect(draw.meshes).toBeLessThanOrEqual(150);
          expect(draw.triangles).toBe(stats.drawn * LOD_TRIANGLES_PER_CHUNK);
          for (const child of planet.object.children) {
            expect((child as THREE.Mesh).material).toBe(material);
          }
        }
      }
      planet.dispose();
    },
  );

  it('ground views (M3-06): settled within the camera-dependent leaf cap', () => {
    for (const aspect of [0.46, 1.6]) {
      const camera = makeCamera(aspect);
      const orbit = new OrbitCamera(camera, 1);
      const planet = createPlanetLod({ radius: 1, maxHeight: 0.04, minHeight: -0.04 });
      let lowCaps = 0;
      for (const distance of [1.3, 1.07, 1.03, MIN_DISTANCE_FACTOR]) {
        for (const heading of [0, 1.9, -2.6]) {
          orbit.state = { yaw: 0.4, pitch: 0.3, distance, heading };
          camera.updateMatrixWorld();
          const cap = terrainLeafCap(orbit.groundBlend());
          expect(cap).toBeLessThan(LOD_MAX_LEAVES);
          expect(cap).toBeGreaterThanOrEqual(LOD_GROUND_MAX_LEAVES);
          if (cap === LOD_GROUND_MAX_LEAVES) lowCaps++;
          let stats = planet.update(camera, 800, cap);
          for (let i = 0; i < 100 && stats.pending > 0; i++)
            stats = planet.update(camera, 800, cap);
          const draw = drawStats(planet.object);
          expect(stats.pending).toBe(0);
          expect(draw.meshes).toBeLessThanOrEqual(cap);
          expect(draw.triangles).toBeLessThanOrEqual(cap * LOD_TRIANGLES_PER_CHUNK);
          expect(planet.visibleTriangles(camera)).toBeLessThanOrEqual(draw.triangles);
        }
      }
      expect(lowCaps).toBeGreaterThan(0);
      planet.dispose();
    }
    // Orbit views keep the full cap.
    expect(terrainLeafCap(0)).toBe(LOD_MAX_LEAVES);
    expect(terrainLeafCap(1)).toBe(LOD_GROUND_MAX_LEAVES);
    expect(terrainLeafCap(NaN)).toBe(LOD_MAX_LEAVES);
  });

  it('draws a missing leaf from its ancestor matching index range only (M3-19)', () => {
    const camera = makeCamera(0.5);
    const orbit = new OrbitCamera(camera, 1);
    orbit.state = { yaw: 0.5, pitch: 0.35, distance: 1.5 };
    camera.updateMatrixWorld();
    let wanted: ChunkId[] = [];
    let ready: ChunkId[] = [];
    const build = (id: ChunkId) =>
      buildChunkMesh(id, {
        resolution: LOD_CHUNK_RESOLUTION,
        skirtDepth: skirtDepthForLod(id.lod, LOD_CHUNK_RESOLUTION, 1),
      });
    const builder: ChunkBuilder = {
      setWanted: (ids) => (wanted = [...ids]),
      poll: () => {
        const out = ready.map(build);
        ready = [];
        return out;
      },
      dispose: () => {},
    };
    const material = new THREE.MeshBasicMaterial();
    const planet = createPlanetLod({
      radius: 1,
      maxHeight: 0.04,
      builder,
      material,
      prefetch: false,
    });
    planet.update(camera, 800);
    const leaf = wanted.find((id) => id.lod >= 2 && id.lod <= 5) as ChunkId;
    expect(leaf).toBeDefined();
    ready = wanted.filter((id) => chunkKey(id) !== chunkKey(leaf));
    planet.update(camera, 800);
    let stats = planet.update(camera, 800);
    expect(stats.parts).toBe(1);
    const root = planet.object.getObjectByName(
      `chunk-${chunkKey({ face: leaf.face, lod: 0, x: 0, y: 0 })}`,
    ) as THREE.Mesh;
    expect(root.visible).toBe(true);
    expect(root.material).toEqual([material]);
    const range = chunkPartIndexRange(LOD_CHUNK_RESOLUTION, {
      depth: leaf.lod,
      x: leaf.x,
      y: leaf.y,
    });
    expect(root.geometry.groups).toEqual([
      { start: range?.start, count: range?.count, materialIndex: 0 },
    ]);
    const draw = drawStats(planet.object);
    expect(draw.meshes).toBe(stats.drawn + 1);
    expect(draw.triangles).toBe(stats.drawn * LOD_TRIANGLES_PER_CHUNK + (range?.count ?? 0) / 3);
    // Once the leaf is built, the root is hidden and back to a whole mesh.
    ready = [leaf];
    stats = planet.update(camera, 800);
    expect(stats.parts).toBe(0);
    expect(root.visible).toBe(false);
    expect(root.material).toBe(material);
    expect(root.geometry.groups).toEqual([]);
    planet.dispose();
  });

  it('snaps edges onto coarser neighbours (M3-21) without changing triangles or draw calls', () => {
    const camera = makeCamera(1.6);
    const orbit = new OrbitCamera(camera, 1);
    const heightFn = (x: number, y: number, z: number): number =>
      0.01 * Math.sin(40 * x + 3 * y) * Math.cos(37 * z - 2 * x);
    const planet = createPlanetLod({ radius: 1, maxHeight: 0.04, minHeight: -0.04, heightFn });
    const res = LOD_CHUNK_RESOLUTION;
    const last = res - 1;
    /** Boundary vertex indices of a 33 x 33 grid, and its boundary segments. */
    const ring: number[] = [];
    for (let k = 0; k < last; k++)
      ring.push(k, k * res + last, last * res + last - k, (last - k) * res);
    const segs: [number, number][] = ring.map((v, n) => {
      const side = n % 4;
      const k = (n - side) / 4;
      const next = [k + 1, (k + 1) * res + last, last * res + last - k - 1, (last - k - 1) * res][
        side
      ];
      return [v, next as number];
    });
    const at = (a: ArrayLike<number>, v: number): THREE.Vector3 =>
      new THREE.Vector3(a[3 * v] as number, a[3 * v + 1] as number, a[3 * v + 2] as number);
    const settle = (distance: number, pitch: number): number => {
      orbit.state = { yaw: 0.6, pitch, distance };
      let stats = planet.update(camera, 800);
      for (let i = 0; i < 200 && stats.pending > 0; i++) stats = planet.update(camera, 800);
      // Morphs are applied a few chunks per frame (LOD_MORPH_MAX_PER_FRAME).
      for (let i = 0; i < Math.ceil(LOD_MAX_LEAVES / LOD_MORPH_MAX_PER_FRAME); i++) {
        stats = planet.update(camera, 800);
      }
      const draw = drawStats(planet.object);
      expect(draw.meshes).toBe(stats.drawn);
      expect(draw.triangles).toBe(stats.drawn * LOD_TRIANGLES_PER_CHUNK);
      // Fine boundary vertices on a coarser drawn neighbour's border lie on its edge segments.
      const drawn = planet.object.children.filter((c) => c.visible) as THREE.Mesh[];
      let checked = 0;
      const seg = new THREE.Line3();
      const closest = new THREE.Vector3();
      for (const fine of drawn) {
        const fid = fine.userData.id as ChunkId;
        const fb = nodeBounds(fid);
        const fp = fine.geometry.getAttribute('position').array;
        for (const coarse of drawn) {
          const cid = coarse.userData.id as ChunkId;
          if (cid.lod >= fid.lod) continue;
          const cb = nodeBounds(cid);
          const cos = fb.cx * cb.cx + fb.cy * cb.cy + fb.cz * cb.cz;
          if (Math.acos(Math.min(1, cos)) > fb.angle + cb.angle) continue;
          const cp = coarse.geometry.getAttribute('position').array;
          const cell = Math.PI / 2 / 2 ** fid.lod / last;
          for (const v of ring) {
            const p = at(fp, v);
            const dir = p.clone().normalize();
            let bestDir = Infinity;
            let gap = 0;
            for (const [a, b] of segs) {
              const pa = at(cp, a);
              const pb = at(cp, b);
              seg
                .set(pa.clone().normalize(), pb.clone().normalize())
                .closestPointToPoint(dir, true, closest);
              const d = closest.distanceTo(dir);
              if (d < bestDir) {
                bestDir = d;
                seg.set(pa, pb).closestPointToPoint(p, true, closest);
                gap = closest.distanceTo(p);
              }
            }
            if (bestDir > 0.25 * cell) continue;
            checked++;
            expect(gap).toBeLessThan(1e-6);
          }
        }
      }
      return checked;
    };
    // Mixed lods at 1.6R; then all near the surface (different neighbours: morphs replaced).
    expect(settle(1.6, 0.35)).toBeGreaterThan(100);
    expect(settle(1.1, 0.3)).toBeGreaterThan(100);
    planet.dispose();
  });

  it('disposes evicted geometry, bounds live geometry, and frees the material only on dispose', () => {
    const camera = makeCamera(0.5);
    const orbit = new OrbitCamera(camera, 1);
    const planet = createPlanetLod({ radius: 1, maxHeight: 0.04, cacheCapacity: 48 });
    let live = 0;
    let created = 0;
    const tracked = new WeakSet<THREE.BufferGeometry>();
    const track = (): void => {
      for (const child of planet.object.children) {
        const g = (child as THREE.Mesh).geometry;
        if (tracked.has(g)) continue;
        tracked.add(g);
        created++;
        live++;
        g.addEventListener('dispose', () => live--);
      }
    };
    let materialDisposed = false;
    planet.material.addEventListener('dispose', () => (materialDisposed = true));
    const rng = createRng('three-session');
    let s = { yaw: 0, pitch: 0, distance: 3 };
    for (let f = 0; f < 1500; f++) {
      if (rng.next() < 0.02) {
        s = {
          yaw: rng.float(-Math.PI, Math.PI),
          pitch: rng.float(-1.4, 1.4),
          distance: Math.exp(rng.float(Math.log(1.07), Math.log(6))),
        };
      } else {
        s = {
          yaw: s.yaw + rng.float(-0.05, 0.05),
          pitch: s.pitch + rng.float(-0.03, 0.03),
          distance: s.distance * Math.exp(rng.float(-0.05, 0.05)),
        };
      }
      orbit.state = s;
      s = orbit.state;
      planet.update(camera, 800);
      track();
      expect(live).toBe(planet.object.children.length);
      expect(live).toBeLessThanOrEqual(48 + LOD_MAX_LEAVES + 6);
      const draw = drawStats(planet.object);
      expect(draw.triangles).toBeLessThanOrEqual(150_000);
      expect(draw.meshes).toBeLessThanOrEqual(LOD_MAX_LEAVES);
      // Touching parts of one chunk share a group, so there can be fewer draw calls than parts.
      expect(draw.meshes).toBeLessThanOrEqual(planet.stats.drawn + planet.stats.parts);
      expect(draw.meshes).toBeGreaterThanOrEqual(planet.stats.drawn);
    }
    expect(created).toBeGreaterThan(48 * 2);
    expect(materialDisposed).toBe(false);
    planet.dispose();
    expect(live).toBe(0);
    expect(planet.object.children).toHaveLength(0);
    expect(materialDisposed).toBe(true);
    expect(LOD_CACHE_CAPACITY).toBeGreaterThanOrEqual(LOD_MAX_LEAVES);
    // 1,500 frames that really build chunks: ~1.4 s alone, over 5 s seen on a loaded machine.
  }, 30_000);
});

describe('culling bounds under the fog of war (M4-01)', () => {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 100);
  camera.position.set(0, 0, 1.6);
  camera.lookAt(0, 0, 0);
  // High ground and deep sea floor, so that flattening moves chunks by much of their size.
  const make = () =>
    createPlanetLod({
      radius: 1,
      maxHeight: 0.1,
      minHeight: -0.1,
      heightFn: (x, y) => 0.1 * Math.sin(3 * x + 1) * Math.cos(4 * y),
    });
  const build = (planet: ReturnType<typeof make>): THREE.BufferGeometry[] => {
    for (let i = 0; i < 400; i++) {
      planet.update(camera, 800);
      if (planet.stats.pending === 0) break;
    }
    return planet.object.children.map((c) => (c as THREE.Mesh).geometry);
  };
  // The vertex shader's own line for how far a vertex moves.
  const lift = /vFogLift = (\(uPlanetRadius.*);/.exec(
    createTerrainMaterial(createPlanetUniforms(1, { x: 0, y: 0, z: 1 })).vertexShader,
  )?.[1] as string;
  /** Farthest any vertex drawn with `sink` reaches out of the bounds (world units). */
  const outside = (g: THREE.BufferGeometry, sink: number): number => {
    const sphere = g.boundingSphere as THREE.Sphere;
    const position = g.getAttribute('position');
    const skirts = g.getAttribute('skirt');
    const p = new THREE.Vector3();
    let most = -Infinity;
    for (let i = 0; i < position.count; i += 3) {
      const at = p.fromBufferAttribute(position, i).length();
      const moved = evalGlsl(lift, { uPlanetRadius: 1, skirt: skirts.getX(i), at, sink });
      p.multiplyScalar(1 + (moved as number) / at);
      most = Math.max(most, sphere.distanceToPoint(p));
    }
    return most;
  };

  it('hold every chunk as true, half sunk and flat, whenever it was built', () => {
    const early = make();
    build(early);
    early.setFogged(true);
    const late = make();
    late.setFogged(true);
    for (const planet of [early, late]) {
      const chunks = build(planet);
      expect(chunks.length).toBeGreaterThan(6);
      for (const g of chunks) {
        for (const sink of [0, 0.5, 1]) expect(outside(g, sink)).toBeLessThan(1e-6);
      }
      planet.dispose();
    }
  });

  it('are those of the true relief without a fog, which flat ground would leave', () => {
    const planet = make();
    const chunks = build(planet);
    const before = chunks.map((g) => (g.boundingSphere as THREE.Sphere).clone());
    planet.setFogged(true);
    planet.setFogged(false);
    chunks.forEach((g, i) => {
      const now = g.boundingSphere as THREE.Sphere;
      expect(now.center.distanceTo((before[i] as THREE.Sphere).center)).toBeLessThan(1e-3);
      expect(now.radius).toBeCloseTo((before[i] as THREE.Sphere).radius, 3);
      expect(outside(g, 0)).toBeLessThan(1e-3);
    });
    expect(Math.max(...chunks.map((g) => outside(g, 1)))).toBeGreaterThan(0.01);
    planet.dispose();
  });
});
