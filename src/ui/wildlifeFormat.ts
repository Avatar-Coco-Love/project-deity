/**
 * Wildlife rows for the world inspector: who lives in the tapped region (M3-07) and the tapped
 * group (M3-08), or else the nearest one. Pure (no DOM); names come from the species registry.
 */

import { type FogView, isRevealedIn } from '../sim/fog';
import { SPECIES, type SpeciesInfo } from '../sim/wildlife/species';
import { type WildlifeView, nearestHerd, wildlifeAt } from '../sim/wildlife/view';
import type { InspectorRow } from './inspectorFormat';

/** Species listed in the density row. */
const SHOWN = 2;
/** Groups farther than this (m) are not mentioned. */
export const NEAREST_HERD_M = 1500;

const animals = (s: SpeciesInfo, size: number): string => {
  const n = Math.max(1, Math.round(size));
  return `${n} ${n === 1 ? s.name : s.plural}`;
};

const groupLabel = (s: SpeciesInfo): string =>
  s.groupName.charAt(0).toUpperCase() + s.groupName.slice(1);

const density = (v: number): string => v.toFixed(v < 9.95 ? 1 : 0);

/** Species and size of the group with this id (a tapped one, M3-08), or null if it is gone. */
export function herdRow(view: WildlifeView, id: number | null): InspectorRow | null {
  const { herds } = view.current;
  const i = id === null ? -1 : herds.ids.indexOf(id);
  if (i < 0) return null;
  const s = SPECIES[herds.species[i] as number] as SpeciesInfo;
  return {
    label: groupLabel(s),
    value: animals(s, herds.sizes[i] as number),
    title: `The ${s.groupName} you tapped`,
  };
}

/**
 * `tapped`: id of the tapped group; {@link herdRow} shows it, so the nearest one is left out. Groups
 * under the `fog` (M4-01) are not mentioned.
 */
export function wildlifeRows(
  view: WildlifeView,
  x: number,
  y: number,
  z: number,
  renderTick: number,
  tapped: number | null = null,
  fog: FogView | null = null,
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
  if (herdRow(view, tapped)) return rows;
  const near = nearestHerd(view, x, y, z, renderTick, NEAREST_HERD_M, (h) =>
    isRevealedIn(fog, h.x, h.y, h.z),
  );
  if (near) {
    const s = SPECIES[near.herd.species] as SpeciesInfo;
    rows.push({
      label: 'Nearest group',
      value: `${groupLabel(s)} of ${animals(s, near.herd.size)}, ${Math.round(near.distanceM / 10) * 10} m away`,
    });
  }
  return rows;
}
