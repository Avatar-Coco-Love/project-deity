/** What the player reads about a settlement (M5-03). Pure, tested. */

import type { Tick } from '../shared/types';
import { TICKS_PER_DAY } from '../sim/clock';
import { RESOURCES, type SettlementView, type Settling, type Sky } from '../sim/settlements';
import type { InspectorRow } from './inspectorFormat';
import type { SaveNotice } from './saveText';

const people = (count: number): string => (count === 1 ? '1 person' : `${count} people`);

/** `Food for 10 days, water for 2 days, no wood`. */
export function storesText({ stores }: Pick<SettlementView, 'stores'>): string {
  const text = stores
    .map(({ days }, i) => {
      const name = RESOURCES[i]?.name ?? '';
      const whole = Math.floor(days);
      if (days === Infinity) return `${name} to spare`;
      if (whole >= 1) return `${name} for ${whole === 1 ? '1 day' : `${whole} days`}`;
      return days > 0 ? `${name} for less than a day` : `no ${name}`;
    })
    .join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What the sky does to them (M5-36): `Dry for 2 days`; null: nothing out of the ordinary. */
export function skyText({ dry, storm, rain }: Sky, tick: Tick): string | null {
  if (storm !== null) return 'A storm';
  if (rain !== null) return 'Heavy rain';
  if (dry === null) return null;
  const days = Math.floor((tick - dry) / TICKS_PER_DAY);
  return days < 1 ? 'A dry spell' : `A dry spell for ${days === 1 ? '1 day' : `${days} days`}`;
}

/** Rows of the place card on the ground of a settlement. */
export function settlementRows(s: SettlementView, tick: Tick): readonly InspectorRow[] {
  const sky = skyText(s.sky, tick);
  return [
    ...(sky === null ? [] : [{ label: 'Sky', value: sky }]),
    { label: 'Settlement', value: people(s.members.length) },
    { label: 'Stores', value: storesText(s) },
  ];
}

/** `isWhisper`: from now on the camera is held low by the rank (M5-39). */
export function settledNotice(count: number, newcomers: boolean, isWhisper = false): SaveNotice {
  const news = newcomers
    ? 'came to your effigy and settled nearby'
    : 'found a new home on dry land';
  const more = isWhisper
    ? 'To them you are only a whisper: you see as far as the smoke of their village. The deeper they believe, the higher you rise.'
    : 'Tap their settlement to see how they live.';
  return { text: `${people(count)} ${news}. ${more}`, reload: false };
}

/** The one moment at which the god rises to the village rank (M5-39); `rise`: null: they see it all. */
export function villageRankNotice(rise: (() => void) | null): SaveNotice {
  return {
    text: 'They have prayed to you, and you have grown. You can now rise above their whole village, and raise more effigies.',
    reload: false,
    ...(rise ? { action: { label: 'Rise', run: rise } } : {}),
  };
}

export const NO_SITE_NOTICE: SaveNotice = {
  text: 'People want to live near your effigy, but there is no dry, gentle ground in sight. Another effigy may help.',
  reload: false,
};

/**
 * Whether to tell now that there is no place to live: once per wait, however often the search starts
 * again. `told`: the player knows already.
 */
export function createNoSiteNews(): { update(settling: Settling): boolean; told: boolean } {
  return {
    told: false,
    update(settling) {
      if (settling === null) this.told = false;
      if (settling !== 'noSite' || this.told) return false;
      this.told = true;
      return true;
    },
  };
}
