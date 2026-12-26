/**
 * Runs in every test file. Files share a worker's globals and `src` modules (`isolate: false`), so
 * nothing a file replaced may reach the next one; spies and stubbed globals are undone by
 * `restoreMocks` and `unstubGlobals` in vite.config.ts.
 */

import { afterAll, vi } from 'vitest';

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
