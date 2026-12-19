import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { highlight, loadPackage, Refusal } from "../src/highlight.js";
import { LANGUAGES, executable } from "./paths.js";
const rust = executable("hl-rust");

const pythonPackage = JSON.parse(
  fs.readFileSync(path.join(LANGUAGES, "packages", "python.highlight.json"), "utf8"),
);
const jsonPackage = JSON.parse(
  fs.readFileSync(path.join(LANGUAGES, "packages", "json.highlight.json"), "utf8"),
);

const pkg = loadPackage(pythonPackage);

const readTreeIn = (directory, name) =>
  JSON.parse(fs.readFileSync(path.join(LANGUAGES, "corpus", directory, name), "utf8"));
const readTree = (name) => readTreeIn("trees", name);
const readDirtyTree = (name) => readTreeIn("trees-dirty", name);
const readInjectedTree = (name) => readTreeIn("trees-injected", name);

function spanScope(spans, start, end) {
  const span = spans.find((item) => item.start === start && item.end === end);
  assert.ok(span, `expected span [${start}, ${end})`);
  return span.scope;
}

function byteOffset(source, text, after = 0) {
  const index = source.indexOf(text, after);
  assert.notEqual(index, -1, `${text} occurs in source region`);
  return Buffer.byteLength(source.slice(0, index));
}

function assertPartition(tree, package_, spans) {
  const sourceLength = Buffer.byteLength(tree.source);
  for (const span of spans) {
    assert.ok(span.start < span.end, `zero-width span ${JSON.stringify(span)}`);
    assert.ok(span.end <= sourceLength, `span outside source ${JSON.stringify(span)}`);
    assert.ok(package_.scopes.has(span.scope), `scope missing from package ${JSON.stringify(span)}`);
  }
  for (let index = 1; index < spans.length; index += 1) {
    const previous = spans[index - 1];
    const current = spans[index];
    assert.ok(previous.end <= current.start, `overlapping spans at ${index}`);
    assert.ok(
      previous.end !== current.start || previous.scope !== current.scope,
      `unmerged spans at ${index}`,
    );
  }
}

function assertMapPartition(tree, packages_, spans) {
  const scopes = new Set(["error"]);
  for (const package_ of packages_.values()) {
    for (const scope of package_.scopes) scopes.add(scope);
  }
  assertPartition(tree, { scopes }, spans);
}

function rustBytes(tree, rawPackages) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "hl-identity-"));
  const treePath = path.join(temporary, "tree.json");
  try {
    fs.writeFileSync(treePath, JSON.stringify(tree));
    const mappings = Object.entries(rawPackages).map(([language, package_]) => {
      const packagePath = path.join(temporary, `${language}.json`);
      fs.writeFileSync(packagePath, JSON.stringify(package_));
      return `${language}=${packagePath}`;
    });
    return execFileSync(rust, [treePath, ...mappings], { encoding: "utf8" });
  } finally {
    fs.rmSync(temporary, { recursive: true });
  }
}

function loadPackages(rawPackages) {
  return new Map(
    Object.entries(rawPackages).map(([language, package_]) => [language, loadPackage(package_)]),
  );
}

function assertIdentity(tree, rawPackages = { python: pythonPackage }) {
  const loaded = loadPackages(rawPackages);
  const spans = highlight(tree, loaded);
  assert.equal(rustBytes(tree, rawPackages), `${JSON.stringify(spans)}\n`);
  return spans;
}

const errorTree = readDirtyTree("python__dirty_error_recovery.tree.json");

test("package loading expands sugar and refuses invalid scope vocabularies", () => {
  const expanded = loadPackage({
    format: "et-highlight/1",
    scopes: ["base", "keyword", "operator", "punctuation", "error"],
    leaf: { shared: "base" },
    background: { wrapper: "base" },
    keyword: ["shared"],
    operator: ["shared"],
    punctuation: ["shared"],
  });
  assert.equal(expanded.leaf.shared, "punctuation");
  assert.equal(expanded.background.wrapper, "base");
  assert.throws(
    () => loadPackage({ format: "et-highlight/3", scopes: [] }),
    (error) => error instanceof Refusal
      && error.message === "unknown package format `et-highlight/3`; expected `et-highlight/1` or `et-highlight/2`",
  );
  assert.throws(
    () => loadPackage({ format: "et-highlight/1", scopes: ["string.escape"] }),
    /requires prefix `string` in `scopes`/,
  );
  assert.throws(
    () => loadPackage({
      format: "et-highlight/1", scopes: ["string", "string.escape.unicode"],
    }),
    /requires prefix `string.escape` in `scopes`/,
  );
  assert.throws(
    () => loadPackage({
      format: "et-highlight/1", scopes: ["base"], background: { wrapper: "missing" },
    }),
    /emitted scope `missing` is not in `scopes`/,
  );
});

test("a first-byte set loads as ASCII bytes and refuses anything else", () => {
  const loaded = loadPackage({
    format: "et-highlight/2",
    scopes: ["string", "number"],
    context: [
      { type: "literal", first: "'", scope: "string" },
      { type: "literal", first: "0123456789.", scope: "number" },
    ],
  });
  assert.deepEqual(loaded.context[0].first, ["'".charCodeAt(0)]);
  assert.deepEqual(
    loaded.context[1].first,
    [..."0123456789."].map((char) => char.charCodeAt(0)),
  );

  const fixture = JSON.parse(fs.readFileSync(
    path.join(LANGUAGES, "harness/fixtures/highlight/first-malformed.json"),
    "utf8",
  ));
  for (const entry of fixture.cases) {
    const context = [];
    for (let i = 0; i < entry.row; i++) context.push(structuredClone(fixture.valid_row));
    context.push({ type: "literal", scope: "number", first: entry.first });
    assert.throws(
      () => loadPackage({ format: fixture.format, scopes: fixture.scopes, context }),
      (error) => error instanceof Refusal && error.message === entry.error,
      JSON.stringify(entry.first),
    );
  }
  for (const entry of fixture.unknown_keys) {
    assert.throws(
      () => loadPackage({
        format: entry.format,
        scopes: fixture.scopes,
        context: [entry.row],
      }),
      (error) => error instanceof Refusal && error.message === entry.error,
      JSON.stringify(entry.row),
    );
  }
});

test("a first-byte row and a plain row compete by listed order", () => {
  // é is two UTF-8 bytes, so the '1' leaf starts at byte 2. A UTF-16 index would miss it.
  const source = "é1'x";
  assert.equal(Buffer.byteLength(source), 5);
  const leaves = [
    { type: "tok", start: 0, end: 2 },
    { type: "tok", start: 2, end: 3 },
    { type: "tok", start: 3, end: 4 },
    { type: "tok", start: 4, end: 5 },
  ];
  const tree = {
    language: "toy",
    source,
    root: { type: "file", start: 0, end: 5, children: leaves },
  };
  const specificFirst = {
    format: "et-highlight/2",
    scopes: ["string", "number", "variable", "error"],
    context: [
      { type: "tok", first: "'", scope: "string" },
      { type: "tok", first: "1", scope: "number" },
      { type: "tok", scope: "variable" },
    ],
  };
  assert.deepEqual(assertIdentity(tree, { toy: specificFirst }), [
    { start: 0, end: 2, scope: "variable" },
    { start: 2, end: 3, scope: "number" },
    { start: 3, end: 4, scope: "string" },
    { start: 4, end: 5, scope: "variable" },
  ]);

  // The plain row is listed first, so it wins on the quote too. `first` is not more specific.
  const plainFirst = {
    format: "et-highlight/2",
    scopes: ["string", "variable", "error"],
    context: [
      { type: "tok", scope: "variable" },
      { type: "tok", first: "'", scope: "string" },
    ],
  };
  const quoteTree = {
    language: "toy",
    source,
    root: {
      type: "file",
      start: 0,
      end: 5,
      children: [leaves[0], leaves[2]],
    },
  };
  assert.deepEqual(assertIdentity(quoteTree, { toy: plainFirst }), [
    { start: 0, end: 2, scope: "variable" },
    { start: 3, end: 4, scope: "variable" },
  ]);
});

test("a zero-width leaf does not take the byte it sits on", () => {
  // The empty leaf is at the 'b'. Reading source[start] would paint it as
  // string and could disagree with the leaf that actually owns that byte.
  const source = "ab";
  const tree = {
    language: "toy",
    source,
    root: {
      type: "file",
      start: 0,
      end: 2,
      children: [
        { type: "tok", start: 0, end: 1, text: "a" },
        { type: "tok", start: 1, end: 1 },
        { type: "tok", start: 1, end: 2, text: "b" },
      ],
    },
  };
  const package_ = {
    format: "et-highlight/2",
    scopes: ["string", "variable", "error"],
    context: [
      { type: "tok", first: "b", scope: "string" },
      { type: "tok", scope: "variable" },
    ],
  };
  assert.deepEqual(assertIdentity(tree, { toy: package_ }), [
    { start: 0, end: 1, scope: "variable" },
    { start: 1, end: 2, scope: "string" },
  ]);
});

test("a bare arrow parameter is not a body reference", () => {
  // corpus/trees cannot hold this: fmt refuses arrow_function when the
  // parameter is an identifier rather than formal_parameters.
  const cases = [
    ["javascript", "javascript.highlight.json", "javascript-arrow-parameter.tree.json"],
    ["typescript", "typescript.highlight.json", "typescript-arrow-parameter.tree.json"],
  ];
  for (const [language, packageName, fixture] of cases) {
    const rawPackage = JSON.parse(
      fs.readFileSync(path.join(LANGUAGES, "packages", packageName), "utf8"),
    );
    const tree = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, "fixtures", fixture), "utf8"),
    );
    const spans = assertIdentity(tree, { [language]: rawPackage });
    const binding = byteOffset(tree.source, "x");
    const body = byteOffset(tree.source, "x", binding + 1);
    assert.equal(spanScope(spans, binding, binding + 1), "parameter", language);
    assert.equal(spanScope(spans, body, body + 1), "variable", language);
    assertPartition(tree, loadPackage(rawPackage), spans);
  }
});

test("a destructured method parameter is a parameter, not a pattern binding", () => {
  // corpus/trees cannot hold this: the format package has no rule for
  // destructured_parameter, so both widths refuse.
  const rawPackage = JSON.parse(
    fs.readFileSync(path.join(LANGUAGES, "packages", "ruby.highlight.json"), "utf8"),
  );
  const tree = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, "fixtures", "ruby-destructured-parameter.tree.json"),
      "utf8",
    ),
  );
  const spans = assertIdentity(tree, { ruby: rawPackage });
  const params = byteOffset(tree.source, "(a, *rest)");
  assert.equal(spanScope(spans, params + 1, params + 2), "parameter");
  assert.equal(spanScope(spans, params + 5, params + 9), "parameter");
  const restBody = byteOffset(tree.source, "rest", params + 9);
  assert.equal(spanScope(spans, restBody, restBody + 4), "variable");
  const nested = byteOffset(tree.source, "((a, b), c)");
  assert.equal(spanScope(spans, nested + 2, nested + 3), "parameter");
  assert.equal(spanScope(spans, nested + 5, nested + 6), "parameter");
  assert.equal(spanScope(spans, nested + 9, nested + 10), "parameter");
  const body = byteOffset(tree.source, "\n  a\n");
  assert.equal(spanScope(spans, body + 3, body + 4), "variable");
  assertPartition(tree, loadPackage(rawPackage), spans);
});

test("a view-pattern expression is not a parameter binding", () => {
  // corpus/trees cannot hold this: the format package has no rule for
  // view_pattern, so the file refuses.
  const rawPackage = JSON.parse(
    fs.readFileSync(path.join(LANGUAGES, "packages", "haskell.highlight.json"), "utf8"),
  );
  const tree = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "fixtures", "haskell-view-pattern.tree.json"), "utf8"),
  );
  const spans = assertIdentity(tree, { haskell: rawPackage });
  const key = byteOffset(tree.source, "key");
  assert.equal(spanScope(spans, key, key + 3), "variable");
  const just = byteOffset(tree.source, "Just x");
  assert.equal(spanScope(spans, just + 5, just + 6), "parameter");
  const body = byteOffset(tree.source, "= x");
  assert.equal(spanScope(spans, body + 2, body + 3), "variable");
  const bar = byteOffset(tree.source, "bar");
  assert.equal(spanScope(spans, bar, bar + 3), "function");
  const nestedKey = byteOffset(tree.source, "key", key + 3);
  assert.equal(spanScope(spans, nestedKey, nestedKey + 3), "variable");
  const pair = byteOffset(tree.source, "(key, n)");
  assert.equal(spanScope(spans, pair + 1, pair + 4), "variable");
  assert.equal(spanScope(spans, pair + 6, pair + 7), "variable");
  assertPartition(tree, loadPackage(rawPackage), spans);
});

test("SQL literals split on the first source byte", () => {
  const sqlPackage = JSON.parse(
    fs.readFileSync(path.join(LANGUAGES, "packages", "sql.highlight.json"), "utf8"),
  );
  const tree = readTree("sql__literals.tree.json");
  const spans = assertIdentity(tree, { sql: sqlPackage });
  assert.equal(spanScope(spans, 80, 82), "property");
  assert.equal(spanScope(spans, 86, 96), "string");
  assert.equal(spanScope(spans, 142, 149), "variable");
  assert.equal(spanScope(spans, 248, 249), "number");
  assert.equal(spanScope(spans, 287, 291), "constant");
  assert.equal(spanScope(spans, 345, 348), "number");
  assert.equal(spanScope(spans, 377, 379), "number");
  assert.equal(spanScope(spans, 395, 398), "number");
  assert.equal(spanScope(spans, 458, 462), "string");
  assertPartition(tree, loadPackage(sqlPackage), spans);
});

test("Rust and JS agree on compute and the Python chain falsification cases", () => {
  const calls = readTree("python__calls.tree.json");
  const callSpans = assertIdentity(calls);
  assert.equal(spanScope(callSpans, 9, 16), "function");
  assert.equal(spanScope(callSpans, 17, 22), "variable");
  assertPartition(calls, pkg, callSpans);

  const chains = readTree("python__chains.tree.json");
  const chainSpans = assertIdentity(chains);
  const chainStart = chains.source.indexOf("method_chain =");
  for (const name of ["filter", "order_by", "limit", "offset", "all"]) {
    const start = byteOffset(chains.source, name, chainStart);
    assert.equal(spanScope(chainSpans, start, start + name.length), "function", name);
  }
  const attr = byteOffset(chains.source, "attr");
  assert.equal(spanScope(chainSpans, attr, attr + 4), "property");
  assertPartition(chains, pkg, chainSpans);
});

test("Rust and JS agree on splat parameters", () => {
  const tree = readTree("python__defs.tree.json");
  const spans = assertIdentity(tree);
  const args = byteOffset(tree.source, "*args") + 1;
  const kwargs = byteOffset(tree.source, "**kwargs") + 2;
  assert.equal(spanScope(spans, args, args + 4), "parameter");
  assert.equal(spanScope(spans, kwargs, kwargs + 6), "parameter");
  assertPartition(tree, pkg, spans);
});

test("interior backgrounds paint around refined children", () => {
  const tree = readTree("python__strings.tree.json");
  const spans = assertIdentity(tree);
  const lineOne = byteOffset(tree.source, "line one");
  const newline = byteOffset(tree.source, "\\n", lineOne);
  const lineTwo = newline + 2;
  const tab = byteOffset(tree.source, "\\t", lineTwo);
  const closingQuote = byteOffset(tree.source, '"', tab + 2) + 1;
  assert.equal(spanScope(spans, lineOne - 1, newline), "string");
  assert.equal(spanScope(spans, newline, lineTwo), "string.escape");
  assert.equal(spanScope(spans, lineTwo, tab), "string");
  assert.equal(spanScope(spans, tab, tab + 2), "string.escape");
  assert.equal(spanScope(spans, tab + 2, closingQuote), "string");
  assertPartition(tree, pkg, spans);
});

test("an interior leaf default does not paint around children", () => {
  const rawPackage = {
    format: "et-highlight/1",
    scopes: ["keyword", "parameter", "punctuation", "variable"],
    leaf: { lambda: "keyword", ":": "punctuation", identifier: "variable" },
    context: [
      { parent: "lambda_parameters", type: "identifier", scope: "parameter" },
    ],
  };
  const tree = {
    language: "toy",
    source: "lambda x: x",
    root: {
      type: "module", start: 0, end: 11, children: [{
        type: "lambda", start: 0, end: 11, children: [
          { type: "lambda", start: 0, end: 6, text: "lambda" },
          {
            type: "lambda_parameters", start: 7, end: 8, children: [
              { type: "identifier", start: 7, end: 8, text: "x" },
            ],
          },
          { type: ":", start: 8, end: 9, text: ":" },
          { type: "identifier", start: 10, end: 11, text: "x" },
        ],
      }],
    },
  };
  const spans = assertIdentity(tree, { toy: rawPackage });
  assert.deepEqual(spans, [
    { start: 0, end: 6, scope: "keyword" },
    { start: 7, end: 8, scope: "parameter" },
    { start: 8, end: 9, scope: "punctuation" },
    { start: 10, end: 11, scope: "variable" },
  ]);
  assertPartition(tree, loadPackage(rawPackage), spans);
});

test("Rust and JS agree on ERROR child-range backfill", () => {
  const spans = assertIdentity(errorTree);
  assert.deepEqual(spans, [
    { start: 0, end: 3, scope: "function" },
    { start: 3, end: 4, scope: "punctuation" },
    { start: 5, end: 6, scope: "number" },
    { start: 6, end: 7, scope: "error" },
    { start: 7, end: 8, scope: "operator" },
  ]);
  assertPartition(errorTree, pkg, spans);
});

test("unknown nodes stay unpainted while known descendants survive", () => {
  const tree = readDirtyTree("python__dirty_unknown_interior.tree.json");
  const spans = assertIdentity(tree);
  assert.deepEqual(spans, [{ start: 0, end: 1, scope: "variable" }]);
  assertPartition(tree, pkg, spans);
});

test("leaf errors, missing nodes, and separated leftovers agree", () => {
  const leaf = readDirtyTree("python__dirty_leaf_error_missing.tree.json");
  const leafSpans = assertIdentity(leaf);
  assert.deepEqual(leafSpans, [{ start: 0, end: 3, scope: "error" }]);
  assertPartition(leaf, pkg, leafSpans);

  const runs = readDirtyTree("python__dirty_error_two_runs.tree.json");
  const runSpans = assertIdentity(runs);
  assert.deepEqual(runSpans, [
    { start: 0, end: 1, scope: "error" },
    { start: 1, end: 2, scope: "variable" },
    { start: 2, end: 3, scope: "error" },
  ]);
  assertPartition(runs, pkg, runSpans);
});

test("ancestor matching is inclusive of the immediate parent and listed order wins", () => {
  const rawPackage = {
    format: "et-highlight/1",
    scopes: ["outer", "inner", "error"],
    leaf: { identifier: "inner" },
    context: [
      { ancestor: "type", type: "identifier", scope: "outer" },
      { type: "identifier", scope: "inner" },
    ],
  };
  const tree = {
    language: "toy",
    source: "name",
    root: {
      type: "type", start: 0, end: 4, children: [{
        type: "wrapper", start: 0, end: 4, children: [
          { type: "identifier", start: 0, end: 4, text: "name" },
        ],
      }],
    },
  };
  const package_ = loadPackage(rawPackage);
  const spans = assertIdentity(tree, { toy: rawPackage });
  assert.deepEqual(spans, [{ start: 0, end: 4, scope: "outer" }]);
  assertPartition(tree, package_, spans);
});

test("a missing root package stays empty while nested known languages resume painting", () => {
  const tree = readInjectedTree("outer__injected_missing_root.tree.json");
  const rawPackages = { json: jsonPackage, python: pythonPackage };
  const spans = assertIdentity(tree, rawPackages);
  assert.deepEqual(spans, [
    { start: 0, end: 5, scope: "property" },
    { start: 8, end: 12, scope: "constant" },
  ]);
  assertMapPartition(tree, loadPackages(rawPackages), spans);
});

test("a starred name is a parameter only under a parameter list", () => {
  // Assignment and loop targets share list_splat_pattern with def f(*frest)
  // and lambda *lrest. The parameter rows require parameters or
  // lambda_parameters. A star in a default is list_splat, a reference.
  const rawPackage = JSON.parse(
    fs.readFileSync(path.join(LANGUAGES, "packages", "python.highlight.json"), "utf8"),
  );
  const tree = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "fixtures", "python-star-targets.tree.json"), "utf8"),
  );
  const spans = assertIdentity(tree, { python: rawPackage });
  const scope = (text, after = 0) => {
    const start = byteOffset(tree.source, text, after);
    return spanScope(spans, start, start + Buffer.byteLength(text));
  };
  assert.equal(scope("frest"), "parameter");
  assert.equal(scope("assigned"), "variable");
  assert.equal(scope("looped"), "variable");
  assert.equal(scope("starred"), "variable");
  const lrest = byteOffset(tree.source, "lrest");
  assert.equal(spanScope(spans, lrest, lrest + 5), "parameter");
  assert.equal(scope("lrest", lrest + 5), "variable");
  assert.equal(scope("lstar"), "variable");
  const inner = byteOffset(tree.source, "inner");
  assert.equal(spanScope(spans, inner, inner + 5), "parameter");
  assert.equal(scope("inner", inner + 5), "variable");
  assert.equal(scope("dkwargs"), "parameter");
  const lkwargs = byteOffset(tree.source, "lkwargs");
  assert.equal(spanScope(spans, lkwargs, lkwargs + 7), "parameter");
  assert.equal(scope("lkwargs", lkwargs + 7), "variable");
  assertPartition(tree, loadPackage(rawPackage), spans);
});

test("a column qualifier inside a call is a type and the callee stays a function", () => {
  // sum(t.x) puts t under field. select t.sum(y) stores t as object_reference
  // field schema, not under a field node, so sum is still the callee.
  const rawPackage = JSON.parse(
    fs.readFileSync(path.join(LANGUAGES, "packages", "sql.highlight.json"), "utf8"),
  );
  const tree = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "fixtures", "sql-qualifier.tree.json"), "utf8"),
  );
  const spans = assertIdentity(tree, { sql: rawPackage });
  const scope = (text, after = 0) => {
    const start = byteOffset(tree.source, text, after);
    return spanScope(spans, start, start + Buffer.byteLength(text));
  };
  const sum = byteOffset(tree.source, "sum");
  assert.equal(spanScope(spans, sum, sum + 3), "function");
  const qualified = byteOffset(tree.source, "t.x");
  assert.equal(spanScope(spans, qualified, qualified + 1), "type");
  assert.equal(spanScope(spans, qualified + 2, qualified + 3), "property");
  const fromT = byteOffset(tree.source, "from t");
  assert.equal(spanScope(spans, fromT + 5, fromT + 6), "type");
  const method = byteOffset(tree.source, "t.sum");
  assert.equal(spanScope(spans, method, method + 1), "type");
  assert.equal(spanScope(spans, method + 2, method + 5), "function");
  assert.equal(scope("y"), "property");
  assertPartition(tree, loadPackage(rawPackage), spans);
});

test("recorded highlight limitations keep their current paint", () => {
  // These paints are the ones the rows cannot separate from the common case.
  // A later ancestor exception that flips one of them should fail here.
  const cases = [
    {
      language: "rust",
      packageName: "rust.highlight.json",
      fixture: "rust-const-block-limit.tree.json",
      checks: [
        ["nbind", 0, "parameter"],
        ["nbind", 1, "variable"],
        ["xparam", 0, "parameter"],
        ["v", 0, "variable"],
        ["ifbind", 0, "parameter"],
        ["ifbind", 1, "variable"],
        ["forbind", 0, "parameter"],
      ],
    },
    {
      language: "ruby",
      packageName: "ruby.highlight.json",
      fixture: "ruby-pattern-splat-limit.tree.json",
      checks: [
        ["patrest", 0, "parameter"],
        ["patrest", 1, "variable"],
        ["blkargs", 0, "parameter"],
        ["blkargs", 1, "variable"],
      ],
    },
    {
      language: "ruby",
      packageName: "ruby.highlight.json",
      fixture: "ruby-shorthand.tree.json",
      // The key and its colon are both property, so they are one span.
      checks: [
        ["shorthand:", 0, "property"],
        ["explicit:", 0, "property"],
        ["bound", 0, "variable"],
        ["bound", 1, "variable"],
      ],
    },
    {
      language: "haskell",
      packageName: "haskell.highlight.json",
      fixture: "haskell-view-inner.tree.json",
      checks: [
        ["innerkey", 0, "parameter"],
        ["table", 0, "variable"],
        ["table", 1, "variable"],
        ["viewx", 0, "parameter"],
        ["viewx", 1, "variable"],
        ["other", 0, "parameter"],
        ["Foo", 0, "constant"],
        ["bindx", 0, "parameter"],
        ["bindy", 0, "parameter"],
        ["bindx", 1, "variable"],
      ],
    },
    {
      language: "javascript",
      packageName: "javascript.highlight.json",
      fixture: "javascript-limitations.tree.json",
      checks: [
        ["drest", 0, "parameter"],
        ["drest", 1, "variable"],
        ["prebound", 0, "parameter"],
        ["bodyrest", 0, "variable"],
        ["bodyrest", 1, "variable"],
        ["foritem", 0, "parameter"],
        ["foritem", 1, "variable"],
        ["defa", 0, "parameter"],
        ["defb", 0, "variable"],
        ["defa", 1, "variable"],
      ],
    },
    {
      language: "typescript",
      packageName: "typescript.highlight.json",
      fixture: "typescript-limitations.tree.json",
      checks: [
        ["drest", 0, "parameter"],
        ["drest", 1, "variable"],
        ["plain", 0, "variable"],
        ["plain", 1, "variable"],
        ["prebound", 0, "parameter"],
        ["bodyrest", 0, "variable"],
        ["bodyrest", 1, "variable"],
      ],
    },
    {
      language: "sql",
      packageName: "sql.highlight.json",
      fixture: "sql-nested-relation.tree.json",
      checks: [
        ["coalesce", 0, "function"],
        ["users", 0, "function"],
        ["count", 0, "function"],
        ["people", 0, "type"],
      ],
    },
    {
      language: "kotlin",
      packageName: "kotlin.highlight.json",
      fixture: "kotlin-class-parameter.tree.json",
      checks: [
        ["C", 0, "type"],
        ["xname", 0, "variable"],
        ["Int", 0, "type"],
        ["fallback", 0, "variable"],
      ],
    },
    {
      language: "kotlin",
      packageName: "kotlin.highlight.json",
      fixture: "kotlin-literals.tree.json",
      checks: [
        ["true", 0, "variable"],
        ["false", 0, "variable"],
        ["null", 0, "variable"],
      ],
    },
    {
      language: "go",
      packageName: "go.highlight.json",
      fixture: "go-keyed-literal.tree.json",
      checks: [
        ["string", 0, "type"],
        ["keyName", 0, "variable"],
        ["T", 0, "type"],
        ["Label", 0, "variable"],
      ],
    },
  ];
  for (const item of cases) {
    const rawPackage = JSON.parse(
      fs.readFileSync(path.join(LANGUAGES, "packages", item.packageName), "utf8"),
    );
    const tree = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, "fixtures", item.fixture), "utf8"),
    );
    const spans = assertIdentity(tree, { [item.language]: rawPackage });
    for (const [text, nth, scope] of item.checks) {
      let from = 0;
      let index = -1;
      for (let seen = 0; seen <= nth; seen += 1) {
        index = tree.source.indexOf(text, from);
        assert.notEqual(index, -1, `${item.fixture} has ${text} #${nth}`);
        from = index + text.length;
      }
      const start = Buffer.byteLength(tree.source.slice(0, index));
      assert.equal(
        spanScope(spans, start, start + Buffer.byteLength(text)),
        scope,
        `${item.fixture} ${text} #${nth}`,
      );
    }
    assertPartition(tree, loadPackage(rawPackage), spans);
  }
});

test("nested switches reset ancestor context at each language boundary", () => {
  const tree = readInjectedTree("python__injected_json.tree.json");
  const rawPackages = { json: jsonPackage, python: pythonPackage };
  const spans = assertIdentity(tree, rawPackages);
  assert.deepEqual(spans, [
    { start: 0, end: 5, scope: "type" },
    { start: 6, end: 7, scope: "punctuation" },
    { start: 7, end: 11, scope: "constant" },
    { start: 12, end: 17, scope: "variable" },
    { start: 17, end: 18, scope: "punctuation" },
    { start: 19, end: 23, scope: "type" },
  ]);
  assertMapPartition(tree, loadPackages(rawPackages), spans);
});
