/** What the people cost the main thread, frame by frame, for the perf HUD (M5-04). */

import type { PeopleMeter } from '../sim';
import { FrameStats, type PerfPeopleStats } from './perfStats';

export interface PeopleStopwatch extends PeopleMeter {
  /** Ends a frame that began at `nowMs`. */
  frame(nowMs: number): void;
  stats(count: number): PerfPeopleStats;
}

export function createPeopleStopwatch(now: () => number): PeopleStopwatch {
  const summaries = { rules: new FrameStats(600), thinking: new FrameStats(600) };
  const spent = { rules: 0, thinking: 0 };
  /** Parts under way, the innermost last: only that one is running. */
  const open: ('rules' | 'thinking')[] = [];
  let since = 0;
  const lap = (): void => {
    const t = now();
    const part = open[open.length - 1];
    if (part) spent[part] += t - since;
    since = t;
  };
  return {
    start(part) {
      lap();
      open.push(part);
    },
    stop() {
      lap();
      open.pop();
    },
    frame(nowMs) {
      for (const part of ['rules', 'thinking'] as const) {
        summaries[part].record(nowMs, spent[part]);
        spent[part] = 0;
      }
    },
    stats(count) {
      const rules = summaries.rules.summary();
      const thinking = summaries.thinking.summary();
      return {
        count,
        rulesMeanMs: rules.workMeanMs,
        rulesMaxMs: rules.workMaxMs,
        thinkingMeanMs: thinking.workMeanMs,
        thinkingMaxMs: thinking.workMaxMs,
      };
    },
  };
}
