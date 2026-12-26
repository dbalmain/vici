// Regex search over one row at a time, shared by `/`, `?`, `n`, `N` and `:s`.
//
// Every row's content is a text of its own, so `^` and `$` are the row's ends
// and no match crosses a line break. Patterns are JavaScript's own regular
// expressions, where the Rust crate uses `regex`, and the two may differ; see
// "Patterns" in js/README.md. That includes time: a pattern such as `(a+)+b`
// can take exponentially long here, and nothing can stop it once it runs.

import { utf8Length } from './diff.js';
import { PAST_END } from './motion.js';
import { graphemeStarts, hasUppercase } from './unicode.js';

/** @typedef {import('./buffer.js').TextBuffer} TextBuffer */

/** A pattern that is not one. The message is for the user. */
export class PatternError extends Error {}

/**
 * Compile `pattern`. `ignoreCase` of `null` is smartcase: case is ignored
 * unless the pattern holds an uppercase letter that no backslash precedes.
 * @param {string} pattern
 * @param {boolean | null} [ignoreCase]
 * @returns {RegExp}
 */
export function compile(pattern, ignoreCase = null) {
  const ignore = ignoreCase ?? !hasUppercase(pattern.replace(/\\./gsu, ''));
  try {
    // `s`: a row may hold U+2028, which is no line break here.
    return new RegExp(pattern, ignore ? 'gisu' : 'gsu');
  } catch (error) {
    // "Invalid regular expression: /(/giu: Unterminated group"
    const reason = String(/** @type {Error} */ (error).message).replace(/^.*: /su, '');
    throw new PatternError(`invalid pattern: ${reason}`);
  }
}

/**
 * A pattern for `text` itself, and where `whole` only as a whole word.
 * @param {string} text
 * @param {boolean} whole
 * @returns {string}
 */
export function literal(text, whole) {
  const pattern = text.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');
  // `\b` knows only ASCII.
  const start = whole && /^\w/u.test(text) ? '\\b' : '';
  const end = whole && /\w$/u.test(text) ? '\\b' : '';
  return start + pattern + end;
}

/** @type {{ buf: TextBuffer | null, stamp: number, pattern: string, bound: number, at: number[] }} */
const found = { buf: null, stamp: -1, pattern: '', bound: -1, at: [] };

/**
 * Where the caret goes for each match, in order and without repeats: the
 * character holding the match's start, or the row's last one for a match at
 * its end. Repeats go before anything counts or compares with the caret, or
 * `n` after `/$` would find the same place for ever.
 * @param {TextBuffer} buf
 * @param {string} pattern
 * @param {number} bound
 * @returns {number[]}
 */
function places(buf, pattern, bound) {
  if (found.buf === buf && found.stamp === buf.stamp && found.pattern === pattern && found.bound === bound) {
    return found.at;
  }
  const regex = compile(pattern);
  /** @type {number[]} */
  const at = [];
  let start = 0;
  for (const row of buf.toString().split('\n')) {
    const content = row.endsWith('\r') ? row.slice(0, -1) : row;
    /** @type {number[] | null} Walked once per row that matches, not once per match. */
    let chars = null;
    let char = 0;
    let counted = 0;
    let byte = start;
    const size = utf8Length(row);
    // In a row of ASCII every index is a character and a byte: a dense search
    // of prose is twenty times faster for not asking.
    const ascii = size === row.length;
    const end = bound === PAST_END ? content.length : Math.max(content.length - 1, 0);
    for (const { index } of content.matchAll(regex)) {
      if (ascii) {
        byte = start + Math.min(index, end);
      } else {
        if (chars === null) {
          chars = graphemeStarts(content);
          if (bound === PAST_END) chars.push(content.length);
        }
        while (char + 1 < chars.length && chars[char + 1] <= index) char += 1;
        byte += utf8Length(content.slice(counted, chars[char]));
        counted = chars[char];
      }
      if (at.length === 0 || at[at.length - 1] !== byte) at.push(byte);
    }
    start += size + 1;
  }
  Object.assign(found, { buf, stamp: buf.stamp, pattern, bound, at });
  return at;
}

/**
 * Find the counted match in `direction`, wrapping at either end.
 * @param {TextBuffer} buf
 * @param {number} from
 * @param {string} pattern
 * @param {boolean} backward
 * @param {number} repeat
 * @param {number} bound
 * @returns {number | null}
 */
export function search(buf, from, pattern, backward, repeat, bound) {
  const at = places(buf, pattern, bound);
  if (at.length === 0) return null;
  // The first match is found from the cursor: the index of the first one at or
  // past it going backwards, or beyond it going forwards. The rest of the count
  // walks the list, wrapping.
  const pivot = backward ? from : from + 1;
  let low = 0;
  let high = at.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (at[mid] >= pivot) high = mid;
    else low = mid + 1;
  }
  const further = Math.max(repeat - 1, 0) % at.length;
  return at[(backward ? low - 1 + 2 * at.length - further : low + further) % at.length];
}
