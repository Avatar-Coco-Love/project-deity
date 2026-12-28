/**
 * Developer mode (M5-56): whether this device shows the tools for making the game besides the game
 * itself. Off unless switched on in the menu, or by `?perf` for a visit. It decides what is shown
 * and offered, never what happens in the world, and is not part of a save. Pure; `main.ts` hands in
 * the browser.
 */

import { isWildlifeOverlay } from '../sim/wildlife/overlay';
import {
  FISH_OVERLAY_ID,
  type OverlayChoice,
  TERRAIN_ELEVATION_OVERLAY,
  fieldOverlayId,
} from '../world/overlay';
import { parsePerfFlag } from './perfStats';

/** Key in the local storage. */
export const DEVELOPER_KEY = 'deity-developer';

/** What a control needs that shows more in developer mode. */
export interface DeveloperView {
  readonly on: boolean;
  /** Calls `listener` now and after every change; returns what ends that. */
  watch(listener: (on: boolean) => void): () => void;
}

export interface DeveloperMode extends DeveloperView {
  /** The choice in the menu, kept for the next visits. */
  choose(on: boolean): void;
}

export interface DeveloperModeOptions {
  /** The query of the address. */
  readonly search: string;
  /** The device's storage; it may be missing or refuse (private mode). */
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'>;
}

export function createDeveloperMode({ search, storage }: DeveloperModeOptions): DeveloperMode {
  let on = parsePerfFlag(search);
  try {
    on ||= storage().getItem(DEVELOPER_KEY) === 'on';
  } catch {
    // No storage: off, or as the address says.
  }
  const listeners = new Set<(on: boolean) => void>();
  return {
    get on() {
      return on;
    },
    watch(listener) {
      listeners.add(listener);
      listener(on);
      return () => void listeners.delete(listener);
    },
    choose(next) {
      try {
        storage().setItem(DEVELOPER_KEY, next ? 'on' : 'off');
      } catch {
        // Holds for this visit.
      }
      if (next === on) return;
      on = next;
      for (const listener of listeners) listener(on);
    },
  };
}

/**
 * The overlays that help in playing: where the ground is high or low, and where there is something
 * to live on. All others show how the planet was made and are for developer mode, as is a new one
 * until it is listed here.
 */
const PLAYER_OVERLAYS: readonly string[] = [
  TERRAIN_ELEVATION_OVERLAY.id,
  FISH_OVERLAY_ID,
  fieldOverlayId('deposit'),
];

export function overlaysFor(
  developer: boolean,
  choices: readonly OverlayChoice[],
): readonly OverlayChoice[] {
  if (developer) return choices;
  return choices.filter(({ id }) => PLAYER_OVERLAYS.includes(id) || isWildlifeOverlay(id));
}
