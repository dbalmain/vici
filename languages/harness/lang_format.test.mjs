// Gate for `formatText(text, "markdown", width, { injections: false })`.
//
//     node --test harness/lang_format.test.mjs
//
// `harness/test_lang_format.py` shells out to this, so `./test.sh` runs it.
//
// The option exists for a host that formats the fences it cares about itself
// and wants the rest of the page laid out regardless: the Confluence editor in
// `atlassian-markdown` formats only the fences the user changed, and before
// this one untouched fence its guest package refused took the whole page's
// prose and tables down with it.
//
// Unlike `lang_parse.test.mjs`, nothing here is stubbed. `lang.js`'s
// `../vendor/` imports are pointed at the real modules `web/gen.py` copies
// them from (`harness/*.mjs`, and `runtime-js/bundle.js` re-exported as ESM),
// and `fetch` serves the real packages and the generated parse tables under
// `web/data/`, which `./test.sh` checks for before it starts. The claim is
// what the real formatter emits, so a stub would only restate it.

import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import MarkdownIt from "markdown-it";
import deflist from "markdown-it-deflist";
import runtime from "../runtime-js/bundle.js";

const ROOT = new URL("../", import.meta.url);
const HARNESS = new URL("harness/", ROOT);
const BUNDLE = new URL("runtime-js/bundle.js", ROOT);
const HIGHLIGHT = new URL("runtime-js/highlight.js", ROOT);

const RUNTIME = `
  import { createRequire } from "node:module";
  const runtime = createRequire(${JSON.stringify(BUNDLE.href)})(${JSON.stringify(BUNDLE.pathname)});
  export const format = runtime.format;
  export const Refusal = runtime.Refusal;
`;

const HIGHLIGHTER = `
  import { createRequire } from "node:module";
  const hl = createRequire(${JSON.stringify(HIGHLIGHT.href)})(${JSON.stringify(HIGHLIGHT.pathname)});
  export const highlight = hl.highlight;
  export const loadPackage = hl.loadPackage;
  export const Refusal = hl.Refusal;
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith("/web/js/lang.js") && specifier.startsWith("../vendor/")) {
      const name = specifier.slice("../vendor/".length);
      const shims = { "runtime.mjs": RUNTIME, "highlight.mjs": HIGHLIGHTER };
      const url = shims[name] !== undefined
        ? "data:text/javascript," + encodeURIComponent(shims[name])
        : new URL(name, HARNESS).href;
      return { url, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const lang = await import("../web/js/lang.js");

// `data/packages/` and `data/highlight/` are copies of `packages/`; read the
// source so a stale copy cannot stand in for it. Everything else under `data/` is generated.
const fetches = [];
globalThis.fetch = async (url) => {
  const href = String(url);
  fetches.push(href);
  const path = href.split("/web/data/")[1];
  const file = path.startsWith("packages/") ? new URL(path, ROOT)
    : path.startsWith("highlight/") ? new URL(`packages/${path.slice("highlight/".length).replace(/\.json$/, ".highlight.json")}`, ROOT)
    : new URL(`web/data/${path}`, ROOT);
  const body = await readFile(file, "utf8");
  return new Response(body, { status: 200 });
};
const askedFor = (suffix) => fetches.some((href) => href.endsWith(suffix));
function prepare() {
  fetches.length = 0;
  lang.resetAssets();
}

// The Go body is the shape the Neon review found: the Go package has no rule
// for `expression_statement`, so the formatter refuses the guest.
const GO = "package main\nfunc main(){println(1)}\n";
const JSON_BODY = '{"a":1}\n';
const DOC =
  "Some prose that is\nsplit over two lines.\n\n" +
  "| a | b |\n|-|-|\n| 1 | 2 |\n\n" +
  "```go\n" + GO + "```\n\n" +
  "```json\n" + JSON_BODY + "```\n";
const LAID_OUT =
  "Some prose that is split over two lines.\n\n" +
  "| a   | b   |\n| --- | --- |\n| 1   | 2   |\n\n" +
  "```go\n" + GO + "```\n\n" +
  "```json\n" + JSON_BODY + "```\n";

test("control: by default the refused Go fence stops the whole document", async () => {
  prepare();
  await assert.rejects(lang.formatText(DOC, "markdown", 80), /expression_statement/);
  assert.equal(askedFor("blobs/go.blob.json"), true);
});

test("injections: false lays out prose and tables and leaves every fence body as written", async () => {
  prepare();
  const out = await lang.formatText(DOC, "markdown", 80, { injections: false });
  assert.equal(out, LAID_OUT);
  // No guest was parsed or formatted, so none of their assets was asked for.
  assert.equal(askedFor("injections.json"), false);
  assert.equal(askedFor("blobs/go.blob.json"), false);
  assert.equal(askedFor("packages/go.json"), false);
  assert.equal(askedFor("blobs/json.blob.json"), false);
  assert.equal(askedFor("packages/json.json"), false);
});

test("control: by default a fence its guest accepts is formatted, so the option is what kept it", async () => {
  prepare();
  const doc = "Some prose that is\nsplit.\n\n```json\n" + JSON_BODY + "```\n";
  const out = await lang.formatText(doc, "markdown", 80);
  assert.equal(out, 'Some prose that is split.\n\n```json\n{ "a": 1 }\n```\n');
  prepare();
  const kept = await lang.formatText(doc, "markdown", 80, { injections: false });
  assert.equal(kept, "Some prose that is split.\n\n```json\n" + JSON_BODY + "```\n");
});

function fenceRanges(doc) {
  const bytes = Buffer.from(doc.source);
  const ranges = [];
  function visit(node) {
    if (node.type === "fenced_code_block") ranges.push(bytes.subarray(node.start, node.end).toString());
    else for (const child of node.children ?? []) visit(child);
  }
  visit(doc.root);
  return ranges;
}

for (const [label, fence] of [
  ["empty fence", "```json\n```\n"],
  ["fence at EOF without a final newline", "```json\n{}\n```"],
  ["empty fence inside a list", "- intro\n\n  ```json\n  ```\n  more list text\n"],
  ["fence inside a quote", "> ```json\r\n> ```\r\n> more quote text\n"],
  ["fence delimiter whitespace", "  ```  json  \r\n    {\"a\":1}  \r\n  ```   \r\n"],
]) {
  test(`injections: false preserves the entire source range: ${label}`, async () => {
    prepare();
    const options = { injections: false };
    const source = "Some prose that is\nsplit.\n\n" + fence;
    const out = await lang.formatText(source, "markdown", 80, options);
    assert.equal(out, "Some prose that is split.\n\n" + fence);
    const before = await lang.parse(source, "markdown", options);
    const after = await lang.parse(out, "markdown", options);
    assert.equal(fenceRanges(before).length, 1);
    assert.deepEqual(fenceRanges(after), fenceRanges(before));
    assert.equal(askedFor("injections.json"), false);
  });
}

test("injections: false lays out the host before a fence open at EOF", async () => {
  prepare();
  const before = DOC.slice(0, DOC.indexOf("```go"));
  const laidOut = LAID_OUT.slice(0, LAID_OUT.indexOf("```go"));
  const options = { injections: false };
  for (const fence of ["```  json  \r\n{\r\n\r\n", "```json\n{", "```json\n{\n\n\n"]) {
    const source = before + fence;
    const out = await lang.formatText(source, "markdown", 80, options);
    assert.equal(out, laidOut + fence);
    assert.deepEqual(fenceRanges(await lang.parse(out, "markdown", options)), [fence]);
  }
  assert.equal(askedFor("injections.json"), false);
  assert.equal(askedFor("blobs/json.blob.json"), false);
});

// An unclosed fence in a list runs until the outdented paragraph ends the
// list, so it owns the blank lines before that paragraph. The separator after
// the list must not add another, or the fence grows on every pass.
for (const blanks of ["\n", "\n\n"]) {
  test(`injections: false preserves an unclosed list fence before outdented prose: blank lines = ${blanks.length}`, async () => {
    prepare();
    const options = { injections: false };
    const source = "- ```json\n  x\n" + blanks + "Outside prose.\n";
    const before = await lang.parse(source, "markdown", options);
    const out = await lang.formatText(source, "markdown", 80, options);
    const after = await lang.parse(out, "markdown", options);
    assert.deepEqual(fenceRanges(before), ["```json\n  x\n" + blanks]);
    assert.deepEqual(fenceRanges(after), fenceRanges(before));
    assert.equal(await lang.formatText(out, "markdown", 80, options), out);
  });
}

// The fence can also end inside the next line, owning the indent of a
// paragraph outdented by less than the item's content. The separator must not
// break that line, or the indent becomes a blank line of the fence. A blank
// line holding only spaces or a tab is still a blank the fence already spent.
for (const [label, tail] of [
  ["a partially outdented paragraph", " Outside prose.\n"],
  ["a blank line of spaces", "  \nOutside prose.\n"],
  ["a blank line holding a tab", "\t\nOutside prose.\n"],
]) {
  test(`injections: false preserves an unclosed list fence before ${label}`, async () => {
    prepare();
    const options = { injections: false };
    const source = "- ```json\n  x\n" + tail;
    const before = await lang.parse(source, "markdown", options);
    const out = await lang.formatText(source, "markdown", 80, options);
    const after = await lang.parse(out, "markdown", options);
    assert.equal(fenceRanges(before).length, 1);
    assert.deepEqual(fenceRanges(after), fenceRanges(before));
    assert.equal(await lang.formatText(out, "markdown", 80, options), out);
  });
}

// The same accounting outside fences: an indented code block owns the indent
// of a quote marker that follows it, and the marker keeps it.
test("indented code keeps the indent of a quote marker that follows it", async () => {
  prepare();
  const source = "    abc\n    xyz\n  >\nOutside prose.\n";
  assert.equal(await lang.formatText(source, "markdown", 80), source);
});

test("an unfinished opener reported as a host syntax error still refuses", async () => {
  prepare();
  await assert.rejects(
    lang.formatText("Some prose is\nsplit.\n\n```json", "markdown", 80, { injections: false }),
    /no rule for node type `ERROR`/,
  );
});

const markdownIt = new MarkdownIt().use(deflist);
const rendered = (text) => markdownIt.render(text).replace(/\s+/g, " ");
const exec = promisify(execFile);
for (const [label, source, width, definitions, wraps = false] of [
  ["long term", "A long term with many words\n: a long definition with many words\n", 16, 1],
  ["two preceding lines", "First term\nSecond term\n: a long definition with many words\n", 80, 0],
  ["blank before definition", "A long term with many words\n\n: a long definition with many words\n", 16, 1],
  ["two blanks before marker", "First term\n\n\n: a long definition with many words\n", 80, 0],
  ["quoted loose term", "> A long term with many words\n>\n> : a long definition with many words\n", 16, 1],
  ["list with a loose term", "- A long term with many words\n\n  : a long definition with many words\n", 16, 1],
  ["quoted list with two terms", "> - A long term with many words\n>   : first definition\n> \n>   Another term\n>   : second definition\n", 16, 2],
  ["quoted list with ordinary prose after the definition", "> - A long term with many words\n>   : first definition\n> \n>   More prose to reflow across this paragraph\n", 16, 1, true],
  ["quoted list with a second definition paragraph", "> - A long term with many words\n>   : first definition\n> \n>     Second paragraph within the definition\n", 16, 1],
  ["quoted list inside a definition", "> - A long term with many words\n>   : first definition\n> \n>     - A list within this definition\n", 16, 1],
  ["second term and repeated definitions", "A long term with many words\n: first definition with many words\n: second definition\n\nAnother long term with many words\n: another definition\n", 16, 3],
  ["tilde after blank", "Another long term with many words\n\n~ a long definition\n", 16, 1],
  ["indented definition marker", "A long term with many words\n  : a long definition\n", 16, 1],
  ["inline colon", "Some ordinary prose : with another word\n", 16, 0, true],
]) {
  test(`both prose producers preserve rendered definition-list structure: ${label}`, async () => {
    prepare();
    const options = { injections: false };
    const parsed = await lang.parse(source, "markdown", { ...options, secondaries: true });
    const projection = exec("python3", ["-B", "-c", [
      "import json, sys",
      "from prose import project",
      "json.dump(project(json.load(sys.stdin)), sys.stdout)",
    ].join("\n")], { cwd: fileURLToPath(HARNESS) });
    projection.child.stdin.end(JSON.stringify(parsed));
    const projected = JSON.parse((await projection).stdout);
    const pkg = await lang.packageFor("markdown");
    const python = runtime.format(projected, new Map([["markdown", pkg]]), width);
    const js = await lang.formatText(source, "markdown", width, options);
    const expected = rendered(source);
    assert.equal(expected.match(/<dd>/g)?.length ?? 0, definitions);
    assert.equal(rendered(python), expected, "Python projection");
    assert.equal(rendered(js), expected, "JavaScript projection");
    assert.equal(js, python, "matching layout");
    if (wraps) assert.notEqual(js, source, "ordinary prose still wraps");
  });
}

// The regions `ts_inject` stamped with a guest language, as the editor collects them.
function guestRegions(tree) {
  const out = [];
  const walk = (node) => {
    if (node.language !== undefined) out.push({ start: node.start, end: node.end, language: node.language });
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree.root);
  return out;
}

test("guestSpans paints only inside guest fences, and a language without rules stays plain", async () => {
  prepare();
  const text = "Prose with `def` in it.\n\n```python\ndef f():\n    return 1\n```\n\n```go\n" + GO + "```\n";
  const tree = await lang.parse(text, "markdown");
  const spans = await lang.guestSpans(tree, guestRegions(tree));
  const bytes = new TextEncoder().encode(text);
  const fence = new TextEncoder().encode(text.slice(0, text.indexOf("```python"))).length;
  const word = (span) => new TextDecoder().decode(bytes.subarray(span.start, span.end));
  assert.ok(spans.length > 0);
  assert.ok(spans.every((span) => span.start >= fence), "nothing painted in the prose before the first fence");
  assert.deepEqual(spans.filter((span) => span.scope === "keyword").map(word).slice(0, 2), ["def", "return"]);
  assert.ok(spans.some((span) => span.scope === "keyword" && word(span) === "package"), "the go fence is painted too");
  assert.ok(askedFor("highlight/python.json") && askedFor("highlight/go.json"));
  assert.equal(await lang.highlightFor("nosuch"), null);
});

test("guestSpans leaves host errors and the host language alone", async () => {
  prepare();
  // An unfinished fence opener at the end is a host ERROR node; the painted
  // python fence before it must not make it paint.
  const text = "```python\ndef f(): pass\n```\n\n```python";
  const tree = await lang.parse(text, "markdown");
  const fenceEnd = new TextEncoder().encode(text.slice(0, text.indexOf("```\n\n") + 3)).length;
  const guests = [...guestRegions(tree), { start: 0, end: fenceEnd, language: "markdown" }];
  const spans = await lang.guestSpans(tree, guests);
  assert.ok(spans.length > 0);
  assert.ok(spans.every((span) => span.end <= fenceEnd), JSON.stringify(spans));
  assert.ok(!askedFor("highlight/markdown.json"), "the host language's rules are never fetched");
});

test("highlightFor caches a missing or refused package, and retries a failed fetch or a cut-off body", async () => {
  prepare();
  const real = globalThis.fetch;
  const calls = new Map();
  const replies = {
    "gone.json": () => new Response("{}", { status: 404 }),
    "bad.json": () => new Response('{"not":"a package"}', { status: 200 }),
    "torn.json": () => new Response('{"not": "a pack', { status: 200 }),
    "busy.json": () => new Response("{}", { status: 503 }),
    "offline.json": () => { throw new TypeError("network down"); },
    // A 200 whose body breaks off while it is read.
    "cut.json": () => new Response(new ReadableStream({ pull(controller) { controller.error(new TypeError("reset")); } }), { status: 200 }),
  };
  globalThis.fetch = async (url) => {
    const name = String(url).split("/").pop();
    calls.set(name, (calls.get(name) ?? 0) + 1);
    return replies[name]();
  };
  try {
    for (const name of ["gone", "bad", "torn", "busy", "offline", "cut"]) {
      assert.equal(await lang.highlightFor(name), null, name);
      assert.equal(await lang.highlightFor(name), null, name);
    }
    assert.equal(calls.get("gone.json"), 1, "a 404 is cached");
    assert.equal(calls.get("bad.json"), 1, "a refused package is cached");
    assert.equal(calls.get("busy.json"), 2, "a 503 is retried");
    assert.equal(calls.get("torn.json"), 1, "malformed JSON is cached");
    assert.equal(calls.get("offline.json"), 2, "a thrown fetch is retried");
    assert.equal(calls.get("cut.json"), 2, "a body cut off in transit is retried");
  } finally {
    globalThis.fetch = real;
  }
});
