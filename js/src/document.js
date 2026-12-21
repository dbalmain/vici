// A linear undo stack over a stream of self-inverting changes, and the minimal
// composition of it with a buffer.
//
// Nothing here knows what the buffer's storage is. The only currency is a
// `Change`, which carries the text it displaced and is therefore self-
// inverting: undoing one is applying its inverse. No document snapshots.

import { TextBuffer, invertChange, isNoop } from './buffer.js';

/** @typedef {import('./buffer.js').Change} Change */
/** @typedef {import('./buffer.js').Edit} Edit */
/**
 * Directed selection captured alongside an undo step.
 * @typedef {{ anchor: number, cursor: number }} Selection
 */

/** @typedef {{ changes: Change[], cursor: number | null, selection: Selection | null }} Step */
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
 *   beforeSelection: Selection | null,
 *   afterSelection: Selection | null,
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
export let noteCheckpoint;
/** @type {(document: Document, direction: 'undo' | 'redo', walk: Walk) => Step} */
export let walkDocumentHistory;
/**
 * The outermost open group's token, unique in the process, or null at depth
 * zero. Groups nest and collapse into the outermost, so the outermost is what
 * an interpreter's group really is: vi's insert group outlives the command
 * group it opened inside. A group whose token is no longer the open one is
 * closed, whoever closed it.
 * @type {(document: Document) => number | null}
 */
export let openToken;

/** The last group token issued. */
let serial = 0;

/** A buffer paired with a linear undo history. */
export class Document {
  /** @param {string} [text] */
  constructor(text = '') {
    this.#buffer = new TextBuffer(text);
    this.#depth = 0;
  }

  /** @type {Group[]} `groups[..at]` are applied; `groups[at..]` are the redo tail. */
  #groups = [];
  #at = 0;
  /** @type {Change[]} */
  #open = [];
  /** @type {number | null} Caret at the moment the outermost open group began. */
  #openCursor = null;
  /** @type {Selection | null} */
  #openSelection = null;
  /** @type {number | null} */
  #limit = null;
  #depth;
  #buffer;
  /** @type {number | null} */
  #token = null;
  /** @type {unknown} */
  #openCheckpoint = null;
  /** @type {unknown} Offered by the interpreter for the next change, including host edits. */
  #nextCheckpoint = null;
  /** @type {WeakMap<Group, unknown>} Dropped with their groups. */
  #checkpoints = new WeakMap();

  static {
    noteCheckpoint = (document, checkpoint) => { document.#nextCheckpoint = checkpoint; };
    openToken = (document) => document.#token;
    walkDocumentHistory = (document, direction, walk) =>
      direction === 'undo' ? document.#undo(walk) : document.#redo(walk);
  }

  /**
   * The text, fixed for the document's life: its history's inverses apply
   * to this buffer and no other.
   * @returns {TextBuffer}
   */
  get buffer() {
    return this.#buffer;
  }

  // The history's state is read-only from outside: an interpreter's open
  // group and the inverses it walks are only as good as the history they
  // were recorded in.

  /** Committed steps; `groups[..at]` are applied. @returns {readonly Group[]} */
  get groups() {
    return this.#groups;
  }

  /** How many of `groups` are applied. @returns {number} */
  get at() {
    return this.#at;
  }

  /** Changes the open group holds so far. @returns {readonly Change[]} */
  get open() {
    return this.#open;
  }

  /** Caret at the moment the outermost open group began. @returns {number | null} */
  get openCursor() {
    return this.#openCursor;
  }

  /** @returns {Selection | null} */
  get openSelection() {
    return this.#openSelection;
  }

  /** The step limit; see `setLimit`. @returns {number | null} */
  get limit() {
    return this.#limit;
  }

  /** Number of currently open undo groups. @returns {number} */
  get depth() {
    return this.#depth;
  }

  /** Number of steps `undo` can take. @returns {number} */
  get undoDepth() {
    return this.#at;
  }

  /** Number of steps `redo` can take. @returns {number} */
  get redoDepth() {
    return this.#groups.length - this.#at;
  }

  /**
   * Replace `[start, end)` with `text`, recording it before applying so the
   * history sees the pre-image.
   * @param {number} start
   * @param {number} end
   * @param {string} text
   * @returns {Edit}
   */
  replace(start, end, text) {
    const change = this.buffer.stage(start, end, text);
    this.#record(change);
    this.buffer.apply(change);
    return change.edit;
  }

  /**
   * Observe a change about to be applied.
   * @param {Change} change
   */
  #record(change) {
    const checkpoint = this.#nextCheckpoint;
    this.#nextCheckpoint = null;
    if (isNoop(change)) return;
    if (this.#depth > 0) {
      if (this.#open.length === 0) this.#openCheckpoint = checkpoint;
      this.#groups.length = this.#at;
      this.#open.push(change);
    } else {
      // Ungrouped, so there is no caret or selection to bracket it with.
      this.#push({
        changes: [change],
        beforeCursor: null,
        afterCursor: null,
        beforeSelection: null,
        afterSelection: null,
      }, checkpoint);
    }
  }

  /**
   * Open a group. Changes through the matching `endGroup` undo as one step.
   * `cursor` is the caret the group starts from, restored by undo. Only the
   * outermost group's caret is kept, since nesting lets an inner bracket be a
   * no-op. As with the caret, only the outermost selection is kept.
   * @param {number | null} cursor
   * @param {Selection | null} [selection]
   */
  beginGroup(cursor, selection = null) {
    if (this.#depth === 0) {
      this.#openCursor = cursor;
      this.#openSelection = selection;
      this.#token = ++serial;
    }
    this.#depth += 1;
  }

  /**
   * Close the innermost open group. `cursor` and `selection` are restored by
   * redo when the outermost group closes.
   * @param {number | null} cursor
   * @param {Selection | null} [selection]
   */
  endGroup(cursor, selection = null) {
    this.#depth = Math.max(this.#depth - 1, 0);
    if (this.#depth === 0) this.#finishOpen(cursor, selection);
  }

  /**
   * @param {number | null} cursor
   * @param {Selection | null} selection
   */
  #finishOpen(cursor, selection) {
    if (this.#depth === 0) this.#token = null;
    const beforeCursor = this.#openCursor;
    const beforeSelection = this.#openSelection;
    this.#openCursor = null;
    this.#openSelection = null;
    if (this.#open.length > 0) {
      this.#push({
        changes: this.#open,
        beforeCursor,
        afterCursor: cursor,
        beforeSelection,
        afterSelection: selection,
      }, this.#openCheckpoint);
      this.#open = [];
      this.#openCheckpoint = null;
    }
  }

  /**
   * Commit the changes an open group holds so far as a step of their own.
   * Undo walks committed steps, so it must not run with
   * uncommitted changes in the buffer: undo would revert the step before them
   * and leave them in place. A macro that runs `u` is the case. The group
   * stays open; what it collects from here on is a later step, which starts
   * from no recorded caret. Mirrors Rust's `History::commit_open`.
   */
  #commitOpen() {
    if (this.#open.length > 0) this.#finishOpen(null, null);
  }

  /**
   * Changes that undo the most recent step, or an empty step when exhausted.
   * @returns {Step}
   */
  undo() {
    return this.#undo();
  }

  /**
   * `walk` sees the step's checkpoint before its changes apply, and only when
   * there is a step to walk.
   * @param {Walk} [walk] @returns {Step}
   */
  #undo(walk) {
    this.#commitOpen();
    if (this.#at === 0) return EMPTY_STEP;
    this.#openSelection = null;
    this.#at -= 1;
    const group = this.#groups[this.#at];
    if (walk) this.#walk(group, walk);
    // Reverse order: a group applied c1, c2, c3 is undone by inv(c3), inv(c2),
    // inv(c1).
    const changes = group.changes.map(invertChange).reverse();
    for (const change of changes) this.buffer.apply(change);
    return {
      changes,
      cursor: group.beforeCursor,
      selection: group.beforeSelection,
    };
  }

  /**
   * Changes that reapply the most recently undone step.
   * @returns {Step}
   */
  redo() {
    return this.#redo();
  }

  /** @param {Walk} [walk] @returns {Step} */
  #redo(walk) {
    // No #commitOpen: recording a change discards the redo tail, so while an
    // open group holds changes there is nothing to redo, and an exhausted redo
    // must not split the group.
    if (this.#at >= this.#groups.length) return EMPTY_STEP;
    this.#openSelection = null;
    const group = this.#groups[this.#at];
    if (walk) this.#walk(group, walk);
    this.#at += 1;
    for (const change of group.changes) this.buffer.apply(change);
    return {
      changes: group.changes,
      cursor: group.afterCursor,
      selection: group.afterSelection,
    };
  }

  /** @param {Group} group @param {Walk} walk */
  #walk(group, walk) {
    this.#save(group, walk(this.#checkpoints.get(group)));
  }

  /** @param {Group} group @param {unknown} checkpoint */
  #save(group, checkpoint) {
    if (checkpoint == null) this.#checkpoints.delete(group);
    else this.#checkpoints.set(group, checkpoint);
  }

  /** @param {Group} group @param {unknown} checkpoint */
  #push(group, checkpoint) {
    this.#save(group, checkpoint);
    this.#groups.length = this.#at;
    this.#groups.push(group);
    this.#at = this.#groups.length;
    if (this.#limit !== null && this.#groups.length > this.#limit) {
      const excess = this.#groups.length - this.#limit;
      this.#groups.splice(0, excess);
      this.#at = Math.max(this.#at - excess, 0);
    }
  }

  /**
   * Keep at most `limit` undo steps, discarding the oldest immediately.
   * @param {number | null} limit
   */
  setLimit(limit) {
    this.#limit = limit;
    if (limit !== null && this.#groups.length > limit) {
      const excess = this.#groups.length - limit;
      this.#groups.splice(0, excess);
      this.#at = Math.max(this.#at - excess, 0);
    }
  }
}

/** @type {Step} */
const EMPTY_STEP = { changes: [], cursor: null, selection: null };
