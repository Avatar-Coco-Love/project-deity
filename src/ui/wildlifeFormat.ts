/**
 * Wildlife rows for the world inspector (M3-07): who lives in the tapped region and the nearest
 * group. Pure (no DOM); names come from the species registry.
 */

import { SPECIES, type SpeciesInfo } from '../sim/wildlife/species';
import { type WildlifeView, nearestHerd, wildlifeAt } from '../sim/wildlife/view';
import type { InspectorRow } from './inspectorFormat';

/** Species listed in the density row. */
const SHOWN = 2;
/** Groups farther than this (m) are not mentioned. */
export const NEAREST_HERD_M = 1500;

const density = (v: number): string => v.toFixed(v < 9.95 ? 1 : 0);

export function wildlifeRows(
  view: WildlifeView,
  x: number,
  y: number,
  z: number,
  renderTick: number,
): InspectorRow[] {
  const here = wildlifeAt(view, x, y, z);
  const texts = here.map(
    (d) => `${(SPECIES[d.species] as SpeciesInfo).plural} ${density(d.perKm2)}`,
  );
  const more = here.length > SHOWN ? ` +${here.length - SHOWN} more` : '';
  const rows: InspectorRow[] = [
    {
      label: 'Animals per km\u00b2',
      value: here.length > 0 ? texts.slice(0, SHOWN).join(', ') + more : 'none',
      title: `In this region, most common first: ${texts.join(', ')}`,
    },
  ];
  const near = nearestHerd(view, x, y, z, renderTick, NEAREST_HERD_M);
  if (near) {
    const s = SPECIES[near.herd.species] as SpeciesInfo;
    const n = Math.max(1, Math.round(near.herd.size));
    const name = s.groupName.charAt(0).toUpperCase() + s.groupName.slice(1);
    rows.push({
      label: 'Nearest group',
      value: `${name} of ${n} ${n === 1 ? s.name : s.plural}, ${Math.round(near.distanceM / 10) * 10} m away`,
    });
  }
  return rows;
}
