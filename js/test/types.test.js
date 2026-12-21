// The published declarations are emitted from the JSDoc (`pnpm run types`,
// run by `prepack`), so a JSDoc block that slips away from what it documents
// changes the published API without failing `check`. This test emits them to
// a temporary directory and type-checks a TypeScript consumer against them.
//
// Discriminating case: `new Editor(text, keymap)`. A field declared between
// the constructor's JSDoc and the constructor once left it undocumented, and
// the emitted signature fell back to the default value's type,
// `keymap?: undefined`, which rejects every custom keymap. The consumer
// passes a `Keymap` to the real call, which that signature rejects.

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
`;

// Astra round 4, #7: history inspection hands out the history's own live
// records, so the declarations must refuse every write through them. Each
// \`@ts-expect-error\` fails the check if its line type-checks, as
// \`changes.length = 0\` did when \`groups\` was only a readonly array.
// The built-ins' surface-taking methods are not declared at all.
const READ_ONLY = `
import { Editor, Plain, Vi } from '@dbalmain/vici';

const editor = new Editor('abc');
const [group] = editor.doc.groups;
const [change] = group.changes;
// @ts-expect-error
group.changes.length = 0;
// @ts-expect-error
group.changes[0] = change;
// @ts-expect-error
change.edit.startByte = 1;
// @ts-expect-error
change.edit.startPoint.row = 1;
// @ts-expect-error
change.removedBytes[0] = 1;
// @ts-expect-error
change.insertedBytes.fill(0);
// @ts-expect-error
change.insertedRows.push(1);
// @ts-expect-error
change.removedBytes.subarray().fill(122);
// @ts-expect-error
change.insertedBytes.buffer;
// @ts-expect-error
editor.vi.mode = 0;
// @ts-expect-error
editor.vi.session = null;
// @ts-expect-error
editor.vi.buffer;
editor.vi.keymap = editor.vi.keymap;
// @ts-expect-error
editor.doc.open.push(change);
// @ts-expect-error
editor.insertGroupEdits()[0].newEndByte = 0;
// Astra round 6, #6: the edits a host is handed are the frozen records, so
// their declarations refuse writes in either direction of the history.
const [effect] = editor.typeKeys('x');
if (effect.type === 'edit') {
  // @ts-expect-error
  effect.edit.startByte = 2;
  // @ts-expect-error
  effect.edit.startPoint.col = 2;
}
// @ts-expect-error
editor.setText('y').newEndByte = 0;
// @ts-expect-error
editor.doc.undo().changes[0].edit.oldEndPoint.row = 0;
export const read: number = change.removedBytes[0] + change.removedBytes.length + change.edit.startPoint.row + [...change.insertedBytes].length;
// @ts-expect-error
new Plain().perform;
// @ts-expect-error
new Vi().handleKey;
// @ts-expect-error
new Vi().attach;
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

/**
 * Emit the declarations and type-check `consumer` against them.
 * @param {string} consumer
 */
function typeCheck(consumer) {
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
    writeFileSync(join(dir, 'consumer.ts'), consumer);
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(TSCONFIG));
    run(['-p', join(dir, 'tsconfig.json')]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the emitted declarations let a TypeScript caller pass new Editor(text, keymap)', () => {
  typeCheck(CONSUMER);
});

test('history inspection is read-only all the way down, and interpreters are driven only by editors', () => {
  typeCheck(READ_ONLY);
});
