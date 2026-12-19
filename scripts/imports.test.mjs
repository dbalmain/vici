// The import table's checks, driven on synthetic sources so that each one is
// shown to report the edge it exists for. A scanner that matched nothing would
// otherwise pass on the real tree too.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TEST_EDGES, badCrates, badDependencies, badImports, specifiers } from './imports.mjs';

test('every form of import is read', () => {
  const text = [
    "import { a } from './a.js';",
    "import b from \"./b.js\";",
    "export { c } from './c.js';",
    "export * from './d.js';",
    "import './e.css';",
    "const f = await import('./f.js');",
    "const g = require('./g.js');",
  ].join('\n');
  assert.deepEqual(specifiers(text).sort(), ['./a.js', './b.js', './c.js', './d.js', './e.css', './f.js', './g.js']);
});

test('the core may not import the editor, by name or by path', () => {
  const files = {
    'js/src/x.js': "import { VimEditor } from '@dbalmain/vici-editor';\nimport '../../editor-js/src/index.js';",
  };
  assert.equal(badImports('js', files).length, 2);
});

test('the editor may import the core and itself, but not languages/', () => {
  const files = {
    'editor-js/src/x.js': [
      "import { Editor } from '@dbalmain/vici';",
      "import { y } from './y.js';",
      "import { lang } from '../../languages/web/js/lang.js';",
    ].join('\n'),
  };
  assert.deepEqual(badImports('editor-js', files), [
    'editor-js/src/x.js: imports ../../languages/web/js/lang.js (languages)',
  ]);
});

test('a manifest dependency on a package outside the row is reported', () => {
  assert.deepEqual(badDependencies('js', { dependencies: { '@dbalmain/vici-editor': 'workspace:*', esbuild: '^1' } }), [
    'js/package.json: dependencies has @dbalmain/vici-editor',
  ]);
  assert.deepEqual(badDependencies('editor-js', { dependencies: { '@dbalmain/vici': 'workspace:*' } }), []);
});

test('a crate path dependency outside the row is reported', () => {
  assert.deepEqual(badCrates('vici-oracle', 'vici = { path = "../vici" }\n'), []);
  assert.equal(badCrates('vici', 'vici-oracle = { path = "../vici-oracle" }\n').length, 1);
});

test('the markdown editor may import the editor and the adapter, not the core', () => {
  const files = {
    'markdown-js/src/x.js': [
      "import { VimEditor } from '@dbalmain/vici-editor';",
      "import { parse } from '@dbalmain/vici-lang';",
      "import { Editor } from '@dbalmain/vici';",
    ].join('\n'),
  };
  assert.deepEqual(badImports('markdown-js', files), ["markdown-js/src/x.js: imports @dbalmain/vici (js)"]);
});

test("the editor's tests may use their listed edges and nothing else under languages/", () => {
  const files = {
    'editor-js/test/x.test.js': [
      "import { attachToyLspServer } from '../../languages/web/js/lsp-demo-worker.js';",
      "import { MarkdownEditor } from '@dbalmain/vici-markdown';",
      "import { lang } from '../../languages/web/js/lang.js';",
    ].join('\n'),
  };
  assert.deepEqual(badImports('editor-js', files, TEST_EDGES['editor-js']), [
    'editor-js/test/x.test.js: imports ../../languages/web/js/lang.js (languages)',
  ]);
  // The same file as production code gets none of them.
  assert.equal(badImports('editor-js', { 'editor-js/src/x.js': files['editor-js/test/x.test.js'] }).length, 3);
});

test('code run in the browser fixture resolves against the page, not the test file', () => {
  // From editor-js/test/ these name src/completion.js at the root and a
  // directory above the repository; from the fixture page they name the
  // editor's own source and the toy server.
  const file = 'editor-js/test/editor.browser.test.mjs';
  const files = {
    [file]: [
      "await page.evaluate(async () => { await import('../../src/completion.js'); });",
      "await page.evaluate(async () => { await import('../../../languages/web/js/lsp-demo-worker.js'); });",
    ].join('\n'),
  };
  assert.deepEqual(badImports('editor-js', files, TEST_EDGES['editor-js']), []);
  const { pages, ...withoutPage } = TEST_EDGES['editor-js'];
  assert.equal(badImports('editor-js', files, withoutPage).length, 2);
  // The page does not widen what may be imported.
  const reach = { [file]: "await import('../../../languages/web/js/lang.js');" };
  assert.deepEqual(badImports('editor-js', reach, TEST_EDGES['editor-js']), [
    `${file}: imports ../../../languages/web/js/lang.js (languages)`,
  ]);
});
