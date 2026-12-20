// A linear undo stack over a stream of self-inverting changes, and the minimal
// composition of it with a buffer.
//
// Nothing here knows what the buffer's storage is. The only currency is a
// `Change`, which carries the text it displaced and is therefore self-
// inverting: undoing one is applying its inverse. No document snapshots.

import { TextBuffer, invertChange, invertEdit, isNoop, shift } from './buffer.js';

/** @typedef {import('./buffer.js').Change} Change */
/** @typedef {import('./buffer.js').Edit} Edit */
/**
 * Directed selection captured alongside an undo step.
 * @typedef {{ anchor: number, cursor: number, linewise: boolean }} Selection
 */

/** @typedef {{ changes: Change[], cursor: number | null, selection: Selection | null }} Step */

/**
 * One undo step: the changes it applied, bracketed by the caret and optional
 * directed selection on either side.
 *
 * Caret and selection are stored independently: a step with no recorded undo
 * caret (such as a vi `setText` reset or edits in a macro after an internal
 * `u`) still carries its pre-edit selection metadata.
 * @typedef {{
 *   changes: Change[],
 *   beforeCursor: number | null,
 *   afterCursor: number | null,
 *   beforeSelection: Selection | null,
 *   afterSelection: Selection | null,
 * }} Group
 */

/**
 * Map an offset from `edit`'s post-image back into its pre-image so a
 * character keeps its identity across an earlier deletion at the same byte.
 * @param {Edit} edit
 * @param {number} offset
 * @returns {number}
 */
function mapBack(edit, offset) {
  const inv = invertEdit(edit);
  if (inv.startByte === inv.oldEndByte && inv.startByte === offset) return inv.newEndByte;
  return shift(inv, offset);
}

/**
 * Map `selection` backwards through `changes` (which precede the edit it
 * belongs to in the same step) into the buffer coordinates before `changes[0]`.
 * @param {readonly Change[]} changes
 * @param {Selection} selection
 * @returns {Selection}
 */
function mapSelectionBack(changes, selection) {
  let { anchor, cursor } = selection;
  for (let i = changes.length - 1; i >= 0; i -= 1) {
    anchor = mapBack(changes[i].edit, anchor);
    cursor = mapBack(changes[i].edit, cursor);
  }
  return { anchor, cursor, linewise: selection.linewise };
}

/** A buffer paired with a linear undo history. */
export class Document {
  /** @param {string} [text] */
  constructor(text = '') {
    this.buffer = new TextBuffer(text);
    /** @type {Group[]} `groups[..at]` are applied; `groups[at..]` are the redo tail. */
    this.groups = [];
    this.at = 0;
    /** @type {Change[]} */
    this.open = [];
    /** @type {number | null} Caret at the moment the outermost open group began. */
    this.openCursor = null;
    /**
     * Directed selection captured for the currently accumulating step, mapped
     * back to the buffer before `open[0]`. Independent of `openCursor`.
     * @type {Selection | null}
     */
    this.openSelection = null;
    /**
     * Selection active at each open group depth. Its length is the group
     * nesting depth; non-empty means a group is open.
     * @type {(Selection | null)[]}
     */
    this.activeSelections = [];
    /** @type {number | null} */
    this.limit = null;
  }

  /** Number of currently open undo groups. @returns {number} */
  get depth() {
    return this.activeSelections.length;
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
    if (this.activeSelections.length > 0) {
      if (this.openSelection === null) {
        for (let i = this.activeSelections.length - 1; i >= 0; i -= 1) {
          const selection = this.activeSelections[i];
          if (selection !== null) {
            this.openSelection = mapSelectionBack(this.open, selection);
            break;
          }
        }
      }
      this.groups.length = this.at;
      this.open.push(change);
    } else {
      // Ungrouped, so there is no caret or selection to bracket it with.
      this.#push({
        changes: [change],
        beforeCursor: null,
        afterCursor: null,
        beforeSelection: null,
        afterSelection: null,
      });
    }
  }

  /**
   * Open a group. Changes through the matching `endGroup` undo as one step.
   * `cursor` is the caret the group starts from, restored by undo. Only the
   * outermost group's caret is kept, since nesting lets an inner bracket be a
   * no-op. `selection` is stored independently of `cursor` and promoted when
   * the step records a change, mapped back through any earlier edits in the
   * same step.
   * @param {number | null} cursor
   * @param {Selection | null} [selection]
   */
  beginGroup(cursor, selection = null) {
    if (this.activeSelections.length === 0) {
      this.openCursor = cursor;
      this.openSelection = null;
    }
    this.activeSelections.push(selection);
  }

  /**
   * Close the innermost open group. `cursor` and `selection` are restored by
   * redo when the outermost group closes.
   * @param {number | null} cursor
   * @param {Selection | null} [selection]
   */
  endGroup(cursor, selection = null) {
    this.activeSelections.pop();
    if (this.activeSelections.length > 0) return;
    const beforeCursor = this.openCursor;
    const beforeSelection = this.openSelection;
    this.openCursor = null;
    this.openSelection = null;
    if (this.open.length > 0) {
      this.#push({
        changes: this.open,
        beforeCursor,
        afterCursor: cursor,
        beforeSelection,
        afterSelection: selection,
      });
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
      this.#push({
        changes: this.open,
        beforeCursor: this.openCursor,
        afterCursor: null,
        beforeSelection: this.openSelection,
        afterSelection: null,
      });
      this.open = [];
      this.openCursor = null;
      this.openSelection = null;
    }
  }

  /**
   * Changes that undo the most recent step, or an empty step when exhausted.
   * @returns {Step}
   */
  undo() {
    this.#commitOpen();
    if (this.at === 0) return EMPTY_STEP;
    // Any active outer selection was captured before this undo mutates the
    // buffer, so its offsets no longer match the buffer seen by later edits.
    this.activeSelections.fill(null);
    this.at -= 1;
    const group = this.groups[this.at];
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
    // No #commitOpen: recording a change discards the redo tail, so while an
    // open group holds changes there is nothing to redo, and an exhausted redo
    // must not split the group.
    if (this.at >= this.groups.length) return EMPTY_STEP;
    this.activeSelections.fill(null);
    const group = this.groups[this.at];
    this.at += 1;
    for (const change of group.changes) this.buffer.apply(change);
    return {
      changes: group.changes,
      cursor: group.afterCursor,
      selection: group.afterSelection,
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
