// Split the edit that covers the caret into the changes it actually makes, so
// the caret can stay on its character.
//
// vici's `applyEdits` pulls a caret that an edit covers to the edit's start,
// after trimming the edit's common prefix and suffix. A server that quotes a
// word replaces the whole word (`lo` -> `"lo"`): nothing trims, and the caret
// lands on the opening quote. Seen character by character, that edit is two
// insertions around text that survives; applied as two insertions, vici's own
// rule carries the caret through them and it stays on its `o`.

import { editsBetween } from "@dbalmain/vici";
import { utf8Length } from "./host.js";

// A character diff is O((N + M) * D). Past either bound the covering hunk is
// applied whole and the caller falls back to the caret's row and column.
const MAX_DIFF = 1000;
const MAX_STEPS = 4_000_000;

/**
 * `edits` with the one edit that covers `caret` split into the line hunks
 * and, inside the hunk that covers the caret, the character changes it is
 * made of. Every other edit is returned as it is, and so is a malformed one,
 * so vici reports it.
 *
 * `exact` is false when the covering hunk was too big to diff: it then still
 * covers the caret, and vici will pull the caret to its start.
 *
 * @param {readonly {from: number, to: number, text: string}[]} edits
 * @param {number} caret byte offset
 * @param {(from: number, to: number) => string} textIn the buffer's text in a byte range
 * @param {number} size the buffer's length in bytes
 * @returns {{ edits: readonly {from: number, to: number, text: string}[], exact: boolean }}
 */
export function splitAroundCaret(edits, caret, textIn, size) {
  if (!Array.isArray(edits)) return { edits, exact: true };
  const index = edits.findIndex((edit) => covers(edit, caret, size));
  if (index < 0) return { edits: [...edits], exact: true };
  const { from, to, text } = edits[index];
  const old = textIn(from, to);
  const pieces = [];
  let exact = true;
  for (const hunk of editsBetween(old, text)) {
    const start = from + hunk.from;
    const end = from + hunk.to;
    if (!(start <= caret && caret < end)) {
      pieces.push({ from: start, to: end, text: hunk.text });
      continue;
    }
    const changes = charChanges(textIn(start, end), hunk.text);
    if (changes === null) {
      exact = false;
      pieces.push({ from: start, to: end, text: hunk.text });
    } else {
      for (const change of changes) pieces.push({ from: start + change.from, to: start + change.to, text: change.text });
    }
  }
  return { edits: [...edits.slice(0, index), ...pieces, ...edits.slice(index + 1)], exact };
}

/** Whether a well-formed replacement covers `caret`; an insertion never does. */
function covers(edit, caret, size) {
  if (edit === null || typeof edit !== "object") return false;
  const { from, to, text } = edit;
  return (
    Number.isSafeInteger(from) &&
    Number.isSafeInteger(to) &&
    typeof text === "string" &&
    from <= caret &&
    caret < to &&
    to <= size
  );
}

/**
 * The character changes that turn `a` into `b`, as byte-offset edits relative
 * to `a`, by Myers' diff over code points. Null past the size bounds.
 */
function charChanges(a, b) {
  const x = Array.from(a);
  const y = Array.from(b);
  const n = x.length;
  const m = y.length;
  const max = Math.min(n + m, MAX_DIFF);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let steps = 0;
  let found = false;
  for (let d = 0; d <= max && !found; d += 1) {
    // Diagonals -d..d of the previous round: all the walk back reads.
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let i =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let j = i - k;
      while (i < n && j < m && x[i] === y[j]) {
        i += 1;
        j += 1;
        steps += 1;
      }
      v[offset + k] = i;
      steps += 1;
      if (i >= n && j >= m) {
        found = true;
        break;
      }
    }
    if (steps > MAX_STEPS) return null;
  }
  if (!found) return null;

  // Walk back from (n, m), collecting the matched pairs.
  const kept = [];
  let i = n;
  let j = m;
  for (let d = trace.length - 1; d > 0; d -= 1) {
    const before = trace[d];
    const k = i - j;
    const down = k === -d || (k !== d && before[d + k - 1] < before[d + k + 1]);
    const prevK = down ? k + 1 : k - 1;
    const prevI = before[d + prevK];
    const prevJ = prevI - prevK;
    while (i > prevI && j > prevJ) {
      i -= 1;
      j -= 1;
      kept.push([i, j]);
    }
    i = prevI;
    j = prevJ;
  }
  while (i > 0 && j > 0) {
    i -= 1;
    j -= 1;
    kept.push([i, j]);
  }
  kept.reverse();
  kept.push([n, m]);

  // Byte offset of each code point in `a`.
  const at = new Array(n + 1);
  at[0] = 0;
  for (let p = 0; p < n; p += 1) at[p + 1] = at[p] + utf8Length(x[p]);

  const changes = [];
  let ai = 0;
  let bj = 0;
  for (const [ki, kj] of kept) {
    if (ki > ai || kj > bj) changes.push({ from: at[ai], to: at[ki], text: y.slice(bj, kj).join("") });
    ai = ki + 1;
    bj = kj + 1;
  }
  return changes;
}
