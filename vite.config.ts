/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// GitHub Pages serves the site from https://<owner>.github.io/<repo-name>/
export default defineConfig({
  base: '/project-deity/',
  build: {
    target: 'es2022',
    // One main bundle on purpose (~900 kB minified, three.js is ~500 kB of it): almost all of it is
    // needed for the first frame. The real budget is 5 MB transferred. See "Performance budgets".
    chunkSizeWarningLimit: 1000,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
