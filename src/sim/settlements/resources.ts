/**
 * What a settlement keeps in store (M5-03), and how it comes and goes. Until people have jobs
 * (M5-06) every adult brings home a little of everything, as long as there is room for it: enough
 * for any mix of ages, whatever the land around. Nothing is taken from the land yet.
 */

import { TICKS_PER_DAY } from '../clock';
import { SETTLEMENT_PARAMS } from './params';

/** Resource ids: the index in `Settlement.stocks`. Saved: append new ones at the end. */
export const Resource = { Food: 0, Water: 1, Wood: 2 } as const;
export type Resource = (typeof Resource)[keyof typeof Resource];

export interface ResourceInfo {
  readonly name: string;
  /** People take it when they eat and drink (M5-05), as much as they went without; the rest is used evenly. */
  readonly meals: boolean;
  /** Used by one person, kg per game day. */
  readonly adult: number;
  readonly child: number;
  /** Brought home by one adult, kg per game day at most. */
  readonly gathered: number;
  /** Room for so many days of need. */
  readonly roomDays: number;
  /** A group arrives with so many days of need. */
  readonly broughtDays: number;
}

/** By {@link Resource}. */
export const RESOURCES: readonly ResourceInfo[] = [
  { name: 'food', meals: true, adult: 1, child: 0.6, gathered: 2.5, roomDays: 10, broughtDays: 5 },
  { name: 'water', meals: true, adult: 3, child: 2, gathered: 8, roomDays: 2, broughtDays: 1 },
  { name: 'wood', meals: false, adult: 2, child: 1, gathered: 5, roomDays: 6, broughtDays: 2 },
];

const STEPS_PER_DAY = TICKS_PER_DAY / SETTLEMENT_PARAMS.stepTicks;
/**
 * Stocks are whole numbers of 1/1,920 kg, so 0.1 kg per day is one unit per step: nothing is lost
 * to rounding. A change of the unit, of the step or of the day needs a migration of the save.
 */
export const STOCK_UNITS_PER_KG = 1920;
const perStep = (kgPerDay: number): number =>
  Math.round((kgPerDay * STOCK_UNITS_PER_KG) / STEPS_PER_DAY);

/** What a person needs in a step of 50 ticks, in units: the measure of hunger and thirst. */
export function mealUnits(resource: Resource, adult: boolean): number {
  const info = RESOURCES[resource] as ResourceInfo;
  return perStep(adult ? info.adult : info.child);
}

/** Who eats and who works. */
export interface Hands {
  readonly adults: number;
  readonly children: number;
}

/** One step of one stock, in units. `stock + gathered - used` is what is left, never below 0. */
export interface Flow {
  readonly need: number;
  readonly gathered: number;
  /** What the step itself takes: nothing of meals, else the need as far as there is enough. */
  readonly used: number;
  /** Most that is stored. */
  readonly room: number;
}

/** `share`: how much of what they could bring home there is to find now. */
export function flowOf(
  info: ResourceInfo,
  stock: number,
  { adults, children }: Hands,
  share = 1,
): Flow {
  const need = adults * perStep(info.adult) + children * perStep(info.child);
  const room = need * STEPS_PER_DAY * info.roomDays;
  const wanted = info.meals ? 0 : need;
  // They gather what they use and what still fits.
  const found = Math.floor(adults * perStep(info.gathered) * share);
  const gathered = Math.min(found, Math.max(0, room + wanted - stock));
  return { need, gathered, used: Math.min(wanted, stock + gathered), room };
}

/** What a group carries with it, by {@link Resource}, in units. */
export function broughtStocks(hands: Hands): readonly number[] {
  return RESOURCES.map((r) => flowOf(r, 0, hands).need * STEPS_PER_DAY * r.broughtDays);
}

/** One stock for those who show or judge it, in kg and kg per game day. */
export interface Store {
  readonly kg: number;
  readonly roomKg: number;
  readonly needPerDay: number;
  readonly gatheredPerDay: number;
  /** How long it lasts if nothing more comes in; Infinity if nobody needs any. */
  readonly days: number;
}

export function storeOf(stock: number, { need, gathered, room }: Flow): Store {
  const perDay = (units: number): number => (units * STEPS_PER_DAY) / STOCK_UNITS_PER_KG;
  return Object.freeze({
    kg: stock / STOCK_UNITS_PER_KG,
    roomKg: room / STOCK_UNITS_PER_KG,
    needPerDay: perDay(need),
    gatheredPerDay: perDay(gathered),
    days: need > 0 ? stock / (need * STEPS_PER_DAY) : Infinity,
  });
}
