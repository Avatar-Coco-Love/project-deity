/**
 * How the ambient occlusion baked into the terrain (M3-32, `world/occlusion.ts`) is drawn: mostly from
 * the light of the sky, a little from the sun's. Pure TypeScript with the GLSL beside it. Part of the
 * quality `high`. See docs/systems/water-and-light.md, "Close-up shadows and ambient occlusion".
 */

import { smoothstep } from '../shared/math';
import { glslFloat as f } from './atmosphere';

/**
 * Distances from the camera (metres) between which it fades out. No chunk coarser than
 * `OCCLUSION_MIN_LOD` is drawn nearer than the second (tested), so the lods meet without a step; beyond,
 * the curvature shading (M3-10) reads the land at the same scale by itself.
 */
export const OCCLUSION_NEAR_M = 900;
export const OCCLUSION_FAR_M = 1800;
/** Largest shares of the sky's and of the sun's light that it takes. */
export const OCCLUSION_SKY = 0.8;
export const OCCLUSION_SUN = 0.35;

/**
 * Occlusion drawn: `baked` (0 open .. 1), `away` metres from the camera, on ground darkened for its
 * forest by `tint` (0..1): the canopy tint already is the shade of the trees, so it counts less there.
 */
export function drawnOcclusion(baked: number, away: number, tint: number): number {
  return baked * (1 - smoothstep(OCCLUSION_NEAR_M, OCCLUSION_FAR_M, away)) * (1 - tint);
}

export const OCCLUSION_GLSL = /* glsl */ `
mediump float drawnOcclusion(mediump float baked, highp float away, mediump float tint) {
  return baked * (1.0 - smoothstep(${f(OCCLUSION_NEAR_M)}, ${f(OCCLUSION_FAR_M)}, away)) * (1.0 - tint);
}
`;
