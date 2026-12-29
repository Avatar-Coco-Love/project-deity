/**
 * The god's powers as the player meets them, defined once (M5-54): the fan of the hand shows them,
 * and so does the ring around a held place (M5-55). Pure, tested. A new power is an entry here and
 * what `main.ts` does with it; until it has a price nobody sees it.
 */

import type { ShapeLandKind, SkyMiracleKind, TimeSpeed } from '../shared/commands';
import type { PowerUse } from '../render/planetScene';
import { LIGHTNING, RAIN, SHAPE_LAND } from '../sim/miracles';
import type { FaithView, SimView } from '../sim/sim';
import { hasFaithFor, waitSentence } from './faithFormat';
import type { IconId } from './icons';
import { rejectionText, shapeRejectionText, skyRejectionText } from './rejectionText';

export type PowerId = ShapeLandKind | SkyMiracleKind | 'placeEffigy';

export interface Power {
  readonly id: PowerId;
  /** One short word: it stands on a button. */
  readonly name: string;
  readonly icon: IconId;
  /** Of the button while it is on; dark text must be readable on it. */
  readonly color: string;
  /** What one finger does while it is on: draws a stroke, or taps a place. */
  readonly use: PowerUse;
  /** Whole faith for one use. Null: planned, not in the game yet, not shown. */
  readonly cost: ((faith: Pick<FaithView, 'effigyCost'>) => number) | null;
  /** Only once an effigy stands. */
  readonly needsEffigy: boolean;
  /** What to do now, shown while it is on and no place is chosen; null: its flow has its own. */
  readonly hint: string | null;
  readonly tooDear: (cost: number) => string;
}

const shaping = (id: ShapeLandKind) =>
  ({
    id,
    use: 'stroke',
    cost: () => SHAPE_LAND.cost,
    needsEffigy: true,
    hint: null,
    tooDear: (cost: number) => shapeRejectionText(id, 'faith', cost),
  }) as const;

/** In the order of the fan, from straight above the hand to its left. */
export const POWERS: readonly Power[] = [
  { ...shaping('raiseLand'), name: 'Raise', icon: 'raise', color: '#ffc35a' },
  { ...shaping('lowerLand'), name: 'Lower', icon: 'lower', color: '#6fc3ff' },
  {
    id: 'placeEffigy',
    name: 'Effigy',
    icon: 'effigy',
    color: '#ffe9b8',
    use: 'place',
    cost: ({ effigyCost }) => effigyCost,
    needsEffigy: false,
    hint: 'Tap the place where the effigy shall stand.',
    tooDear: (cost) => rejectionText('faith', cost),
  },
  {
    id: 'rain',
    name: 'Rain',
    icon: 'rain',
    color: '#9fd8e8',
    use: 'place',
    cost: () => RAIN.cost,
    needsEffigy: true,
    hint: 'Tap the place where it shall rain.',
    tooDear: () => skyRejectionText('rain', 'faith'),
  },
  {
    id: 'lightning',
    name: 'Lightning',
    icon: 'lightning',
    color: '#d9c2ff',
    use: 'place',
    cost: () => LIGHTNING.cost,
    needsEffigy: true,
    hint: 'Tap the place where lightning shall strike.',
    tooDear: () => skyRejectionText('lightning', 'faith'),
  },
];

/** A power the player can see now. */
export interface PowerOffer {
  readonly power: Power;
  readonly cost: number;
  readonly isAffordable: boolean;
  /** What to read when it is not. */
  readonly refusal: string;
  /** It would help whoever the guidance speaks of (M5-45): it glows. */
  readonly isCalled: boolean;
}

/** Those the god has in a world (M5-39): in some, further effigies come with the village rank. */
export function powersIn({
  canRaiseEffigies,
}: Pick<SimView, 'canRaiseEffigies'>): readonly Power[] {
  return canRaiseEffigies ? POWERS : POWERS.filter((p) => p.id !== 'placeEffigy');
}

/** What the god can do now, in the order of the table. */
export function powerOffers(
  faith: Pick<FaithView, 'units' | 'perHour' | 'effigyCost'> & Partial<Pick<FaithView, 'worship'>>,
  effigies: number,
  speed: TimeSpeed,
  powers: readonly Power[] = POWERS,
  called: readonly PowerId[] = [],
): PowerOffer[] {
  return powers.flatMap((power) => {
    if (!power.cost || (power.needsEffigy && effigies === 0)) return [];
    const cost = power.cost(faith);
    const isAffordable = hasFaithFor(faith, cost);
    const refusal = isAffordable
      ? ''
      : `${power.tooDear(cost)} ${waitSentence(faith, cost, speed)}`;
    return [{ power, cost, isAffordable, refusal, isCalled: called.includes(power.id) }];
  });
}
