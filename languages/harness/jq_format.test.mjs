// Gate for the jq formatter, `packages/jq.json`.
//
//     node --test harness/jq_format.test.mjs
//
// jq ships no formatter, so `score.py` has no reference to score this package
// against and skips it. This checks what needs no reference: both runtimes
// print the same bytes, a second run changes nothing, and the layouts below
// stay as they were chosen. `harness/test_jq_format.py` shells out to it.

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanguageService } from "../../lang-js/src/lang.js";

const ROOT = new URL("../", import.meta.url);
const service = new LanguageService(new URL("web/data/", ROOT));

// `web/data/packages/` is a generated copy, so read the package itself.
globalThis.fetch = async (url) => {
  const path = String(url).split("/web/data/")[1];
  const file = new URL(path.startsWith("packages/") ? path : `web/data/${path}`, ROOT);
  return new Response(await readFile(file, "utf8"), { status: 200 });
};
const jq = async (source, width = 80) => {
  const out = await service.formatText(source, "jq", width);
  return typeof out === "string" ? out : out.text;
};

const TREES = new URL("corpus/trees/", ROOT);
const trees = readdirSync(TREES).filter((name) => name.startsWith("jq__"));

test("the corpus is there", () => assert.equal(trees.length, 7));

for (const name of trees) {
  const file = fileURLToPath(new URL(name, TREES));
  const { source } = JSON.parse(readFileSync(file, "utf8"));
  for (const width of [20, 40, 80]) {
    test(`${name} at ${width}: same bytes from both runtimes, and stable`, async () => {
      const once = await jq(source, width);
      const rust = spawnSync(fileURLToPath(new URL("fmt-rust", ROOT)), [file, String(width)], {
        encoding: "utf8",
      });
      assert.equal(rust.status, 0, rust.stderr);
      assert.equal(rust.stdout, once);
      assert.equal(await jq(once, width), once);
    });
  }
}

const CASES = [
  ["a pipe that fits stays on its line", ".a|.b", ".a | .b\n"],
  [
    "a comment after a line-end pipe stays with the stage it follows",
    ".a | # on a\n.b | # on b\n.c",
    ".a # on a\n| .b # on b\n| .c\n",
  ],
  ["a comment above a stage stays above it", ".a |\n# why\n.b", ".a\n# why\n| .b\n"],
  ["a comment beside a leading pipe goes above it", ".a\n| # why\n.b", ".a\n# why\n| .b\n"],
  [
    "a comment before a definition's `;` does not swallow it",
    "def f: .a\n# why\n; f",
    "def f:\n  .a\n  # why\n  ;\nf\n",
  ],
  [
    "a comment before `end` keeps the branch's indent",
    "if .a then .b else .c\n# why\nend",
    "if .a then\n  .b\nelse\n  .c\n  # why\nend\n",
  ],
  ["a number is kept apart from a field after it", "1 .a", "1 .a\n"],
];

for (const [label, source, expected] of CASES) {
  test(label, async () => {
    assert.equal(await jq(source), expected);
    assert.equal(await jq(expected), expected, "stable");
  });
}
