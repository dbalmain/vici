// Where the blocks, fences and highlights of a markdown document are, and where
// an edit moves them to before the next parse. Pure, so it is tested in Node.

/** @typedef {{ start: number, end: number }} Range */
/** @typedef {Range & { type: string }} Block */
/** @typedef {import("@dbalmain/vici-lang").Guest} Guest */
/** @typedef {import("@dbalmain/vici-lang").Node} Node */
/** @typedef {ReturnType<typeof editRegion>} EditRegion */

/**
 * Node types that hold blocks rather than being one.
 *
 * `tree-sitter-markdown` nests `section` nodes by heading level, so a whole file
 * is usually one `section`, and the root's child under the cursor would be the
 * entire document. Adding `list` narrows what is raw from a whole list to one
 * `list_item`; removing `section` widens it to a heading's worth of document.
 */
const CONTAINERS = new Set(["document", "section"]);

/**
 * Every non-container block, in document order, with its byte range.
 * @param {Node} root
 */
export function flatten(root) {
  /** @type {Block[]} */
  const out = [];
  const walk = (/** @type {Node} */ node) => {
    if (CONTAINERS.has(node.type)) {
      for (const child of node.children ?? []) walk(child);
    } else {
      out.push({ type: node.type, start: node.start, end: node.end });
    }
  };
  walk(root);
  return out;
}

/**
 * Every injected region, innermost last, with the language it was parsed as.
 *
 * A node carries `language` only if `ts_inject.mjs` put it there, which it does
 * exactly when it reparsed that region with a guest grammar. So this is not a
 * guess about what the fence said -- it is the range the guest parser actually
 * covered, which is why "inside the fence" and "parsed as ruby" cannot drift
 * apart.
 *
 * @param {Node} root
 */
export function guestsOf(root) {
  /** @type {Guest[]} */
  const out = [];
  const walk = (/** @type {Node} */ node) => {
    if (node.language !== undefined) {
      out.push({ start: node.start, end: node.end, language: node.language });
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return out;
}

/**
 * Where one edit changed the buffer, from `old` bytes to `now` bytes: the old
 * bytes `[prefix, changedEnd)` became `delta` more (or fewer) bytes. Found as
 * the common prefix and suffix, so it is exact whatever the cursor did; an
 * ambiguous edit (`ll` to `lll`) lands at the rightmost place, which yields the
 * same text either way.
 *
 * @param {Uint8Array} old
 * @param {Uint8Array} now
 */
export function editRegion(old, now) {
  const limit = Math.min(old.length, now.length);
  let prefix = 0;
  while (prefix < limit && old[prefix] === now[prefix]) prefix++;
  let suffix = 0;
  while (suffix < limit - prefix && old[old.length - 1 - suffix] === now[now.length - 1 - suffix]) suffix++;
  const changedEnd = old.length - suffix;
  const delta = now.length - old.length;
  return {
    prefix,
    changedEnd,
    delta,
    // For an insertion: whether it ends a line, and whether it follows one.
    insertsLine: prefix === changedEnd && now[prefix + delta - 1] === 10,
    afterLine: prefix > 0 && old[prefix - 1] === 10,
  };
}

/**
 * Carry block or guest ranges across one edit (see `editRegion`).
 *
 * A range wholly before the change stays and one wholly after it slides. A
 * range that encloses the change grew or shrank, so it absorbs the delta --
 * tested per range, because guest regions nest: a json fence inside a markdown
 * fence is inside its parent's range too. A range the change cut into is
 * dropped until the reparse: its text is drawn plain, never sliced at stale
 * offsets.
 *
 * An insertion exactly at a boundary is the hard case. Blocks end in their
 * newline, so text typed at a block's start is that block's first line and
 * grows it -- unless the insertion itself ends a line (`o`, `<CR>`, a pasted
 * line), which is a new line before the block and slides it. A range ending
 * at the insertion grows only when it has no final newline (typing at the
 * end of a last line); after a newline the text is on the next line, in the
 * gap, and stays plain until the reparse rather than hiding inside a heading
 * or a rule. At most one range grows, so
 * neighbours never overlap.
 *
 * That newline rule is for blocks, which blank-line gaps separate. A guest
 * region sits between its fence lines, so a line opened at its first or last
 * line (`O`, `o`) is still inside it: pass `{ gaps: false }` and an insertion
 * at either end grows it.
 *
 * This used to follow the cursor, which after `dd` or `4dd` is not where the
 * bytes changed, so the deleted range slid back over the block before it.
 *
 * Shared by the block list and the guest list because they are the same shape
 * and the same edit moved both; a second copy that drifted would put the caret
 * in one block and the syntax rules of another.
 *
 * @template {Range} T
 * @param {readonly T[]} ranges
 * @param {EditRegion} edit
 * @returns {T[]}
 */
export function shift(ranges, edit, { gaps = true } = {}) {
  const { prefix, changedEnd, delta } = edit;
  const insertsLine = gaps && edit.insertsLine;
  const afterLine = gaps && edit.afterLine;
  const insertion = prefix === changedEnd;
  const growsStart = insertion && !insertsLine;
  const startsHere = growsStart && ranges.some((range) => range.start === prefix);
  /** @type {T[]} */
  const out = [];
  for (const range of ranges) {
    const encloses = insertion
      ? (range.start < prefix && prefix < range.end) ||
        (range.start === prefix && growsStart && range.end > prefix) ||
        (range.end === prefix && range.start < prefix && !afterLine && !startsHere)
      : range.start <= prefix && range.end >= changedEnd;
    if (encloses) {
      if (range.end + delta > range.start) out.push({ ...range, end: range.end + delta });
    } else if (range.end <= prefix) {
      out.push(range);
    } else if (range.start >= changedEnd) {
      out.push({ ...range, start: range.start + delta, end: range.end + delta });
    }
  }
  return out;
}

/**
 * Highlight spans carried across one edit (see `editRegion`).
 *
 * A span before the change stays, a span after it slides by the size change,
 * and a span touching it is dropped until the next reparse colours it again --
 * unlike `shift`, a leaf span never grows, since new text inside a token is
 * not known to be part of it. The result stays sorted. Following the cursor
 * instead slid deleted spans back onto earlier text.
 *
 * @template {Range} T
 * @param {readonly T[]} spans
 * @param {EditRegion} edit
 */
export function editedSpans(spans, edit) {
  const { prefix, changedEnd, delta } = edit;
  const out = [];
  for (const span of spans) {
    if (span.end <= prefix) out.push(span);
    else if (span.start >= changedEnd) out.push({ ...span, start: span.start + delta, end: span.end + delta });
  }
  return out;
}

/**
 * Whether the caret at `cursor` is inside the block `[start, end)`. A block
 * that ends with its newline does not hold the offset after it: that is the
 * first column of the next line, which belongs to the next block or gap. One
 * that ends without a newline (at the end of the text, or before a newline it
 * leaves out) holds its end, the end of its last line.
 *
 * @param {Uint8Array} bytes
 * @param {number} start
 * @param {number} end
 * @param {number} cursor
 */
export function holds(bytes, start, end, cursor) {
  if (cursor < start || cursor > end) return false;
  if (cursor < end) return true;
  // At the end: only the end of a line. A block that stops mid-line (an HTML
  // element followed by another, a heading just joined to the next line) leaves
  // that column to what follows.
  const atLineEnd = end === bytes.length || bytes[end] === 10 || bytes[end] === 13;
  return bytes[end - 1] !== 10 && atLineEnd;
}
