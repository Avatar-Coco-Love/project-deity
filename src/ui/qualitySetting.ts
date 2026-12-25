/**
 * The quality setting of this device (M3-31): what the player chose, kept in the browser's local
 * storage and not in the world save (the same world may be played on a phone and a computer).
 * `?quality=low|high` overrides it for a visit, for measuring. Pure; `main.ts` hands in the browser.
 */

import type { Quality } from '../render/quality';

/** Key in the local storage. */
export const QUALITY_KEY = 'deity-quality';

const read = (value: string | null): Quality | null =>
  value === 'low' || value === 'high' ? value : null;

export interface QualitySettingOptions {
  /** The query of the address. */
  readonly search: string;
  /** The device's storage; it may be missing or refuse (private mode). */
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'>;
  /** A phone or tablet: they start on low until its cost is measured on one (M2-12). */
  readonly touch: boolean;
}

export interface QualitySetting {
  readonly value: Quality;
  /** The player's choice, kept for the next visits. */
  choose(value: Quality): void;
}

export function createQualitySetting(options: QualitySettingOptions): QualitySetting {
  const { search, storage, touch } = options;
  let kept: Quality | null = null;
  try {
    kept = read(storage().getItem(QUALITY_KEY));
  } catch {
    // No storage: the start value.
  }
  let value = read(new URLSearchParams(search).get('quality')) ?? kept ?? (touch ? 'low' : 'high');
  return {
    get value() {
      return value;
    },
    choose(next) {
      value = next;
      try {
        storage().setItem(QUALITY_KEY, next);
      } catch {
        // Holds for this visit.
      }
    },
  };
}
