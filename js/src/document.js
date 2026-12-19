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
 * Directed selection captured alongside an undo checkpoint.
 * @typedef {{ anchor: number, cursor: number, linewise: boolean }} Selection
 */

/** @typedef {{ changes: Change[], cursor: number | null, selection: Selection | null }} Step */

/**
 * Caret and optional directed selection captured at one side of an undo group.
 * @typedef {{ cursor: number, selection: Selection | null }} Checkpoint
 */

/**
 * One undo step: the changes it applied, bracketed by the selection on either side.
 * @typedef {{ changes: Change[], before: Checkpoint | null, after: Checkpoint | null }} Group
 */

/** A buffer paired with a linear undo history. */
export class Document {
  /** @param {string} [text] */
  constructor(text = '') {
    this.buffer = new TextBuffer(text);
    /** @type {Group[]} `groups[..cursor]` are applied; `groups[cursor..]` are the redo tail. */
    this.groups = [];
    this.at = 0;
    this.depth = 0;
    /** @type {Change[]} */
    this.open = [];
    /** @type {Checkpoint | null} Selection at the moment the outermost open group began. */
    this.openFrom = null;
    /**
     * Selection of an active nested group (e.g. a visual operator running
     * inside a macro's outer group), promoted into `openFrom.selection` when
     * the group records its first change.
     * @type {{ depth: number, selection: Selection } | null}
     */
    this.nestedSelection = null;
    /** @type {number | null} */
    this.limit = null;
  }

  /** Number of steps `undo` can take. @returns {number} */
  get undoDepth() {
    return this.at;
  }

  /** Number of steps `redo` can take. @returns {number} */
  get redoDepth() {
    return this.groups.length - this.at;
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
    if (isNoop(change)) return;
    if (this.depth > 0) {
      if (this.open.length === 0 && this.nestedSelection !== null && this.openFrom !== null) {
        this.openFrom.selection = this.nestedSelection.selection;
      }
      this.groups.length = this.at;
      this.open.push(change);
    } else {
      // Ungrouped, so there is no caret to bracket it with.
      this.#push({ changes: [change], before: null, after: null });
    }
  }

  /**
   * Open a group. Changes through the matching `endGroup` undo as one step.
   * `cursor` (and optional `anchor` / `linewise`) is the selection the group
   * starts from, restored by undo. Only the outermost group's value is kept,
   * so nesting lets an inner bracket be a no-op.
   * @param {number | null} cursor
   * @param {number | null} [anchor]
   * @param {boolean} [linewise]
   */
  beginGroup(cursor, anchor = null, linewise = false) {
    /** @type {Selection | null} */
    const selection = cursor !== null && anchor !== null ? { anchor, cursor, linewise } : null;
    if (this.depth === 0) {
      this.openFrom = cursor === null ? null : { cursor, selection };
      this.nestedSelection = null;
    } else if (selection !== null) {
      this.nestedSelection = { depth: this.depth + 1, selection };
    }
    this.depth += 1;
  }

  /**
   * Close the innermost open group. `cursor` (and optional `anchor` /
   * `linewise`) is the selection it ends at, restored by redo.
   * @param {number | null} cursor
   * @param {number | null} [anchor]
   * @param {boolean} [linewise]
   */
  endGroup(cursor, anchor = null, linewise = false) {
    this.depth = Math.max(this.depth - 1, 0);
    if (this.nestedSelection !== null && this.nestedSelection.depth > this.depth) {
      this.nestedSelection = null;
    }
    if (this.depth > 0) return;
    this.nestedSelection = null;
    const before = this.openFrom;
    this.openFrom = null;
    if (this.open.length > 0) {
      /** @type {Selection | null} */
      const selection = cursor !== null && anchor !== null ? { anchor, cursor, linewise } : null;
      const after = cursor === null ? null : { cursor, selection };
      this.#push({ changes: this.open, before, after });
      this.open = [];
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
    if (this.open.length > 0) {
      this.#push({ changes: this.open, before: this.openFrom, after: null });
      this.open = [];
      this.openFrom = null;
    }
  }

  /**
   * Changes that undo the most recent step, or an empty step when exhausted.
   * @returns {Step}
   */
  undo() {
    this.#commitOpen();
    if (this.at === 0) return EMPTY_STEP;
    this.at -= 1;
    const group = this.groups[this.at];
    // Reverse order: a group applied c1, c2, c3 is undone by inv(c3), inv(c2),
    // inv(c1).
    const changes = group.changes.map(invertChange).reverse();
    for (const change of changes) this.buffer.apply(change);
    return {
      changes,
      cursor: group.before?.cursor ?? null,
      selection: group.before?.selection ?? null,
    };
  }

  /**
   * Changes that reapply the most recently undone step.
   * @returns {Step}
   */
  redo() {
    // No #commitOpen: recording a change discards the redo tail, so while an
    // open group holds changes there is nothing to redo, and an exhausted redo
    // must not split the group.
    if (this.at >= this.groups.length) return EMPTY_STEP;
    const group = this.groups[this.at];
    this.at += 1;
    for (const change of group.changes) this.buffer.apply(change);
    return {
      changes: group.changes,
      cursor: group.after?.cursor ?? null,
      selection: group.after?.selection ?? null,
    };
  }

  /**
   * @param {Group} group
   */
  #push(group) {
    this.groups.length = this.at;
    this.groups.push(group);
    this.at = this.groups.length;
    if (this.limit !== null && this.groups.length > this.limit) {
      const excess = this.groups.length - this.limit;
      this.groups.splice(0, excess);
      this.at = Math.max(this.at - excess, 0);
    }
  }

  /**
   * Keep at most `limit` undo steps, discarding the oldest immediately.
   * @param {number | null} limit
   */
  setLimit(limit) {
    this.limit = limit;
    if (limit !== null && this.groups.length > limit) {
      const excess = this.groups.length - limit;
      this.groups.splice(0, excess);
      this.at = Math.max(this.at - excess, 0);
    }
  }
}

/** @type {Step} */
const EMPTY_STEP = { changes: [], cursor: null, selection: null };
