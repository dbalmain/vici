// Minimal edits between two texts, for hosts whose formatter hands back the
// whole document rather than edits.
//
// `crates/vici/src/diff.rs` is the same algorithm line for line, so both
// engines produce the same edits; the `diff` step in `editor.vici` pins that.

import { encode } from './buffer.js';

/** @typedef {import('./editor.js').TextEdit} TextEdit */

/**
 * Beyond this many ids inserted plus deleted (lines or tokens) Myers' search
 * gives up. It bounds the search at `O((N + M) · LIMIT)` time and
 * `O(LIMIT²)` memory; past it the ids found once on each side anchor the
 * diff, or a run of lines is paired line by line.
 */
const LIMIT = 1000;

const DECODER = new TextDecoder('utf-8', { ignoreBOM: true });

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
 * Lines are diffed first, with Myers' algorithm; past the limit, lines found
 * once on each side anchor the diff, as in patience diff, and the stretches
 * between anchors are anchored again iteratively on what is unique within them.
 * The charged spans across those passes are capped at four times the trimmed
 * input (what lies between the common ends), plus `O(K log K)` for the
 * longest-increasing-subsequence search over `K` unique-match candidates in a
 * pass. An interval reached after the budget is exhausted skips the direct diff
 * and anchor search for that interval (even if unique matches exist) and, like
 * an interval with nothing unique, tries aligning lines on whitespace-blind
 * keys within the 1000-step limit before falling back to proportional strips of
 * under 1000 ids, each diffed on its own. Neighbouring runs of changed lines
 * are grouped when the unchanged lines between them are a single line or hold
 * no word (blank lines, `}`): a line diff matches those for free, often to the
 * wrong one when a formatter re-indents or re-wraps. Each group is then diffed
 * by token with whitespace set aside, where a token is a run of word characters
 * (ASCII letters, digits, `_` and any non-ASCII character) or any other single
 * character. Whatever differs between two matching tokens becomes an edit,
 * trimmed to the bytes that differ. So a caret normally stays on its character
 * wherever the formatter kept the token it is on: through a re-indent, a
 * re-wrap, a semicolon added to every line, CRLF to LF, or a line added or
 * removed. A line changed by at most one token, once trimmed, becomes its edit
 * without a token diff (so character retention is best effort when byte
 * trimming crosses a token boundary, for example `"foo foobar"` to `"foobar"`),
 * and where the text between two kept tokens spans lines that correspond on
 * both sides, each keeps its line feed, so a re-indented blank row is its own
 * edit.
 *
 * When a group's tokens differ past the limit, or keep no token across more
 * than one line, each run in it is diffed alone. A run that still does has its
 * lines paired first (ignoring whitespace, then one to one where as many went
 * out as came in), and each pair or leftover run is diffed by token, anchored
 * the same way on the tokens found once on each side. Caret preservation is
 * also best effort where distinct lines share a whitespace-blind key, or once
 * proportional strips are used — whether triggered by absent anchors or an
 * exhausted budget — where unevenly shifted runs may lose exact-occurrence
 * alignment (moved lines also remain a deletion plus insertion).
 *
 * Cost is `O((N + M) · D)` for `N` and `M` lines and `D` lines inserted plus
 * deleted, after the common first and last lines are skipped, plus the same for
 * the tokens of the changed runs, with each `D` at most 1000. Past it, charged
 * spans are capped at `4 · (N' + M')` on the trimmed input plus `O(K log K)`
 * for the LIS over `K` candidates in a pass, whitespace-blind fallback stays
 * within the 1000-step limit, and each strip costs at most `1000²`. It runs on
 * the calling thread: about 3 to 30 ms in Rust and 10 to 65 ms in JS for a
 * 10,000-line document, the high end when every line changed.
 * @param {string} oldText
 * @param {string} newText
 * @returns {TextEdit[]}
 */
export function editsBetween(oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string') {
    throw new TypeError('editsBetween compares two strings');
  }
  const oldLines = lines(oldText);
  const newLines = lines(newText);
  const exact = interner();
  // Each line by its id, for the whitespace-blind keys anchoring may ask for.
  /** @type {string[]} */
  const byId = [];
  /** @param {string} line */
  const id = (line) => {
    const found = exact(line);
    if (found === byId.length) byId.push(line);
    return found;
  };
  const a = oldLines.map(id);
  const b = newLines.map(id);
  const oldAt = starts(oldLines);
  const loose = interner();
  /** @param {string} line */
  const key = (line) => loose(withoutSpace(line));
  /** @type {(number | undefined)[]} */
  const keys = Array(byId.length);
  /** @param {number} line */
  const blind = (line) => (keys[line] ??= key(byId[line]));
  const token = interner();
  /** @type {TextEdit[]} */
  const edits = [];
  /**
   * Edits for a run of old lines and the new lines it became: diff their
   * tokens, whitespace aside, and emit what changed between each pair of
   * matching tokens. Unless `force`, `false`, with nothing emitted, if the
   * tokens differ past the limit or keep none across more than one line.
   * @param {Hunk} run
   * @param {boolean} force
   */
  const refine = (run, force) => {
    const was = oldLines.slice(run.oldStart, run.oldEnd).join('');
    const now = newLines.slice(run.newStart, run.newEnd).join('');
    if (was === now) return true;
    if (run.oldEnd - run.oldStart <= 1 && run.newEnd - run.newStart <= 1 && local(was, now, oldAt[run.oldStart])) {
      return true;
    }
    const before = tokens(was, token);
    const after = tokens(now, token);
    const changes = force ? anchored(before.ids, after.ids, null).hunks : hunks(before.ids, after.ids, 'none');
    if (changes === null) return false;
    // A token diff that keeps no token says nothing about which line became
    // which, so unless the lines were already paired, pair them first.
    const kept = before.ids.length - changes.reduce((sum, c) => sum + c.oldEnd - c.oldStart, 0);
    if (
      !force &&
      kept === 0 &&
      before.ids.length > 0 &&
      after.ids.length > 0 &&
      (run.oldEnd - run.oldStart > 1 || run.newEnd - run.newStart > 1)
    ) {
      return false;
    }
    // The byte offset of a code unit in `before.text`, asked in increasing order.
    let unit = 0;
    let byte = oldAt[run.oldStart];
    const byteAt = (/** @type {number} */ to) => {
      byte += utf8Length(before.text.slice(unit, to));
      unit = to;
      return byte;
    };
    let x0 = 0;
    let y0 = 0;
    /**
     * The edit for the text between the tokens matched before `x0`/`y0` and the
     * tokens `x`/`y`.
     * @param {number} x
     * @param {number} y
     */
    const gap = (x, y) => {
      const from = x0 === 0 ? 0 : before.end[x0 - 1];
      const was = before.text.slice(from, x === before.ids.length ? before.text.length : before.start[x]);
      const now = after.text.slice(y0 === 0 ? 0 : after.end[y0 - 1], y === after.ids.length ? after.text.length : after.start[y]);
      if (was === now) return;
      const at = byteAt(from);
      const old = encode(was);
      const text = encode(now);
      const [prefix, suffix] = commonEnds(old, text);
      if (prefix + suffix === old.length && prefix + suffix === text.length) return;
      // With no line feed among the bytes that differ, the rows already
      // correspond, and pairing them would find this same edit.
      if (!old.subarray(prefix, old.length - suffix).includes(10) && !text.subarray(prefix, text.length - suffix).includes(10)) {
        push({ from: at + prefix, to: at + old.length - suffix, text: decodeMiddle(text, prefix, suffix) });
        return;
      }
      const olds = rows(was);
      const news = rows(now);
      // Rows on both sides that correspond: as many on each, or only
      // whitespace. The first rows pair with the first, the last with the
      // last, and the rows one side has over go in or out between, so a
      // re-indented blank row or a CR dropped from CRLF stays its own edit.
      if (olds.length === 1 || news.length === 1 || (olds.length !== news.length && !(blank(was) && blank(now)))) {
        push({ from: at + prefix, to: at + old.length - suffix, text: decodeMiddle(text, prefix, suffix) });
        return;
      }
      const both = Math.min(olds.length, news.length) - 1;
      let byte = at;
      for (let i = 0; i < both; i += 1) {
        emit(olds[i], news[i], byte);
        byte += utf8Length(olds[i]);
      }
      const gone = olds.slice(both, -1).join('');
      emit(gone, news.slice(both, -1).join(''), byte);
      emit(/** @type {string} */ (olds.at(-1)), /** @type {string} */ (news.at(-1)), byte + utf8Length(gone));
    };
    let x = 0;
    let y = 0;
    const match = (/** @type {number} */ end) => {
      for (; x < end; x += 1, y += 1) {
        gap(x, y);
        x0 = x + 1;
        y0 = y + 1;
      }
    };
    for (const change of changes) {
      match(change.oldStart);
      x = change.oldEnd;
      y = change.newEnd;
    }
    match(before.ids.length);
    gap(before.ids.length, after.ids.length);
    return true;
  };
  /**
   * The edit that turns `was`, at byte `at` of the old text, into `now`,
   * trimmed to the bytes that differ; none if they are equal.
   * @param {string} was
   * @param {string} now
   * @param {number} at
   */
  const emit = (was, now, at) => {
    if (was === now) return;
    const old = encode(was);
    const text = encode(now);
    const [prefix, suffix] = commonEnds(old, text);
    if (prefix + suffix === old.length && prefix + suffix === text.length) return;
    push({ from: at + prefix, to: at + old.length - suffix, text: decodeMiddle(text, prefix, suffix) });
  };
  /**
   * Emit the edit from `was` to `now` as it is, if once trimmed it stays on one
   * row and holds at most one token on each side, not the same one: then there
   * is nothing to align, and a token diff would only cost (a megabyte of minified code) or
   * match the wrong copy of a repeated `;`.
   * @param {string} was
   * @param {string} now
   * @param {number} at
   * @returns {boolean}
   */
  const local = (was, now, at) => {
    const old = encode(was);
    const text = encode(now);
    const [prefix, suffix] = commonEnds(old, text);
    const gone = lone(old, prefix, old.length - suffix);
    const come = lone(text, prefix, text.length - suffix);
    if (gone === false || come === false) return false;
    if (gone !== null && come !== null && gone === come) return false;
    push({ from: at + prefix, to: at + old.length - suffix, text: decodeMiddle(text, prefix, suffix) });
    return true;
  };
  /** @param {TextEdit} edit */
  const push = (edit) => {
    // Changes that touch once trimmed are one edit: two at one offset say less.
    const last = edits[edits.length - 1];
    if (last !== undefined && last.to === edit.from) {
      last.to = edit.to;
      last.text += edit.text;
    } else {
      edits.push(edit);
    }
  };
  /**
   * Too many tokens changed to diff a run whole: pair its lines first.
   * @param {Hunk} run
   */
  const byLines = (run) => {
    const ka = oldLines.slice(run.oldStart, run.oldEnd).map(key);
    const kb = newLines.slice(run.newStart, run.newEnd).map(key);
    for (const piece of pieces(run, ka, kb)) refine(piece, true);
  };
  // Past the limit, lines found once on each side anchor the line diff.
  const found = anchored(a, b, blind).hunks;
  for (const group of clusters(found, oldLines)) {
    const first = group[0];
    const last = group[group.length - 1];
    const span = { oldStart: first.oldStart, oldEnd: last.oldEnd, newStart: first.newStart, newEnd: last.newEnd };
    if (group.length > 1 && refine(span, false)) continue;
    for (const hunk of group) if (!refine(hunk, false)) byLines(hunk);
  }
  return edits;
}

/**
 * Line ids: equal lines get equal ids.
 * @returns {(line: string) => number}
 */
function interner() {
  /** @type {Map<string, number>} */
  const ids = new Map();
  return (line) => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  };
}

/**
 * `line` without ASCII whitespace, the key for the whitespace-blind pass.
 * @param {string} line
 * @returns {string}
 */
function withoutSpace(line) {
  return line.replace(/[ \t\n\v\f\r]/g, '');
}

/**
 * The tokens of `text` other than whitespace, as ids, with where each starts
 * and ends in code units. A token is a run of word characters (ASCII letters,
 * digits, `_`, and any non-ASCII character) or any other single character,
 * whose id is its code; `word` numbers the words from 128.
 * @param {string} text
 * @param {(token: string) => number} word
 */
function tokens(text, word) {
  /** @type {number[]} */
  const ids = [];
  /** @type {number[]} */
  const start = [];
  /** @type {number[]} */
  const end = [];
  let at = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    if (isWord(code)) {
      let stop = at + 1;
      while (stop < text.length && isWord(text.charCodeAt(stop))) stop += 1;
      ids.push(128 + word(text.slice(at, stop)));
      start.push(at);
      end.push(stop);
      at = stop;
    } else {
      if (!isSpace(code)) {
        ids.push(code);
        start.push(at);
        end.push(at + 1);
      }
      at += 1;
    }
  }
  return { text, ids, start, end };
}

/**
 * ASCII letters, digits, `_`, and every code unit of a non-ASCII character.
 * @param {number} code
 */
function isWord(code) {
  return code >= 0x80 || (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;
}

/**
 * ASCII whitespace: space, tab, line feed, vertical tab, form feed, carriage return.
 * @param {number} code
 */
function isSpace(code) {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

/**
 * `text` cut after each line feed; the last row holds what follows the last.
 * @param {string} text
 * @returns {string[]}
 */
function rows(text) {
  const out = text.split('\n');
  for (let i = 0; i < out.length - 1; i += 1) out[i] += '\n';
  return out;
}

/**
 * Whether `text` is only ASCII whitespace.
 * @param {string} text
 */
function blank(text) {
  for (let i = 0; i < text.length; i += 1) if (!isSpace(text.charCodeAt(i))) return false;
  return true;
}

/**
 * The one token in `bytes[from..to]`, as a string; `null` if there is none, and
 * `false` if there are more or a line feed.
 * @param {Uint8Array} bytes
 * @param {number} from
 * @param {number} to
 * @returns {string | null | false}
 */
function lone(bytes, from, to) {
  /** @type {string | null} */
  let found = null;
  for (let i = from; i < to; ) {
    const byte = bytes[i];
    if (byte === 0x0a) return false;
    if (isSpace(byte)) {
      i += 1;
      continue;
    }
    if (found !== null) return false;
    const start = i;
    if (isWord(byte)) while (i < to && isWord(bytes[i])) i += 1;
    else i += 1;
    found = decodeMiddle(bytes.subarray(start, i), 0, 0);
  }
  return found;
}

/**
 * Hunks grouped across the unchanged lines between them when those are a
 * single line or hold no word. A line diff matches a `}`, a blank line or a
 * lone line that happens to recur for free, often to the wrong one when a
 * formatter re-indents or re-wraps, so only a token diff over the whole group
 * can say which line became which.
 * @param {Hunk[]} found
 * @param {string[]} oldLines
 * @returns {Hunk[][]}
 */
function clusters(found, oldLines) {
  /** @type {Hunk[][]} */
  const out = [];
  for (const hunk of found) {
    const group = out[out.length - 1];
    const last = group?.[group.length - 1];
    const between = oldLines.slice(last?.oldEnd ?? 0, hunk.oldStart);
    if (last !== undefined && (between.length === 1 || !between.some(hasWord))) {
      group.push(hunk);
    } else {
      out.push([hunk]);
    }
  }
  return out;
}

/**
 * Whether `line` holds a word character.
 * @param {string} line
 */
function hasWord(line) {
  for (let at = 0; at < line.length; at += 1) if (isWord(line.charCodeAt(at))) return true;
  return false;
}

/**
 * Split a hunk of changed lines into the runs that become edits. `ka` and `kb`
 * are the whitespace-blind keys of its old and new lines. Lines whose keys
 * match pair one to one; so do the lines of a leftover run with as many old
 * lines as new; any other leftover run stays whole.
 * @param {Hunk} hunk
 * @param {number[]} ka
 * @param {number[]} kb
 * @returns {Hunk[]}
 */
function pieces(hunk, ka, kb) {
  /** @type {Hunk[]} */
  const out = [];
  /**
   * @param {number} oldStart
   * @param {number} oldEnd
   * @param {number} newStart
   */
  const pair = (oldStart, oldEnd, newStart) => {
    for (let x = oldStart; x < oldEnd; x += 1) {
      const y = newStart + x - oldStart;
      out.push({ oldStart: x, oldEnd: x + 1, newStart: y, newEnd: y + 1 });
    }
  };
  let x = 0;
  let y = 0;
  for (const run of lineHunks(ka, kb)) {
    pair(hunk.oldStart + x, hunk.oldStart + run.oldStart, hunk.newStart + y);
    if (run.oldEnd - run.oldStart === run.newEnd - run.newStart) {
      pair(hunk.oldStart + run.oldStart, hunk.oldStart + run.oldEnd, hunk.newStart + run.newStart);
    } else {
      out.push({
        oldStart: hunk.oldStart + run.oldStart,
        oldEnd: hunk.oldStart + run.oldEnd,
        newStart: hunk.newStart + run.newStart,
        newEnd: hunk.newStart + run.newEnd,
      });
    }
    x = run.oldEnd;
    y = run.newEnd;
  }
  pair(hunk.oldStart + x, hunk.oldEnd, hunk.newStart + y);
  return out;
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
 * The runs of lines that differ between `a` and `b`, in order; past the limit,
 * everything between the common first and last lines.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {Hunk[]}
 */
function lineHunks(a, b) {
  return /** @type {Hunk[]} */ (hunks(a, b, 'whole'));
}

/**
 * What `hunks` does past the limit: give up (`null`), or call everything
 * between the common ends one run.
 * @typedef {'none' | 'whole'} Past
 */

/**
 * The runs of ids that differ between `a` and `b`, in order.
 * @param {number[]} a
 * @param {number[]} b
 * @param {Past} past
 * @returns {Hunk[] | null}
 */
function hunks(a, b, past) {
  const [head, tail] = ends(a, b);
  const all = { oldStart: head, oldEnd: a.length - tail, newStart: head, newEnd: b.length - tail };
  if (all.oldStart === all.oldEnd && all.newStart === all.newEnd) return [];
  if (all.oldStart === all.oldEnd || all.newStart === all.newEnd) return [all];
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  if (midA.length + midB.length > LIMIT) {
    // Counting is linear: two sides that share no id differ in full, and a
    // script sure to pass the limit is refused before the search pays.
    const lower = apart(midA, midB);
    if (lower === midA.length + midB.length) return [all];
    if (lower > LIMIT) return past === 'none' ? null : [all];
  }
  const steps = myers(midA, midB);
  if (steps === null) return past === 'none' ? null : [all];
  /** @type {Hunk[]} */
  const out = [];
  for (const [x, y, deleted] of steps) {
    const hunk = { oldStart: x + head, oldEnd: x + head, newStart: y + head, newEnd: y + head };
    if (deleted) hunk.oldEnd += 1;
    else hunk.newEnd += 1;
    add(out, hunk);
  }
  return out;
}

/**
 * How many ids `a` and `b` share at the start, and then at the end.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {[number, number]}
 */
function ends(a, b) {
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
  return [head, tail];
}

/**
 * Append `hunk` to `out`, joining it to the last hunk when they touch.
 * @param {Hunk[]} out
 * @param {Hunk} hunk
 */
function add(out, hunk) {
  const last = out[out.length - 1];
  if (last !== undefined && last.oldEnd === hunk.oldStart && last.newEnd === hunk.newStart) {
    last.oldEnd = hunk.oldEnd;
    last.newEnd = hunk.newEnd;
  } else {
    out.push(hunk);
  }
}

/**
 * How many ids, as a multiple of both inputs' length, anchoring may scan in
 * all. Each level of anchoring scans what is left between its anchors, so a
 * pair built to yield one new anchor per level would cost quadratic time.
 */
const WORK = 4;

/**
 * The runs of ids that differ between `a` and `b`, in order, never giving up.
 * Past the limit the ids found once on each side anchor the diff (patience
 * diff) and the stretches between anchors are diffed the same way, until the
 * ids scanned reach `WORK` times the length of what differs. A stretch with no
 * anchor, or reached after that, is aligned on `blind`'s keys if it is given
 * and they differ within the limit (see `aligned`), and otherwise diffed in
 * strips. Also returns the ids scanned.
 * @param {number[]} a
 * @param {number[]} b
 * @param {((id: number) => number) | null} blind
 * @returns {{ hunks: Hunk[], work: number }}
 */
export function anchored(a, b, blind) {
  const [head, tail] = ends(a, b);
  // Charged on what lies between the common ends, so a long common prefix
  // buys no more scanning than it costs.
  const budget = WORK * (a.length + b.length - 2 * (head + tail));
  let left = budget;
  /** @type {Hunk[]} */
  const out = [];
  // The stretches still to diff, as `[x0, x1, y0, y1]`, leftmost on top. A
  // stack, not recursion: each level of anchors can open another, and the
  // levels a budget allows grow with the input, which a call stack must not.
  /** @type {[number, number, number, number][]} */
  const pending = [[0, a.length, 0, b.length]];
  for (let stretch = pending.pop(); stretch !== undefined; stretch = pending.pop()) {
    const [x0, x1, y0, y1] = stretch;
    const wholeA = a.slice(x0, x1);
    const wholeB = b.slice(y0, y1);
    const [head, tail] = ends(wholeA, wholeB);
    const midA = wholeA.slice(head, wholeA.length - tail);
    const midB = wholeB.slice(head, wholeB.length - tail);
    const x = x0 + head;
    const y = y0 + head;
    const shifted = (/** @type {Hunk} */ hunk) =>
      add(out, { oldStart: hunk.oldStart + x, oldEnd: hunk.oldEnd + x, newStart: hunk.newStart + y, newEnd: hunk.newEnd + y });
    if (midA.length === 0 && midB.length === 0) continue;
    const fallback = () => (blind === null ? null : aligned(midA, midB, blind)) ?? strips(midA, midB);
    if (midA.length === 0 || midB.length === 0) {
      shifted({ oldStart: 0, oldEnd: midA.length, newStart: 0, newEnd: midB.length });
      continue;
    }
    if (midA.length + midB.length > left) {
      for (const hunk of fallback()) shifted(hunk);
      continue;
    }
    left -= midA.length + midB.length;
    const direct = hunks(midA, midB, 'none');
    if (direct !== null) {
      for (const hunk of direct) shifted(hunk);
      continue;
    }
    const found = anchors(midA, midB);
    if (found.length === 0) {
      for (const hunk of fallback()) shifted(hunk);
      continue;
    }
    let next = [midA.length, midB.length];
    for (let k = found.length - 1; k >= 0; k -= 1) {
      const [i, j] = found[k];
      pending.push([x + i + 1, x + next[0], y + j + 1, y + next[1]]);
      next = [i, j];
    }
    pending.push([x, x + next[0], y, y + next[1]]);
  }
  return { hunks: out, work: budget - left };
}

/**
 * The runs of lines that differ between `a` and `b`, found by diffing their
 * whitespace-blind keys, if those differ within the limit: lines whose keys
 * match correspond one to one, and adjacent changed pairs or unmatched runs are
 * coalesced into hunks via `add`, so a re-indent that also adds lines in one
 * place keeps unchanged and key-matched lines aligned. `null` past the limit.
 * This is the correspondence 0.4.1 found, kept for runs that would otherwise
 * fall to strips.
 * @param {number[]} a
 * @param {number[]} b
 * @param {(id: number) => number} key
 * @returns {Hunk[] | null}
 */
function aligned(a, b, key) {
  const runs = hunks(a.map(key), b.map(key), 'none');
  if (runs === null) return null;
  /** @type {Hunk[]} */
  const out = [];
  let x = 0;
  let y = 0;
  for (const run of [...runs, { oldStart: a.length, oldEnd: a.length, newStart: b.length, newEnd: b.length }]) {
    for (; x < run.oldStart; x += 1, y += 1) {
      if (a[x] !== b[y]) add(out, { oldStart: x, oldEnd: x + 1, newStart: y, newEnd: y + 1 });
    }
    x = run.oldEnd;
    y = run.newEnd;
    if (run.oldStart !== run.oldEnd || run.newStart !== run.newEnd) add(out, run);
  }
  return out;
}

/**
 * Proportional strip boundaries `floor(c * len / count)` stepped by quotient
 * and remainder so `c * len` never exceeds `Number.MAX_SAFE_INTEGER` (matching
 * Rust's overflow-free `StripCuts`).
 * @param {number} len
 * @param {number} count
 * @returns {() => [number, number]}
 */
export function stripCuts(len, count) {
  const quot = Math.floor(len / count);
  const part = len % count;
  let pos = 0;
  let rem = 0;
  return () => {
    const start = pos;
    pos += quot;
    if (rem >= count - part) {
      pos += 1;
      rem -= count - part;
    } else {
      rem += part;
    }
    return [start, pos];
  };
}

/**
 * The runs of ids that differ between `a` and `b`, diffed in strips of at most
 * `LIMIT` ids cut in proportion on each side, so no strip can pass the limit.
 * Where the two sides drift evenly (a `;` on every line of a repetitive run)
 * the strips still line up; a strip whose sides share no id is one run.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {Hunk[]}
 */
function strips(a, b) {
  const count = Math.ceil((a.length + b.length) / (LIMIT - 2));
  const nextOld = stripCuts(a.length, count);
  const nextNew = stripCuts(b.length, count);
  /** @type {Hunk[]} */
  const out = [];
  for (let c = 0; c < count; c += 1) {
    const [x, xEnd] = nextOld();
    const [y, yEnd] = nextNew();
    const stripA = a.slice(x, xEnd);
    const stripB = b.slice(y, yEnd);
    const found =
      apart(stripA, stripB) === stripA.length + stripB.length
        ? [{ oldStart: 0, oldEnd: stripA.length, newStart: 0, newEnd: stripB.length }]
        : /** @type {Hunk[]} */ (hunks(stripA, stripB, 'none'));
    for (const hunk of found) {
      if (hunk.oldStart === hunk.oldEnd && hunk.newStart === hunk.newEnd) continue;
      add(out, { oldStart: hunk.oldStart + x, oldEnd: hunk.oldEnd + x, newStart: hunk.newStart + y, newEnd: hunk.newEnd + y });
    }
  }
  return out;
}

/**
 * The ids that occur exactly once in `a` and once in `b`, as `[i, j]`
 * positions, keeping the longest run increasing in both (patience diff's
 * anchors). Among equal-length runs, a later candidate with a smaller ending
 * position in `b` replaces the tail.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {[number, number][]}
 */
function anchors(a, b) {
  /** @type {Map<number, { a: number, b: number, j: number }>} */
  const seen = new Map();
  for (const id of a) {
    const entry = seen.get(id);
    if (entry === undefined) seen.set(id, { a: 1, b: 0, j: 0 });
    else entry.a += 1;
  }
  b.forEach((id, j) => {
    const entry = seen.get(id);
    if (entry !== undefined) {
      entry.b += 1;
      entry.j = j;
    }
  });
  /** @type {[number, number][]} */
  const pairs = [];
  a.forEach((id, i) => {
    const entry = /** @type {{ a: number, b: number, j: number }} */ (seen.get(id));
    if (entry.a === 1 && entry.b === 1) pairs.push([i, entry.j]);
  });
  // Longest increasing run of `j`: `tails[n]` ends the best run of length n + 1.
  /** @type {number[]} */
  const tails = [];
  /** @type {number[]} */
  const before = [];
  pairs.forEach(([, j], k) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < j) lo = mid + 1;
      else hi = mid;
    }
    before.push(lo === 0 ? -1 : tails[lo - 1]);
    tails[lo] = k;
  });
  /** @type {[number, number][]} */
  const out = [];
  for (let k = tails.length === 0 ? -1 : tails[tails.length - 1]; k >= 0; k = before[k]) out.push(pairs[k]);
  return out.reverse();
}

/**
 * A lower bound on the steps between `old` and `news`: each id whose count
 * differs needs that many inserts or deletes. Counting is linear, so a script
 * sure to pass the limit is refused before the search pays for it.
 * @param {number[]} old
 * @param {number[]} news
 * @returns {number}
 */
function apart(old, news) {
  /** @type {Map<number, number>} */
  const count = new Map();
  for (const id of old) count.set(id, (count.get(id) ?? 0) + 1);
  for (const id of news) count.set(id, (count.get(id) ?? 0) - 1);
  let steps = 0;
  for (const n of count.values()) steps += Math.abs(n);
  return steps;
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
