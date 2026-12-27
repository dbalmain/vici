/**
 * @typedef {{ k: number, big?: boolean, backward?: boolean, till?: boolean, target?: string,
 *   reverse?: boolean, whole?: boolean, pattern?: string, name?: string, exact?: boolean, offset?: number,
 *   linewise?: boolean }} Motion
 */
/**
 * What `i` and `a` cover. Each delimiter is one character: a single code point.
 * @typedef {{ readonly o: typeof OBJ_WORD, readonly big: boolean }
 *   | { readonly o: typeof OBJ_DELIMITED, readonly open: string, readonly close: string }
 *   | { readonly o: typeof OBJ_QUOTED, readonly quote: string }
 *   | { readonly o: typeof OBJ_PARAGRAPH }} TextObject
 */
/** @typedef {{ lines: boolean, a: number, b: number }} Span */
/** @typedef {{ target: string, backward: boolean, till: boolean }} Find */
/** @typedef {import('./buffer.js').TextBuffer} TextBuffer */
/**
 * Whether an operator over this motion acts on whole rows.
 * @param {Motion} motion
 * @returns {boolean}
 */
export function isLinewise(motion: Motion): boolean;
/**
 * Whether the character under the motion's destination is included.
 *
 * Forward `f` and `t` are both inclusive; `t` simply lands a character earlier.
 * Backward `F`/`T` are exclusive, leaving the character under the cursor alone.
 * @param {Motion} motion
 * @returns {boolean}
 */
export function isInclusive(motion: Motion): boolean;
/**
 * End of `row`'s editable content: excludes `\n` and any `\r` paired with it;
 * when `includeEofCr` is true (Plain), a trailing lone `\r` at EOF stays in
 * content instead of being stripped.
 * @param {TextBuffer} buf
 * @param {number} row
 * @param {boolean} [includeEofCr]
 * @returns {number}
 */
export function rowEnd(buf: TextBuffer, row: number, includeEofCr?: boolean): number;
/**
 * Absolute byte offsets of every grapheme boundary in `row`, including its end.
 * Only reached for rows that are not pure ASCII.
 * @param {TextBuffer} buf
 * @param {number} row
 * @param {boolean} [includeEofCr]
 * @returns {number[]}
 */
export function boundaries(buf: TextBuffer, row: number, includeEofCr?: boolean): number[];
/**
 * The grapheme column of `byte` within its row.
 * @param {TextBuffer} buf
 * @param {number} byte
 * @param {boolean} [includeEofCr]
 * @returns {number}
 */
export function graphemeCol(buf: TextBuffer, byte: number, includeEofCr?: boolean): number;
/**
 * The byte offset of grapheme column `col` on `row`, clamped.
 * @param {TextBuffer} buf
 * @param {number} row
 * @param {number} col
 * @param {number} bound
 * @param {boolean} [includeEofCr]
 * @returns {number}
 */
export function byteAtCol(buf: TextBuffer, row: number, col: number, bound: number, includeEofCr?: boolean): number;
/**
 * Pull `byte` back to a legal cursor position, snapping it to a grapheme
 * boundary — the single guarantee that callers computing offsets in bytes
 * cannot leave the cursor mid-character.
 * @param {TextBuffer} buf
 * @param {number} byte
 * @param {number} bound
 * @param {boolean} [includeEofCr]
 * @returns {number}
 */
export function clamp(buf: TextBuffer, byte: number, bound: number, includeEofCr?: boolean): number;
/**
 * @param {TextBuffer} buf
 * @param {number} row
 * @returns {number}
 */
export function firstNonBlank(buf: TextBuffer, row: number): number;
/**
 * The word `*` looks for: the one at `from`, else the next on its row, else the
 * next run of punctuation there.
 * @param {TextBuffer} buf
 * @param {number} from
 * @returns {[number, number] | null}
 */
export function wordToSearch(buf: TextBuffer, from: number): [number, number] | null;
/**
 * Byte range covering rows `first..=last`, including the final row's newline
 * when there is one. This is what a linewise operator deletes.
 * @param {TextBuffer} buf
 * @param {number} first
 * @param {number} last
 * @returns {[number, number]}
 */
export function rowSpan(buf: TextBuffer, first: number, last: number): [number, number];
/**
 * Where `motion` lands, starting from `from`. `null` when it cannot be
 * performed at all.
 * @param {TextBuffer} buf
 * @param {number} from
 * @param {Motion} motion
 * @param {number | null} count
 * @param {Context} ctx
 * @returns {number | null}
 */
export function resolve(buf: TextBuffer, from: number, motion: Motion, count: number | null, ctx: Context): number | null;
/**
 * The span a text object covers with the cursor at `at`.
 *
 * `count` means something different for each kind, following vi: nesting levels
 * for a delimited pair, runs of text for a word, paragraphs for a paragraph.
 * Quotes do not nest and have nothing to count, so they ignore it.
 * @param {TextBuffer} buf
 * @param {number} at
 * @param {boolean} around
 * @param {TextObject} object
 * @param {number} count
 * @returns {Span | null}
 */
export function objectSpan(buf: TextBuffer, at: number, around: boolean, object: TextObject, count: number): Span | null;
/**
 * Byte offsets of the delimiters enclosing `at`, for surround. Word and
 * paragraph objects have none.
 * @param {TextBuffer} buf
 * @param {number} at
 * @param {TextObject} object
 * @returns {[number, number] | null}
 */
export function delimiters(buf: TextBuffer, at: number, object: TextObject): [number, number] | null;
/**
 * The bytes an operator rewrites in place, leaving row structure alone.
 * @param {TextBuffer} buf
 * @param {Span} span
 * @returns {[number, number]}
 */
export function contentRange(buf: TextBuffer, span: Span): [number, number];
/**
 * The bytes a delete removes, including a row terminator so `dd` takes the row
 * break with it.
 * @param {TextBuffer} buf
 * @param {Span} span
 * @returns {[number, number]}
 */
export function deleteRange(buf: TextBuffer, span: Span): [number, number];
/**
 * Where the caret belongs once the operator is done.
 * @param {TextBuffer} buf
 * @param {Span} span
 * @returns {number}
 */
export function spanHome(buf: TextBuffer, span: Span): number;
/** Motion kinds. Small integers so the reducer's switches stay dense. */
export const LEFT: 1;
export const RIGHT: 2;
export const DOWN: 3;
export const UP: 4;
export const FIRST_COLUMN: 5;
export const FIRST_NON_BLANK: 6;
export const LAST_COLUMN: 7;
export const WORD_FORWARD: 8;
export const WORD_BACKWARD: 9;
export const WORD_END: 10;
export const PARAGRAPH: 11;
export const FIND: 12;
export const REPEAT_FIND: 13;
export const SEARCH: 14;
export const REPEAT_SEARCH: 15;
export const GOTO_ROW: 16;
export const GOTO_FIRST_ROW: 17;
export const MATCH_PAIR: 18;
export const SCREEN_TOP: 19;
export const SCREEN_MIDDLE: 20;
export const SCREEN_BOTTOM: 21;
export const MARK: 22;
export const TO_OFFSET: 23;
/** `*` and its kin. It becomes a `SEARCH` when it runs. */
export const SEARCH_WORD: 24;
/** Text object kinds. */
export const OBJ_WORD: 1;
export const OBJ_DELIMITED: 2;
export const OBJ_QUOTED: 3;
export const OBJ_PARAGRAPH: 4;
/** Where the cursor is allowed to rest. Normal mode sits *on* a character. */
export const ON_CHAR: 0;
export const PAST_END: 1;
/** Sentinel sticky column meaning "stay at the end of the row", as `$` does. */
export const STICKY_END: 2147483647;
export type Motion = {
    k: number;
    big?: boolean;
    backward?: boolean;
    till?: boolean;
    target?: string;
    reverse?: boolean;
    whole?: boolean;
    pattern?: string;
    name?: string;
    exact?: boolean;
    offset?: number;
    linewise?: boolean;
};
/**
 * What `i` and `a` cover. Each delimiter is one character: a single code point.
 */
export type TextObject = {
    readonly o: typeof OBJ_WORD;
    readonly big: boolean;
} | {
    readonly o: typeof OBJ_DELIMITED;
    readonly open: string;
    readonly close: string;
} | {
    readonly o: typeof OBJ_QUOTED;
    readonly quote: string;
} | {
    readonly o: typeof OBJ_PARAGRAPH;
};
export type Span = {
    lines: boolean;
    a: number;
    b: number;
};
export type Find = {
    target: string;
    backward: boolean;
    till: boolean;
};
export type TextBuffer = import("./buffer.js").TextBuffer;
export type Context = {
    sticky: number;
    lastFind: Find | null;
    lastSearch: [string, boolean] | null;
    viewport: {
        topRow: number;
        height: number;
    };
    bound: number;
};
