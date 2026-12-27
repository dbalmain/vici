// Pure Node tests for `src/lsp-text.js` and `src/semantic-tokens.js`.

import test from "node:test";
import assert from "node:assert/strict";
import {
  byteOffsetToIndex,
  indexToByteOffset,
  byteOffsetToPosition,
  positionToByteOffset,
  rangeToByteSpan,
  textEditsToByteEdits,
  diagnosticsToByteSpans,
} from "../src/lsp-text.js";
import { decodeSemanticTokens } from "../src/semantic-tokens.js";

test("byteOffsetToPosition and positionToByteOffset round-trip across ASCII, CJK, and emoji", () => {
  // Line 0: "a日本😀b" -> UTF-8 bytes: a(1) + 日(3) + 本(3) + 😀(4) + b(1) = 12 bytes
  // UTF-16 code units: a(1) + 日(1) + 本(1) + 😀(2) + b(1) = 6 units
  const text = "a日本😀b\nsecond";
  const cases = [
    [0, { line: 0, character: 0 }],
    [1, { line: 0, character: 1 }],
    [4, { line: 0, character: 2 }],
    [7, { line: 0, character: 3 }],
    [11, { line: 0, character: 5 }],
    [12, { line: 0, character: 6 }],
    [13, { line: 1, character: 0 }],
    [19, { line: 1, character: 6 }],
  ];
  for (const [byte, pos] of cases) {
    assert.deepEqual(byteOffsetToPosition(text, byte), pos, `byte ${byte}`);
    assert.equal(positionToByteOffset(text, pos), byte, `pos ${JSON.stringify(pos)}`);
  }
  // Out-of-bounds positions clamp safely without throwing.
  assert.equal(positionToByteOffset(text, { line: 99, character: 99 }), 19);
  assert.equal(positionToByteOffset(text, { line: -1, character: -5 }), 0);
  // Mid-surrogate character offset (4 lands inside 😀 at UTF-16 3..5) stops before 😀.
  assert.equal(positionToByteOffset(text, { line: 0, character: 4 }), 7);
});

test("textEditsToByteEdits converts to byte edits, puts an insertion before a replacement at its start, and keeps inserts at one spot in order", () => {
  const at = (line, a, b, newText) => ({ range: { start: { line, character: a }, end: { line, character: b } }, newText });
  // "é" is 1 UTF-16 unit and 2 bytes, so line 1's offsets differ by one.
  const text = "cart  total\nqté 2";
  assert.deepEqual(
    textEditsToByteEdits(text, [at(1, 3, 4, " "), at(0, 4, 6, " "), at(0, 4, 4, "\n"), at(0, 4, 4, "\t"), at(1, 0, 0, "")]),
    [
      { from: 4, to: 4, text: "\n" },
      { from: 4, to: 4, text: "\t" },
      { from: 4, to: 6, text: " " },
      { from: 12, to: 12, text: "" },
      { from: 16, to: 17, text: " " },
    ],
  );
});

test("positions at or past the last line resolve to EOF, not the last line's start (Finding 2.1.1)", () => {
  const text = "foo\nbar"; // 7 bytes, lines 0 and 1
  assert.equal(positionToByteOffset(text, { line: 2, character: 0 }), 7);
  assert.equal(positionToByteOffset(text, { line: 99, character: 0 }), 7);
  assert.deepEqual(
    rangeToByteSpan(text, { start: { line: 1, character: 0 }, end: { line: 2, character: 0 } }),
    { start: 4, end: 7 },
  );
  assert.deepEqual(
    rangeToByteSpan(text, { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } }),
    { start: 0, end: 7 },
  );
  // Trailing newline: line 1 is the empty last line, EOF is its start.
  assert.equal(positionToByteOffset("foo\n", { line: 2, character: 0 }), 4);
  assert.equal(positionToByteOffset("foo\n", { line: 1, character: 0 }), 4);
});

test("rangeToByteSpan converts multi-line LSP ranges", () => {
  const text = "def foo\n  status:500\n";
  const span = rangeToByteSpan(text, {
    start: { line: 0, character: 4 },
    end: { line: 1, character: 8 },
  });
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(text).subarray(span.start, span.end)), "foo\n  status");
});

test("decodeSemanticTokens decodes delta-encoded tokens across lines and Unicode", () => {
  const text = 'def 日本 = "😀"\n# note';
  const legend = { tokenTypes: ["keyword", "string", "comment", "variable"], tokenModifiers: ["readonly"] };
  // Line 0: "def" at 0 len 3 (keyword), "\"😀\"" at 9 len 4 UTF-16 units (string)
  // Line 1: "# note" at 0 len 6 (comment)
  const data = [
    0, 0, 3, 0, 0,
    0, 9, 4, 1, 0,
    1, 0, 6, 2, 1,
  ];
  const spans = decodeSemanticTokens(text, data, legend);
  const bytes = new TextEncoder().encode(text);
  const dec = new TextDecoder();
  assert.deepEqual(
    spans.map((s) => [s.scope, dec.decode(bytes.subarray(s.start, s.end))]),
    [
      ["keyword", "def"],
      ["string", '"😀"'],
      ["comment", "# note"],
    ],
  );

  // Custom function scopeMap receives decoded modifier names.
  const custom = decodeSemanticTokens(text, data, legend, (type, mods) =>
    mods.includes("readonly") ? `${type}.readonly` : null,
  );
  assert.equal(custom.length, 1);
  assert.equal(custom[0].scope, "comment.readonly");
});

test("diagnosticsToByteSpans widens zero-width ranges by one code point safely", () => {
  const text = "a😀b\n";
  const diags = diagnosticsToByteSpans(text, [
    { range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } }, severity: 1, message: "here" },
    { range: { start: { line: 0, character: 4 }, end: { line: 0, character: 4 } }, severity: 2, message: "eol" },
  ]);
  // Zero-width at 😀 widens across all 4 UTF-8 bytes of 😀.
  assert.equal(diags[0].start, 1);
  assert.equal(diags[0].end, 5);
  assert.equal(diags[0].severity, 1);
  // Zero-width at EOL stays zero-width without crossing newline.
  assert.equal(diags[1].start, 6);
  assert.equal(diags[1].end, 6);
});

test("diagnosticsToByteSpans never splits an astral character on a mid-surrogate range (Finding 2.1.2)", () => {
  // "a😀b": UTF-16 a(0), 😀(1..3), b(3); bytes a(1) 😀(4) b(1).
  // character 2 lands on 😀's low surrogate; widening must cover all 4
  // bytes of 😀, not 3 (which would split the character and, in the
  // editor, silently drop every decoration in the buffer).
  const diags = diagnosticsToByteSpans("a😀b", [
    { range: { start: { line: 0, character: 2 }, end: { line: 0, character: 2 } }, severity: 1, message: "mid" },
  ]);
  assert.deepEqual([diags[0].start, diags[0].end], [1, 5]);

  // Out-of-bounds lines stay at EOF (or 0) and are not widened over a
  // character of the clamped line.
  const oob = diagnosticsToByteSpans("hello\nworld", [
    { range: { start: { line: 99, character: 0 }, end: { line: 99, character: 0 } }, severity: 1, message: "oob" },
    { range: { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } }, severity: 1, message: "eof" },
    { range: { start: { line: -1, character: 0 }, end: { line: -1, character: 0 } }, severity: 1, message: "neg" },
  ]);
  assert.deepEqual([oob[0].start, oob[0].end], [11, 11]);
  assert.deepEqual([oob[1].start, oob[1].end], [11, 11]);
  assert.deepEqual([oob[2].start, oob[2].end], [0, 0]);
});

test("byteOffsetToIndex and indexToByteOffset are inverses, clamped to the text and its characters", () => {
  const text = "aé😀b";
  assert.deepEqual([0, 1, 2, 3, 4, 6, 7, 8, 99].map((byte) => byteOffsetToIndex(text, byte)), [0, 1, 1, 2, 2, 2, 4, 5, 5]);
  // An index inside a surrogate pair is in the middle of one character.
  assert.equal(indexToByteOffset(text, 3), 3);
  assert.equal(indexToByteOffset(text, -1), 0);
  assert.deepEqual([0, 1, 2, 4, 5, 99].map((index) => indexToByteOffset(text, index)), [0, 1, 3, 7, 8, 8]);
});
