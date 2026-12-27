// Where an edit moves a document's blocks, fences and highlights. Each case
// names its ranges by their text, so the expected answer is what the edited
// text says and not a second copy of the arithmetic.

import test from "node:test";
import assert from "node:assert/strict";
import { editedSpans, editRegion, holds, shift } from "../src/ranges.js";

const bytes = (text) => new TextEncoder().encode(text);

/** The ranges marked `[…]` in `marked`, and the text without the marks. */
function read(marked) {
  const ranges = [];
  let text = "";
  for (const char of marked) {
    if (char === "[") ranges.push({ start: bytes(text).length, end: 0 });
    else if (char === "]") ranges.at(-1).end = bytes(text).length;
    else text += char;
  }
  return { text, ranges };
}

function moved(move, before, after, options) {
  const [old, now] = [read(before), read(after)];
  const edit = editRegion(bytes(old.text), bytes(now.text));
  assert.deepEqual(move(old.ranges, edit, options), now.ranges);
}

const BLOCKS = [
  ["typing in a block grows it", "[# é\n]\n[text\n]", "[# éa\n]\n[text\n]"],
  ["typing at a block's start grows it", "[one\n]\n[two\n]", "[one\n]\n[atwo\n]"],
  ["a line opened above a block is not in it", "[one\n]\n[two\n]", "[one\n]\nx\n[two\n]"],
  ["text on the line after a block is not in it", "[# one\n]", "[# one\n]x"],
  ["typing at the end of a last line grows it", "[one]", "[oneé]"],
  ["a deleted block goes, and the one before stays", "[one\n]\n[two\n]\n[six\n]", "[one\n]\n\n[six\n]"],
  ["a block cut into by a delete goes", "[one\n]\n[two\n]", "[one\n]wo\n"],
];

for (const [name, before, after] of BLOCKS) {
  test(`blocks: ${name}`, () => moved(shift, before, after));
}

test("a line opened at either end of a fence's content is in it", () => {
  moved(shift, "```\n[a\n]```\n", "```\n[x\na\n]```\n", { gaps: false });
  moved(shift, "```\n[a\n]```\n", "```\n[a\nx\n]```\n", { gaps: false });
});

test("a highlight is dropped by an edit that touches it, and slides past others", () => {
  moved(editedSpans, "[let] x = [1]", "[let] xy = [1]");
  moved(editedSpans, "[let] x = [1]", "lt x = [1]");
});

test("the caret after a block's newline is not in the block", () => {
  const text = bytes("one\ntwo");
  assert.deepEqual([3, 4].map((cursor) => holds(text, 0, 4, cursor)), [true, false]);
  assert.equal(holds(text, 4, 7, 7), true, "a last line without a newline holds its end");
  assert.equal(holds(bytes("<b><i>"), 0, 3, 3), false, "a block that stops mid-line does not");
});
