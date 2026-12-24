/**
 * History as facts (M5-02): when, what kind, who, numbers. Sentences are written when shown
 * (M5-09); nothing stores prose. What the records already say (births, deaths, children) is no
 * fact of its own.
 */

import type { EntityId, Tick } from '../../shared/types';
import { SKILL_COUNT } from './skills';

/** Fact kinds. Stable (saved): append new ones at the end, keep retired ones. */
export const FactKind = {
  Married: 0,
  TakenIn: 1,
  SavedLife: 2,
  Slew: 3,
  Jilted: 4,
  StoleHerd: 5,
  BurnedStore: 6,
  Befriended: 7,
  Quarrelled: 8,
  Taught: 9,
} as const;
export type FactKind = (typeof FactKind)[keyof typeof FactKind];

/** Plain data. The same fact can be in the history of several people. */
export interface Fact {
  readonly tick: Tick;
  readonly kind: FactKind;
  /** Persons, living or dead, in the order of `FactInfo.who`. */
  readonly who: readonly EntityId[];
  /** Whole numbers, in the order of `FactInfo.numbers`. */
  readonly numbers: readonly number[];
}

export interface FactInfo {
  readonly name: string;
  /** Kept for good. Others fade: see {@link rememberFact}. */
  readonly major: boolean;
  /** The part each person of `who` has in it. */
  readonly who: readonly string[];
  /** What each number means, and the highest it can be (the lowest is 0). */
  readonly numbers: readonly { readonly what: string; readonly max: number }[];
  /** Can set two houses against each other: `who[0]` wronged `who[1]`. */
  readonly startsFeud?: true;
}

/** By {@link FactKind}. */
export const FACTS = [
  { name: 'married', major: true, who: ['spouse', 'spouse'], numbers: [] },
  { name: 'taken in', major: true, who: ['stranger', 'host'], numbers: [] },
  { name: 'saved a life', major: true, who: ['rescuer', 'rescued'], numbers: [] },
  { name: 'slew', major: true, who: ['killer', 'victim'], numbers: [], startsFeud: true },
  {
    name: 'broke a betrothal',
    major: true,
    who: ['jilter', 'jilted'],
    numbers: [],
    startsFeud: true,
  },
  {
    name: 'stole a herd',
    major: true,
    who: ['thief', 'owner'],
    numbers: [{ what: 'animals', max: 1000 }],
    startsFeud: true,
  },
  {
    name: 'burned the winter store',
    major: true,
    who: ['culprit', 'owner'],
    numbers: [],
    startsFeud: true,
  },
  { name: 'became friends', major: false, who: ['friend', 'friend'], numbers: [] },
  { name: 'quarrelled', major: false, who: ['one', 'other'], numbers: [] },
  {
    name: 'taught a skill',
    major: false,
    who: ['teacher', 'pupil'],
    numbers: [{ what: 'skill', max: SKILL_COUNT - 1 }],
  },
] as const satisfies Readonly<Record<FactKind, FactInfo>> & readonly FactInfo[];

/** Minor facts a person remembers. */
export const MAX_MINOR_FACTS = 12;

/** `history` (oldest first) with `fact` in its place; past the cap the oldest minor one is lost. */
export function rememberFact(history: readonly Fact[], fact: Fact): readonly Fact[] {
  let at = history.length;
  while (at > 0 && (history[at - 1] as Fact).tick > fact.tick) at--;
  const next = [...history.slice(0, at), fact, ...history.slice(at)];
  const minor = next.filter((f) => !FACTS[f.kind].major);
  return minor.length > MAX_MINOR_FACTS ? next.filter((f) => f !== minor[0]) : next;
}
