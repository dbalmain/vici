// Unit tests for the U+FEFF parity fix in `ts_doc.mjs`'s decoder.
//
//     node --test harness/ts_doc_bom.test.mjs
//
// `harness/test_ts_doc_bom.py` shells out to this, so `python3 -m unittest
// discover -s harness` -- and therefore `./test.sh` -- runs it too.
//
// `new TextDecoder("utf-8", { fatal: true })` strips a leading U+FEFF, where
// Python's `bytes.decode("utf-8")` keeps it (see `ea4e8a5`, which fixed the
// same bug in `prose.mjs`). These drive the real `parseDoc`/`convert` and the
// real formatter (`runtime-js/bundle.js`) against the real markdown parse
// table, on the two repros `.ai/PROMPT.md` reported.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseDoc } from "./ts_doc.mjs";

const require = createRequire(import.meta.url);
const { format } = require("../runtime-js/bundle.js");

const BLOB = JSON.parse(readFileSync(new URL("../web/data/blobs/markdown.blob.json", import.meta.url)));
const PKG = JSON.parse(readFileSync(new URL("../packages/markdown.json", import.meta.url)));
const PACKAGES = new Map([["markdown", PKG]]);
const encoder = new TextEncoder();

test("whole-source BOM: parseDoc's source keeps U+FEFF and formatting succeeds", () => {
  const src = "\uFEFFalpha beta\n";
  const bytes = encoder.encode(src);
  const doc = parseDoc(BLOB, "markdown", bytes);
  // The reported repro: with the BOM stripped from `source` but not from the
  // byte offsets every node carries, `document range 3..14 ends past the
  // source length 11` -- a 3-byte-short `source` next to unchanged offsets.
  assert.equal(doc.source, src, "source must equal the Python oracle's decode");
  assert.doesNotThrow(() => format(doc, PACKAGES, 80));
});

test("leaf BOM: convert keeps U+FEFF in a heading's leaf text and round-trips it", () => {
  const src = "# \uFEFFalpha\n";
  const bytes = encoder.encode(src);
  const doc = parseDoc(BLOB, "markdown", bytes);
  const heading = doc.root.children[0].children[0];
  const inline = heading.children.find((child) => child.field === "heading_content");
  assert.equal(inline.text, "\uFEFFalpha", "the leaf must keep the BOM, not silently drop it");
  assert.equal(format(doc, PACKAGES, 80), src, "formatting must round-trip the BOM");
});
