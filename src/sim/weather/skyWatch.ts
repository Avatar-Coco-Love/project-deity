/**
 * Watches the sky over the settlements while the model runs (M5-36), wherever it runs: in the
 * weather worker or in this thread. See docs/ARCHITECTURE.md, "Weather".
 */

import { TICKS_PER_HOUR } from '../clock';
import type { WeatherModel } from './model';
import { type HourReport, type PlaceHour, type WatchedPlace, isWatched } from './report';

/** Above this (percent of normal) one hour is as good as another. */
const MOST_RAIN = 2000;

export interface SkyWatch {
  /** From the next step on these places, and only these. */
  watch(places: readonly WatchedPlace[]): void;
  /** Called after every step of the model; the report, if an hour ends with it. */
  look(): HourReport | null;
}

interface Sum {
  readonly place: WatchedPlace;
  fell: number;
  normal: number;
  storm: number;
}

export function createSkyWatch(model: WeatherModel): SkyWatch {
  let sums: Sum[] = [];
  let steps = 0;

  const hourOf = ({ place, fell, normal, storm }: Sum): PlaceHour => ({
    id: place.id,
    rain: Math.min(MOST_RAIN, Math.round((100 * fell) / Math.max(1e-6, normal))),
    fell: Math.round((10 * fell) / steps),
    storm: Math.round(100 * storm),
  });

  return {
    watch(places) {
      model.dryAround(places);
      sums = places.map((place) => {
        const known = sums.find((s) => s.place.id === place.id && s.place.since === place.since);
        return known ?? { place, fell: 0, normal: 0, storm: 0 };
      });
    },
    look() {
      const { grid, fields, climatePrecip, tick } = model;
      steps++;
      for (const s of sums) {
        const { x, y, z } = s.place.at;
        s.fell += Math.max(0, grid.sampleField(fields.precipitation, x, y, z));
        s.normal += Math.max(0, grid.sampleField(climatePrecip, x, y, z));
        s.storm = Math.max(s.storm, grid.sampleField(fields.storm, x, y, z));
      }
      if (tick % TICKS_PER_HOUR !== 0) return null;
      const places = sums.filter((s) => isWatched(s.place, tick)).map(hourOf);
      for (const s of sums) s.fell = s.normal = s.storm = 0;
      steps = 0;
      return { tick, places, memory: model.memory };
    },
  };
}
