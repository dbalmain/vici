// Pure Node tests for `src/caret-edits.js`. The caret behaviour itself is
// pinned in the browser suite through real keys; these pin the split.

import test from "node:test";
import assert from "node:assert/strict";
import { splitAroundCaret } from "../src/caret-edits.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function buffer(text) {
  const bytes = encoder.encode(text);
  return { bytes, textIn: (from, to) => decoder.decode(bytes.slice(from, to)) };
}

function apply(text, edits) {
  let bytes = encoder.encode(text);
  for (const { from, to, text: insert } of [...edits].sort((a, b) => b.from - a.from || b.to - a.to)) {
    bytes = new Uint8Array([...bytes.slice(0, from), ...encoder.encode(insert), ...bytes.slice(to)]);
  }
  return decoder.decode(bytes);
}

test("the edit over the caret becomes the insertions it is made of; the others pass through", () => {
  const { bytes, textIn } = buffer('lo AND cart');
  const quote = { from: 0, to: 2, text: '"lo"' };
  const other = { from: 7, to: 11, text: '"cart"' };
  const { edits, exact } = splitAroundCaret([quote, other], 1, textIn, bytes.length);
  assert.equal(exact, true);
  assert.deepEqual(edits, [{ from: 0, to: 0, text: '"' }, { from: 2, to: 2, text: '"' }, other]);
  // Not covering the caret, nothing is split.
  assert.deepEqual(splitAroundCaret([quote, other], 3, textIn, bytes.length).edits, [quote, other]);
});

test("pieces rebuild the edit's text and never split a character (seeded random edits)", () => {
  let seed = 42;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const alphabet = ["a", "b", " ", "\n", "é", "😀", '"'];
  const word = (n) => Array.from({ length: n }, () => alphabet[Math.floor(random() * alphabet.length)]).join("");
  for (let round = 0; round < 2000; round += 1) {
    const old = word(1 + Math.floor(random() * 30));
    const replacement = word(Math.floor(random() * 30));
    const { bytes, textIn } = buffer(old);
    const starts = [...bytes.keys()].filter((at) => (bytes[at] & 0xc0) !== 0x80);
    const caret = starts[Math.floor(random() * starts.length)];
    const { edits, exact } = splitAroundCaret([{ from: 0, to: bytes.length, text: replacement }], caret, textIn, bytes.length);
    const where = JSON.stringify({ old, replacement, caret });
    assert.equal(exact, true, where);
    assert.equal(apply(old, edits), replacement, where);
    for (const { from, to } of edits) {
      for (const at of [from, to]) assert.ok(at === bytes.length || (bytes[at] & 0xc0) !== 0x80, where);
    }
  }
});

test("past the diff bound the covering hunk stays whole and the split says so", () => {
  const old = "x".repeat(1500);
  const { bytes, textIn } = buffer(old);
  const whole = { from: 0, to: bytes.length, text: "y".repeat(1500) };
  assert.deepEqual(splitAroundCaret([whole], 700, textIn, bytes.length), { edits: [whole], exact: false });
});

test("a malformed edit is passed through for vici to reject", () => {
  const { bytes, textIn } = buffer("cart");
  const edits = [{ from: 3, to: 1, text: "x" }, { from: 0, to: 99, text: "x" }, { from: Number.NaN, to: 2, text: "" }];
  assert.deepEqual(splitAroundCaret(edits, 2, textIn, bytes.length), { edits, exact: true });
});
