/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// GitHub Pages serves the site from https://<owner>.github.io/<repo-name>/
export default defineConfig({
  base: '/project-deity/',
  build: {
    target: 'es2022',
    // three.js alone is ~500 kB minified (~130 kB gzip); the real budget is 5 MB transferred.
    chunkSizeWarningLimit: 800,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
