// Gate for the jq formatter, `packages/jq.json`.
//
//     node --test harness/jq_format.test.mjs
//
// jq ships no formatter, so `score.py` has no reference to score this package
// against and skips it. This checks what needs no reference: both runtimes
// print the same bytes, the output parses to the same tree with the same
// comments, a second run changes nothing, and the layouts below stay as they
// were chosen. `harness/test_jq_format.py` shells out to it.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanguageService } from "../../lang-js/src/lang.js";
import { parseRootWithStatus } from "../../lang-js/src/ts_doc.mjs";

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

const rust = (file, width) => {
  const run = spawnSync(fileURLToPath(new URL("fmt-rust", ROOT)), [file, String(width)], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
};

// The parser's own flag, because it can invent a token that no visible node
// shows: the tree of `1 +` looks clean.
const isClean = async (source) =>
  !parseRootWithStatus(await service.blobFor("jq"), new TextEncoder().encode(source)).dirty;

// What a layout may not change: `. .a` printed as `..a` still parses, as
// something else.
const meaning = async (source) => {
  assert.ok(await isClean(source), `does not parse: ${source}`);
  const comments = [];
  const shape = (node) => {
    if (node.type === "comment") comments.push(node.text);
    else if (node.children?.length) return [node.type, node.children.map(shape).filter(Boolean)];
    else return [node.type, node.text];
  };
  return { shape: shape((await service.parse(source, "jq")).root), comments };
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
      assert.equal(rust(file, width), once);
      assert.deepEqual(await meaning(once), await meaning(source));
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
  [
    "a comment that goes on over a line end gains no blank line",
    "1 |\n# b\\\n\n2",
    "1\n# b\\\n\n| 2\n",
  ],
  ["a number is kept apart from a field after it", "1 .a", "1 .a\n"],
  // An identity before a suffix that starts with a dot. `..a` does not compile
  // and `..[0]?` recurses: `[. .[0]?]` on [[1],[2]] is [[1]], not [[1],1,2].
  ["an identity is kept apart from a field", ". .a", ". .a\n"],
  ["an identity is kept apart from a quoted field", '. ."a"', '. ."a"\n'],
  ["an identity is kept apart from a dotted index", "[. .[0]?]", "[. .[0]?]\n"],
  ["an identity in an object value", "{a: . .b}", "{a: . .b}\n"],
  ["an identity as a bound source", ". .a as $x | $x", ". .a as $x | $x\n"],
  ["an identity parted from its field by a comment", ". # why\n.a", ". .a # why\n"],
  // A second minus sits beside the first, not in a query of its own.
  ["an identity after two minuses", "[- - . .[0]?]", "[--. .[0]?]\n"],
  ["a number after two minuses", "[- -1 .a?]", "[--1 .a?]\n"],
  ["three minuses in an object value", "{x: - - -1}", "{x: ---1}\n"],
  ["two minuses in a bound source", "- -1 as $x | $x", "--1 as $x | $x\n"],
  ["two minuses in a fold's source", "reduce - -1 as $x (0; .)", "reduce --1 as $x (0; .)\n"],
  ["recursion stays joined to its index", "..[0]?", "..[0]?\n"],
  ["one dot stays joined to a quoted field", '."a".b', '."a".b\n'],
  ["one dot stays joined to its index", ".[0].a", ".[0].a\n"],
  ["a minus in two stages of an object value", "{a: -1 | - -.b | -2}", "{a: -1 | --.b | -2}\n"],
  // Lists with no limit on their length.
  [
    "many suffixes in an object value",
    `{a: .b${".b?".repeat(40)}}`,
    `{\n  a: .b${".b?".repeat(40)}\n}\n`,
  ],
  [
    "a long pipe in an object value",
    "{a: .b|.c|.d|.e|.f|.g|.h}",
    "{a: .b | .c | .d | .e | .f | .g | .h}\n",
  ],
  [
    "many alternative patterns",
    ".[] as [$a] ?// $a ?// {a: $a} ?// [[$a]] ?// {b: $a} | $a",
    ".[] as [$a] ?// $a ?// {a: $a} ?// [[$a]] ?// {b: $a} | $a\n",
  ],
  [
    "a long array pattern",
    ". as [$a,$b,$c,$d,$e,$f,$g,$h,$i,$j,$k,$l,$m,$n,$o] | $a",
    ". as [$a, $b, $c, $d, $e, $f, $g, $h, $i, $j, $k, $l, $m, $n, $o] | $a\n",
  ],
  ["a form feed in a comment is kept", '"a" # b\fc', '"a" # b\fc\n'],
];

for (const [label, source, expected] of CASES) {
  test(label, async () => {
    assert.equal(await jq(source), expected);
    assert.equal(await jq(expected), expected, "stable");
    assert.deepEqual(await meaning(expected), await meaning(source));
    const dir = mkdtempSync(join(tmpdir(), "jq-format-"));
    try {
      const file = join(dir, "case.json");
      writeFileSync(file, JSON.stringify(await service.parse(source, "jq")));
      assert.equal(rust(file, 80), expected);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
}

test("the clean-parse check sees a token no visible node shows", async () => {
  assert.equal(await isClean("1 +"), false);
  assert.equal(await isClean("1 + ."), true);
});

// The grammar takes one minus before `try`. After two it reads `try` as a
// function, and in these it then has to recover: it invents a name after the
// dot, or skips the dot.
test("a program the grammar recovers from is refused, not printed", async () => {
  for (const source of ["- - try . .a", "- - try try ."]) {
    await assert.rejects(jq(source), /syntax error at byte/);
    // A string is copied whole, so what the parser made of its inside is moot.
    assert.equal(await jq(`"\\(${source})"`), `"\\(${source})"\n`);
  }
});

// jq reads a comment past a lone carriage return and the grammar does not, so
// the trees cannot show the difference.
test("a comment at a lone carriage return is refused", async () => {
  for (const source of ["1 # hi\r| 2", "1 | # hi\\\r\r\n2"]) {
    await assert.rejects(jq(source), /a carriage return without a line feed/);
  }
  assert.equal(await jq("1 # hi\r\n| 2"), "1 # hi\n| 2\n");
  // An escaped line ending carries the comment on to the next line.
  assert.equal(await jq("1 | # hi\\\r\n\n2"), "1 # hi\\\r\n\n| 2\n");
});

test("a comment between a format and its string is refused, not lost", async () => {
  await assert.rejects(jq('@uri # why\n"a"'), /comments inside an opaque node/);
});
