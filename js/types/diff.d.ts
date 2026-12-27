/**
 * The UTF-8 length of `text`, without encoding it.
 * @param {string} text
 * @returns {number}
 */
export function utf8Length(text: string): number;
/**
 * The lengths of the longest common prefix and suffix of `a` and `b`, not
 * overlapping, each ending on a character boundary of both.
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {[number, number]}
 */
export function commonEnds(a: Uint8Array, b: Uint8Array): [number, number];
/**
 * The middle of `bytes` between a prefix and a suffix, as a string.
 * @param {Uint8Array} bytes
 * @param {number} prefix
 * @param {number} suffix
 * @returns {string}
 */
export function decodeMiddle(bytes: Uint8Array, prefix: number, suffix: number): string;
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
export function editsBetween(oldText: string, newText: string): TextEdit[];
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
export function anchored(a: number[], b: number[], blind: ((id: number) => number) | null): {
    hunks: Hunk[];
    work: number;
};
/**
 * Proportional strip boundaries `floor(c * len / count)` stepped by quotient
 * and remainder so `c * len` never exceeds `Number.MAX_SAFE_INTEGER` (matching
 * Rust's overflow-free `StripCuts`).
 * @param {number} len
 * @param {number} count
 * @returns {() => [number, number]}
 */
export function stripCuts(len: number, count: number): () => [number, number];
export type Hunk = {
    oldStart: number;
    oldEnd: number;
    newStart: number;
    newEnd: number;
};
/**
 * What `hunks` does past the limit: give up (`null`), or call everything
 * between the common ends one run.
 */
export type Past = "none" | "whole";
export type TextEdit = import("./editor.js").TextEdit;
