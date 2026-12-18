import * as THREE from 'three';
import { chunkKey } from '../shared/chunk';
import { FACES } from '../shared/cubeSphere';
import { buildChunkMesh, type ChunkMeshData, type ChunkMeshOptions } from '../world/faceMesh';

/** Uploads pure chunk mesh data (from `src/world/faceMesh.ts`) into a BufferGeometry. */
export function chunkMeshToGeometry(data: ChunkMeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  if (data.colors) geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/** Options for {@link createPlanetMesh}: chunk mesh options plus the fixed LOD to build. */
export interface PlanetMeshOptions extends ChunkMeshOptions {
  /** Every face is split into 2^lod x 2^lod chunks (one mesh / draw call each). Default 0. */
  readonly lod?: number;
}

/** A planet built from all chunks of one fixed LOD. */
export interface PlanetMesh {
  readonly object: THREE.Group;
  dispose(): void;
}

/**
 * Builds the whole planet at one fixed LOD (6 * 4^lod chunks, one draw call each). Uses vertex
 * colors when a `colorFn` is given. Synchronous on the main thread for now; chunked LOD (M1-06) and
 * workers (M1-07) replace this.
 */
export function createPlanetMesh(options: PlanetMeshOptions = {}): PlanetMesh {
  const { lod = 0, ...meshOptions } = options;
  const group = new THREE.Group();
  group.name = 'planet';
  const material = new THREE.MeshStandardMaterial({
    color: options.colorFn ? 0xffffff : 0x5f8f5a,
    vertexColors: options.colorFn !== undefined,
    roughness: 0.9,
    metalness: 0,
    flatShading: false,
  });
  const geometries: THREE.BufferGeometry[] = [];
  const n = 2 ** lod;
  for (const face of FACES) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const id = { face, lod, x, y };
        const geometry = chunkMeshToGeometry(buildChunkMesh(id, meshOptions));
        geometries.push(geometry);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = `chunk-${chunkKey(id)}`;
        group.add(mesh);
      }
    }
  }
  return {
    object: group,
    dispose() {
      for (const g of geometries) g.dispose();
      material.dispose();
    },
  };
}
