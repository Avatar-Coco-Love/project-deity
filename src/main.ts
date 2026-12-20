import { createPlanetScene } from './render/planetScene';
import { parseWorldSeed } from './shared/seed';
import { createCreatingWorldOverlay } from './ui/creatingWorldOverlay';
import { inspectionRows } from './ui/inspectorFormat';
import { createInspectorPanel } from './ui/inspectorPanel';
import { createOverlayControl } from './ui/overlayControl';
import { createPerfHud, type PerfHud } from './ui/perfHud';
import { FrameStats, parsePerfFlag } from './ui/perfStats';
import { createTimeControl } from './ui/timeControl';
import { createSim, createSimDriver, parseStartTick, parseTimeSpeed } from './sim';
import { inspectPoint } from './world/inspect';
import { overlayChoices } from './world/overlay';
import type { PlanetView } from './world/planet';
import type { SurfaceHit } from './world/surfaceRaycast';
import { type PlanetResult, requestPlanet } from './workers/planetClient';

const canvas = document.querySelector<HTMLCanvasElement>('#app');
if (!canvas) {
  throw new Error('Missing #app canvas');
}

const seed = parseWorldSeed(window.location.search);

// World inspector (M2-04): tap a point to see its data; tap empty space (or close) to dismiss.
let planetView: PlanetView | null = null;
let inspected: SurfaceHit | null = null;
const panel = createInspectorPanel(document.body, {
  onClose: () => {
    inspected = null;
    scene.setMarker(null);
  },
});
const refreshInspector = (): void => {
  if (!inspected) return;
  const { dirX, dirY, dirZ } = inspected;
  panel.show(inspectionRows(inspectPoint(dirX, dirY, dirZ, scene.terrain, planetView)));
};

// Perf HUD (M1-08): toggle with the corner button or backquote; `?perf=1` starts it visible.
let perfHud: PerfHud | null = null;

// The sim (M2-08) runs on the main thread for now (it only keeps the world time); it is stepped at
// the start of every animation frame and the scene is lit at the interpolated tick. Debug:
// `?tick=N` start tick, `?speed=0|1|10|100` start speed.
const startTick = parseStartTick(window.location.search);
const startSpeed = parseTimeSpeed(window.location.search);
const sim = createSim({
  seed,
  ...(startTick !== null ? { startTick } : {}),
  ...(startSpeed !== null ? { timeSpeed: startSpeed } : {}),
});
const driver = createSimDriver(sim);
const simStats = new FrameStats(600);
const timeControl = createTimeControl({
  onSpeed: (speed) => sim.enqueue({ type: 'SetTimeSpeed', speed }),
});

const scene = createPlanetScene(canvas, {
  seed,
  startTick: sim.getView().tick,
  beforeFrame: (dt) => {
    const t0 = performance.now();
    driver.frame(dt);
    scene.setTime(driver.renderTick);
    const view = sim.getView();
    const { lat, lon } = scene.viewCenter;
    timeControl.update(driver.renderTick, view.timeSpeed, lat, lon, t0);
    simStats.record(t0, performance.now() - t0);
  },
  onFrame: (start, work) => perfHud?.frame(start, work),
  onTap: (hit) => {
    inspected = hit;
    scene.setMarker(hit);
    if (hit) refreshInspector();
    else panel.hide();
  },
});

const perfFlag = parsePerfFlag(window.location.search);
perfHud = createPerfHud({
  counters: () => {
    const v = sim.getView();
    const s = simStats.summary();
    return {
      ...scene.perf,
      sim: { tick: v.tick, speed: v.timeSpeed, stepMeanMs: s.workMeanMs, stepMaxMs: s.workMaxMs },
    };
  },
  visible: perfFlag,
});
if (perfFlag) {
  // Debug hook for automated perf reads (headless measurement); read-only, only with `?perf`.
  const hud = perfHud;
  (window as unknown as { __deityPerf?: () => unknown }).__deityPerf = () => hud.snapshot();
}

const overlayControl = createOverlayControl({ onChange: (o) => scene.setOverlay(o) });
overlayControl.setOptions(overlayChoices(null));

// Planet data (M2-03) is built in a worker; until it arrives the inspector shows terrain only.
const overlay = createCreatingWorldOverlay();
overlay.setProgress('', 0);
const planet: Promise<PlanetResult> = requestPlanet(seed, {
  onProgress: (stage, _fraction, overall) => overlay.setProgress(stage, overall),
});
planet.then(
  (result) => {
    overlay.hide();
    const { data } = result;
    console.info(
      `[planet] seed=${String(data.seed)} v${data.version} n=${data.gridN} cells=${data.cellCount} ` +
        `worker ${result.workerMs.toFixed(0)} ms (terrain detail ${result.detailMs.toFixed(0)} ms), ` +
        `total ${result.totalMs.toFixed(0)} ms`,
    );
    perfHud?.setPlanetTiming(result.workerMs, result.totalMs);
    planetView = result.view;
    const t0 = performance.now();
    scene.setPlanet(result.view, result.detail);
    console.info(`[planet] setPlanet ${(performance.now() - t0).toFixed(1)} ms (main thread)`);
    // The terrain is now planet-aware (M2-07): keep the pin on the new surface.
    if (inspected) {
      inspected = scene.snapToSurface(inspected);
      scene.setMarker(inspected);
    }
    overlayControl.setOptions(overlayChoices(data));
    refreshInspector();
  },
  (err: unknown) => {
    overlay.setError(err instanceof Error ? err.message : String(err));
    console.error(err);
  },
);
