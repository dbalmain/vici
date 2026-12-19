// The tree checker's choice of view, which must be `gen_trees.py`'s: from the
// manifest, with a formatted language's package required.
//
//     node --test harness/ts_formatter_view.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatterViewFor, highlightOnly } from "./ts_formatter_view.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// Runs the real checker over the JSON corpus with only `packages/json.json`
// unreadable. JSON has no projection, so both views are the same bytes and
// only the view decision can make this fail.
function checkJsonWithout(suffix) {
  const hook = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const read = fs.readFileSync;
    fs.readFileSync = function (path, ...rest) {
      if (String(path).endsWith(${JSON.stringify(suffix)})) {
        const err = new Error("hidden by the test");
        err.code = "ENOENT";
        throw err;
      }
      return read.call(this, path, ...rest);
    };
    syncBuiltinESMExports();
  `;
  return spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(hook)}`,
      join(ROOT, "harness", "ts_check_trees.mjs"),
      join(ROOT, "web", "data", "blobs", "json.blob.json"),
      "json",
    ],
    { encoding: "utf8" },
  );
}

test("the checker fails when a formatted language's package is missing", () => {
  const result = checkJsonWithout("/packages/json.json");
  // 2 is the checker's "cannot run" status; 1 means trees differed, which
  // would be the wrong diagnosis of a missing input.
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /json is formatted, so its package is required/);
});

test("control: the same run with nothing hidden passes", () => {
  // Also proves the hook is inert when it matches nothing.
  const result = checkJsonWithout("/packages/no-such-language.json");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /3\/3 byte-identical/);
});

function scratch(t, manifest, pkg) {
  const dir = mkdtempSync(join(tmpdir(), "formatter-view-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const languages = join(dir, "languages");
  const packages = join(dir, "packages");
  mkdirSync(languages);
  mkdirSync(packages);
  if (manifest !== null) writeFileSync(join(languages, "toy.toml"), manifest);
  if (pkg !== null) writeFileSync(join(packages, "toy.json"), JSON.stringify(pkg));
  return { languages, packages };
}

// Valid manifests, because the decision is `manifest.parse()`'s and that
// refuses a malformed one.
const GRAMMAR = `name = "toy"
extensions = [".toy"]
grammar = "tree-sitter-toy==1.0.0"
grammar_module = "tree_sitter_toy"
injection_aliases = []
`;
const HIGHLIGHT_ONLY = `${GRAMMAR}highlight_only = true\nhighlight_only_reason = "no formatter"\n`;
const FORMATTED = `${GRAMMAR}reference = "cat --width {width}"
reference_version = "1"
widths = [80]
reference_width = "flag"
gate3 = "default"
`;
const doc = { source: "x", root: { type: "file", start: 0, end: 1, children: [] } };

test("a highlight-only language uses the parse with no package", (t) => {
  const view = formatterViewFor("toy", scratch(t, HIGHLIGHT_ONLY, null));
  assert.equal(view(doc), doc);
});

test("a highlight-only language ignores a package's source_partitions", (t) => {
  // gen_trees never reads the package of a highlight-only language.
  const view = formatterViewFor(
    "toy",
    scratch(t, HIGHLIGHT_ONLY, { source_partitions: [{ kinds: ["p"] }] }),
  );
  assert.equal(view(doc), doc);
});

test("a formatted language without source_partitions uses the parse", (t) => {
  const view = formatterViewFor("toy", scratch(t, FORMATTED, { indent: 2 }));
  assert.equal(view(doc), doc);
});

test("a formatted language with source_partitions is projected", (t) => {
  // One eligible paragraph, so the projection has something to rewrite: a
  // view that skipped it would hand back the inline node unchanged.
  const paragraph = {
    source: "ab cd\n",
    root: {
      type: "document", start: 0, end: 6,
      children: [{
        type: "paragraph", start: 0, end: 6,
        children: [{ type: "inline", start: 0, end: 5, children: [] }],
      }],
    },
    secondary: [{
      within: "inline", start: 0, end: 5, outcome: "clean",
      root: { type: "inline", start: 0, end: 5, children: [] },
    }],
  };
  const view = formatterViewFor(
    "toy",
    scratch(t, FORMATTED, { source_partitions: ["prose_run", "prose_atom"] }),
  );
  const atom = (start, text) => ({
    type: "prose_atom", start, end: start + 2,
    children: [{ type: "prose_segment", start, end: start + 2, text }],
  });
  assert.deepEqual(view(paragraph).root.children[0].children, [{
    type: "prose_run", start: 0, end: 5,
    children: [atom(0, "ab"), { type: "prose_gap", start: 2, end: 3, text: " " }, atom(3, "cd")],
  }]);
});

test("a formatted language without a package is refused", (t) => {
  assert.throws(
    () => formatterViewFor("toy", scratch(t, FORMATTED, null)),
    /toy is formatted, so its package is required/,
  );
});

test("a language without a manifest is refused", (t) => {
  assert.throws(
    () => formatterViewFor("toy", scratch(t, null, { indent: 2 })),
    /toy manifest: no such file/,
  );
});

// Each case below is one a line reader gets wrong: a formatted manifest that
// reads as highlight-only would skip the package check, and a highlight-only
// one that reads as formatted would demand a package gen_trees never reads.
// So each is driven through the real decision with no package present.
const FAKE_KEY_IN_STRING = `${FORMATTED}
  [corpus_thresholds.comments]
inapplicable = true
reason = """
highlight_only = true
"""
`;

test("a key-shaped line in an indented table's multiline string is not the key", (t) => {
  assert.throws(
    () => formatterViewFor("toy", scratch(t, FAKE_KEY_IN_STRING, null)),
    /toy is formatted, so its package is required/,
  );
});

for (const [what, line] of [
  ["indented", "  highlight_only = true"],
  ["quoted", '"highlight_only" = true'],
  ["literal-quoted", "'highlight_only' = true"],
]) {
  test(`a top-level key written ${what} is the key`, (t) => {
    const manifest = `${GRAMMAR}${line}\nhighlight_only_reason = "no formatter"\n`;
    const view = formatterViewFor("toy", scratch(t, manifest, null));
    assert.equal(view(doc), doc);
  });
}

test("a manifest manifest.py rejects is refused with its reason", (t) => {
  assert.throws(
    () => formatterViewFor("toy", scratch(t, `${FORMATTED}highlight_only = "yes"\n`, { indent: 2 })),
    /toy manifest: toy\.toml: `highlight_only` must be a boolean/,
  );
});
