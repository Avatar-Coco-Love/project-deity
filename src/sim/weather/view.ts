/**
 * What render and UI read of the weather (M2-10): immutable snapshots of the diagnosed fields
 * (plus the display texture and the river response), and the pair the display interpolates
 * between. Pure; snapshots are plain typed arrays, so they cross from the worker by transfer.
 * See docs/ARCHITECTURE.md, "Weather".
 */

import type { Tick } from '../../shared/types';
import type { PlanetGrid } from '../../world/planetGrid';
import { DEFAULT_CLIMATE_PARAMS } from '../../world/planet/climate/params';
import { climateAltitudeKm } from '../../world/planet/climate/temperature';
import { WEATHER_FIELD_NAMES, type WeatherFields, type WeatherModel } from './model';
import { buildWeatherTexture, type TextureStencil } from './texture';

/** The weather at one step. */
export interface WeatherSnapshot {
  readonly step: number;
  readonly tick: Tick;
  /** Copies of the model's diagnosed fields (weather-grid cells). */
  readonly fields: WeatherFields;
  /** Display texture (equirect RGBA8, see `texture.ts`). */
  readonly texture: Uint8Array;
  readonly textureWidth: number;
  readonly textureHeight: number;
}

/** River response at one update (planet-grid cells). */
export interface RiverSnapshot {
  readonly tick: Tick;
  /** Flow relative to the annual mean (1 on the ocean). */
  readonly flowFactor: Float32Array;
  /** 1 where a river cell floods. */
  readonly flood: Uint8Array;
}

/** The latest two snapshots (display interpolates `previous -> current`) and the rivers. */
export interface WeatherView {
  /** The weather grid (n = 32). */
  readonly grid: PlanetGrid;
  /** Mean climate altitude (km) per weather cell, for lapse-rate corrections at a point. */
  readonly altitudeKm: Float32Array;
  readonly previous: WeatherSnapshot;
  readonly current: WeatherSnapshot;
  readonly rivers: RiverSnapshot | null;
}

/** Copies the model's current state into a snapshot (texture from `stencil`). */
export function snapshotOf(model: WeatherModel, stencil: TextureStencil): WeatherSnapshot {
  const f = model.fields;
  const fields = {} as Record<keyof WeatherFields, Float32Array>;
  for (const name of WEATHER_FIELD_NAMES) fields[name] = f[name].slice();
  return {
    step: model.step,
    tick: model.tick,
    fields,
    texture: buildWeatherTexture(stencil, f.cloud, f.precipitation, f.storm, f.temperature),
    textureWidth: stencil.width,
    textureHeight: stencil.height,
  };
}

/** A river snapshot (copies) of the model, or null without rivers. */
export function riverSnapshotOf(model: WeatherModel): RiverSnapshot | null {
  const r = model.rivers;
  return r ? { tick: model.tick, flowFactor: r.flowFactor.slice(), flood: r.flood.slice() } : null;
}

/** Buffers of a snapshot, for `postMessage` transfer lists. */
export function snapshotTransferables(s: WeatherSnapshot): ArrayBuffer[] {
  const out: ArrayBuffer[] = [s.texture.buffer as ArrayBuffer];
  for (const name of WEATHER_FIELD_NAMES) out.push(s.fields[name].buffer as ArrayBuffer);
  return out;
}

/**
 * Display blend weight of `current` over `previous` at fractional tick `renderTick`: the display
 * runs one snapshot interval behind the latest snapshot, so motion between snapshots is smooth
 * (0 at `current.tick`, 1 one interval later).
 */
export function displayBlend(view: WeatherView, renderTick: number): number {
  const a = view.previous.tick;
  const b = view.current.tick;
  if (b <= a) return 1;
  return Math.min(1, Math.max(0, (renderTick - b) / (b - a)));
}

/** Weather at a point. */
export interface WeatherSample {
  /** Air temperature (C), lapse-corrected to the point's elevation when given. */
  temperature: number;
  cloud: number;
  /** mm/day. */
  precipitation: number;
  humidity: number;
  windEast: number;
  windNorth: number;
  pressure: number;
  storm: number;
  /** Precipitation falls as snow (temperature <= 0.5 C). */
  snow: boolean;
}

/** Precipitation (mm/day) above which the display shows rain or snow falling. */
export const VISIBLE_PRECIP_MM = 1;
/** Temperature (C) at or below which precipitation falls as snow. */
export const SNOW_TEMPERATURE_C = 0.5;

/**
 * The displayed weather at a unit direction: the interpolated fields of both snapshots blended
 * by {@link displayBlend}. With `elevation` (normalized terrain elevation at the point) the
 * temperature is moved from the weather cell's mean altitude to the point's (6.5 C/km of climate
 * altitude), so a peak is colder than the valley beside it.
 */
export function sampleWeather(
  view: WeatherView,
  x: number,
  y: number,
  z: number,
  renderTick: number,
  elevation?: number,
): WeatherSample {
  const w = displayBlend(view, renderTick);
  const g = view.grid;
  const a = view.previous.fields;
  const b = view.current.fields;
  const s = (name: keyof WeatherFields): number =>
    g.sampleField(a[name], x, y, z) * (1 - w) + g.sampleField(b[name], x, y, z) * w;
  let temperature = s('temperature');
  if (elevation !== undefined && Number.isFinite(elevation)) {
    const cellAlt = g.sampleField(view.altitudeKm, x, y, z);
    temperature -=
      DEFAULT_CLIMATE_PARAMS.lapseRate *
      (climateAltitudeKm(elevation, DEFAULT_CLIMATE_PARAMS) - cellAlt);
  }
  return {
    temperature,
    cloud: s('cloud'),
    precipitation: Math.max(0, s('precipitation')),
    humidity: s('humidity'),
    windEast: s('windEast'),
    windNorth: s('windNorth'),
    pressure: s('pressure'),
    storm: s('storm'),
    snow: temperature <= SNOW_TEMPERATURE_C,
  };
}

/** River flow at a planet-grid cell: flow factor and flood flag, or null without data. */
export function riverFlowAt(
  view: WeatherView,
  planetCell: number,
): { readonly flowFactor: number; readonly flooding: boolean } | null {
  const r = view.rivers;
  if (!r || planetCell < 0 || planetCell >= r.flowFactor.length) return null;
  return { flowFactor: r.flowFactor[planetCell] as number, flooding: r.flood[planetCell] === 1 };
}
