/** @typedef {import('./buffer.js').Change} Change */
/** @typedef {import('./buffer.js').Edit} Edit */
/**
 * Directed selection captured alongside an undo step.
 * @typedef {{ anchor: number, cursor: number }} Selection
 */
/**
 * What undo and redo return. The step's changes and selection are the
 * caller's own copies, so changing them cannot reach the history; their
 * edits are the history's own records, or undo's inverses of them, and
 * frozen either way.
 * @typedef {{ changes: Change[], cursor: number | null, selection: Selection | null }} Step
 */
/** @typedef {import('./buffer.js').Point} Point */
/**
 * Bytes to read by index or iteration. Narrower than `Uint8Array` on purpose:
 * its `subarray` and `buffer` would hand out a writable view of the same
 * memory.
 * @typedef {ArrayLike<number> & Iterable<number>} ReadonlyBytes
 */
/**
 * An edit as history inspection returns it. Every `Edit` is read-only all the
 * way down; the name stays for the inspection types that use it.
 * @typedef {Edit} ReadonlyEdit
 */
/**
 * A change as history inspection returns it, read-only all the way down.
 * @typedef {Readonly<{
 *   edit: ReadonlyEdit, removedBytes: ReadonlyBytes, insertedBytes: ReadonlyBytes,
 *   insertedRows: readonly number[], insertedWide: number, removedWide: number,
 * }>} ReadonlyChange
 */
/**
 * An undo step as history inspection returns it, read-only all the way down.
 * @typedef {Readonly<{
 *   changes: readonly ReadonlyChange[],
 *   beforeCursor: number | null, afterCursor: number | null,
 *   beforeSelection: Readonly<Selection> | null, afterSelection: Readonly<Selection> | null,
 * }>} ReadonlyGroup
 */
/**
 * Given the checkpoint saved with a step (`undefined` if none), return the
 * one to keep with it. Mirrors Rust's walk over `&mut Option<Checkpoint>`.
 * @typedef {(saved: unknown) => unknown} Walk
 */
/**
 * One undo step: the changes it applied, bracketed by the caret and optional
 * directed selection on either side.
 *
 * @typedef {{
 *   changes: Change[],
 *   beforeCursor: number | null,
 *   afterCursor: number | null,
 *   beforeSelection: Readonly<Selection> | null,
 *   afterSelection: Readonly<Selection> | null,
 * }} Group
 */
/**
 * Checkpoint access for interpreters, internal to the package. A checkpoint
 * is opaque here: the history saves the one offered for a step's first
 * change, drops it with the step on truncation or limit eviction, and hands
 * it to the interpreter's walk on each undo or redo. Public Document
 * undo/redo leave checkpoints alone.
 * @type {(document: Document, checkpoint: unknown) => void}
 */
export let noteCheckpoint: (document: Document, checkpoint: unknown) => void;
/** @type {(document: Document, direction: 'undo' | 'redo', walk: Walk) => Step} */
export let walkDocumentHistory: (document: Document, direction: "undo" | "redo", walk: Walk) => Step;
/**
 * Open a group and return this begin's token, for `endOwned`. Groups nest
 * and collapse into the outermost, so every begin still outstanding adds to
 * the same undo step, but each has its own token: whoever opened a level
 * closes that level and no other, and an interpreter can tell when a host
 * closed its level instead. Tokens count up per document and are only
 * compared with the document that issued them.
 * @type {(document: Document, cursor: number | null, selection: Selection | null) => number}
 */
export let beginOwned: (document: Document, cursor: number | null, selection: Selection | null) => number;
/**
 * End `token`'s begin, wherever it is among those outstanding; nothing if
 * it has already ended. The group closes when no begin is left.
 * @type {(document: Document, token: number, cursor: number | null, selection: Selection | null) => void}
 */
export let endOwned: (document: Document, token: number, cursor: number | null, selection: Selection | null) => void;
/**
 * Whether `token`'s begin is still outstanding: false once it has ended,
 * whoever ended it.
 * @type {(document: Document, token: number) => boolean}
 */
export let holdsBegin: (document: Document, token: number) => boolean;
/**
 * The edits of the changes the open group took in since `token`'s begin and
 * still applies, or none if that begin has ended. A begin nested inside
 * another's sees only its own part of the group they share. Undo inside the
 * group commits what it holds as a step; that step's changes stay this
 * begin's while they are applied, so redo gives them back. The edits are the
 * history's own frozen records.
 * @type {(document: Document, token: number) => readonly ReadonlyEdit[]}
 */
export let editsSince: (document: Document, token: number) => readonly ReadonlyEdit[];
/** A buffer paired with a linear undo history. */
export class Document {
    /** @param {string} [text] */
    constructor(text?: string);
    /**
     * The text, fixed for the document's life: its history's inverses apply
     * to this buffer and no other.
     * @returns {TextBuffer}
     */
    get buffer(): TextBuffer;
    /** Committed steps; `groups[..at]` are applied. Live; never change them. @returns {readonly ReadonlyGroup[]} */
    get groups(): readonly ReadonlyGroup[];
    /** How many of `groups` are applied. @returns {number} */
    get at(): number;
    /** Changes the open group holds so far. Live; never change them. @returns {readonly ReadonlyChange[]} */
    get open(): readonly ReadonlyChange[];
    /** Caret at the moment the outermost open group began. @returns {number | null} */
    get openCursor(): number | null;
    /** @returns {Readonly<Selection> | null} */
    get openSelection(): Readonly<Selection> | null;
    /** The step limit; see `setLimit`. @returns {number | null} */
    get limit(): number | null;
    /** Number of currently open undo groups. @returns {number} */
    get depth(): number;
    /** Number of steps `undo` can take. @returns {number} */
    get undoDepth(): number;
    /** Number of steps `redo` can take. @returns {number} */
    get redoDepth(): number;
    /**
     * What made the text: one object for each step now applied, oldest first,
     * after one for the text before them. Undo takes the last away and redo
     * brings the same object back, so a host can remember something about a step
     * by its identity, which is all there is to it. A group still open that holds
     * changes is the last step, and keeps its object when it closes. When the
     * limit drops the oldest step, that step's object comes first.
     * @returns {readonly object[]}
     */
    undoPath(): readonly object[];
    /**
     * Replace `[start, end)` with `text`, recording it before applying so the
     * history sees the pre-image.
     * @param {number} start
     * @param {number} end
     * @param {string} text
     * @returns {Edit}
     */
    replace(start: number, end: number, text: string): Edit;
    /**
     * Open a group. Changes through the matching `endGroup` undo as one step.
     * `cursor` is the caret the group starts from, restored by undo. Only the
     * outermost group's caret is kept, since nesting lets an inner bracket be a
     * no-op. As with the caret, only the outermost selection is kept.
     * @param {number | null} cursor
     * @param {Selection | null} [selection]
     */
    beginGroup(cursor: number | null, selection?: Selection | null): void;
    /**
     * Close the innermost open group: the begin most recently made and not yet
     * ended, whoever made it. `cursor` and `selection` are restored by redo
     * when the outermost group closes.
     * @param {number | null} cursor
     * @param {Selection | null} [selection]
     */
    endGroup(cursor: number | null, selection?: Selection | null): void;
    /**
     * Changes that undo the most recent step, or an empty step when exhausted.
     * @returns {Step}
     */
    undo(): Step;
    /**
     * Changes that reapply the most recently undone step.
     * @returns {Step}
     */
    redo(): Step;
    /**
     * Keep at most `limit` steps, applied and undone together, discarding the
     * excess immediately: the oldest applied steps first, then the far end of
     * the redo tail. Each undone step redoes onto the one before it, so the
     * redo tail is cut from its far end and never loses a step a kept one
     * needs. Mirrors Rust's `LinearHistory::set_limit`. Throws a `RangeError`,
     * changing nothing, unless `limit` is null or a nonnegative safe integer.
     * @param {number | null} limit
     */
    setLimit(limit: number | null): void;
    #private;
}
export type Change = import("./buffer.js").Change;
export type Edit = import("./buffer.js").Edit;
/**
 * Directed selection captured alongside an undo step.
 */
export type Selection = {
    anchor: number;
    cursor: number;
};
/**
 * What undo and redo return. The step's changes and selection are the
 * caller's own copies, so changing them cannot reach the history; their
 * edits are the history's own records, or undo's inverses of them, and
 * frozen either way.
 */
export type Step = {
    changes: Change[];
    cursor: number | null;
    selection: Selection | null;
};
export type Point = import("./buffer.js").Point;
/**
 * Bytes to read by index or iteration. Narrower than `Uint8Array` on purpose:
 * its `subarray` and `buffer` would hand out a writable view of the same
 * memory.
 */
export type ReadonlyBytes = ArrayLike<number> & Iterable<number>;
/**
 * An edit as history inspection returns it. Every `Edit` is read-only all the
 * way down; the name stays for the inspection types that use it.
 */
export type ReadonlyEdit = Edit;
/**
 * A change as history inspection returns it, read-only all the way down.
 */
export type ReadonlyChange = Readonly<{
    edit: ReadonlyEdit;
    removedBytes: ReadonlyBytes;
    insertedBytes: ReadonlyBytes;
    insertedRows: readonly number[];
    insertedWide: number;
    removedWide: number;
}>;
/**
 * An undo step as history inspection returns it, read-only all the way down.
 */
export type ReadonlyGroup = Readonly<{
    changes: readonly ReadonlyChange[];
    beforeCursor: number | null;
    afterCursor: number | null;
    beforeSelection: Readonly<Selection> | null;
    afterSelection: Readonly<Selection> | null;
}>;
/**
 * Given the checkpoint saved with a step (`undefined` if none), return the
 * one to keep with it. Mirrors Rust's walk over `&mut Option<Checkpoint>`.
 */
export type Walk = (saved: unknown) => unknown;
/**
 * One undo step: the changes it applied, bracketed by the caret and optional
 * directed selection on either side.
 */
export type Group = {
    changes: Change[];
    beforeCursor: number | null;
    afterCursor: number | null;
    beforeSelection: Readonly<Selection> | null;
    afterSelection: Readonly<Selection> | null;
};
import { TextBuffer } from './buffer.js';
