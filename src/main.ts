import { createPlanetScene } from './render/planetScene';

const canvas = document.querySelector<HTMLCanvasElement>('#app');
if (!canvas) {
  throw new Error('Missing #app canvas');
}

createPlanetScene(canvas);
