/**
 * The sky of the opening (M4-08): until the first effigy stands, clouds and rain are thinned out as
 * they are drawn, so the first look at the world is not hidden. The weather itself is untouched; the
 * sim, its events and saves know nothing of this. Pure logic; `planetScene.ts` drives it and the
 * place card reads the weather through {@link clearedWeather}, so it tells what is seen.
 */

import { smoothstep } from '../shared/math';
import type { WeatherSample } from '../sim/weather/view';

/** How long the real weather takes to close in once the sky is let go (ms of real time). */
export const SKY_RETURN_MS = 10_000;
/** Share of the cloud cover left in a fully cleared sky: overcast reads as scattered cloud. */
export const CLEARED_CLOUD_SHARE = 0.3;

/** Factors on what is drawn at `clearing` (0 = the weather as it is, 1 = the opening's sky). */
export const cloudShare = (clearing: number): number =>
  1 - clearing + CLEARED_CLOUD_SHARE * clearing;
export const rainShare = (clearing: number): number => 1 - clearing;

/** The weather as the player sees it. */
export function clearedWeather(w: WeatherSample, clearing: number): WeatherSample {
  if (clearing <= 0) return w;
  return {
    ...w,
    cloud: w.cloud * cloudShare(clearing),
    precipitation: w.precipitation * rainShare(clearing),
    storm: w.storm * rainShare(clearing),
  };
}

export interface OpeningSky {
  /** Whether the sky is held clear: at once when turned on, back over {@link SKY_RETURN_MS}. */
  hold(on: boolean): void;
  /** Once per frame. */
  update(nowMs: number): void;
  /** 0 = the weather as it is, 1 = cleared. */
  readonly clearing: number;
}

export function createOpeningSky(): OpeningSky {
  let held = false;
  let clearing = 0;
  /** When the weather began to return; NaN = at the next `update`. */
  let since = 0;
  return {
    hold(on) {
      if (on === held) return;
      held = on;
      if (on) clearing = 1;
      else since = NaN;
    },
    update(nowMs) {
      if (held || clearing === 0) return;
      if (Number.isNaN(since)) since = nowMs;
      clearing = 1 - smoothstep(0, SKY_RETURN_MS, nowMs - since);
    },
    get clearing() {
      return clearing;
    },
  };
}
