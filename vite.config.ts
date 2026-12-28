/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// GitHub Pages serves the site from https://<owner>.github.io/<repo-name>/
export default defineConfig({
  base: '/project-deity/',
  build: {
    target: 'es2022',
    // Two bundles, loaded side by side: three.js, which stays in the browser's cache when the game
    // changes, and the game. Both are needed for the first frame, so nothing more is split. The
    // real budget is 5 MB transferred. See "Performance budgets".
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: 'three', test: /node_modules\/three\// }] } },
    },
    chunkSizeWarningLimit: 700,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // A folder per run for the planets that test files share (`tests/support/sharedPlanet.ts`).
    globalSetup: ['tests/support/globalSetup.ts'],
    // Files share a worker's modules instead of loading and warming them up again (a third of the
    // time). What a file replaces is put back before the next one runs. `npx vitest run --isolate`
    // tells whether a failure comes from state left in a module.
    isolate: false,
    restoreMocks: true,
    unstubGlobals: true,
    setupFiles: ['tests/support/setup.ts'],
    // These tests check results, not speed: a slow runner must not fail them.
    testTimeout: 20_000,
    // Vitest leaves a core free by default, but its own process is idle while the tests run.
    maxWorkers: '100%',
  },
});
