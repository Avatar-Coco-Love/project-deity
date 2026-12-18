import * as THREE from 'three';
import { FACES } from '../shared/cubeSphere';
import { buildChunkMesh, type ChunkMeshData, type ChunkMeshOptions } from '../world/faceMesh';

/** Uploads pure chunk mesh data (from `src/world/faceMesh.ts`) into a BufferGeometry. */
export function chunkMeshToGeometry(data: ChunkMeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/** A planet built from the six lod-0 face chunks. */
export interface PlanetMesh {
  readonly object: THREE.Group;
  dispose(): void;
}

/**
 * Builds the whole planet at one fixed LOD (lod 0: one chunk per face, 6 draw calls).
 * Synchronous on the main thread for now; chunked LOD (M1-06) and workers (M1-07) replace this.
 */
export function createPlanetMesh(options: ChunkMeshOptions = {}): PlanetMesh {
  const group = new THREE.Group();
  group.name = 'planet';
  const material = new THREE.MeshStandardMaterial({
    color: 0x5f8f5a,
    roughness: 0.9,
    metalness: 0,
    flatShading: false,
  });
  const geometries: THREE.BufferGeometry[] = [];
  for (const face of FACES) {
    const geometry = chunkMeshToGeometry(buildChunkMesh({ face, lod: 0, x: 0, y: 0 }, options));
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `face-${face}`;
    group.add(mesh);
  }
  return {
    object: group,
    dispose() {
      for (const g of geometries) g.dispose();
      material.dispose();
    },
  };
}
