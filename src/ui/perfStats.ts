/**
 * Perf HUD data (M1-08): frame-time statistics over a fixed ring buffer, the performance budgets
 * from docs/ARCHITECTURE.md ("Performance budgets"), and the formatting / budget checks the HUD
 * shows. Pure: no three.js, no DOM, no allocation per recorded frame. `perfHud.ts` is the thin
 * DOM part.
 */

/** Budgets from docs/ARCHITECTURE.md, "Performance budgets" (requirements, not goals). */
export const PERF_BUDGETS = {
  /** Minimum FPS during rotation/zoom. */
  minFps: 30,
  /** Target FPS. */
  targetFps: 60,
  /** Visible triangles. */
  triangles: 150_000,
  /** Draw calls. */
  drawCalls: 150,
  /** Main-thread work per frame (ms). */
  frameWorkMs: 10,
  /** People on the main thread (ms per frame): mean at 1x, mean faster, longest frame (M5-04). */
  peopleMs: 0.1,
  peopleFastMs: 1,
  peopleFrameMs: 3,
  /** JS heap (MB, 2^20 bytes). */
  heapMb: 300,
  /** Initial load, transferred (MB). */
  initialLoadMb: 5,
} as const;

/** Window (ms) of the smoothed FPS. */
export const FPS_WINDOW_MS = 1000;
/** Window (ms) of the 1% low, worst frame and frame-work figures. */
export const LOW_WINDOW_MS = 5000;
/** Frames kept: 5 s at 240 Hz fits. */
const FRAME_STATS_CAPACITY = 1200;

/** Frame-time figures over the recent past (see {@link FrameStats.summary}). */
export interface FrameSummary {
  /** Frames per second over the last {@link FPS_WINDOW_MS} (0 before two frames). */
  readonly fps: number;
  /** "1% low": 1000 / the 99th-percentile frame interval over {@link LOW_WINDOW_MS}. */
  readonly fpsLow1: number;
  /** Longest frame interval (ms) over {@link LOW_WINDOW_MS}. */
  readonly worstFrameMs: number;
  /** Mean main-thread work per frame (ms) over {@link LOW_WINDOW_MS}. */
  readonly workMeanMs: number;
  /** Largest main-thread work of one frame (ms) over {@link LOW_WINDOW_MS}. */
  readonly workMaxMs: number;
  /** Frames in the {@link LOW_WINDOW_MS} window. */
  readonly frames: number;
}

/**
 * Ring buffer of frames: start timestamp (ms) and main-thread work (ms). `record` is O(1) and
 * allocation-free; `summary` (a few times a second) sorts a preallocated scratch array.
 */
export class FrameStats {
  readonly #t: Float64Array;
  readonly #work: Float64Array;
  readonly #scratch: Float64Array;
  #head = 0; // next write index
  #count = 0;

  constructor(capacity = FRAME_STATS_CAPACITY) {
    if (!(capacity >= 2)) throw new RangeError('capacity must be >= 2');
    this.#t = new Float64Array(capacity);
    this.#work = new Float64Array(capacity);
    this.#scratch = new Float64Array(capacity);
  }

  /** Number of frames held. */
  get count(): number {
    return this.#count;
  }

  /** Records a frame that started at `timeMs` and took `workMs` of main-thread work. */
  record(timeMs: number, workMs: number): void {
    const cap = this.#t.length;
    this.#t[this.#head] = timeMs;
    this.#work[this.#head] = workMs;
    this.#head = (this.#head + 1) % cap;
    if (this.#count < cap) this.#count++;
  }

  clear(): void {
    this.#head = 0;
    this.#count = 0;
  }

  /** Figures for the frames up to `nowMs` (default: the latest frame's timestamp). */
  summary(nowMs?: number): FrameSummary {
    const cap = this.#t.length;
    const n = this.#count;
    if (n === 0) {
      return { fps: 0, fpsLow1: 0, worstFrameMs: 0, workMeanMs: 0, workMaxMs: 0, frames: 0 };
    }
    const last = (this.#head - 1 + cap) % cap;
    const now = nowMs ?? (this.#t[last] as number);
    let fpsFrames = 0;
    let fpsSpan = 0;
    let intervals = 0;
    let worst = 0;
    let frames = 0;
    let workSum = 0;
    let workMax = 0;
    // Walk newest to oldest; interval i = t[i] - t[i - 1].
    for (let k = 0; k < n; k++) {
      const i = (last - k + cap) % cap;
      const t = this.#t[i] as number;
      const age = now - t;
      if (age > LOW_WINDOW_MS) break;
      frames++;
      const w = this.#work[i] as number;
      workSum += w;
      if (w > workMax) workMax = w;
      if (k + 1 >= n) continue; // the oldest frame has no interval
      const prev = this.#t[(i - 1 + cap) % cap] as number;
      const dt = t - prev;
      if (!(dt > 0)) continue;
      if (age <= FPS_WINDOW_MS) {
        fpsFrames++;
        fpsSpan += dt;
      }
      this.#scratch[intervals++] = dt;
      if (dt > worst) worst = dt;
    }
    let fpsLow1 = 0;
    if (intervals > 0) {
      const sorted = this.#scratch.subarray(0, intervals).sort();
      const p99 = sorted[Math.min(intervals - 1, Math.floor(intervals * 0.99))] as number;
      fpsLow1 = 1000 / p99;
    }
    return {
      fps: fpsSpan > 0 ? (fpsFrames * 1000) / fpsSpan : 0,
      fpsLow1,
      worstFrameMs: worst,
      workMeanMs: frames > 0 ? workSum / frames : 0,
      workMaxMs: workMax,
      frames,
    };
  }
}

/** Chunk LOD counters (a subset of `ChunkLodStats`). */
export interface PerfChunkStats {
  readonly selected: number;
  readonly drawn: number;
  readonly cached: number;
  /** Requested from the builder, not yet received (shown as "building"). */
  readonly pending: number;
  /** Fallback parts of coarser chunks drawn for missing leaves (M3-19; shown when > 0). */
  readonly parts?: number;
  /** Missing-leaf regions drawn as nothing (M3-19; shown when > 0). */
  readonly holes?: number;
}

/** Chunk worker pool counters (a subset of `WorkerChunkBuilderStats`). */
export interface PerfPoolStats {
  readonly workers: number;
  readonly inFlight: number;
  readonly queued: number;
  readonly built: number;
  readonly meanBuildMs: number;
  readonly usingFallback: boolean;
}

/** Sim counters (M2-08): time speed and the main-thread cost of stepping it per frame. */
export interface PerfSimStats {
  readonly tick: number;
  readonly speed: number;
  /** Mean / max ms per frame spent in the sim driver + `setTime` (last 5 s). */
  readonly stepMeanMs: number;
  readonly stepMaxMs: number;
}

/** What the people cost the main thread per frame (M5-04): mean and max of the last seconds. */
export interface PerfPeopleStats {
  readonly count: number;
  /** Settlements and the steps of the people. */
  readonly rulesMeanMs: number;
  readonly rulesMaxMs: number;
  /** What could move to a worker: finding paths. */
  readonly thinkingMeanMs: number;
  readonly thinkingMaxMs: number;
}

/** Renderer and chunk counters (the scene's `PlanetScene.perf` fits this structurally). */
export interface PerfCounters {
  readonly triangles: number;
  readonly drawCalls: number;
  readonly chunks: PerfChunkStats;
  /** Null when chunks are built on the main thread (no workers). */
  readonly pool: PerfPoolStats | null;
  /** Sim stepping cost, when the app reports it (M2-08). */
  readonly sim?: PerfSimStats | null;
  /** People counters (M5-04), once there are people. */
  readonly people?: PerfPeopleStats | null;
  /** Weather worker counters (M2-10), once the weather runs. */
  readonly weather?: PerfWeatherStats | null;
}

/** Weather counters (M2-10): the model step time in its worker and how far it is behind. */
export interface PerfWeatherStats {
  readonly step: number;
  readonly stepMs: number;
  readonly lagSteps: number;
}

/** Everything the HUD shows; also what `window.__deityPerf()` returns. */
export interface PerfSnapshot extends PerfCounters {
  readonly frame: FrameSummary;
  /** Used JS heap (MB), or null where the browser does not report it. */
  readonly heapMb: number | null;
  /** Planet generation time once known. */
  readonly planet: {
    readonly workerMs: number;
    readonly totalMs: number;
    /** Loaded from the planet cache (M2-13) instead of generated. */
    readonly fromCache?: boolean;
  } | null;
}

/** Budget state of a HUD row: within budget, below target, or over budget. */
export type PerfLevel = 'ok' | 'warn' | 'over';

export interface PerfRow {
  readonly label: string;
  readonly value: string;
  readonly level: PerfLevel;
}

/** The labels of {@link perfRows}, in order (the HUD creates one line per label). */
export const PERF_ROW_LABELS = [
  'FPS',
  'Frame',
  'Main thread',
  'Triangles',
  'Draw calls',
  'Chunks',
  'Workers',
  'Chunk build',
  'Sim',
  'People',
  'Weather',
  'Heap',
  'Planet gen',
] as const;

/** Over what people may cost (docs/ARCHITECTURE.md, "Where people think"). */
function isPeopleSlow(p: PerfPeopleStats, speed: number, budgets: typeof PERF_BUDGETS): boolean {
  const mean = p.rulesMeanMs + p.thinkingMeanMs;
  const most = speed > 1 ? budgets.peopleFastMs : budgets.peopleMs;
  return mean > most || Math.max(p.rulesMaxMs, p.thinkingMaxMs) > budgets.peopleFrameMs;
}

/** Smoothed FPS this far under the target still counts as on target. */
const FPS_TARGET_SLACK = 5;

const fixed = (x: number, digits: number): string => (Number.isFinite(x) ? x.toFixed(digits) : '-');
const thousands = (x: number): string => Math.round(x).toLocaleString('en-US');

/**
 * HUD rows for `s`, with budget checks: FPS (smoothed or 1% low) under 30 is over budget, smoothed
 * under 55 below target; mean main-thread work over 10 ms is over budget, a single frame over it a
 * warning; triangles, draw calls and heap over their budgets; chunk building on the main thread
 * (worker fallback) a warning. One row per {@link PERF_ROW_LABELS} entry.
 */
export function perfRows(s: PerfSnapshot, budgets = PERF_BUDGETS): PerfRow[] {
  const f = s.frame;
  // Over budget when the smoothed FPS or the 1% low is under the minimum; below target when the
  // smoothed FPS is more than FPS_TARGET_SLACK under the target (vsync jitter is not a warning).
  const fpsLevel: PerfLevel =
    f.frames < 2
      ? 'ok'
      : Math.min(f.fps, f.fpsLow1) < budgets.minFps
        ? 'over'
        : f.fps < budgets.targetFps - FPS_TARGET_SLACK
          ? 'warn'
          : 'ok';
  const pool = s.pool;
  return [
    {
      label: 'FPS',
      value: `${fixed(f.fps, 0)} (1% low ${fixed(f.fpsLow1, 0)})`,
      level: fpsLevel,
    },
    {
      label: 'Frame',
      value: `worst ${fixed(f.worstFrameMs, 1)} ms`,
      level: f.worstFrameMs > 1000 / budgets.minFps ? 'warn' : 'ok',
    },
    {
      label: 'Main thread',
      value: `${fixed(f.workMeanMs, 2)} ms (max ${fixed(f.workMaxMs, 1)})`,
      level:
        f.workMeanMs > budgets.frameWorkMs
          ? 'over'
          : f.workMaxMs > budgets.frameWorkMs
            ? 'warn'
            : 'ok',
    },
    {
      label: 'Triangles',
      value: thousands(s.triangles),
      level: s.triangles > budgets.triangles ? 'over' : 'ok',
    },
    {
      label: 'Draw calls',
      value: String(s.drawCalls),
      level: s.drawCalls > budgets.drawCalls ? 'over' : 'ok',
    },
    {
      label: 'Chunks',
      value:
        `${s.chunks.drawn}/${s.chunks.selected} drawn` +
        (s.chunks.parts ? ` +${s.chunks.parts} parts` : '') +
        (s.chunks.holes ? `, ${s.chunks.holes} holes` : '') +
        `, ${s.chunks.cached} cached, ${s.chunks.pending} building`,
      level: 'ok',
    },
    {
      label: 'Workers',
      value: pool
        ? pool.usingFallback
          ? 'main thread (fallback)'
          : `${pool.workers}: ${pool.inFlight} in flight, ${pool.queued} queued`
        : 'none (main thread)',
      level: pool && !pool.usingFallback ? 'ok' : 'warn',
    },
    {
      label: 'Chunk build',
      value: pool && pool.built > 0 ? `${pool.built} @ ${fixed(pool.meanBuildMs, 1)} ms` : '-',
      level: 'ok',
    },
    {
      label: 'Sim',
      value: s.sim
        ? `x${s.sim.speed}: ${fixed(s.sim.stepMeanMs, 3)} ms/frame (max ${fixed(s.sim.stepMaxMs, 2)})`
        : '-',
      level: 'ok',
    },
    {
      label: 'People',
      value: s.people
        ? `${s.people.count}: rules ${fixed(s.people.rulesMeanMs, 3)} (max ` +
          `${fixed(s.people.rulesMaxMs, 2)}), thinking ${fixed(s.people.thinkingMeanMs, 3)} (max ` +
          `${fixed(s.people.thinkingMaxMs, 2)}) ms/frame`
        : '-',
      level: s.people && isPeopleSlow(s.people, s.sim?.speed ?? 1, budgets) ? 'warn' : 'ok',
    },
    {
      label: 'Weather',
      value: s.weather
        ? `${fixed(s.weather.stepMs, 2)} ms/step (worker), ${s.weather.lagSteps} behind`
        : '-',
      // More than 5 s of sim time behind the clock: the worker does not keep up.
      level: s.weather && s.weather.lagSteps > 50 ? 'warn' : 'ok',
    },
    {
      label: 'Heap',
      value: s.heapMb === null ? 'n/a' : `${fixed(s.heapMb, 0)} MB`,
      level: s.heapMb !== null && s.heapMb > budgets.heapMb ? 'over' : 'ok',
    },
    {
      label: 'Planet gen',
      value: s.planet
        ? `${fixed(s.planet.workerMs, 0)} ms worker${s.planet.fromCache ? ' (cached)' : ''} / ` +
          `${fixed(s.planet.totalMs, 0)} ms total`
        : 'pending',
      level: 'ok',
    },
  ];
}

/** True when the URL query asks for the HUD at start-up (`?perf`, `?perf=1`, `?perf=true`). */
export function parsePerfFlag(search: string): boolean {
  const raw = new URLSearchParams(search).get('perf');
  return raw !== null && raw !== '0' && raw.toLowerCase() !== 'false';
}

/** Used JS heap in MB from a `performance`-like object (Chromium's `performance.memory`), else null. */
export function heapMbFrom(perf: unknown): number | null {
  const mem = (perf as { memory?: { usedJSHeapSize?: unknown } } | null | undefined)?.memory;
  const used = mem?.usedJSHeapSize;
  return typeof used === 'number' && Number.isFinite(used) ? used / (1024 * 1024) : null;
}
