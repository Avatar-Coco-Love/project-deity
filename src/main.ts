import { createPlanetScene } from './render/planetScene';
import { parseWorldSeed } from './shared/seed';

const canvas = document.querySelector<HTMLCanvasElement>('#app');
if (!canvas) {
  throw new Error('Missing #app canvas');
}

createPlanetScene(canvas, { seed: parseWorldSeed(window.location.search) });
