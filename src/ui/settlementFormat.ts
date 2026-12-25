/** What the player reads about a settlement (M5-03). Pure, tested. */

import { RESOURCES, type SettlementView } from '../sim/settlements';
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

/** Rows of the place card on the ground of a settlement. */
export function settlementRows(s: SettlementView): readonly InspectorRow[] {
  return [
    { label: 'Settlement', value: people(s.members.length) },
    { label: 'Stores', value: storesText(s) },
  ];
}

export function settledNotice(count: number): SaveNotice {
  return {
    text: `${people(count)} came to your effigy and settled nearby. Tap their tent to see how they live.`,
    reload: false,
  };
}

export const NO_SITE_NOTICE: SaveNotice = {
  text: 'People want to live near your effigy, but there is no dry, gentle ground in sight. Another effigy may help.',
  reload: false,
};
