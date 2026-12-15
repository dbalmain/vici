// Minimal edits between two texts, for hosts whose formatter hands back the
// whole document rather than edits.
//
// `crates/vici/src/diff.rs` is the same algorithm line for line, so both
// engines produce the same edits; the `diff` step in `editor.vici` pins that.

import { encode } from './buffer.js';

/** @typedef {import('./editor.js').TextEdit} TextEdit */

/**
 * Beyond this many lines inserted plus deleted the diff gives up and replaces the whole
 * changed region in one edit. It bounds the cost at `O((N + M) · LIMIT)` time
 * and `O(LIMIT²)` memory; a change that big has no caret worth keeping.
 */
const LIMIT = 1000;

const DECODER = new TextDecoder();

/**
 * The UTF-8 length of `text`, without encoding it.
 * @param {string} text
 * @returns {number}
 */
export function utf8Length(text) {
  let bytes = text.length;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) continue;
    if (code < 0x800) bytes += 1;
    else if (code >= 0xd800 && code < 0xdc00 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      // A surrogate pair: two code units, four bytes.
      bytes += 2;
      i += 1;
    } else bytes += 2; // the rest, and a lone surrogate's U+FFFD, are three
  }
  return bytes;
}

/**
 * @param {Uint8Array} bytes
 * @param {number} at
 * @returns {boolean}
 */
function isBoundary(bytes, at) {
  return at >= bytes.length || (bytes[at] & 0xc0) !== 0x80;
}

/**
 * The lengths of the longest common prefix and suffix of `a` and `b`, not
 * overlapping, each ending on a character boundary of both.
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {[number, number]}
 */
export function commonEnds(a, b) {
  const shorter = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < shorter && a[prefix] === b[prefix]) prefix += 1;
  while (!isBoundary(a, prefix) || !isBoundary(b, prefix)) prefix -= 1;
  const limit = shorter - prefix;
  let suffix = 0;
  while (suffix < limit && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  while (!isBoundary(a, a.length - suffix) || !isBoundary(b, b.length - suffix)) suffix -= 1;
  return [prefix, suffix];
}

/**
 * The middle of `bytes` between a prefix and a suffix, as a string.
 * @param {Uint8Array} bytes
 * @param {number} prefix
 * @param {number} suffix
 * @returns {string}
 */
export function decodeMiddle(bytes, prefix, suffix) {
  return DECODER.decode(bytes.subarray(prefix, bytes.length - suffix));
}

/**
 * The edits that turn `oldText` into `newText`, for `Editor.applyEdits`, in
 * UTF-8 byte offsets like every offset here.
 *
 * Lines are diffed first (Myers' algorithm), then each run of changed lines
 * becomes one edit trimmed to the bytes that differ. So a caret between two
 * distant changes is outside both edits and stays where it is, which a single
 * whole-text replacement cannot give.
 *
 * Cost is `O((N + M) · D)` for `N` and `M` lines and `D` lines inserted
 * plus deleted (a rewritten line counts twice), after the common first and
 * last lines are skipped. Past `D` = 1000 it returns one edit over the whole
 * changed region instead.
 * @param {string} oldText
 * @param {string} newText
 * @returns {TextEdit[]}
 */
export function editsBetween(oldText, newText) {
  const oldLines = lines(oldText);
  const newLines = lines(newText);
  /** @type {Map<string, number>} */
  const ids = new Map();
  /** @param {string} line */
  const intern = (line) => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  };
  const a = oldLines.map(intern);
  const b = newLines.map(intern);
  const oldAt = starts(oldLines);
  /** @type {TextEdit[]} */
  const edits = [];
  for (const hunk of lineHunks(a, b)) {
    const from = oldAt[hunk.oldStart];
    const to = oldAt[hunk.oldEnd];
    const old = encode(oldLines.slice(hunk.oldStart, hunk.oldEnd).join(''));
    const text = encode(newLines.slice(hunk.newStart, hunk.newEnd).join(''));
    const [prefix, suffix] = commonEnds(old, text);
    if (prefix + suffix === old.length && prefix + suffix === text.length) continue;
    edits.push({ from: from + prefix, to: to - suffix, text: decodeMiddle(text, prefix, suffix) });
  }
  return edits;
}

/**
 * Lines with their terminators, none for an empty text.
 * @param {string} text
 * @returns {string[]}
 */
function lines(text) {
  return text === '' ? [] : text.split(/(?<=\n)/);
}

/**
 * Each line's byte offset, plus the end.
 * @param {string[]} of
 * @returns {number[]}
 */
function starts(of) {
  const at = [0];
  for (const line of of) at.push(at[at.length - 1] + utf8Length(line));
  return at;
}

/** @typedef {{ oldStart: number, oldEnd: number, newStart: number, newEnd: number }} Hunk */

/**
 * The runs of lines that differ between `a` and `b`, in order.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {Hunk[]}
 */
function lineHunks(a, b) {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const whole = { oldStart: head, oldEnd: head + midA.length, newStart: head, newEnd: head + midB.length };
  if (midA.length === 0 && midB.length === 0) return [];
  if (midA.length === 0 || midB.length === 0) return [whole];
  const steps = myers(midA, midB);
  if (steps === null) return [whole];
  /** @type {Hunk[]} */
  const hunks = [];
  for (const [x0, y0, deleted] of steps) {
    const x = x0 + head;
    const y = y0 + head;
    let hunk = hunks[hunks.length - 1];
    if (hunk === undefined || hunk.oldEnd !== x || hunk.newEnd !== y) {
      hunk = { oldStart: x, oldEnd: x, newStart: y, newEnd: y };
      hunks.push(hunk);
    }
    if (deleted) hunk.oldEnd += 1;
    else hunk.newEnd += 1;
  }
  return hunks;
}

/**
 * The shortest edit script from `old` to `new`, as `[x, y, deleted]` steps in
 * order: delete `old[x]`, or insert `new[y]`, at old line `x` and new line `y`.
 * `null` past `LIMIT` steps.
 * @param {number[]} old
 * @param {number[]} news
 * @returns {[number, number, boolean][] | null}
 */
function myers(old, news) {
  const oldLen = old.length;
  const newLen = news.length;
  const limit = Math.min(oldLen + newLen, LIMIT);
  // `reach[k + limit + 1]` is the furthest x reached on diagonal k = x - y.
  /** @param {number} k */
  const at = (k) => k + limit + 1;
  const reach = new Int32Array(2 * limit + 3);
  /** @type {Int32Array[]} */
  const trace = [];
  let found = -1;
  search: for (let d = 0; d <= limit; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach[at(k - 1)] < reach[at(k + 1)]) ? reach[at(k + 1)] : reach[at(k - 1)] + 1;
      let y = x - k;
      while (x < oldLen && y < newLen && old[x] === news[y]) {
        x += 1;
        y += 1;
      }
      reach[at(k)] = x;
      if (x >= oldLen && y >= newLen) {
        found = d;
        break search;
      }
    }
    trace.push(reach.slice(at(-d), at(d) + 1));
  }
  if (found < 0) return null;
  /** @type {[number, number, boolean][]} */
  const steps = [];
  let x = oldLen;
  let y = newLen;
  for (let d = found; d >= 1; d -= 1) {
    const previous = trace[d - 1];
    /** @param {number} k */
    const get = (k) => previous[k + d - 1];
    const k = x - y;
    const down = k === -d || (k !== d && get(k - 1) < get(k + 1));
    const fromK = down ? k + 1 : k - 1;
    const fromX = get(fromK);
    const fromY = fromX - fromK;
    steps.push([fromX, fromY, !down]);
    x = fromX;
    y = fromY;
  }
  steps.reverse();
  return steps;
}
