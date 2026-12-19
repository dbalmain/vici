// `tableSlots`, the markdown surface's map of a pipe table's cells.

import test from "node:test";
import assert from "node:assert/strict";
import { tableSlots } from "../src/table.js";

// -- tableSlots --------------------------------------------------------
//
// The property worth testing is **totality**: the slots tile the block. Every
// byte of every row belongs to exactly one cell, so wherever vici puts the
// cursor there is a cell to draw the caret in. Assert that directly rather
// than cell by cell -- a test that re-lists the offsets is a second copy of
// the arithmetic, and would agree with a wrong one.

const PADDED = "| name  |   n | ok  |\n| ----- | --: | --- |\n| alpha |   1 | yes |\n";

/** Every cell's byte range, in order. */
function ranges(table) {
  return table.rows.flatMap((row) => row.cells.map((cell) => [cell.start, cell.end]));
}

function assertTiles(text) {
  const table = tableSlots(text);
  assert.ok(table, "expected a table");
  const total = new TextEncoder().encode(text).length;
  let at = 0;
  for (const [start, end] of ranges(table)) {
    assert.equal(start, at, `slot starts where the last one ended, in ${JSON.stringify(text)}`);
    assert.ok(end > start, "a slot is never empty");
    at = end;
  }
  assert.equal(at, total, `slots cover the block, in ${JSON.stringify(text)}`);
  return table;
}

test("a padded table's slots tile it, and a cell owns the pipe on its left", () => {
  const table = assertTiles(PADDED);
  assert.equal(table.rows.length, 3);
  assert.deepEqual(
    table.rows[2].cells.map((cell) => cell.text),
    ["| alpha ", "|   1 ", "| yes |\n"],
  );
  assert.deepEqual(
    table.rows[2].cells.map((cell) => cell.content),
    ["alpha", "1", "yes"],
  );
});

test("slots still tile a row that omits its outer pipes", () => {
  // GFM allows all four combinations, so all four have to be drawable.
  assertTiles("a | b\n--- | ---\n1 | 2\n");
  assertTiles("| a | b\n| --- | ---\n| 1 | 2\n");
  assertTiles("a | b |\n--- | --- |\n1 | 2 |\n");
  assertTiles("|a|b|\n|-|-|\n|1|2|\n");
});

test("the last cell of a row owns the newline, so end-of-line has a cell", () => {
  const table = tableSlots(PADDED);
  const first = table.rows[0].cells.at(-1);
  assert.ok(first.text.endsWith("\n"));
  // The row after it starts exactly there: no byte belongs to both.
  assert.equal(table.rows[1].cells[0].start, first.end);
});

test("offsets are byte offsets, not code units", () => {
  // The cursor vici hands us counts UTF-8, and a wide table is exactly where
  // that stops being the same number.
  const table = assertTiles("| 日本 | b |\n| --- | --- |\n| x | y |\n");
  // `| 日本 ` is 5 code units and 9 bytes; the second cell starts at 9.
  assert.equal(table.rows[0].cells[1].start, 9);
  assert.equal(table.rows[0].cells[0].contentStart, 2);
});

test("an escaped pipe is content, not a separator", () => {
  const table = assertTiles("| a \\| b | c |\n| --- | --- |\n| 1 | 2 |\n");
  assert.equal(table.rows[0].cells.length, 2);
  assert.equal(table.rows[0].cells[0].content, "a \\| b");
});

test("alignment comes from the delimiter row's colons", () => {
  const table = tableSlots("| a | b | c | d |\n| :-- | --: | :-: | --- |\n| 1 | 2 | 3 | 4 |\n");
  assert.deepEqual(table.aligns, ["left", "right", "center", null]);
});

test("contentStart points past the padding, which is where a cell is edited", () => {
  const table = tableSlots(PADDED);
  const [name, n] = table.rows[0].cells;
  assert.equal(PADDED.slice(name.contentStart, name.contentStart + 4), "name");
  assert.equal(PADDED.slice(n.contentStart, n.contentStart + 1), "n");
});

test("what is not a table returns null, so the caller renders it raw", () => {
  assert.equal(tableSlots("| a | b |\n| c | d |\n"), null, "no delimiter row");
  assert.equal(tableSlots("| --- | --- |\n| a | b |\n"), null, "delimiter first");
  assert.equal(tableSlots("| a | b |\n| --- | --- |\n\n| c |\n"), null, "a blank line");
  assert.equal(tableSlots("just a paragraph\n"), null, "no pipes at all");
  assert.equal(tableSlots("| a | b |\n"), null, "a header with nothing under it");
});

test("a half-typed row is still a table until it stops being one", () => {
  // This is what the block looks like between two parses, and the caller
  // renders whatever comes back -- so it has to be right mid-keystroke.
  assertTiles("| a | b |\n| --- | --- |\n| 1 |");
  assert.equal(tableSlots("| a | b |\n| --- | --- |\n1"), null);
});

test("an empty cell puts the caret inside itself, not on the next cell's pipe", () => {
  const table = tableSlots("| a | b |\n| --- | --- |\n|   | 2 |\n");
  const empty = table.rows[2].cells[0];
  assert.ok(empty.contentStart > empty.start, "past the pipe");
  assert.ok(empty.contentStart < empty.end, "before the next cell");
});
