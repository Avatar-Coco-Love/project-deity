import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SHADOW_TRIANGLES, shadowsLeft } from '../../src/render/shadowFormulas';
import { createShadowLayer } from '../../src/render/shadows';
import {
  InstancePool,
  approach,
  geometryTriangles,
  instanceTriangleBudget,
  planInstanceSources,
} from '../../src/render/instancing';
import { MIN_DISTANCE_FACTOR, OrbitCamera } from '../../src/render/orbitCamera';
import {
  LOD_CHUNK_RESOLUTION,
  LOD_TRIANGLES_PER_CHUNK,
  createPlanetLod,
  skirtDepthForLod,
  terrainLeafCap,
} from '../../src/render/planetLod';
import { createPlanetUniforms } from '../../src/render/planetMaterials';
import {
  FRAME_TRIANGLE_BUDGET,
  VEGETATION_FADE_FAR_M,
  VEGETATION_TRIANGLE_RESERVE,
  createVegetationLayer,
  plantDistanceBound,
} from '../../src/render/vegetation';
import {
  WILDLIFE_TRIANGLE_CAP,
  createWildlifeLayer,
  wildlifeBudget,
} from '../../src/render/wildlife/layer';
import { AMBIENT_TRIANGLES, createAmbientLayer } from '../../src/render/ambient/layer';
import { BUILDING_TRIANGLES, createBuildingLayer } from '../../src/render/buildings';
import { type VillageLayout, layoutVillage } from '../../src/sim/settlements';
import type { EntityId } from '../../src/shared/types';
import { PEOPLE_TRIANGLES, createPeopleLayer, focalPx } from '../../src/render/people/layer';
import { generateGroup } from '../../src/sim/people';
import type { Whereabouts } from '../../src/sim/movement';
import { meadow } from './ambient/helpers';
import type { WildlifeView } from '../../src/sim/wildlife';
import { chunkKey, chunkUvBounds, type ChunkId } from '../../src/shared/chunk';
import { faceUvToSphere, sphereToFaceUv } from '../../src/shared/cubeSphere';
import { localPlane } from '../../src/shared/localPlane';
import { smoothstep } from '../../src/shared/math';
import { PLANET_RADIUS_M } from '../../src/shared/scale';
import { createPlanetGrid } from '../../src/world/planetGrid';
import { createSyncChunkBuilder } from '../../src/world/chunkBuilder';
import { buildChunkMesh, type ChunkMeshData } from '../../src/world/faceMesh';
import { PlantType } from '../../src/world/vegetation/palette';
import type { PlantInstances } from '../../src/world/vegetation/scatter';
import { fastExpect } from '../support/fastExpect';
import { Act, Block } from '../../src/sim/daily';

/** Out in the open, with nothing on their mind. */
const AT_EASE = {
  indoors: false,
  doing: { act: Act.Stroll, block: Block.Free, why: null },
  needs: [0, 0, 0, 0, 0],
  thought: null,
} as const;

const BASE_FOV = 50;

/** Where the middle of the picture meets the planet. */
function lookedAt(camera: THREE.Camera): THREE.Vector3 {
  const ray = new THREE.Ray(camera.position.clone(), camera.getWorldDirection(new THREE.Vector3()));
  const at = new THREE.Vector3();
  return ray.intersectSphere(new THREE.Sphere(undefined, 1), at) ?? camera.position.clone();
}

/** 68 large groups, four of every species, within ~600 m of a direction: far more than live there. */
function crowdAt(d: { x: number; y: number; z: number }): WildlifeView {
  const n = 68;
  const positions = new Float32Array(3 * n);
  const headings = new Float32Array(3 * n);
  const up = new THREE.Vector3(d.x, d.y, d.z).normalize();
  const east = new THREE.Vector3(0, 1, 0).cross(up).normalize();
  const north = up.clone().cross(east);
  for (let i = 0; i < n; i++) {
    const r = (75 * Math.sqrt(i)) / PLANET_RADIUS_M;
    const p = up.clone().addScaledVector(east, r * Math.cos(2.4 * i));
    p.addScaledVector(north, r * Math.sin(2.4 * i)).normalize();
    positions.set([p.x, p.y, p.z], 3 * i);
    headings.set([north.x, north.y, north.z], 3 * i);
  }
  const herds = {
    count: n,
    ids: Int32Array.from({ length: n }, (_, i) => i + 1),
    species: Uint8Array.from({ length: n }, (_, i) => i % 17),
    sizes: new Float32Array(n).fill(500),
    positions,
    headings,
    states: new Uint8Array(n),
  };
  const snapshot = { step: 1, tick: 100, populations: new Float32Array(0), herds };
  return { grid: createPlanetGrid(2), previous: snapshot, current: snapshot };
}

const TOWNSFOLK = generateGroup({ seed: 5, tick: 0, size: 150 }).people;
/** 150 people, half of them walking, within ~60 m of a direction. */
function villageAt(d: { x: number; y: number; z: number }): readonly Whereabouts[] {
  const { at } = localPlane(new THREE.Vector3(d.x, d.y, d.z).normalize());
  return TOWNSFOLK.persons.map(({ id }, i) => {
    const place = (k: number) =>
      at(5 * Math.sqrt(k) * Math.cos(2.4 * k), 5 * Math.sqrt(k) * Math.sin(2.4 * k));
    const path = i % 2 === 0 ? [place(i)] : [place(i), place(i + 9)];
    return { id, walk: { path, startTick: 95, speed: 1.2 }, faces: null, ...AT_EASE };
  });
}

/** The largest village there is. */
function townAt(d: { x: number; y: number; z: number }): VillageLayout {
  return layoutVillage({
    world: { standingWaterAt: () => 'none', elevationM: () => 0 },
    settlement: 1 as EntityId,
    home: { x: d.x, y: d.y, z: d.z },
    houses: Array.from({ length: 14 }, (_, i) => (i + 1) as EntityId),
  });
}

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
 * Synthetic dense plants (worse than any real chunk): every lattice cell of a lod-6 chunk holds a
 * plant (trees, shrubs, grass in turn; 256), every cell of a lod-5 chunk a tree (1,024).
 */
function syntheticPlants(id: ChunkId): PlantInstances | undefined {
  if (id.lod < 5) return undefined;
  const per = 1024 >> id.lod;
  const { uMin, uMax, vMin, vMax } = chunkUvBounds(id);
  const n = per * per;
  const positions = new Float32Array(3 * n);
  const attributes = new Uint8Array(4 * n);
  const kinds = [PlantType.BroadleafTree, PlantType.Shrub, PlantType.Grass];
  for (let j = 0; j < per; j++) {
    for (let i = 0; i < per; i++) {
      const k = j * per + i;
      const d = faceUvToSphere(
        id.face,
        uMin + ((uMax - uMin) * (i + 0.5)) / per,
        vMin + ((vMax - vMin) * (j + 0.5)) / per,
      );
      positions.set([d.x, d.y, d.z], 3 * k);
      attributes.set([id.lod === 6 ? (kinds[k % 3] as number) : PlantType.Conifer, k, k, k], 4 * k);
    }
  }
  return { count: n, positions, attributes, cells: new Uint32Array(n) };
}

function buildWithPlants(id: ChunkId): ChunkMeshData {
  const mesh = buildChunkMesh(id, {
    resolution: LOD_CHUNK_RESOLUTION,
    skirtDepth: skirtDepthForLod(id.lod, LOD_CHUNK_RESOLUTION, 1),
  });
  const plants = syntheticPlants(id);
  return plants ? { ...mesh, plants } : mesh;
}

describe('InstancePool', () => {
  it('grows, keeps what was written, and draws only the filled range', () => {
    const base = new THREE.BufferGeometry();
    base.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9 * 3), 3));
    base.setIndex([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(geometryTriangles(base)).toBe(3);
    const pool = new InstancePool({
      name: 'test',
      geometry: base,
      material: new THREE.MeshBasicMaterial(),
      attributes: [
        { name: 'iPos', itemSize: 3, type: 'float32' },
        { name: 'iTag', itemSize: 1, type: 'uint8' },
      ],
      capacity: 2,
    });
    let disposed = 0;
    const geometryBefore = pool.mesh.geometry;
    geometryBefore.addEventListener('dispose', () => disposed++);
    pool.begin();
    const a = pool.reserve(2);
    (pool.array('iTag') as Uint8Array).set([7, 8], a);
    const b = pool.reserve(3);
    expect(b).toBe(2);
    expect(pool.capacity).toBe(8);
    expect(disposed).toBe(1);
    (pool.array('iTag') as Uint8Array).set([9, 10, 11], b);
    pool.end();
    expect(pool.count).toBe(5);
    expect(pool.triangles).toBe(15);
    expect(Array.from((pool.array('iTag') as Uint8Array).subarray(0, 5))).toEqual([
      7, 8, 9, 10, 11,
    ]);
    const g = pool.mesh.geometry as THREE.InstancedBufferGeometry;
    expect(g.instanceCount).toBe(5);
    expect(g.index).toBe(base.index);
    expect((g.getAttribute('iPos') as THREE.InstancedBufferAttribute).updateRanges).toEqual([
      { start: 0, count: 15 },
    ]);
    expect(pool.mesh.visible).toBe(true);
    expect(pool.mesh.frustumCulled).toBe(false);
    pool.begin();
    pool.end();
    expect(pool.count).toBe(0);
    expect(pool.mesh.visible).toBe(false);
    expect(() => pool.array('nope')).toThrow();
    pool.dispose();
  });
});

describe('instance budget', () => {
  it('splits the frame budget: what the terrain and the reserve leave, capped', () => {
    const o = { total: 150_000, reserve: 2_000, cap: 90_000 };
    expect(instanceTriangleBudget(0, o)).toBe(90_000);
    expect(instanceTriangleBudget(100_000, o)).toBe(48_000);
    expect(instanceTriangleBudget(147_456, o)).toBe(544);
    expect(instanceTriangleBudget(148_500, o)).toBe(0);
    expect(instanceTriangleBudget(200_000, o)).toBe(0);
  });

  it('plans nearest sources first, per-pool distances, and reports where the budget cut', () => {
    const sources = [
      { distance: 1, counts: [10, 10, 10] },
      { distance: 2, counts: [10, 0, 10] },
      { distance: 5, counts: [10, 10, 10] },
      { distance: 9, counts: [10, 10, 10] },
    ];
    const tris = [10, 5, 2];
    // Grass only nearer than 3, shrubs nearer than 6, trees nearer than 10.
    const far = [10, 6, 3];
    const all = planInstanceSources(sources, tris, far, 1e9);
    expect(all.include).toEqual([
      [true, true, true],
      [true, false, true],
      [true, true, false],
      [true, false, false],
    ]);
    expect(all.triangles).toBe(170 + 120 + 150 + 100);
    expect(all.cut).toEqual([Infinity, Infinity, Infinity]);
    const cut = planInstanceSources(sources, tris, far, 300);
    expect(cut.include.map((r) => r.some(Boolean))).toEqual([true, true, false, false]);
    expect(cut.triangles).toBe(290);
    expect(cut.cut).toEqual([5, 5, Infinity]);
  });

  it('approaches a target independently of the frame rate', () => {
    let a = 10;
    for (let i = 0; i < 10; i++) a = approach(a, 0, 0.01, 0.1);
    expect(a).toBeCloseTo(approach(10, 0, 0.1, 0.1), 9);
    expect(approach(NaN, 3, 0.1, 1)).toBe(3);
  });
});

describe('vegetation layer', () => {
  /** Settles the LOD and the vegetation for a camera state; returns what three.js would draw. */
  function settle(
    planet: ReturnType<typeof createPlanetLod>,
    layer: ReturnType<typeof createVegetationLayer>,
    camera: THREE.PerspectiveCamera,
    t0: number,
    leafCap?: number,
    wildlife?: ReturnType<typeof createWildlifeLayer>,
    ambient?: ReturnType<typeof createAmbientLayer>,
    people?: ReturnType<typeof createPeopleLayer>,
    buildings?: ReturnType<typeof createBuildingLayer>,
    shadows?: ReturnType<typeof createShadowLayer>,
    {
      frames = 12,
      dt = 0.25,
      home = lookedAt(camera),
    }: { readonly frames?: number; readonly dt?: number; readonly home?: THREE.Vector3 } = {},
  ): {
    terrain: number;
    plants: number;
    animals: number;
    ambience: number;
    people: number;
    buildings: number;
    shade: number;
    calls: number;
    instances: number;
  } {
    let stats = planet.update(camera, 800, leafCap);
    for (let i = 0; i < 100 && stats.pending > 0; i++) stats = planet.update(camera, 800, leafCap);
    camera.updateMatrixWorld();
    let terrain = 0;
    const crowd = wildlife && crowdAt(home.clone());
    const village = people && villageAt(home.clone());
    // A few frames so the fade distances follow the budget (the plan never depends on them).
    for (let f = 0; f < frames; f++) {
      terrain = planet.visibleTriangles(camera);
      ambient?.update({
        camera,
        height: 800,
        rangeM: camera.position.distanceTo(lookedAt(camera)) * PLANET_RADIUS_M,
        dt,
        paused: false,
        yearFraction: 0.25,
        moment: { sun: 0.8, precipitationMm: 0, snow: 0, windMps: 3, airC: 20 },
        wind: new THREE.Vector3(),
        show: true,
      });
      let used = terrain + (ambient?.reservedTriangles ?? 0);
      if (buildings && village) {
        const from = home.clone().normalize();
        if (f === 0) buildings.setVillages([townAt(from)]);
        buildings.update({
          camera,
          focal: focalPx(camera, 800),
          width: 800 * camera.aspect,
          height: 800,
          nowS: t0,
          budget: FRAME_TRIANGLE_BUDGET - VEGETATION_TRIANGLE_RESERVE - used - PEOPLE_TRIANGLES,
          show: true,
        });
        used += buildings.reservedTriangles;
      }
      if (people && village) {
        people.update({
          camera,
          width: 800 * camera.aspect,
          height: 800,
          people: TOWNSFOLK,
          whereabouts: village,
          renderTick: 100 + f,
          dt,
          budget: FRAME_TRIANGLE_BUDGET - VEGETATION_TRIANGLE_RESERVE - used,
          show: true,
        });
        used += people.reservedTriangles;
      }
      if (wildlife && crowd) {
        wildlife.update({
          camera,
          width: 800 * camera.aspect,
          height: 800,
          view: crowd,
          renderTick: 100,
          nowS: t0 + f * dt,
          dt,
          budget: wildlifeBudget(FRAME_TRIANGLE_BUDGET, VEGETATION_TRIANGLE_RESERVE, used),
          ground: 0,
          show: 'all',
        });
      }
      const animals = wildlife?.reservedTriangles ?? 0;
      layer.update(camera, planet.drawnKeys, used + animals, t0 + f * dt);
      const target = lookedAt(camera);
      shadows?.update({
        target,
        // The ray to the target can miss the sphere, high up.
        rangeM:
          Math.max(camera.position.distanceTo(target), camera.position.length() - 1) *
          PLANET_RADIUS_M,
        show: true,
        camera: camera.position,
        dt,
        left: () =>
          shadowsLeft({
            budget: FRAME_TRIANGLE_BUDGET,
            reserve: VEGETATION_TRIANGLE_RESERVE,
            drawn: [
              terrain,
              ambient?.stats.triangles ?? 0,
              buildings?.stats.triangles ?? 0,
              people?.stats.triangles ?? 0,
              wildlife ? wildlife.stats.triangles + wildlife.stats.dotTriangles : 0,
              layer.stats.planned,
            ],
          }),
      });
      planet.setPlantChunks(layer.treeChunks);
    }
    const drawn = (pools: readonly THREE.Object3D[]): number =>
      pools.reduce((s, m) => {
        const g = (m as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
        return s + (m.visible ? g.instanceCount * geometryTriangles(g) : 0);
      }, 0);
    const plants = drawn(layer.object.children);
    const animals = drawn(wildlife?.object.children.slice(0, 3) ?? []);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    const ambience = ambient ? drawn([ambient.object]) : 0;
    let calls = [
      ...layer.object.children,
      ...(wildlife?.object.children ?? []),
      ...(ambient ? [ambient.object] : []),
      ...(people?.object.children ?? []),
      ...(buildings?.object.children ?? []),
      ...(shadows ? [shadows.object] : []),
    ].filter((m) => m.visible).length;
    calls += shadows?.stats.drawCalls ?? 0;
    for (const child of planet.object.children) {
      const mesh = child as THREE.Mesh;
      if (!mesh.visible || !frustum.intersectsObject(mesh)) continue;
      calls += Array.isArray(mesh.material) ? mesh.geometry.groups.length : 1;
    }
    const s = layer.stats;
    return {
      terrain,
      plants,
      animals,
      ambience,
      people: drawn(people?.object.children ?? []),
      buildings: drawn(buildings?.object.children ?? []),
      shade: (shadows?.stats.triangles ?? 0) + (shadows ? drawn([shadows.object]) : 0),
      calls,
      instances: s.instances[0] + s.instances[1] + s.instances[2],
    };
  }

  type CameraState = { distance: number; pitch: number; heading: number };
  // Orbit states (M3-05: tilted below 1.5R since M3-06) and ground views (M3-06: low ranges,
  // several headings), with the terrain leaf cap the scene uses for the camera.
  const orbitStates: CameraState[] = [6, 3, 1.5, 1.2, 1.1, 1.08, 1.07].flatMap((distance) =>
    [-1.2, 0.35, 1.45].map((pitch) => ({ distance, pitch, heading: 0 })),
  );
  const groundStates: CameraState[] = [
    ...[1.03, 1.015, 1 + 60 / PLANET_RADIUS_M, MIN_DISTANCE_FACTOR],
  ].flatMap((distance) =>
    [0, 2.2, -2.2].flatMap((heading) =>
      [-1.2, 0.35].map((pitch) => ({ distance, pitch, heading })),
    ),
  );

  it.each([
    ['orbit', 0.46, 'low', orbitStates],
    ['orbit', 1.6, 'low', orbitStates],
    ['ground', 0.46, 'low', groundStates],
    ['ground', 1.6, 'low', groundStates],
    // With the shadow map and the blobs (M3-32).
    ['orbit', 1.6, 'high', orbitStates],
    ['ground', 0.46, 'high', groundStates],
    ['ground', 1.6, 'high', groundStates],
  ] as const)(
    'keeps terrain + ambient life + 150 people + animals + plants + shadows within the triangle and draw-call budgets at every sampled %s camera state, aspect %f, quality %s',
    (kind, aspect, quality, states) => {
      let lowest = 0;
      let groundPlants = 0;
      let groundAnimals = 0;
      const camera = makeCamera(aspect);
      const orbit = new OrbitCamera(camera, 1);
      const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
      const layer = createVegetationLayer({ radius: 1, uniforms });
      const plantMaterial = new THREE.MeshBasicMaterial();
      const planet = createPlanetLod({
        radius: 1,
        maxHeight: 0.04,
        minHeight: -0.04,
        builder: createSyncChunkBuilder(buildWithPlants, { maxPerPoll: 64, budgetMs: 1e9 }),
        material: new THREE.MeshBasicMaterial(),
        plantMaterial,
        onChunk: {
          created: (key, data, mesh) => layer.chunkCreated(key, data, mesh),
          disposed: (key, mesh) => layer.chunkDisposed(key, mesh),
        },
      });
      const wildlife = createWildlifeLayer({
        radius: 1,
        uniforms,
        surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
        surfaceHeight: () => 0,
      });
      const ambient = createAmbientLayer({
        radius: 1,
        seed: 'deity',
        uniforms,
        surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
        surfaceHeight: () => 0,
      });
      ambient.setWorld(meadow());
      const people = createPeopleLayer({
        radius: 1,
        uniforms,
        surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
        surfaceHeight: () => 0,
      });
      const buildings = createBuildingLayer({
        radius: 1,
        uniforms,
        surfaceAt: (x, y, z, season, rise, out) => planet.surfaceAt(x, y, z, season, rise, out),
        surfaceHeight: () => 0,
      });
      uniforms.quality.set(quality);
      const shadows = createShadowLayer({
        radius: 1,
        uniforms,
        casters: () => [buildings, people, wildlife, layer].flatMap((l) => l.casters),
      });
      let groundShade = 0;
      let groundPeople = 0;
      let groundAmbience = 0;
      let t = 0;
      for (const { distance, pitch, heading } of states) {
        orbit.state = { yaw: pitch * 2, pitch, distance, heading };
        const cap = terrainLeafCap(orbit.groundBlend());
        if (distance >= 1.5) expect(cap).toBe(64);
        const sun = lookedAt(camera)
          .normalize()
          .add(new THREE.Vector3(0.4, 0, 0.3))
          .normalize();
        uniforms.setSunDirection(sun);
        const others = [wildlife, ambient, people, buildings, shadows] as const;
        const d = settle(planet, layer, camera, t, cap, ...others);
        t += 10;
        expect(
          d.terrain +
            d.ambience +
            d.buildings +
            d.people +
            d.animals +
            d.plants +
            d.shade +
            VEGETATION_TRIANGLE_RESERVE,
        ).toBeLessThanOrEqual(FRAME_TRIANGLE_BUDGET);
        // Ambient life keeps to its share, and from orbit costs and takes nothing.
        expect(d.ambience).toBeLessThanOrEqual(ambient.reservedTriangles);
        if (distance >= 1.1) expect(ambient.reservedTriangles).toBe(0);
        // So do the shadows, which are only there up close and in quality `high`.
        const shaded = quality === 'high' && distance === MIN_DISTANCE_FACTOR;
        if (quality === 'low' || distance >= 1.07) expect(d.shade).toBe(0);
        // There is always something left for them, also in a thick wood beside a town.
        if (shaded) expect(d.shade).toBeGreaterThan(0.6 * SHADOW_TRIANGLES);
        expect(d.shade).toBeLessThanOrEqual(SHADOW_TRIANGLES);
        // So do the buildings and the people.
        expect(d.buildings).toBeLessThanOrEqual(buildings.reservedTriangles);
        expect(d.buildings).toBeLessThanOrEqual(BUILDING_TRIANGLES);
        if (distance >= 1.5) expect(buildings.reservedTriangles).toBe(0);
        if (distance === MIN_DISTANCE_FACTOR) expect(d.buildings).toBeGreaterThan(4000);
        expect(d.people).toBeLessThanOrEqual(people.reservedTriangles);
        if (distance >= 1.5) expect(people.reservedTriangles).toBe(0);
        if (distance === MIN_DISTANCE_FACTOR)
          expect(people.reservedTriangles).toBe(PEOPLE_TRIANGLES);
        expect(d.animals).toBeLessThanOrEqual(WILDLIFE_TRIANGLE_CAP);
        expect(wildlife.stats.dotTriangles).toBeLessThanOrEqual(2 * 68);
        // The terrain stays within its share; the rest is the vegetation's.
        expect(d.terrain).toBeLessThanOrEqual(cap * LOD_TRIANGLES_PER_CHUNK);
        expect(layer.stats.budget).toBeGreaterThanOrEqual(
          Math.min(
            90_000,
            FRAME_TRIANGLE_BUDGET -
              VEGETATION_TRIANGLE_RESERVE -
              WILDLIFE_TRIANGLE_CAP -
              AMBIENT_TRIANGLES -
              PEOPLE_TRIANGLES -
              BUILDING_TRIANGLES -
              cap * LOD_TRIANGLES_PER_CHUNK,
          ),
        );
        expect(d.plants).toBe(layer.stats.triangles);
        expect(d.calls).toBeLessThanOrEqual(150 - 6);
        if (distance >= 1.5) expect(d.instances).toBe(0);
        if (distance === 1.07) lowest += d.instances;
        if (distance < 1.05) {
          groundPlants += d.instances;
          groundAnimals += d.animals;
          groundAmbience += d.ambience;
          groundPeople += d.people;
          groundShade += d.shade;
        }
        // Tree chunks use the plant variant of the terrain material, whole chunks only.
        for (const key of layer.treeChunks) expect(planet.drawnKeys.has(key)).toBe(true);
        // Exactly those (the layer refills its set in place: the LOD keeps its own copy).
        for (const child of planet.object.children) {
          const mesh = child as THREE.Mesh;
          const key = mesh.name.slice('chunk-'.length);
          if (Array.isArray(mesh.material)) continue;
          fastExpect(mesh.material === plantMaterial).toBe(layer.treeChunks.has(key));
        }
      }
      shadows.dispose();
      layer.dispose();
      wildlife.dispose();
      ambient.dispose();
      people.dispose();
      buildings.dispose();
      planet.dispose();
      // Plants are drawn near the ground (the dense synthetic forest fills the budget there).
      if (kind === 'orbit') expect(lowest).toBeGreaterThan(500);
      else {
        expect(groundAnimals).toBeGreaterThan(10_000);
        expect(groundAmbience).toBeGreaterThan(200);
        expect(groundPeople).toBeGreaterThan(5000);
        expect(groundPlants).toBeGreaterThan(500);
        if (quality === 'high') expect(groundShade).toBeGreaterThan(10_000);
      }
    },
  );

  it.each([
    ['a town in a wood', 0.46],
    ['a town in a wood', 2.1],
    ['a wood', 0.46],
    ['a wood', 2.1],
  ] as const)(
    'no shadow switches while the camera turns, zooms or moves over %s, aspect %f (M3-32)',
    (place, aspect) => {
      const camera = makeCamera(aspect);
      const orbit = new OrbitCamera(camera, 1);
      const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
      uniforms.quality.set('high');
      const layer = createVegetationLayer({ radius: 1, uniforms });
      const planet = createPlanetLod({
        ...{ radius: 1, maxHeight: 0.04, minHeight: -0.04 },
        builder: createSyncChunkBuilder(buildWithPlants, { maxPerPoll: 64, budgetMs: 1e9 }),
        material: new THREE.MeshBasicMaterial(),
        onChunk: {
          created: (key, data, mesh) => layer.chunkCreated(key, data, mesh),
          disposed: (key, mesh) => layer.chunkDisposed(key, mesh),
        },
      });
      const surface = {
        ...{ radius: 1, uniforms, surfaceHeight: () => 0 },
        surfaceAt: ((x, y, z, season, rise, out) =>
          planet.surfaceAt(x, y, z, season, rise, out)) as typeof planet.surfaceAt,
      };
      const town = place === 'a town in a wood';
      const wildlife = town ? createWildlifeLayer(surface) : undefined;
      const ambient = createAmbientLayer({ ...surface, seed: 'deity' });
      ambient.setWorld(meadow());
      const people = town ? createPeopleLayer(surface) : undefined;
      const buildings = town ? createBuildingLayer(surface) : undefined;
      const shadows = createShadowLayer({
        ...{ radius: 1, uniforms },
        casters: () => [buildings, people, wildlife, layer].flatMap((l) => l?.casters ?? []),
      });
      const [yaw, pitch] = [0.6, 0.05];
      const look = (rangeM: number, heading: number, eastM = 0): void => {
        orbit.state = {
          ...{ yaw: yaw + eastM / PLANET_RADIUS_M, pitch, heading },
          distance: 1 + rangeM / PLANET_RADIUS_M,
        };
      };
      look(110, 0);
      const home = lookedAt(camera);
      const sun = home
        .clone()
        .normalize()
        .add(new THREE.Vector3(0.4, 0, 0.3))
        .normalize();
      uniforms.setSunDirection(sun);
      // Things on the ground, up to 200 m from the town.
      const east = new THREE.Vector3(home.z, 0, -home.x).normalize();
      const north = home.clone().normalize().cross(east);
      const things = Array.from({ length: 600 }, (_, i) =>
        home
          .clone()
          .addScaledVector(east, (Math.cos(2.4 * i) * i) / 3 / PLANET_RADIUS_M)
          .addScaledVector(north, (Math.sin(2.4 * i) * i) / 3 / PLANET_RADIUS_M),
      );
      const blobFade = ((shadows.object as THREE.Mesh).material as THREE.ShaderMaterial).uniforms
        .uBlob?.value as THREE.Vector2;
      /** How much of a shadow and of a blob each of them has. */
      const weights = (): number[] => {
        const { uShadow, uShadowAt } = uniforms.values;
        const { y: near, z: far } = uShadow.value;
        return things.flatMap((p) => {
          const away = PLANET_RADIUS_M * p.distanceTo(uShadowAt.value);
          const inMap = 1 - smoothstep(near, far, away);
          return [inMap, (1 - inMap) * (1 - smoothstep(blobFade.x, blobFade.y, away))];
        });
      };
      let t = 0;
      const frame = (frames = 1): void => {
        const cap = terrainLeafCap(orbit.groundBlend());
        const others = [wildlife, ambient, people, buildings, shadows] as const;
        const d = settle(planet, layer, camera, (t += 0.02), cap, ...others, {
          ...{ frames, dt: 1 / 60, home },
        });
        const { terrain, ambience, animals, plants, shade } = d;
        const drawn = terrain + ambience + d.buildings + d.people + animals + plants + shade;
        expect(drawn + VEGETATION_TRIANGLE_RESERVE).toBeLessThanOrEqual(FRAME_TRIANGLE_BUDGET);
        expect(shade).toBeGreaterThan(300);
      };
      const paths: Record<string, [number, (i: number) => void]> = {
        turn: [240, (i) => look(110, (2 * Math.PI * i) / 240)],
        zoom: [200, (i) => look(110 + 90 * Math.sin((2 * Math.PI * i) / 200), 0)],
        move: [300, (i) => look(110, 0, 0.3 * i)],
      };
      for (const [name, [count, to]] of Object.entries(paths)) {
        to(0);
        frame(200);
        let last = weights();
        let [most, reach] = [0, shadows.stats.reachM];
        let step = 0;
        for (let i = 1; i <= count; i++) {
          to(i);
          frame();
          const now = weights();
          now.forEach((w, k) => (most = Math.max(most, Math.abs(w - (last[k] as number)))));
          step = Math.max(step, Math.abs(shadows.stats.reachM - reach));
          [last, reach] = [now, shadows.stats.reachM];
          // The nearest have their real shadow all the time.
          expect(uniforms.values.uShadow.value.y).toBeGreaterThan(10);
        }
        expect(step, name).toBeLessThan(1);
        expect(most, name).toBeLessThan(0.12);
      }
      shadows.dispose();
      layer.dispose();
      wildlife?.dispose();
      ambient.dispose();
      people?.dispose();
      buildings?.dispose();
      planet.dispose();
    },
    60_000,
  );

  it.each([1.6, 2.1])(
    'plants are the same with shadows as without, also where they fill the budget, aspect %f (M3-32)',
    (aspect) => {
      const none = [undefined, undefined, undefined, undefined] as const;
      const run = (quality: 'low' | 'high'): { plants: string[]; cuts: number } => {
        const camera = makeCamera(aspect);
        const orbit = new OrbitCamera(camera, 1);
        const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
        uniforms.quality.set(quality);
        const layer = createVegetationLayer({ radius: 1, uniforms });
        const planet = createPlanetLod({
          ...{ radius: 1, maxHeight: 0.04, minHeight: -0.04 },
          builder: createSyncChunkBuilder(buildWithPlants, { maxPerPoll: 64, budgetMs: 1e9 }),
          material: new THREE.MeshBasicMaterial(),
          onChunk: {
            created: (key, data, mesh) => layer.chunkCreated(key, data, mesh),
            disposed: (key, mesh) => layer.chunkDisposed(key, mesh),
          },
        });
        const shadows = createShadowLayer({ radius: 1, uniforms, casters: () => layer.casters });
        const plants: string[] = [];
        let [cuts, t] = [0, 0];
        // One path over the land, as the ground on screen depends a little on where one comes from.
        for (const rangeM of [110, 180, 60, 300]) {
          for (const heading of [5.4, 3.8, 0.7]) {
            orbit.state = {
              yaw: 0.6,
              pitch: 0.05,
              distance: 1 + rangeM / PLANET_RADIUS_M,
              heading,
            };
            uniforms.setSunDirection(lookedAt(camera).normalize());
            const cap = terrainLeafCap(orbit.groundBlend());
            const d = settle(planet, layer, camera, (t += 10), cap, ...none, shadows);
            const { instances, fadeFarM, cut } = layer.stats;
            plants.push(JSON.stringify([rangeM, heading, instances, fadeFarM, d.plants]));
            if (cut) cuts++;
            expect(d.shade > 0).toBe(quality === 'high');
            expect(
              d.terrain + d.plants + d.shade + VEGETATION_TRIANGLE_RESERVE,
            ).toBeLessThanOrEqual(FRAME_TRIANGLE_BUDGET);
          }
        }
        shadows.dispose();
        layer.dispose();
        planet.dispose();
        return { plants, cuts };
      };
      const low = run('low');
      expect(low.cuts).toBeGreaterThan(3);
      expect(run('high').plants).toEqual(low.plants);
    },
  );

  it('bounds the distance to the plants of a chunk by the camera height above them', () => {
    // The bounding sphere of a big chunk reaches toward the camera; the height term does not.
    expect(plantDistanceBound(0.05, 1.2, 1.0)).toBeCloseTo(0.2, 12);
    expect(plantDistanceBound(0.3, 1.2, 1.0)).toBe(0.3);
    // Plants on high ground are nearer.
    expect(plantDistanceBound(0, 1.2, 1.01)).toBeCloseTo(0.19, 12);
    // A camera below the plants' sphere: only the sphere distance.
    expect(plantDistanceBound(0.01, 0.99, 1.0)).toBe(0.01);
  });

  it('packs nothing for a pool whose fade distance is below the camera height (M3-22)', () => {
    const camera = makeCamera(1.6);
    const orbit = new OrbitCamera(camera, 1);
    const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const layer = createVegetationLayer({ radius: 1, uniforms });
    const plantMaterial = new THREE.MeshBasicMaterial();
    const planet = createPlanetLod({
      radius: 1,
      maxHeight: 0.04,
      minHeight: -0.04,
      builder: createSyncChunkBuilder(buildWithPlants, { maxPerPoll: 64, budgetMs: 1e9 }),
      material: new THREE.MeshBasicMaterial(),
      plantMaterial,
      onChunk: {
        created: (key, data, mesh) => layer.chunkCreated(key, data, mesh),
        disposed: (key, mesh) => layer.chunkDisposed(key, mesh),
      },
    });
    const plantChunks = (): number =>
      planet.object.children.filter((m) => (m as THREE.Mesh).material === plantMaterial).length;
    let t = 0;
    // The synthetic plants stand on the unit sphere: the camera height above them is d - 1.
    for (const distance of [1.25, 1.2, 1.15, 1.12, 1.07, 1.2, 1.07]) {
      // Looking straight down (M3-05 views; the M3-06 tilt is overridden).
      orbit.state = { yaw: 0.7, pitch: 0.35, distance, tilt: 0 };
      const d = settle(planet, layer, camera, t);
      t += 10;
      const s = layer.stats;
      const heightM = (distance - 1) * PLANET_RADIUS_M;
      if (distance >= 1.12) {
        // The budget pulled the tree fade distance below the camera height (the M3-05 left
        // over): every plant would be drawn at size 0, so nothing is packed or drawn.
        expect(s.cut).toBe(true);
        expect(s.fadeFarM[0]).toBeLessThan(heightM);
        expect(s.instances).toEqual([0, 0, 0]);
        expect(s.triangles).toBe(0);
        expect(d.plants).toBe(0);
        for (const m of layer.object.children) expect(m.visible).toBe(false);
        // No tree chunks: the terrain's canopy tint shows everywhere.
        expect(layer.treeChunks.size).toBe(0);
        expect(plantChunks()).toBe(0);
      } else {
        // Near the ground the trees within their fade distance are still drawn.
        expect(s.fadeFarM[0]).toBeGreaterThan(heightM);
        expect(s.instances[0]).toBeGreaterThan(1000);
        expect(layer.treeChunks.size).toBeGreaterThan(0);
        expect(plantChunks()).toBe(layer.treeChunks.size);
        expect(d.plants).toBe(s.triangles);
      }
    }
    layer.dispose();
    planet.dispose();
  });

  it('keeps clearings free of plants, also when one appears under plants already drawn (M4-02)', () => {
    const camera = makeCamera(1.6);
    const orbit = new OrbitCamera(camera, 1);
    orbit.state = { yaw: 0.3, pitch: 0.2, distance: 1.05, tilt: 0 };
    const layer = createVegetationLayer({
      radius: 1,
      uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    });
    const planet = createPlanetLod({
      radius: 1,
      maxHeight: 0.04,
      builder: createSyncChunkBuilder(buildWithPlants, { maxPerPoll: 64, budgetMs: 1e9 }),
      material: new THREE.MeshBasicMaterial(),
      onChunk: {
        created: (key, data, mesh) => layer.chunkCreated(key, data, mesh),
        disposed: (key, mesh) => layer.chunkDisposed(key, mesh),
      },
    });
    const place = lookedAt(camera).normalize();
    const radiusM = 60;
    /** Drawn plants whose `iBorn` never comes: [in the clearing, elsewhere], and the rest inside. */
    const count = (): [number, number, number] => {
      const out: [number, number, number] = [0, 0, 0];
      for (const mesh of layer.object.children) {
        const g = (mesh as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
        const pos = g.getAttribute('iPos').array;
        const born = g.getAttribute('iBorn').array;
        for (let k = 0; k < g.instanceCount; k++) {
          const p = new THREE.Vector3().fromArray(pos, 3 * k).normalize();
          const inside = p.distanceTo(place) * PLANET_RADIUS_M < radiusM;
          const never = (born[k] as number) > 1e8;
          if (never) out[inside ? 0 : 1]++;
          else if (inside) out[2]++;
        }
      }
      return out;
    };
    /** Trees in the clearing that throw shadows (M3-32), seen by a camera that looks elsewhere. */
    const casting = (): number =>
      layer.casters[0]?.gather(place, radiusM, camera.position.clone()) ?? NaN;
    settle(planet, layer, camera, 0);
    expect(casting()).toBeGreaterThan(0);
    const [none, , there] = count();
    expect(none).toBe(0);
    expect(there).toBeGreaterThan(3);
    // A thinned edge takes some of them, always the same.
    layer.setClearings([{ at: place, radiusM: 0, thinM: radiusM }]);
    layer.update(camera, planet.drawnKeys, 0, 20);
    const thinned = count();
    expect(thinned[0]).toBeGreaterThan(0);
    expect(thinned[1]).toBe(0);
    expect(thinned[2]).toBeGreaterThan(0);
    layer.setClearings([{ at: place, radiusM: 0, thinM: radiusM }]);
    layer.update(camera, planet.drawnKeys, 0, 20);
    expect(count()).toEqual(thinned);
    const places = [{ at: place, radiusM }];
    layer.setClearings(places);
    layer.update(camera, planet.drawnKeys, 0, 20);
    expect(layer.stats.repacked).toBe(true);
    const [cleared, elsewhere, left] = count();
    expect(cleared).toBeGreaterThanOrEqual(there);
    expect([elsewhere, left]).toEqual([0, 0]);
    expect(casting()).toBe(0);
    layer.setClearings(places);
    layer.update(camera, planet.drawnKeys, 0, 20);
    expect(layer.stats.repacked).toBe(false);
    layer.dispose();
    planet.dispose();
  });

  it('a tree in the hand is drawn there only, and no chunk is rebuilt for it (M5-59)', () => {
    const camera = makeCamera(1.6);
    const orbit = new OrbitCamera(camera, 1);
    orbit.state = { yaw: 0.3, pitch: 0.2, distance: 1.05, tilt: 0 };
    const place = lookedAt(camera).normalize();
    const { face, u, v } = sphereToFaceUv(place);
    const cellOf = (t: number): number => Math.floor(((t + 1) / 2) * 64);
    const id: ChunkId = { face, lod: 6, x: cellOf(u), y: cellOf(v) };
    const synthetic = syntheticPlants(id) as PlantInstances;
    const cells = Uint32Array.from(synthetic.cells, (_, k) => 5000 + k);
    const layer = createVegetationLayer({
      radius: 1,
      uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
      groundAt: () => 1,
    });
    const key = chunkKey(id);
    const mesh = buildWithPlants(id);
    const chunk = { ...mesh, plants: { ...synthetic, cells } };
    layer.chunkCreated(key, chunk, mesh);
    const [trees, loose] = ['vegetation-tree', 'vegetation-loose'].map(
      (name) => layer.object.children.find((m) => m.name.startsWith(name)) as THREE.Mesh,
    );
    if (!trees || !loose) throw new Error('no pools');
    const update = () => layer.update(camera, new Set([key]), 0, 20);
    const standing = (): number => {
      const g = trees.geometry as THREE.InstancedBufferGeometry;
      const born = g.getAttribute('iBorn').array;
      return Array.from({ length: g.instanceCount }, (_, k) => born[k] as number).filter(
        (b) => b < 1e8,
      ).length;
    };
    const attrs = (): number[] => {
      const g = loose.geometry as THREE.InstancedBufferGeometry;
      return Array.from(g.getAttribute('iAttr').array).slice(0, 4 * g.instanceCount);
    };
    update();
    const all = standing();
    expect(all).toBeGreaterThan(50);
    // Every standing tree throws a shadow (M3-32), the one that is lifted from the hand only.
    const casting = (metres: number): number =>
      layer.casters[0]?.gather(place, metres, camera.position.clone()) ?? NaN;
    const everywhere = 2 * PLANET_RADIUS_M;
    const shades = casting(everywhere);
    expect(shades).toBeGreaterThan(50);
    expect(loose.visible).toBe(false);

    // Every third plant is a tree: the first of the chunk among them.
    const at = { x: place.x, y: place.y, z: place.z };
    layer.setHeldTree({ tree: 5000, at, isDown: false });
    update();
    expect([standing(), layer.stats.repacked]).toEqual([all - 1, true]);
    expect(attrs()).toEqual([...synthetic.attributes.subarray(0, 4)]);
    expect(casting(everywhere)).toBe(shades);
    expect(casting(0.1)).toBe(1);
    layer.setHeldTree({ tree: 5000, at: { ...at }, isDown: true });
    update();
    expect(layer.stats.repacked).toBe(false);

    // Its chunk goes while it is carried; it lies with the look it had all the same.
    layer.chunkDisposed(key, mesh);
    const [type = 0, size = 0, tint = 0, rotation = 0] = synthetic.attributes;
    const tree = { cell: 5000, at, type, size, tint, rotation };
    const moved = { taken: [5000], lying: [tree] };
    const look = (): number[] => {
      const g = loose.geometry as THREE.InstancedBufferGeometry;
      return ['iClimate', 'iFoliage'].flatMap((name) => [
        ...Array.from(g.getAttribute(name).array).slice(0, 4),
      ]);
    };
    const held = look();
    // The order of the frame in which the sim has set it down.
    layer.setHeldTree(null);
    layer.setTrees(moved);
    layer.update(camera, new Set(), 0, 20);
    expect(attrs()).toHaveLength(4);
    expect(look()).toEqual(held);
    layer.chunkCreated(key, chunk, mesh);
    update();
    // Laid down there: it lies, and still does not stand.
    expect(standing()).toBe(all - 1);
    expect(attrs()).toEqual([type + 128, size, tint, rotation]);
    // Also in a chunk that comes later, and in one built anew.
    layer.chunkDisposed(key, mesh);
    layer.chunkCreated(key, chunk, mesh);
    update();
    expect(standing()).toBe(all - 1);

    // A finger finds it by its place on the page.
    camera.updateMatrixWorld();
    const page = { camera, width: 800, height: 500 };
    const middle = new THREE.Vector3(at.x, at.y, at.z).project(camera);
    const x = (0.5 + 0.5 * middle.x) * 800;
    const y = (0.5 - 0.5 * middle.y) * 500;
    expect(layer.pickTree(x, y, page, () => false)).toBeNull();
    const asked: number[] = [];
    const found = layer.pickTree(x, y, page, (_, heightM) => asked.push(heightM) > 0);
    if (found !== null) expect(layer.treePlace(found)).not.toBeNull();
    // Nothing is left of it once it is firewood.
    layer.setTrees({ taken: [5000], lying: [] });
    update();
    expect(loose.visible).toBe(false);
    expect(standing()).toBe(all - 1);
    expect(layer.treePlace(5000)).toBeNull();
    layer.setTrees({ taken: [], lying: [] });
    update();
    expect(standing()).toBe(all);
    layer.dispose();
  });

  it('a thinned edge spares the same plants when the ground has another height (M5-05)', () => {
    const camera = makeCamera(1.6);
    const orbit = new OrbitCamera(camera, 1);
    orbit.state = { yaw: 0.3, pitch: 0.2, distance: 1.05, tilt: 0 };
    const place = lookedAt(camera).normalize();
    const { face, u, v } = sphereToFaceUv(place);
    const cell = (t: number): number => Math.floor(((t + 1) / 2) * 64);
    const id: ChunkId = { face, lod: 6, x: cell(u), y: cell(v) };
    const plants = syntheticPlants(id) as PlantInstances;
    const mesh = buildWithPlants(id);
    /** Whether each plant is spared, on ground so much higher. */
    const spared = (lift: number): boolean[] => {
      const layer = createVegetationLayer({
        radius: 1,
        uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
      });
      const positions = plants.positions.map((v) => v * lift);
      const key = chunkKey(id);
      layer.chunkCreated(key, { ...mesh, plants: { ...plants, positions } }, mesh);
      layer.setClearings([{ at: place, radiusM: 0, thinM: 120 }]);
      layer.update(camera, new Set([key]), 0, 20);
      const out = layer.object.children.flatMap((child) => {
        const g = (child as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
        const born = g.getAttribute('iBorn').array;
        return Array.from({ length: g.instanceCount }, (_, k) => (born[k] as number) < 1e8);
      });
      layer.dispose();
      return out;
    };
    const before = spared(1);
    expect(before).toHaveLength(plants.count);
    expect(before.filter((s) => !s).length).toBeGreaterThan(20);
    for (const lift of [1.0003, 1.0011, 1.004]) expect(spared(lift)).toEqual(before);
  });

  it('a rebuilt chunk moves its plants with the ground, at the age they had (M4-04)', () => {
    const camera = makeCamera(1.6);
    const orbit = new OrbitCamera(camera, 1);
    orbit.state = { yaw: 0.3, pitch: 0.2, distance: 1.05, tilt: 0 };
    const layer = createVegetationLayer({
      radius: 1,
      uniforms: createPlanetUniforms(1, { x: 0, y: 0, z: 1 }),
    });
    let lift = 1;
    const build = (id: ChunkId): ChunkMeshData => {
      const mesh = buildWithPlants(id);
      if (mesh.plants) mesh.plants.positions.forEach((v, i, a) => (a[i] = v * lift));
      return mesh;
    };
    const planet = createPlanetLod({
      radius: 1,
      maxHeight: 0.04,
      builder: createSyncChunkBuilder(build, { maxPerPoll: 64, budgetMs: 1e9 }),
      material: new THREE.MeshBasicMaterial(),
      onChunk: {
        created: (key, data, mesh) => layer.chunkCreated(key, data, mesh),
        disposed: (key, mesh) => layer.chunkDisposed(key, mesh),
      },
    });
    /** Lowest height of a drawn plant, and the birth times. */
    const drawn = (): [number, string] => {
      let low = Infinity;
      const births = new Set<number>();
      for (const mesh of layer.object.children) {
        const g = (mesh as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
        const pos = g.getAttribute('iPos').array;
        for (let k = 0; k < g.instanceCount; k++) {
          low = Math.min(low, new THREE.Vector3().fromArray(pos, 3 * k).length());
          births.add(g.getAttribute('iBorn').array[k] as number);
        }
      }
      return [low, [...births].sort().join()];
    };
    settle(planet, layer, camera, 0);
    const [low, births] = drawn();
    lift = 1.001;
    planet.invalidate();
    for (let i = 0; i < 100 && (i < 2 || planet.staleDrawn > 0); i++) planet.update(camera, 800);
    layer.update(camera, planet.drawnKeys, 0, 20);
    expect(layer.stats.repacked).toBe(true);
    const [after, birthsAfter] = drawn();
    expect(after).toBeCloseTo(low * 1.001, 5);
    expect(birthsAfter).toBe(births);
    layer.dispose();
    planet.dispose();
  });

  it('draws plants only within their fade distance and lets go of disposed chunks', () => {
    const camera = makeCamera(1.6);
    const orbit = new OrbitCamera(camera, 1);
    orbit.state = { yaw: 0.3, pitch: 0.2, distance: 1.07, tilt: 0 };
    const uniforms = createPlanetUniforms(1, { x: 0, y: 0, z: 1 });
    const layer = createVegetationLayer({ radius: 1, uniforms });
    const keys = new Set<string>();
    const planet = createPlanetLod({
      radius: 1,
      maxHeight: 0.04,
      builder: createSyncChunkBuilder(buildWithPlants, { maxPerPoll: 64, budgetMs: 1e9 }),
      material: new THREE.MeshBasicMaterial(),
      cacheCapacity: 24,
      onChunk: {
        created: (key, data, mesh) => {
          keys.add(key);
          layer.chunkCreated(key, data, mesh);
        },
        disposed: (key, mesh) => layer.chunkDisposed(key, mesh),
      },
    });
    settle(planet, layer, camera, 0);
    const s = layer.stats;
    expect(s.instances[0]).toBeGreaterThan(0);
    expect(s.triangles).toBeLessThanOrEqual(s.budget);
    const far = (VEGETATION_FADE_FAR_M[0] / PLANET_RADIUS_M) * 1.0;
    // Every drawn tree chunk is nearer than the tree fade distance.
    expect(layer.treeFade.y).toBeLessThanOrEqual(far + 1e-12);
    expect(layer.treeFade.x).toBeCloseTo(layer.treeFade.y * 0.6, 12);
    // Away from the surface nothing is drawn and the tint is everywhere.
    orbit.state = { yaw: 0.3, pitch: 0.2, distance: 3 };
    settle(planet, layer, camera, 100);
    expect(layer.stats.triangles).toBe(0);
    expect(layer.treeChunks.size).toBe(0);
    layer.dispose();
    planet.dispose();
  });
});
