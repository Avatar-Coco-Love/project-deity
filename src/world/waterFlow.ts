/**
 * The vertex `flow` (second component of the `water` attribute) says which water a place belongs
 * to, on one scale with the river in the middle (M3-25): {@link FLOW_LAKE} 0, {@link FLOW_RIVER} 1,
 * {@link FLOW_SEA} 2. A river borders both lakes and the sea, which never border each other, so a
 * blend between two neighbours never passes the third. The terrain shader mirrors both shares.
 */
export const FLOW_LAKE = 0;
export const FLOW_RIVER = 1;
export const FLOW_SEA = 2;

/** Share of river water in [0, 1] at an interpolated `flow`; the rest is lake or sea. */
export function riverShare(flow: number): number {
  return Math.max(0, 1 - Math.abs(flow - FLOW_RIVER));
}

/** Share of still lake water in [0, 1] at an interpolated `flow`: 1 - {@link riverShare} up to the river, 0 from there to the sea. */
export function lakeShare(flow: number): number {
  return Math.min(1, Math.max(0, FLOW_RIVER - flow));
}

/** Surface water at a point. `none` = dry land. */
export type WaterKind = 'ocean' | 'lake' | 'river' | 'none';

/** Whose lake or river water it is at a `flow`: the one with the larger share (M3-30). */
export function waterKindOfFlow(flow: number): Exclude<WaterKind, 'none'> {
  if (lakeShare(flow) > 0.5) return 'lake';
  return riverShare(flow) >= 0.5 ? 'river' : 'ocean';
}
