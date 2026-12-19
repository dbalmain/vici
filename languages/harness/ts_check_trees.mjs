#!/usr/bin/env node
// Parse a language's corpus sources with the table interpreter and compare the
// result, byte for byte, against the frozen trees.
//
//     ./harness/ts_check_trees.mjs <blob.json> <language>          # clean
//     ./harness/ts_check_trees.mjs <blob.json> <language> --edited # broken
//
// The bar is not "parses correctly". It is that the bytes this writes equal the
// bytes in `corpus/trees/<language>__<stem>.tree.json`, which `gen_trees.py`
// produced from real tree-sitter. Anything less is a negative result.
//
// The document shape is `gen_trees.py`'s `convert()`, and it lives in
// `ts_doc.mjs` because the web apps build the same shape from a buffer rather
// than from a file. Python's `json.dumps(..., indent=1, ensure_ascii=False)`
// and JavaScript's `JSON.stringify(..., null, 1)` agree byte for byte on it, so
// the comparison really is over the artifact and not over a normalised form.

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { parseDoc as buildDoc, parseRoot } from "../../lang-js/src/ts_doc.mjs";
import { inject } from "../../lang-js/src/ts_inject.mjs";
import { attachSecondaries } from "../../lang-js/src/ts_secondary.mjs";
import { formatterViewFor } from "./ts_formatter_view.mjs";

const ROOT = resolve(import.meta.dirname, "..");

// The frozen trees are the *formatter* view, not the syntax view: `gen_trees.py`
// passes every parse through `formatter_view()`, which applies the prose
// projection when the language's package declares `source_partitions`. The
// clean comparison has to build the same view, or every projected file differs
// at its first `prose_run`. Whether there is a package to ask is the
// manifest's call (`highlight_only`), as in `gen_trees.py`, and a formatted
// language with no package fails: see `ts_formatter_view.mjs`. `--emit` and
// `--edited` stay on the syntax view: they are compared against real
// tree-sitter and against unprojected fixtures.

// --inject <injections.json>: run the second pass, so a fenced region is
// reparsed with its guest grammar and spliced in. `corpus/trees/` is frozen
// *with* that splice, so for markdown this is the difference between checking
// nine of fifteen files and checking all fifteen against the real fixtures.
//
// The guest tables come from the directory holding the config, which is where
// `ts_check_all.py` puts every blob it transcodes. A guest with no blob there
// leaves its region verbatim rather than failing -- same as an unknown info
// string -- so a `--language markdown` run, which transcodes markdown alone,
// simply checks the nine unspliced files and reports the six it cannot judge.
function loadInjection(configPath) {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const dir = dirname(configPath);
  const blobs = new Map();
  for (const [language, file] of Object.entries(config.blobs)) {
    try {
      blobs.set(language, JSON.parse(readFileSync(join(dir, file), "utf8")));
    } catch {
      // Absent is the normal case for a single-language run.
    }
  }
  return { config, blobs };
}

// Each secondary table is read the first time a host asks for it, so a missing
// one fails only the hosts that declare it (markdown's inline grammar fails
// markdown), not every language sharing the config.
function loadSecondaries(configPath) {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const dir = dirname(configPath);
  const files = new Map();
  for (const sites of Object.values(config.sites)) {
    for (const site of sites) files.set(site.name, site.blob);
  }
  const blobs = new Map();
  const get = (name) => {
    if (!blobs.has(name)) {
      const file = files.get(name);
      blobs.set(name, file ? JSON.parse(readFileSync(join(dir, file), "utf8")) : null);
    }
    return blobs.get(name);
  };
  return { config, get };
}

async function parseDoc(blob, language, sourcePath, injection, secondaries) {
  const source = readFileSync(sourcePath);
  const doc = buildDoc(blob, language, source, relative(ROOT, sourcePath));
  if (secondaries) {
    await attachSecondaries(
      doc,
      source,
      secondaries.config,
      async (name) => secondaries.get(name),
    );
  }
  if (injection) inject(doc, source, injection.config, injection.blobs);
  return doc;
}

// --edited: the same bar against `corpus/trees-edited/`, whose fixtures carry
// ERROR and MISSING. `gen_trees.py` refuses to freeze a tree containing either,
// so `corpus/trees/` cannot exercise error recovery by construction and this is
// the only oracle for it that this repo owns.
//
// The fixtures hold their source inline rather than pointing at a file, and
// they carry keys beyond `root` (the edit, the base, the oracle's identity), so
// the comparison is over the serialised root rather than over whole-file bytes.
// Same serialiser, same settings, so key order is still pinned.
function checkEdited(blobPath, language) {
  const blob = JSON.parse(readFileSync(blobPath, "utf8"));
  const dir = join(ROOT, "corpus", "trees-edited");
  const files = readdirSync(dir).filter((f) => f.startsWith(`${language}__`)).sort();
  if (files.length === 0) {
    console.error(`no ${language} fixtures in ${relative(ROOT, dir)}`);
    return 2;
  }

  let pass = 0;
  const failures = [];
  for (const file of files) {
    const doc = JSON.parse(readFileSync(join(dir, file), "utf8"));
    const source = Buffer.from(doc.source, "utf8");
    const expected = JSON.stringify(doc.root, null, 1);
    let actual;
    try {
      actual = JSON.stringify(parseRoot(blob, source), null, 1);
    } catch (err) {
      failures.push(`${file}: refused: ${err.message}`);
      continue;
    }
    if (actual === expected) {
      pass++;
      console.log(`  ok   ${basename(file, ".tree.json")}`);
    } else {
      failures.push(`${file}: ${firstDiff(expected, actual)}`);
    }
  }

  console.log(`\n${pass}/${files.length} byte-identical (with ERROR and MISSING)`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  return failures.length === 0 ? 0 : 1;
}

// --emit: parse the newline-separated paths on stdin and write one JSON
// document per line. `harness/ts_differential.py` compares those against real
// tree-sitter over a corpus far larger than the frozen one.
async function emit(blobPath, language, injection, secondaries) {
  const blob = JSON.parse(readFileSync(blobPath, "utf8"));
  const paths = readFileSync(0, "utf8").split("\n").filter(Boolean);
  const out = [];
  for (const path of paths) {
    let record;
    try {
      record = { path, doc: await parseDoc(blob, language, path, injection, secondaries) };
    } catch (err) {
      record = { path, error: err.message };
    }
    out.push(JSON.stringify(record));
    if (out.length >= 64) {
      process.stdout.write(out.join("\n") + "\n");
      out.length = 0;
    }
  }
  if (out.length) process.stdout.write(out.join("\n") + "\n");
  return 0;
}

async function main(argv) {
  const [blobPath, language, ...rest] = argv;
  if (!blobPath || !language) {
    console.error(
      "usage: ts_check_trees.mjs <blob.json> <language> " +
        "[--write-dir DIR|--emit|--edited] [--inject injections.json] " +
        "[--secondary secondaries.json]",
    );
    return 2;
  }
  const injectIndex = rest.indexOf("--inject");
  const injection = injectIndex >= 0 ? loadInjection(rest[injectIndex + 1]) : null;
  const secondaryIndex = rest.indexOf("--secondary");
  const secondaries = secondaryIndex >= 0
    ? loadSecondaries(rest[secondaryIndex + 1])
    : null;
  if (rest.includes("--emit")) return emit(blobPath, language, injection, secondaries);
  if (rest.includes("--edited")) return checkEdited(blobPath, language);
  const writeIndex = rest.indexOf("--write-dir");
  const writeDir = writeIndex >= 0 ? rest[writeIndex + 1] : null;
  if (writeDir) mkdirSync(writeDir, { recursive: true });

  const blob = JSON.parse(readFileSync(blobPath, "utf8"));
  let formatterView;
  try {
    formatterView = formatterViewFor(language, {
      languages: join(ROOT, "harness", "languages"),
      packages: join(ROOT, "packages"),
    });
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  const srcDir = join(ROOT, "corpus", "src", language);
  const files = readdirSync(srcDir).filter((f) => extname(f) !== "").sort();

  let pass = 0;
  const failures = [];
  for (const file of files) {
    const stem = basename(file, extname(file));
    const expectedPath = join(ROOT, "corpus", "trees", `${language}__${stem}.tree.json`);
    let expected;
    try {
      expected = readFileSync(expectedPath, "utf8");
    } catch {
      failures.push(`${file}: no frozen tree at ${relative(ROOT, expectedPath)}`);
      continue;
    }
    let actual;
    const started = process.hrtime.bigint();
    try {
      const doc = formatterView(
        await parseDoc(blob, language, join(srcDir, file), injection, secondaries),
      );
      actual = JSON.stringify(doc, null, 1) + "\n";
    } catch (err) {
      failures.push(`${file}: ${err.message}`);
      continue;
    }
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    if (writeDir) writeFileSync(join(writeDir, `${language}__${stem}.tree.json`), actual);
    if (actual === expected) {
      pass++;
      console.log(`  ok   ${language}__${stem}  (${ms.toFixed(1)} ms)`);
    } else {
      failures.push(`${file}: ${firstDiff(expected, actual)}`);
    }
  }

  console.log(`\n${pass}/${files.length} byte-identical`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  return failures.length === 0 ? 0 : 1;
}

function firstDiff(expected, actual) {
  const n = Math.min(expected.length, actual.length);
  for (let i = 0; i < n; i++) {
    if (expected[i] !== actual[i]) {
      const from = Math.max(0, i - 60);
      return (
        `first difference at char ${i}\n` +
        `      want ...${JSON.stringify(expected.slice(from, i + 60))}\n` +
        `      got  ...${JSON.stringify(actual.slice(from, i + 60))}`
      );
    }
  }
  return `identical for ${n} chars, then lengths differ (${expected.length} vs ${actual.length})`;
}

// `process.exitCode`, not `process.exit()`: writes to a pipe are async, and
// exiting drops whatever is still buffered -- which truncates --emit output at
// the 64 KB pipe buffer.
process.exitCode = await main(process.argv.slice(2));
