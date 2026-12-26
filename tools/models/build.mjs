/**
 * Builds the committed model files from the Sculta scripts: `npm run models`, with the path of the
 * pinned Sculta in the environment variable SCULTA. Only needed after a change of the scripts or of
 * `pipeline.ts`. How to get Sculta: docs/ARCHITECTURE.md, "Settlement models".
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PALETTE,
  SCULTA_VERSION,
  convertGlb,
  fullScript,
  modelFileText,
  readDeclarations,
  sourceHash,
  triangleLimit,
} from './pipeline.ts';

const here = import.meta.dirname;
const scripts = join(here, 'sculta');
const sculta = process.env.SCULTA ?? 'sculta';

const version = execFileSync(sculta, ['--version'], { encoding: 'utf8' }).trim();
if (version !== `sculta ${SCULTA_VERSION}`) {
  throw new Error(`"${sculta}" is "${version}", the models are built with ${SCULTA_VERSION}`);
}

const palette = readFileSync(join(scripts, PALETTE), 'utf8');
const work = mkdtempSync(join(tmpdir(), 'pd-models-'));
try {
  for (const set of ['settlement', 'trials']) {
    const sources = {
      'pipeline.ts': readFileSync(join(here, 'pipeline.ts'), 'utf8'),
      [`sculta/${PALETTE}`]: palette,
    };
    const models = {};
    for (const file of readdirSync(join(scripts, set)).sort()) {
      const script = readFileSync(join(scripts, set, file), 'utf8');
      sources[`sculta/${set}/${file}`] = script;
      const declared = readDeclarations(script);
      for (const far of declared.far ? [false, true] : [false]) {
        const name = file.replace('.sculta', '') + (far ? '_far' : '');
        const [input, output] = [join(work, `${name}.sculta`), join(work, `${name}.glb`)];
        writeFileSync(input, fullScript(palette, script, far));
        execFileSync(sculta, ['eval', '--strict', '--scene', '--out', output, input], {
          stdio: ['ignore', 'ignore', 'inherit'],
        });
        const model = convertGlb(readFileSync(output), declared, far);
        console.log(`${name}: ${model.triangles} triangles, ${model.parts.length} parts`);
        if (model.triangles > triangleLimit(name)) {
          throw new Error(`${name} may have ${triangleLimit(name)} triangles`);
        }
        models[name] = model;
      }
    }
    writeFileSync(
      join(here, `../../src/shared/models/${set}.json`),
      await modelFileText(models, await sourceHash(sources)),
    );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
