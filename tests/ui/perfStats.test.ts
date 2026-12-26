import { describe, expect, it } from 'vitest';
import {
  FPS_WINDOW_MS,
  FrameStats,
  LOW_WINDOW_MS,
  PERF_BUDGETS,
  PERF_ROW_LABELS,
  heapMbFrom,
  parsePerfFlag,
  perfRows,
  type PerfSnapshot,
} from '../../src/ui/perfStats';

/** Records `n` frames `dtMs` apart from `t0`, each with `workMs` of work; returns the last time. */
function run(stats: FrameStats, t0: number, n: number, dtMs: number, workMs = 1): number {
  let t = t0;
  for (let i = 0; i < n; i++) {
    stats.record(t, workMs);
    t += dtMs;
  }
  return t - dtMs;
}

const snapshot = (over: Partial<PerfSnapshot> = {}): PerfSnapshot => ({
  frame: { fps: 60, fpsLow1: 58, worstFrameMs: 18, workMeanMs: 2, workMaxMs: 4, frames: 300 },
  triangles: 100_000,
  drawCalls: 50,
  chunks: { selected: 40, drawn: 38, cached: 90, pending: 2 },
  pool: { workers: 3, inFlight: 2, queued: 4, built: 120, meanBuildMs: 4.2, usingFallback: false },
  heapMb: 80,
  planet: { workerMs: 900, totalMs: 1000 },
  ...over,
});

const row = (s: PerfSnapshot, label: string) => {
  const r = perfRows(s).find((x) => x.label === label);
  if (!r) throw new Error(label);
  return r;
};

describe('FrameStats', () => {
  it('is empty before any frame', () => {
    expect(new FrameStats().summary()).toEqual({
      fps: 0,
      fpsLow1: 0,
      worstFrameMs: 0,
      workMeanMs: 0,
      workMaxMs: 0,
      frames: 0,
    });
    expect(() => new FrameStats(1)).toThrow(RangeError);
  });

  it('measures a steady 60 FPS', () => {
    const s = new FrameStats();
    run(s, 0, 600, 1000 / 60, 3);
    const sum = s.summary();
    expect(sum.fps).toBeCloseTo(60, 6);
    expect(sum.fpsLow1).toBeCloseTo(60, 6);
    expect(sum.worstFrameMs).toBeCloseTo(1000 / 60, 6);
    expect(sum.workMeanMs).toBeCloseTo(3, 12);
    expect(sum.workMaxMs).toBe(3);
    // 5 s window at 60 Hz: 301 frames (both ends inclusive).
    expect(sum.frames).toBe(301);
  });

  it('reports hitches in the 1% low and worst frame, not the smoothed FPS once they age out', () => {
    const s = new FrameStats();
    let t = run(s, 0, 300, 10); // 100 FPS
    // Three 100 ms hitches among the last 5 s of 10 ms frames.
    for (let i = 0; i < 3; i++) {
      t += 100;
      s.record(t, 12);
      t = run(s, t + 10, 100, 10);
    }
    run(s, t + 10, 120, 10);
    const sum = s.summary();
    expect(sum.worstFrameMs).toBeCloseTo(100, 9);
    // 3 hitches in ~ 400 intervals: under 1%, so the 99th percentile is still a normal frame...
    expect(sum.fpsLow1).toBeCloseTo(100, 6);
    // ...but the max work is the hitch frame's.
    expect(sum.workMaxMs).toBe(12);
    // The last second is clean.
    expect(sum.fps).toBeCloseTo(100, 6);
    // Many hitches: the 1% low drops to the hitch rate.
    const h = new FrameStats();
    let u = 0;
    for (let i = 0; i < 300; i++) {
      h.record(u, 1);
      u += i % 20 === 0 ? 50 : 10;
    }
    expect(h.summary().fpsLow1).toBeCloseTo(20, 6);
  });

  it('only counts the fps window for fps and the low window for the rest', () => {
    const s = new FrameStats();
    let t = run(s, 0, 200, 50, 20); // 20 FPS, heavy work
    t = run(s, t + 10, 200, 10, 1); // then 2 s at 100 FPS, light work
    const sum = s.summary();
    expect(sum.fps).toBeCloseTo(100, 6);
    expect(sum.worstFrameMs).toBe(50);
    expect(sum.workMaxMs).toBe(20);
    // Well after the last frame, everything has aged out of the windows.
    const later = s.summary(t + LOW_WINDOW_MS + FPS_WINDOW_MS);
    expect(later.frames).toBe(0);
    expect(later.fps).toBe(0);
  });

  it('wraps around its ring buffer without losing the recent frames', () => {
    const s = new FrameStats(64);
    run(s, 0, 1000, 20, 2);
    expect(s.count).toBe(64);
    const sum = s.summary();
    expect(sum.frames).toBe(64);
    expect(sum.fps).toBeCloseTo(50, 6);
    s.clear();
    expect(s.summary().frames).toBe(0);
  });
});

describe('perfRows', () => {
  it('has one row per label, all within budget for a healthy snapshot', () => {
    const rows = perfRows(snapshot());
    expect(rows.map((r) => r.label)).toEqual([...PERF_ROW_LABELS]);
    expect(rows.every((r) => r.level === 'ok')).toBe(true);
    expect(row(snapshot(), 'Triangles').value).toBe('100,000');
    expect(row(snapshot(), 'Chunks').value).toBe('38/40 drawn, 90 cached, 2 building');
    const partial = snapshot({
      chunks: { selected: 40, drawn: 30, parts: 6, holes: 1, cached: 90, pending: 9 },
    });
    expect(row(partial, 'Chunks').value).toBe(
      '30/40 drawn +6 parts, 1 holes, 90 cached, 9 building',
    );
    expect(row(snapshot(), 'Workers').value).toBe('3: 2 in flight, 4 queued');
    expect(row(snapshot(), 'Chunk build').value).toBe('120 @ 4.2 ms');
    expect(row(snapshot(), 'Planet gen').value).toBe('900 ms worker / 1000 ms total');
    const cached = { workerMs: 80, totalMs: 200, fromCache: true };
    expect(row({ ...snapshot(), planet: cached }, 'Planet gen').value).toBe(
      '80 ms worker (cached) / 200 ms total',
    );
    expect(row(snapshot(), 'Sim').value).toBe('-');
    const sim = { tick: 5, speed: 100, stepMeanMs: 0.0123, stepMaxMs: 0.25 };
    expect(row({ ...snapshot(), sim }, 'Sim').value).toBe('x100: 0.012 ms/frame (max 0.25)');
    expect(row(snapshot(), 'People').value).toBe('-');
    const people = {
      count: 41,
      rulesMeanMs: 0.02,
      rulesMaxMs: 0.3,
      thinkingMeanMs: 0.004,
      thinkingMaxMs: 0.5,
    };
    expect(row({ ...snapshot(), people }, 'People')).toMatchObject({
      value: '41: rules 0.020 (max 0.30), thinking 0.004 (max 0.50) ms/frame',
      level: 'ok',
    });
    const busy = { ...people, thinkingMeanMs: 0.2 };
    expect(row({ ...snapshot(), sim, people: busy }, 'People').level).toBe('ok');
    const normal = { ...sim, speed: 1 };
    expect(row({ ...snapshot(), sim: normal, people: busy }, 'People').level).toBe('warn');
    const jerky = { ...people, thinkingMaxMs: 4 };
    expect(row({ ...snapshot(), people: jerky }, 'People').level).toBe('warn');
    expect(row(snapshot(), 'Weather').value).toBe('-');
    const weather = { step: 4000, stepMs: 0.734, lagSteps: 3 };
    expect(row({ ...snapshot(), weather }, 'Weather')).toMatchObject({
      value: '0.73 ms/step (worker), 3 behind',
      level: 'ok',
    });
    expect(row({ ...snapshot(), weather: { ...weather, lagSteps: 400 } }, 'Weather').level).toBe(
      'warn',
    );
  });

  it('flags every budget violation', () => {
    const b = PERF_BUDGETS;
    const frame = snapshot().frame;
    expect(row(snapshot({ triangles: b.triangles + 1 }), 'Triangles').level).toBe('over');
    expect(row(snapshot({ triangles: b.triangles }), 'Triangles').level).toBe('ok');
    expect(row(snapshot({ drawCalls: b.drawCalls + 1 }), 'Draw calls').level).toBe('over');
    expect(row(snapshot({ heapMb: b.heapMb + 1 }), 'Heap').level).toBe('over');
    expect(row(snapshot({ frame: { ...frame, fps: 25 } }), 'FPS').level).toBe('over');
    expect(row(snapshot({ frame: { ...frame, fpsLow1: 29 } }), 'FPS').level).toBe('over');
    expect(row(snapshot({ frame: { ...frame, fps: 45, fpsLow1: 45 } }), 'FPS').level).toBe('warn');
    expect(row(snapshot({ frame: { ...frame, workMeanMs: 11 } }), 'Main thread').level).toBe(
      'over',
    );
    expect(row(snapshot({ frame: { ...frame, workMaxMs: 11 } }), 'Main thread').level).toBe('warn');
    expect(row(snapshot({ frame: { ...frame, worstFrameMs: 40 } }), 'Frame').level).toBe('warn');
  });

  it('handles missing data', () => {
    const s = snapshot({
      heapMb: null,
      planet: null,
      pool: null,
      frame: { fps: 0, fpsLow1: 0, worstFrameMs: 0, workMeanMs: 0, workMaxMs: 0, frames: 0 },
    });
    expect(row(s, 'Heap').value).toBe('n/a');
    expect(row(s, 'Planet gen').value).toBe('pending');
    expect(row(s, 'Workers')).toEqual({
      label: 'Workers',
      value: 'none (main thread)',
      level: 'warn',
    });
    expect(row(s, 'Chunk build').value).toBe('-');
    // No frames yet is not a violation.
    expect(row(s, 'FPS').level).toBe('ok');
    const fallback = snapshot({
      pool: { ...(snapshot().pool as NonNullable<PerfSnapshot['pool']>), usingFallback: true },
    });
    expect(row(fallback, 'Workers').level).toBe('warn');
  });
});

describe('perf helpers', () => {
  it('parsePerfFlag', () => {
    expect(parsePerfFlag('')).toBe(false);
    expect(parsePerfFlag('?seed=4')).toBe(false);
    expect(parsePerfFlag('?perf=1')).toBe(true);
    expect(parsePerfFlag('?perf')).toBe(true);
    expect(parsePerfFlag('?seed=4&perf=true')).toBe(true);
    expect(parsePerfFlag('?perf=0')).toBe(false);
    expect(parsePerfFlag('?perf=false')).toBe(false);
  });

  it('heapMbFrom reads performance.memory where present', () => {
    expect(heapMbFrom({ memory: { usedJSHeapSize: 64 * 1024 * 1024 } })).toBe(64);
    expect(heapMbFrom({})).toBeNull();
    expect(heapMbFrom(null)).toBeNull();
    expect(heapMbFrom({ memory: { usedJSHeapSize: 'x' } })).toBeNull();
  });
});
