/**
 * Canopy tint (M3-05): how the terrain shader draws forests where no tree instances are drawn
 * (far away, coarse chunks): the ground colour darkened toward `CANOPY_SHADE` by the tree cover
 * times `CANOPY_TINT`. Near the camera it fades out as the trees fade in. Linear RGB factors. See
 * docs/ARCHITECTURE.md, "Vegetation rendering".
 */

import type { Rgb } from './atmosphere';

/** Colour factor of a full canopy (a darker, greener ground). */
export const CANOPY_SHADE: Rgb = [0.5, 0.64, 0.46];
/** Tint at full tree cover (0..1). */
export const CANOPY_TINT = 0.7;
