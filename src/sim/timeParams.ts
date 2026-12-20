/**
 * Debug URL parameters for the world clock (M2-08), parsed by the app at start-up:
 * `?tick=N` starts the sim at tick N (integer >= 0, e.g. for screenshots at a given season and
 * time of day) and `?speed=S` at time speed S (one of `TIME_SPEEDS`; `?speed=0` starts paused).
 * Pure string parsing. See docs/ARCHITECTURE.md, "Day/night and seasons".
 */

import { type TimeSpeed, isTimeSpeed } from '../shared/commands';
import type { Tick } from '../shared/types';

/** `?tick=` as a start tick, or null when missing or not an integer >= 0. */
export function parseStartTick(search: string): Tick | null {
  const raw = new URLSearchParams(search).get('tick');
  if (raw === null || !/^\d{1,15}$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

/** `?speed=` as a time speed, or null when missing or not one of `TIME_SPEEDS`. */
export function parseTimeSpeed(search: string): TimeSpeed | null {
  const raw = new URLSearchParams(search).get('speed');
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw.trim());
  return isTimeSpeed(n) ? n : null;
}
