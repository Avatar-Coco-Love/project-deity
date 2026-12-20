import * as THREE from 'three';
import { OrbitCamera } from './orbitCamera';
import { attachOrbitInput } from './orbitInput';
import { LOD_CHUNK_RESOLUTION, createPlanetLod } from './planetLod';
import { DEFAULT_WORLD_SEED } from '../shared/seed';
import { createTerrain } from '../world/terrain';
import { createTerrainChunkBuilder, parseChunkWorkers } from '../workers/chunkWorkerClient';

/** Planet radius in world units. Terrain heights are relative to radius 1, so they scale with it. */
export const PLANET_RADIUS = 1;

/** Options for {@link createPlanetScene}. */
export interface PlanetSceneOptions {
  /** World seed (integer or string). Default {@link DEFAULT_WORLD_SEED}. */
  readonly seed?: number | string;
  /**
   * Chunk worker count (0 = build on the main thread). Default: `?workers=N` from the URL, else
   * sized from `navigator.hardwareConcurrency`.
   */
  readonly chunkWorkers?: number;
}

/** Vertical field of view (degrees) on landscape screens. */
const BASE_FOV = 50;

/** The terrain planet with an orbit camera. Returns a dispose function. */
export function createPlanetScene(
  canvas: HTMLCanvasElement,
  options: PlanetSceneOptions = {},
): () => void {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0d17);

  const seed = options.seed ?? DEFAULT_WORLD_SEED;
  const terrain = createTerrain(seed);
  // Terrain heights are in units of planet radius; the highest point is landRelief * radius.
  const maxHeight = PLANET_RADIUS * terrain.params.landRelief;

  const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.1, 100);
  const orbit = new OrbitCamera(camera, PLANET_RADIUS, undefined, maxHeight);
  const input = attachOrbitInput(canvas, orbit);

  // Quadtree LOD (M1-06) with chunks built in a worker pool (M1-07); the main thread only uploads.
  const workers = options.chunkWorkers ?? parseChunkWorkers(window.location.search);
  const planet = createPlanetLod({
    radius: PLANET_RADIUS,
    maxHeight,
    heightFn: (x, y, z) => PLANET_RADIUS * terrain.heightAt(x, y, z),
    colorFn: terrain.colorAt,
    builder: createTerrainChunkBuilder(
      { seed, radius: PLANET_RADIUS, resolution: LOD_CHUNK_RESOLUTION },
      { terrain, ...(workers !== undefined ? { workers } : {}) },
    ),
  });
  scene.add(planet.object);

  scene.add(new THREE.AmbientLight(0xffffff, 0.35));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(3, 2, 4);
  scene.add(sun);

  const resize = (): void => {
    const { clientWidth: w, clientHeight: h } = canvas;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    // Keep the horizontal field of view at least BASE_FOV on portrait screens so the planet fits.
    camera.fov =
      camera.aspect >= 1
        ? BASE_FOV
        : THREE.MathUtils.radToDeg(
            2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2)) / camera.aspect),
          );
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  let lastFrame = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    input.update((now - lastFrame) / 1000, now);
    lastFrame = now;
    planet.update(camera, canvas.clientHeight);
    renderer.render(scene, camera);
  });

  return () => {
    renderer.setAnimationLoop(null);
    window.removeEventListener('resize', resize);
    input.detach();
    planet.dispose();
    renderer.dispose();
  };
}
