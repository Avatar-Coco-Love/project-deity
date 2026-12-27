/**
 * What a trait, a like or a dislike does, as data for the systems that come later: mood and
 * relationships (M5-13), work speed and job choice (M5-06). Only how events are read and
 * retold is used so far (M5-33, M5-34, `sim/beliefs`).
 */

import type { Reading } from '../../shared/chronicle';
import type { Skill } from './skills';

/**
 * What a person can live through that moves their mood. Each is something the game knows or will
 * know: weather and season, place, food eaten, company, events.
 */
export const MOMENTS = [
  // Weather and light (`WeatherView`, the clock).
  'sunshine',
  'rain',
  'snow',
  'storm',
  'night',
  // Where they are (`World` queries, wildlife).
  'nearSea',
  'inForest',
  'onHeights',
  'nearAnimals',
  // What they ate last (M5-05, M5-06).
  'ateFish',
  'ateMeat',
  'ateGrain',
  'ateForage',
  // Who is there, and what the day brings (M5-05, M5-13).
  'inCompany',
  'alone',
  'withFamily',
  'atWorship',
  'idle',
  'hungry',
  'sawDeath',
  'sawMiracle',
] as const;
export type Moment = (typeof MOMENTS)[number];

export type Effect =
  /** Mood points (of 100) while, or for a while after, the moment. */
  | { readonly on: 'mood'; readonly when: Moment; readonly points: number }
  /** Factor on the speed of a kind of work. */
  | { readonly on: 'workSpeed'; readonly skill: Skill | 'any'; readonly factor: number }
  /** Points (of 100) added to a kind of work when choosing a job. */
  | { readonly on: 'jobChoice'; readonly skill: Skill; readonly points: number }
  /** Points (of 100) toward one way to read an event, or away from it. */
  | { readonly on: 'reading'; readonly reading: Reading; readonly points: number }
  /** Points (of 100) added to the trust in whoever tells them something (M5-34). */
  | { readonly on: 'trust'; readonly points: number }
  /** Points (of 100) added to the chance that a story grows when they tell it (M5-34). */
  | { readonly on: 'growth'; readonly points: number }
  /** Factor on how fast friendships or grudges grow. */
  | {
      readonly on: 'relationships';
      readonly grows: 'friendship' | 'grudge';
      readonly factor: number;
    };

/** At least one: an entry that changes nothing does not compile. */
export type Effects = readonly [Effect, ...Effect[]];
