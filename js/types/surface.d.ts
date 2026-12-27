/** Throw unless a host supplied a nonnegative safe integer byte offset.
 * @param {number} value
 */
export function assertByteOffset(value: number): void;
/** Throw unless `bound` is `ON_CHAR` or `PAST_END`.
 * @param {number} bound
 */
export function assertBound(bound: number): void;
/**
 * Carry a caret-like position through `edit` so it stays on its character: an
 * insertion exactly at it goes before it, unlike `shift`.
 * @param {Edit} edit
 * @param {number} at
 * @returns {number}
 */
export function stayOnChar(edit: Edit, at: number): number;
/** @typedef {{ shiftWidth: number, tabWidth: number, useTabs: boolean }} Indent */
/**
 * `row`'s leading whitespace and the width it shifts to by `amount` steps
 * right or left under `indent`, worked out before anything is rendered, or
 * `null` when the row is empty. Mirrors Rust's `RowIndent::shifted`.
 * @param {import('./buffer.js').TextBuffer} buf
 * @param {number} row
 * @param {Indent} indent
 * @param {boolean} right
 * @param {number} amount
 * @returns {{ start: number, end: number, width: number } | null}
 */
export function rowIndent(buf: import("./buffer.js").TextBuffer, row: number, indent: Indent, right: boolean, amount: number): {
    start: number;
    end: number;
    width: number;
} | null;
/**
 * The bytes `width` columns of indentation render to under `indent`, without
 * rendering them.
 * @param {number} width
 * @param {Indent} indent
 */
export function renderedLength(width: number, indent: Indent): number;
/**
 * Compute the leading-whitespace replacement that shifts `row` by `amount`
 * steps right or left under `indent`, or `null` when the row is empty or its
 * rendered indentation would not change. Renders whatever width it is given:
 * a caller bounds that first with `renderedLength`.
 * @param {import('./buffer.js').TextBuffer} buf
 * @param {number} row
 * @param {Indent} indent
 * @param {boolean} right
 * @param {number} amount
 * @returns {{ start: number, end: number, text: string } | null}
 */
export function rowShift(buf: import("./buffer.js").TextBuffer, row: number, indent: Indent, right: boolean, amount: number): {
    start: number;
    end: number;
    text: string;
} | null;
/**
 * The bytes rendering `shifted` adds beyond the indentation the row holds.
 * Mirrors Rust's `RowIndent::growth`.
 * @param {{ start: number, end: number, width: number }} shifted
 * @param {Indent} indent
 */
export function indentGrowth(shifted: {
    start: number;
    end: number;
    width: number;
}, indent: Indent): number;
/**
 * The replacement `shifted` renders to, or `null` when it changes nothing.
 * Mirrors Rust's `RowIndent::edit`.
 * @param {import('./buffer.js').TextBuffer} buf
 * @param {{ start: number, end: number, width: number }} shifted
 * @param {Indent} indent
 * @returns {{ start: number, end: number, text: string } | null}
 */
export function renderIndent(buf: import("./buffer.js").TextBuffer, shifted: {
    start: number;
    end: number;
    width: number;
}, indent: Indent): {
    start: number;
    end: number;
    text: string;
} | null;
/**
 * `marker` when it can start a line comment: something, with no ASCII
 * whitespace in it. `gc` writes the space after it. Throws a `RangeError`
 * otherwise. Mirrors Rust's `is_line_comment`.
 * @param {string | null} marker
 */
export function checkedLineComment(marker: string | null): string | null;
/**
 * `indent` as the editor keeps it: a frozen copy, so a host changes it only
 * through `setIndent`. Throws a `RangeError`, changing nothing, unless both
 * widths are integers from 0 to `MAX_INDENT_WIDTH`. Mirrors Rust's
 * `Indent::checked`.
 * @param {Indent} indent
 * @returns {Readonly<Indent>}
 */
export function checkedIndent(indent: Indent): Readonly<Indent>;
/**
 * `viewport` as the editor keeps it: a frozen copy. Throws a `RangeError`,
 * changing nothing, unless both fields are nonnegative safe integers, the
 * values Rust's `usize` fields can hold here; a row number that is NaN or a
 * fraction would put the caret at no byte at all.
 * @param {{ topRow: number, height: number }} viewport
 * @returns {Readonly<{ topRow: number, height: number }>}
 */
export function checkedViewport(viewport: {
    topRow: number;
    height: number;
}): Readonly<{
    topRow: number;
    height: number;
}>;
/**
 * The surface behind `view`. Not exported from the package: vi runs its hooks
 * on the helpers its keys use, which take the whole surface, and only reads
 * and groups through them there; the shared fixtures pin what they do. Rust's
 * `HostView::surface_mut` is the same door, crate-private.
 * @param {HostView} view
 * @returns {Surface}
 */
export function surfaceOf(view: HostView): Surface;
/**
 * Open a group on `surface` with an explicit caret and selection anchor, and
 * return this begin's token: the caller ends this begin, and no other, with
 * `endGroupAt`. Package-private, like Rust's `Surface::begin_group_at`.
 * @param {Surface} surface
 * @param {number} caret
 * @param {number | null} anchor
 * @returns {number}
 */
export function beginGroupAt(surface: Surface, caret: number, anchor: number | null): number;
/**
 * End `token`'s begin with an explicit caret and selection anchor; nothing if
 * it has already ended.
 * @param {Surface} surface
 * @param {number} token
 * @param {number} caret
 * @param {number | null} anchor
 */
export function endGroupAt(surface: Surface, token: number, caret: number, anchor: number | null): void;
/**
 * Whether `token`'s begin is still outstanding on `surface`.
 * @param {Surface} surface
 * @param {number} token
 */
export function holdsGroup(surface: Surface, token: number): boolean;
/**
 * Put `surface`'s caret at `byte`, clamped by `bound` and `includeEofCr`.
 * Package-private counterpart to `Surface.place` for interpreters with
 * `eofIncludesCr`.
 * @param {Surface} surface
 * @param {number} byte
 * @param {number} bound
 * @param {boolean} includeEofCr
 */
export function placeSurface(surface: Surface, byte: number, bound: number, includeEofCr: boolean): void;
/**
 * Package-private counterpart to `Surface.carry` for interpreters with
 * `eofIncludesCr`.
 * @param {Surface} surface
 * @param {number} byte
 * @param {number} before
 * @param {number} bound
 * @param {boolean} includeEofCr
 */
export function carrySurface(surface: Surface, byte: number, before: number, bound: number, includeEofCr: boolean): void;
/**
 * Normalize `surface`'s selection anchor against the current buffer so a host
 * edit that merges graphemes cannot leave it mid-cluster. Under `PAST_END`
 * (Plain), an anchor equal to the caret collapses.
 * @param {Surface} surface
 * @param {number} bound
 * @param {boolean} includeEofCr
 */
export function clampAnchor(surface: Surface, bound: number, includeEofCr: boolean): void;
/** Oldest jump entries are discarded once the list reaches this size. */
export const MAX_JUMPS: 100;
/** @typedef {import('./buffer.js').Edit} Edit */
/** @typedef {{ from: number, to: number }} Range */
/**
 * A replacement of `[from, to)` by `text`, made outside the editor.
 * @typedef {{ from: number, to: number, text: string }} TextEdit
 */
/**
 * A host's batch of edits once `prepare` has accepted it: only the parts that
 * change something, ordered by start, ties in the order given, each in the
 * coordinates of the buffer before any is applied; `placed` is where
 * `cursorAfter` puts the caret once the batch is applied, before any clamping,
 * or null when the host did not ask.
 * @typedef {{ changes: TextEdit[], placed: number | null, joinInsert: boolean }} EditBatch
 */
/**
 * Which rule a refused batch broke. All but `Malformed` are the Rust
 * `EditError` variants of the same name; `Malformed` is an argument Rust's
 * types cannot express (not an array, not an edit, not integer offsets).
 * @typedef {'Malformed' | 'Reversed' | 'PastEnd' | 'SplitsChar' | 'Overlap' | 'NoSuchEdit'} EditErrorKind
 */
/**
 * Outside edits that cannot be applied as given; nothing was changed. The
 * fields beside `kind` are those of the Rust variant: `edit` for every
 * single-edit refusal, `len` for `PastEnd`, `at` for `SplitsChar`, `first` and
 * `second` for `Overlap`, `index` and `count` for `NoSuchEdit`, and `index`
 * (`null` when `edits` is not an array) for `Malformed`.
 */
export class EditError extends Error {
    /**
     * @param {EditErrorKind} kind
     * @param {string} message
     * @param {{ edit?: Range, len?: number, at?: number, first?: Range,
     *   second?: Range, index?: number | null, count?: number }} fields
     */
    constructor(kind: EditErrorKind, message: string, fields: {
        edit?: Range;
        len?: number;
        at?: number;
        first?: Range;
        second?: Range;
        index?: number | null;
        count?: number;
    });
    kind: EditErrorKind;
    edit: Range | undefined;
    len: number | undefined;
    at: number | undefined;
    first: Range | undefined;
    second: Range | undefined;
    index: number | null | undefined;
    count: number | undefined;
}
/** The widest shift or tab stop an indent may ask for, in columns. Mirrors Rust's `MAX_INDENT_WIDTH`. */
export const MAX_INDENT_WIDTH: number;
/**
 * The surface as an interpreter's hooks see it: its positions and text to
 * read, and undo groups opened or closed on request. Nothing else can change
 * through it, so a hook cannot invalidate the batch the editor is applying or
 * make an edit the effects returned to the host leave out. Positions come back
 * as copies, and the buffer is read through the view's queries (those
 * `Editor.buffer` documents for a host), never handed out. Rust's `HostView`
 * is the same.
 */
export class HostView {
    /** @param {Surface} surface */
    constructor(surface: Surface);
    /** @returns {string} */
    text(): string;
    /** Bytes in the buffer. @returns {number} */
    get length(): number;
    /** @returns {number} */
    get rowCount(): number;
    /**
     * @param {number} start
     * @param {number} end
     * @returns {string}
     */
    textIn(start: number, end: number): string;
    /**
     * @param {number} at
     * @returns {number}
     */
    byteAt(at: number): number;
    /**
     * @param {number} row
     * @returns {number}
     */
    rowStart(row: number): number;
    /**
     * @param {number} row
     * @returns {number}
     */
    rowContentEnd(row: number): number;
    /**
     * @param {number} at
     * @returns {import('./buffer.js').Point}
     */
    pointAt(at: number): import("./buffer.js").Point;
    get cursor(): number;
    get sticky(): number;
    get anchor(): number | null;
    /** @returns {readonly number[]} */
    get jumps(): readonly number[];
    get viewport(): {
        topRow: number;
        height: number;
    };
    get indent(): {
        shiftWidth: number;
        tabWidth: number;
        useTabs: boolean;
    };
    get undoDepth(): number;
    get redoDepth(): number;
    /**
     * Open an undo group, or nest inside the open one, and return this begin's
     * token; see `Surface.beginGroup`.
     * @param {number} caret
     * @returns {number}
     */
    beginGroup(caret: number): number;
    /**
     * End `token`'s begin and no other; see `Surface.endOwnedGroup`.
     * @param {number} token
     * @param {number} caret
     */
    endOwnedGroup(token: number, caret: number): void;
    /**
     * Whether `token`'s begin is still outstanding; see `Surface.holdsGroup`.
     * @param {number} token
     * @returns {boolean}
     */
    holdsGroup(token: number): boolean;
    /**
     * Close the innermost undo group; see `Surface.endGroup`.
     * @param {number} caret
     */
    endGroup(caret: number): void;
    #private;
}
/**
 * Where the caret and the selection are.
 *
 * - `cursor`: the caret, as a byte offset.
 * - `sticky`: the column vertical movement aims for, in graphemes. `STICKY_END` means "row end".
 * - `anchor`: the selection's other end; the caret is the end that moves.
 *
 * @typedef {{ cursor: number, sticky: number, anchor: number | null }} Caret
 */
/**
 * `surface`'s caret, to write as well as read: vi and Plain put it at offsets
 * they have worked out, without `place`'s clamping. Package-private, as the
 * same fields are crate-private in Rust.
 * @type {(surface: Surface) => Caret}
 */
export let caretOf: (surface: Surface) => Caret;
/**
 * Walk `surface`'s history one step for an interpreter, sharing the
 * history's records rather than copying them for a host.
 * @type {(surface: Surface, direction: 'undo' | 'redo', walk: import('./document.js').Walk) => import('./document.js').Step}
 */
export let walkHistory: (surface: Surface, direction: "undo" | "redo", walk: import("./document.js").Walk) => import("./document.js").Step;
/**
 * `walkHistory` without a checkpoint walk, restoring the step's caret and
 * selection as `Surface.undoWithSelection` does. Returns the step's edits.
 * @type {(surface: Surface, direction: 'undo' | 'redo', bound: number, includeEofCr: boolean) => readonly Edit[]}
 */
export let walkWithSelection: (surface: Surface, direction: "undo" | "redo", bound: number, includeEofCr: boolean) => readonly Edit[];
/** @type {(surface: Surface, edits: readonly TextEdit[], options?: {cursorAfter?: number, joinInsert?: boolean}) => EditBatch} */
export let prepareHostBatch: (surface: Surface, edits: readonly TextEdit[], options?: {
    cursorAfter?: number;
    joinInsert?: boolean;
}) => EditBatch;
/** @type {(surface: Surface, batch: EditBatch, caret: number) => {edits: Edit[], caret: number}} */
export let applyHostBatch: (surface: Surface, batch: EditBatch, caret: number) => {
    edits: Edit[];
    caret: number;
};
/**
 * The document an interpreter edits, the transactions that change it, and the
 * positions every interpreter shares.
 */
export class Surface {
    /** @param {string} [text] */
    constructor(text?: string);
    /**
     * The document and its history, fixed for the surface's life: an
     * interpreter's open undo group belongs to it.
     */
    get doc(): Document;
    /** Shift width, tab width, and whether to render tabs. @returns {Readonly<Indent>} */
    get indent(): Readonly<Indent>;
    /**
     * Replace the indentation policy shift operators use. Throws a
     * `RangeError`, changing nothing, unless both widths are integers from 0 to
     * `MAX_INDENT_WIDTH`. The surface keeps a frozen copy.
     * @param {Indent} indent
     */
    setIndent(indent: Indent): void;
    /** What starts a line comment, when the host has said. @returns {string | null} */
    get lineComment(): string | null;
    /**
     * Say what starts a line comment (`#`, `//`). Throws a `RangeError`,
     * changing nothing, when the marker is empty or holds ASCII whitespace.
     * @param {string | null} marker
     */
    setLineComment(marker: string | null): void;
    /** The rows on screen. Height zero means no host has reported them. @returns {Readonly<{ topRow: number, height: number }>} */
    get viewport(): Readonly<{
        topRow: number;
        height: number;
    }>;
    /**
     * Replace the viewport facts. Throws a `RangeError`, changing nothing,
     * unless both are nonnegative integers. The surface keeps a frozen copy.
     * @param {{ topRow: number, height: number }} viewport
     */
    setViewport(viewport: {
        topRow: number;
        height: number;
    }): void;
    /** The caret, as a byte offset. @returns {number} */
    get cursor(): number;
    /** The column vertical movement aims for, in graphemes. `STICKY_END` means "row end". @returns {number} */
    get sticky(): number;
    /** The selection's other end; the caret is the end that moves. @returns {number | null} */
    get anchor(): number | null;
    /**
     * Put the caret at `byte`, clamped by `bound` to the buffer and a grapheme
     * boundary, and aim vertical movement at its new column. Throws a
     * `TypeError`, changing nothing, unless `byte` is a nonnegative integer and
     * `bound` is `ON_CHAR` or `PAST_END`; a `byte` past the buffer clamps.
     * @param {number} byte
     * @param {number} bound
     */
    place(byte: number, bound: number): void;
    /**
     * Place a directed selection at grapheme boundaries. Under `PAST_END`,
     * equal endpoints collapse. Pass null for a caret with no selection.
     * @param {number | null} anchor
     * @param {number} caret
     * @param {number} bound
     * @param {boolean} [includeEofCr]
     */
    placeSelection(anchor: number | null, caret: number, bound: number, includeEofCr?: boolean): void;
    /**
     * Put the caret where edits carried it. The column vertical movement aims
     * for is refreshed only if the caret's grapheme column (`before` was it)
     * changed, and "row end" survives while the caret is still at its row's end:
     * an edit elsewhere, including a line added or removed above, must not
     * change where the next vertical move goes.
     * @param {number} byte
     * @param {number} before
     * @param {number} bound
     */
    carry(byte: number, before: number, bound: number): void;
    /** Places left by far moves and host jumps, oldest first. @returns {number[]} */
    get jumps(): number[];
    /** Remember the caret and discard destinations beyond it. */
    pushJump(): void;
    /**
     * Step back through the jump list and return where to go, or null at the
     * oldest entry. Leaving the present remembers it first, so `jumpForward` can
     * return to it.
     * @returns {number | null}
     */
    jumpBack(): number | null;
    /**
     * Step towards the present and return where to go, or null at the newest
     * entry.
     * @returns {number | null}
     */
    jumpForward(): number | null;
    /** @returns {import('./buffer.js').TextBuffer} */
    get buffer(): import("./buffer.js").TextBuffer;
    /**
     * Replace `[start, end)` with `text`, recorded in the open undo group if
     * there is one. The jump list and the anchor are carried through it; the
     * caret is the caller's to place.
     * @param {number} start
     * @param {number} end
     * @param {string} text
     * @returns {Edit}
     */
    replace(start: number, end: number, text: string): Edit;
    /**
     * Replace the whole buffer, as an undo step of its own, and forget every
     * position: the caret goes to the start, with no selection or jumps.
     * @param {string} text
     * @returns {Edit}
     */
    reset(text: string): Edit;
    /**
     * Open an undo group, or nest inside the open one, and return this begin's
     * token. Undo puts the caret and any active selection anchor back when this
     * is the outermost group.
     *
     * A begin that stays open while someone else may begin and end groups too
     * (an interpreter's group held across keys, or a host's around an
     * interpreter's) ends with `endOwnedGroup`, which ends this begin and no
     * other. Tokens mean something only to the document that issued them, so
     * an interpreter drops its tokens in `attach`.
     * @param {number} caret
     * @returns {number}
     */
    beginGroup(caret: number): number;
    /**
     * End `token`'s begin, wherever it is among those outstanding; nothing if
     * it has already ended, whoever ended it. Redo puts the caret and any
     * active selection anchor at this boundary when this closes the group.
     * @param {number} token
     * @param {number} caret
     */
    endOwnedGroup(token: number, caret: number): void;
    /**
     * Whether `token`'s begin is still outstanding: false once it has ended,
     * whoever ended it.
     * @param {number} token
     * @returns {boolean}
     */
    holdsGroup(token: number): boolean;
    /**
     * Close the innermost undo group: the begin most recently made and not yet
     * ended, whoever made it. Redo puts the caret and any active selection
     * anchor at this boundary when closing the outermost one. Only a caller
     * that knows its begin is the innermost one, such as a begin and end within
     * one call, can rely on this ending its own.
     * @param {number} caret
     */
    endGroup(caret: number): void;
    /**
     * Undo the most recent step, committing what an open group holds first. The
     * jump list and the anchor are carried through its changes; the caret is the
     * caller's to place.
     * @returns {import('./document.js').Step}
     */
    undo(): import("./document.js").Step;
    /**
     * Redo the most recently undone step, carrying positions as `undo` does.
     * @returns {import('./document.js').Step}
     */
    redo(): import("./document.js").Step;
    /**
     * Undo and restore the recorded caret and directed selection. Close any
     * typing group first to preserve its redo checkpoint.
     * @param {number} bound
     * @param {boolean} [includeEofCr]
     */
    undoWithSelection(bound: number, includeEofCr?: boolean): import("./document.js").Step;
    /**
     * Redo and restore the recorded caret and directed selection.
     * @param {number} bound
     * @param {boolean} [includeEofCr]
     */
    redoWithSelection(bound: number, includeEofCr?: boolean): import("./document.js").Step;
    #private;
}
export type Indent = {
    shiftWidth: number;
    tabWidth: number;
    useTabs: boolean;
};
export type Edit = import("./buffer.js").Edit;
export type Range = {
    from: number;
    to: number;
};
/**
 * A replacement of `[from, to)` by `text`, made outside the editor.
 */
export type TextEdit = {
    from: number;
    to: number;
    text: string;
};
/**
 * A host's batch of edits once `prepare` has accepted it: only the parts that
 * change something, ordered by start, ties in the order given, each in the
 * coordinates of the buffer before any is applied; `placed` is where
 * `cursorAfter` puts the caret once the batch is applied, before any clamping,
 * or null when the host did not ask.
 */
export type EditBatch = {
    changes: TextEdit[];
    placed: number | null;
    joinInsert: boolean;
};
/**
 * Which rule a refused batch broke. All but `Malformed` are the Rust
 * `EditError` variants of the same name; `Malformed` is an argument Rust's
 * types cannot express (not an array, not an edit, not integer offsets).
 */
export type EditErrorKind = "Malformed" | "Reversed" | "PastEnd" | "SplitsChar" | "Overlap" | "NoSuchEdit";
/**
 * Where the caret and the selection are.
 *
 * - `cursor`: the caret, as a byte offset.
 * - `sticky`: the column vertical movement aims for, in graphemes. `STICKY_END` means "row end".
 * - `anchor`: the selection's other end; the caret is the end that moves.
 */
export type Caret = {
    cursor: number;
    sticky: number;
    anchor: number | null;
};
import { Document } from './document.js';
