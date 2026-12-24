/**
 * The card of a tapped place in plain words (M4-08). Pure, tested; `inspectorPanel.ts` shows it.
 * To tell more about a place (M5-01: deposits, fish), add what it needs to {@link PlaceFacts} and a
 * row to {@link PLACE_ROWS}. Only for revealed places: under the fog `unexploredCard` says all.
 */

import type { WeatherSample } from '../sim/weather/view';
import { Biome } from '../world/biomes';
import { type PointInspection, biomeName } from '../world/inspect';
import type { InspectorRow } from './inspectorFormat';
import { weatherSummary, windWords } from './weatherFormat';

/** What is known of a revealed place. */
export interface PlaceFacts {
  readonly point: PointInspection;
  /** The weather as it is drawn there; null before the first update. */
  readonly weather: WeatherSample | null;
  /** The river there is over its banks. */
  readonly flooding: boolean;
  /** The tapped group of animals, if one was tapped. */
  readonly herd: InspectorRow | null;
  /** Who lives here (`animalRows`). */
  readonly animals: readonly InspectorRow[];
}

export interface Card {
  readonly title: string;
  readonly rows: readonly InspectorRow[];
}

export type PlaceKind = 'land' | 'sea' | 'lake' | 'river';

/** The ground or water the player sees at the point. */
export function placeKind(p: PointInspection): PlaceKind {
  return p.water?.kind ?? (p.elevation < 0 ? 'sea' : 'land');
}

const SEA_BIOMES: readonly string[] = [Biome.DeepOcean, Biome.Ocean, Biome.SeaIce].map(biomeName);

/** The biome; near a shore the coarse planet cell may be of the other side. */
function landName(p: PointInspection): string {
  return SEA_BIOMES.includes(p.biome) ? 'Coast' : p.biome;
}

export function placeTitle(p: PointInspection): string {
  const kind = placeKind(p);
  if (kind === 'lake') return 'Lake';
  if (kind === 'river') return 'River';
  if (kind === 'land') return landName(p);
  return SEA_BIOMES.includes(p.biome) ? p.biome : 'Coastal waters';
}

/** `12° N, 57° W`. */
export function placeWhere(latDeg: number, lonDeg: number): string {
  const lat = Math.round(latDeg);
  const lon = Math.round(lonDeg);
  const ns = lat === 0 ? '' : lat > 0 ? ' N' : ' S';
  const ew = lon === 0 || Math.abs(lon) === 180 ? '' : lon > 0 ? ' E' : ' W';
  return `${Math.abs(lat)}°${ns}, ${Math.abs(lon)}°${ew}`;
}

export function heightText(metres: number): string {
  const m = Math.round(metres);
  if (m === 0) return 'At sea level';
  return m > 0 ? `${m} m above the sea` : `${-m} m below the sea`;
}

export function depthText(metres: number): string {
  return metres < 1 ? 'less than 1 m deep' : `${Math.round(metres)} m deep`;
}

const row = (label: string, value: string): InspectorRow => ({ label, value });

/** The rows of a place, in order; null or none where there is nothing to say. */
export const PLACE_ROWS: readonly ((
  f: PlaceFacts,
) => InspectorRow | readonly InspectorRow[] | null)[] = [
  ({ herd }) => herd,
  ({ point }) => row('Place', placeWhere(point.latDeg, point.lonDeg)),
  ({ point }) => {
    // The sea is level: its depth says more.
    if (placeKind(point) === 'sea') return null;
    return row('Height', heightText(point.water?.levelM ?? point.elevationM));
  },
  ({ point }) => {
    const kind = placeKind(point);
    return kind === 'lake' || kind === 'river' ? row('Land around', landName(point)) : null;
  },
  ({ point, flooding }) => {
    const kind = placeKind(point);
    if (kind === 'land') return row('Water', 'None, dry land');
    if (kind === 'sea') return row('Water', `Salt water, ${depthText(-point.elevationM)}`);
    const flood = kind === 'river' && flooding ? ', in flood' : '';
    return row('Water', `Fresh water, ${depthText(point.water?.depthM ?? 0)}${flood}`);
  },
  ({ weather: w }) =>
    w && [
      row('Weather', `${weatherSummary(w)}, ${Math.round(w.temperature) || 0} °C`),
      row('Wind', windWords(w.windEast, w.windNorth)),
    ],
  ({ animals }) => animals,
];

export function placeCard(facts: PlaceFacts): Card {
  return { title: placeTitle(facts.point), rows: PLACE_ROWS.flatMap((r) => r(facts) ?? []) };
}

/** A place under the fog of war (M4-01): where it is, and nothing else. */
export function unexploredCard(latDeg: number, lonDeg: number): Card {
  return {
    title: 'Unexplored',
    rows: [row('Place', placeWhere(latDeg, lonDeg)), row('Land', 'Hidden by the fog')],
  };
}
