import { createPlanetScene } from './render/planetScene';
import { parseWorldSeed } from './shared/seed';
import { createCreatingWorldOverlay } from './ui/creatingWorldOverlay';
import { inspectionRows } from './ui/inspectorFormat';
import { createInspectorPanel } from './ui/inspectorPanel';
import { createOverlayControl } from './ui/overlayControl';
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

const scene = createPlanetScene(canvas, {
  seed,
  onTap: (hit) => {
    inspected = hit;
    scene.setMarker(hit);
    if (hit) refreshInspector();
    else panel.hide();
  },
});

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
        `worker ${result.workerMs.toFixed(0)} ms, total ${result.totalMs.toFixed(0)} ms`,
    );
    planetView = result.view;
    scene.setPlanet(result.view);
    overlayControl.setOptions(overlayChoices(data));
    refreshInspector();
  },
  (err: unknown) => {
    overlay.setError(err instanceof Error ? err.message : String(err));
    console.error(err);
  },
);
