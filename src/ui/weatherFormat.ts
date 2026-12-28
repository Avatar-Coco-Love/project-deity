/**
 * Weather in words, and the raw weather rows of the inspector (M2-10, in developer mode): the weather at
 * the tapped point and its river's flow. Pure (no DOM), so it is unit-tested.
 */

import type { WeatherSample } from '../sim/weather/view';
import { VISIBLE_PRECIP_MM } from '../sim/weather/view';
import type { InspectorRow } from './inspectorFormat';

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** 8-point compass name of the direction the wind blows **from** (`east`, `north` toward). */
export function windFrom(east: number, north: number): string {
  if (Math.hypot(east, north) < 0.05) return 'calm';
  const bearing = (Math.atan2(-east, -north) * 180) / Math.PI; // 0 = from the north
  const k = Math.round((((bearing % 360) + 360) % 360) / 45) % 8;
  return COMPASS[k] as string;
}

const WORDS: Readonly<Record<(typeof COMPASS)[number], string>> = {
  N: 'north',
  NE: 'northeast',
  E: 'east',
  SE: 'southeast',
  S: 'south',
  SW: 'southwest',
  W: 'west',
  NW: 'northwest',
};

/** `Light, from the southwest` (speeds after Beaufort: up to 3, 5, 7 and above), or `Calm`. */
export function windWords(east: number, north: number): string {
  const speed = Math.hypot(east, north);
  if (!(speed >= 0.5)) return 'Calm';
  const force =
    speed < 5.5 ? 'Light' : speed < 10.8 ? 'Fresh' : speed < 17.2 ? 'Strong' : 'Very strong';
  return `${force}, from the ${WORDS[windFrom(east, north) as (typeof COMPASS)[number]]}`;
}

/** One-word sky state: storm, snow, rain, overcast, cloudy, partly cloudy, clear. */
export function weatherSummary(w: WeatherSample): string {
  const falling = w.precipitation >= VISIBLE_PRECIP_MM;
  if (w.storm >= 0.5) return w.snow ? 'Snowstorm' : 'Storm';
  if (falling) {
    const heavy = w.precipitation >= 15;
    if (w.snow) return heavy ? 'Heavy snow' : 'Snow';
    return heavy ? 'Heavy rain' : 'Rain';
  }
  if (w.cloud >= 0.85) return 'Overcast';
  if (w.cloud >= 0.55) return 'Cloudy';
  if (w.cloud >= 0.25) return 'Partly cloudy';
  return 'Clear';
}

const fixed = (v: number, d: number): string => (Number.isFinite(v) ? v.toFixed(d) : '\u2014');

/**
 * Inspector rows for the weather at a point, plus the river flow there when known (`river`: the
 * planet cell's flow factor and flood flag; pass null off rivers or before the first update).
 */
export function weatherRows(
  w: WeatherSample,
  river: { readonly flowFactor: number; readonly flooding: boolean } | null,
): InspectorRow[] {
  const speed = Math.hypot(w.windEast, w.windNorth);
  const rows: InspectorRow[] = [
    { label: 'Weather', value: weatherSummary(w), title: 'Weather now (M2-10)' },
    { label: 'Air temperature', value: `${fixed(w.temperature, 1)} °C` },
    { label: 'Cloud cover', value: `${fixed(w.cloud * 100, 0)} %` },
    {
      label: 'Precipitation',
      value: `${fixed(w.precipitation, 1)} mm/day${w.precipitation >= 0.1 && w.snow ? ' (snow)' : ''}`,
      title: 'Earth-equivalent rate (a game day stands for an Earth day)',
    },
    { label: 'Wind', value: `${fixed(speed, 1)} m/s from ${windFrom(w.windEast, w.windNorth)}` },
    { label: 'Humidity', value: `${fixed(w.humidity * 100, 0)} %` },
    { label: 'Pressure', value: `${fixed(w.pressure, 0)} hPa` },
  ];
  if (river) {
    rows.push({
      label: 'River flow',
      value: `${fixed(river.flowFactor, 2)}x annual mean${river.flooding ? ', flooding' : ''}`,
      title: 'Discharge relative to the climate annual mean, from recent rain over the catchment',
    });
  }
  return rows;
}
