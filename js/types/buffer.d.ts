/** @typedef {{ row: number, col: number }} Point */
/**
 * Where a change applied, before and after. Read-only all the way down: the
 * history freezes every edit it records or inverts, and hands those same
 * records to hosts, which match them by identity. A host that wants
 * coordinates to adjust copies them.
 * @typedef {Readonly<{
 *   startByte: number, oldEndByte: number, newEndByte: number,
 *   startPoint: Readonly<Point>, oldEndPoint: Readonly<Point>, newEndPoint: Readonly<Point>,
 * }>} Edit
 */
/**
 * A change, complete enough to apply *or* reverse without consulting a buffer.
 *
 * The displaced text is kept as bytes, never as a string: a linewise `dG` over
 * a megabyte would otherwise decode the whole buffer into a string nothing
 * ever reads. The register, which does want a string, asks the buffer for one.
 * @typedef {{
 *   edit: Edit, removedBytes: Uint8Array, insertedBytes: Uint8Array, insertedRows: number[],
 *   insertedWide: number, removedWide: number,
 * }} Change
 */
/**
 * Shift an offset from an edit's pre-image into its post-image.
 *
 * The one gravity rule for every remembered position: callers do not choose an
 * affinity. An offset inside removed text collapses to the edit's start.
 * @param {Edit} edit
 * @param {number} offset
 * @returns {number}
 */
export function shift(edit: Edit, offset: number): number;
/**
 * The geometry of the change that would put this one back.
 * @param {Edit} edit
 * @returns {Edit}
 */
export function invertEdit(edit: Edit): Edit;
/**
 * The change that undoes this one.
 * @param {Change} change
 * @returns {Change}
 */
export function invertChange(change: Change): Change;
/**
 * True when applying this change would leave the buffer unchanged.
 * @param {Change} change
 * @returns {boolean}
 */
export function isNoop(change: Change): boolean;
/**
 * UTF-8 encode, avoiding `TextEncoder`'s fixed per-call cost for the short
 * ASCII strings that are almost every keystroke.
 * @param {string} text
 * @returns {Uint8Array}
 */
export function encode(text: string): Uint8Array;
/**
 * `text`, if it is a string. Checked before anything moves: a commit breaks
 * the open group first, and a reset has already opened Plain's bracket.
 * @param {unknown} text
 * @returns {string}
 */
export function checkedText(text: unknown): string;
/**
 * The unnamed register: displaced bytes, decoded only if something asks.
 *
 * `linewise` decides whether `p` pastes onto a new row or inline — the same
 * text behaves differently depending on how it was yanked. Holding bytes means
 * `yG` over a megabyte costs a copy rather than a copy and a decode; hosts that
 * only ever paste it back never pay for the string at all.
 */
export class Register {
    /**
     * @param {Uint8Array} bytes
     * @param {boolean} linewise
     */
    constructor(bytes: Uint8Array, linewise: boolean);
    bytes: Uint8Array<ArrayBufferLike>;
    linewise: boolean;
    /** @type {string | null} */
    decoded: string | null;
    /** @returns {string} */
    get text(): string;
    /** @returns {boolean} */
    get isEmpty(): boolean;
}
/**
 * A UTF-8 text buffer addressed entirely in byte offsets.
 *
 * Every offset and row a method takes must be a nonnegative integer; a
 * `RangeError` refuses anything else (NaN, a fraction, a negative), and an
 * offset past the buffer where the method names one, before anything is read
 * or changed.
 */
export class TextBuffer {
    /** @param {string} [text] */
    constructor(text?: string);
    /** Gap buffer: bytes live in `[0, gap)` and `[gapEnd, data.length)`. */
    data: Uint8Array<ArrayBuffer>;
    gap: number;
    gapEnd: number;
    size: number;
    /**
     * Start offset of every row, counted by LF only.
     *
     * An edit shifts every row after it, which would be an O(rows) loop on
     * every keystroke. Instead the shift is *pending*: rows from `pivot`
     * onwards read as `rows[i] + drift`, and only the few entries between the
     * last edit and this one are ever materialised. Typing moves the pivot
     * along with the caret, so the loop is empty in the common case.
     */
    rows: number[];
    pivot: number;
    drift: number;
    /** Non-ASCII byte count. Zero unlocks the arithmetic fast paths. */
    wide: number;
    /** @type {string | null} */
    cache: string | null;
    /** Bumped by every applied change, so derived caches can tell they are stale. */
    stamp: number;
    /** @returns {number} */
    get length(): number;
    /** Number of rows. An empty buffer has one row. @returns {number} */
    get rowCount(): number;
    /**
     * The byte at `at`, or `-1` at or past the end.
     * @param {number} at
     * @returns {number}
     */
    byteAt(at: number): number;
    /**
     * The row containing `at`.
     * @param {number} at
     * @returns {number}
     */
    rowOf(at: number): number;
    /**
     * Start of `row`; a row past the last is the last.
     * @param {number} row
     * @returns {number}
     */
    rowStart(row: number): number;
    /**
     * End of `row`, including its line terminator; past the last row, the
     * buffer's end.
     * @param {number} row
     * @returns {number}
     */
    rowEnd(row: number): number;
    /**
     * End of `row`, excluding its line terminator. The range a row-scoped
     * operation targets, so restoring content never disturbs row structure.
     * @param {number} row
     * @returns {number}
     */
    rowContentEnd(row: number): number;
    /**
     * @param {number} at
     * @returns {Point}
     */
    pointAt(at: number): Point;
    /**
     * Clamps into the buffer rather than throwing, so a stale point converts.
     * @param {Point} point
     * @returns {number}
     */
    byteOfPoint(point: Point): number;
    /**
     * Whether `row` is pure ASCII, so grapheme columns are byte arithmetic.
     * @param {number} row
     * @returns {boolean}
     */
    asciiRow(row: number): boolean;
    /**
     * The code point starting at `at`, or `-1` past the end.
     * @param {number} at
     * @returns {number}
     */
    charAt(at: number): number;
    /**
     * The next UTF-8 character boundary, saturating at the end.
     * @param {number} at
     * @returns {number}
     */
    nextChar(at: number): number;
    /**
     * The previous UTF-8 character boundary, saturating at zero.
     * @param {number} at
     * @returns {number}
     */
    prevChar(at: number): number;
    /**
     * The text in `[start, end)`; empty when `end` is not after `start`.
     * @param {number} start
     * @param {number} end
     * @returns {string}
     */
    textIn(start: number, end: number): string;
    /**
     * The bytes in `[start, end)`, copied only when the range spans the gap.
     * Throws a `RangeError` unless `start <= end <= length`.
     * @param {number} start
     * @param {number} end
     * @returns {Uint8Array}
     */
    slice(start: number, end: number): Uint8Array;
    /** @returns {string} */
    toString(): string;
    /**
     * Compute the change that replacing `[start, end)` with `text` would produce,
     * without mutating anything — so a history can observe the pre-image.
     * Throws a `RangeError` unless `start..end` is an ordered range inside the
     * buffer whose ends are on character boundaries, where Rust's
     * `stage_replace` panics: anything else would corrupt the buffer. A
     * `TypeError` refuses a `text` that is not a string, which `encode` would
     * otherwise coerce.
     * @param {number} start
     * @param {number} end
     * @param {string} text
     * @returns {Change}
     */
    stage(start: number, end: number, text: string): Change;
    /**
     * Apply a previously staged change.
     * @param {Change} change
     */
    apply(change: Change): void;
    /**
     * UTF-16 offsets of grapheme starts within a row's text, for the rare row
     * that cannot answer arithmetically.
     * @param {number} row
     * @returns {number[]}
     */
    rowGraphemes(row: number): number[];
    #private;
}
export type Point = {
    row: number;
    col: number;
};
/**
 * Where a change applied, before and after. Read-only all the way down: the
 * history freezes every edit it records or inverts, and hands those same
 * records to hosts, which match them by identity. A host that wants
 * coordinates to adjust copies them.
 */
export type Edit = Readonly<{
    startByte: number;
    oldEndByte: number;
    newEndByte: number;
    startPoint: Readonly<Point>;
    oldEndPoint: Readonly<Point>;
    newEndPoint: Readonly<Point>;
}>;
/**
 * A change, complete enough to apply *or* reverse without consulting a buffer.
 *
 * The displaced text is kept as bytes, never as a string: a linewise `dG` over
 * a megabyte would otherwise decode the whole buffer into a string nothing
 * ever reads. The register, which does want a string, asks the buffer for one.
 */
export type Change = {
    edit: Edit;
    removedBytes: Uint8Array;
    insertedBytes: Uint8Array;
    insertedRows: number[];
    insertedWide: number;
    removedWide: number;
};
