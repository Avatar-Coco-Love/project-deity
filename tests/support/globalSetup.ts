/**
 * Gives every run of the suite its own empty folder for the planets its files share (see
 * `sharedPlanet`), and removes it afterwards. A planet is therefore never older than the run: a
 * change of the generator cannot be hidden by a planet from before it.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    planetDir: string;
  }
}

export default function setup(project: TestProject): () => void {
  const dirs: string[] = [];
  const freshDir = (): void => {
    const dir = mkdtempSync(join(tmpdir(), 'pd-planets-'));
    dirs.push(dir);
    project.provide('planetDir', dir);
  };
  freshDir();
  // Watch mode runs this file once, but the code changes between its runs.
  project.onTestsRerun(freshDir);
  return () => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  };
}
