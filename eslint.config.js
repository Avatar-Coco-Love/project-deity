import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'coverage'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },
  // Hard rules 1 and 2 from CLAUDE.md: sim/world stay pure and deterministic.
  {
    files: ['src/sim/**/*.ts', 'src/world/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['three', 'three/*'],
              message: 'sim/world must not depend on three.js.',
            },
            {
              group: ['**/render', '**/render/*', '**/ui', '**/ui/*'],
              message: 'sim/world must not import render or ui.',
            },
          ],
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: 'Use the seeded RNG in src/shared.',
        },
      ],
    },
  },
  prettier,
);
