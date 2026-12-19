// The published declarations are emitted from the JSDoc (`pnpm run types`,
// run by `prepack`), so a JSDoc block that slips away from what it documents
// changes the published API without failing `check`. This test emits them to
// a temporary directory and type-checks a TypeScript consumer against them.
//
// Discriminating case: `new Editor(text, keymap)`. A field declared between
// the constructor's JSDoc and the constructor once left it undocumented, and
// the emitted signature fell back to the default value's type,
// `keymap?: undefined`, which rejects every custom keymap. The consumer
// passes a `Keymap`, and checks the constructor's parameters both ways, so a
// narrower or a wider signature fails.

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONSUMER = `
import { Editor, Keymap, vim } from '@dbalmain/vici';

const keymap: Keymap = vim();
export const editor: Editor = new Editor('abc', keymap);

type Declared = ConstructorParameters<typeof Editor>;
type Intended = [text?: string, keymap?: Keymap];
export const notWider: Intended = [] as unknown as Declared;
export const notNarrower: Declared = [] as unknown as Intended;
`;

const TSCONFIG = {
  compilerOptions: {
    target: 'es2022',
    module: 'esnext',
    moduleResolution: 'bundler',
    lib: ['es2022', 'dom'],
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: [],
    // The consumer imports the package by name, as a caller does.
    paths: { '@dbalmain/vici': ['./types/index.d.ts'] },
  },
  files: ['consumer.ts'],
};

test('the emitted declarations let a TypeScript caller pass new Editor(text, keymap)', () => {
  const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
  const project = fileURLToPath(new URL('../jsconfig.json', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'vici-types-'));
  const run = (/** @type {string[]} */ args) => {
    try {
      execFileSync(process.execPath, [tsc, ...args], { encoding: 'utf8', stdio: 'pipe' });
    } catch (/** @type {any} */ error) {
      assert.fail(`tsc ${args.join(' ')} failed:\n${error.stdout}${error.stderr}`);
    }
  };
  try {
    run(['-p', project, '--outDir', join(dir, 'types')]);
    writeFileSync(join(dir, 'consumer.ts'), CONSUMER);
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(TSCONFIG));
    run(['-p', join(dir, 'tsconfig.json')]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
