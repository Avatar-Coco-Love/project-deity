/**
 * How the player wants the camera to answer (M5-53), kept on this device. A value that is missing,
 * unknown or cannot be stored is the default. Pure; `main.ts` hands in the browser.
 */

import { type CameraSettings, DEFAULT_CAMERA_SETTINGS } from '../render/cameraFeel';

/** Key in the local storage. */
export const CAMERA_KEY = 'deity-camera';

export interface CameraSetting {
  readonly value: CameraSettings;
  /** The player's choice, kept for the next visits. */
  choose(change: Partial<CameraSettings>): void;
}

function read(text: string | null): CameraSettings {
  const kept = (text === null ? null : JSON.parse(text)) as Record<string, unknown> | null;
  const { oneFinger, tiltUp, glide } = DEFAULT_CAMERA_SETTINGS;
  const one = kept?.['oneFinger'];
  const up = kept?.['tiltUp'];
  const on = kept?.['glide'];
  return {
    oneFinger: one === 'moves' || one === 'turns' ? one : oneFinger,
    tiltUp: up === 'horizon' || up === 'ground' ? up : tiltUp,
    glide: typeof on === 'boolean' ? on : glide,
  };
}

/** `storage`: the device's; it may be missing or refuse (private mode). */
export function createCameraSetting(
  storage: () => Pick<Storage, 'getItem' | 'setItem'>,
): CameraSetting {
  let value = DEFAULT_CAMERA_SETTINGS;
  try {
    value = read(storage().getItem(CAMERA_KEY));
  } catch {
    // No storage, or not our text: the defaults.
  }
  return {
    get value() {
      return value;
    },
    choose(change) {
      value = { ...value, ...change };
      try {
        storage().setItem(CAMERA_KEY, JSON.stringify(value));
      } catch {
        // Holds for this visit.
      }
    },
  };
}
