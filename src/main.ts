import { createSpinningCubeScene } from './render/spinningCube';

const canvas = document.querySelector<HTMLCanvasElement>('#app');
if (!canvas) {
  throw new Error('Missing #app canvas');
}

createSpinningCubeScene(canvas);
