import { createPlanetScene } from './render/planetScene';
import { parseWorldSeed } from './shared/seed';
import { createCreatingWorldOverlay } from './ui/creatingWorldOverlay';
import { type PlanetResult, requestPlanet } from './workers/planetClient';

const canvas = document.querySelector<HTMLCanvasElement>('#app');
if (!canvas) {
  throw new Error('Missing #app canvas');
}

const seed = parseWorldSeed(window.location.search);
createPlanetScene(canvas, { seed });

// Planet data (M2-03) is built in a worker; rendering does not use it yet (M2-04/M2-07 will).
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
    // Debug handle until the inspector (M2-04) consumes it.
    (globalThis as { deityPlanet?: PlanetResult }).deityPlanet = result;
  },
  (err: unknown) => {
    overlay.setError(err instanceof Error ? err.message : String(err));
    console.error(err);
  },
);
