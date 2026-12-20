// A linear undo stack over a stream of self-inverting changes, and the minimal
// composition of it with a buffer.
//
// Nothing here knows what the buffer's storage is. The only currency is a
// `Change`, which carries the text it displaced and is therefore self-
// inverting: undoing one is applying its inverse. No document snapshots.

import { TextBuffer, invertChange, isNoop } from './buffer.js';

/** @typedef {import('./buffer.js').Change} Change */
/** @typedef {import('./buffer.js').Edit} Edit */
/** @typedef {import('./buffer.js').Point} Point */
/** @typedef {{ anchor: Point, cursor: Point, linewise: boolean }} VisualMarks */
/**
 * Directed selection captured alongside an undo step.
 * @typedef {{ anchor: number, cursor: number }} Selection
 */

/** @typedef {{ changes: Change[], cursor: number | null, selection: Selection | null }} Step */
/** @typedef {Step & { visual?: VisualMarks }} VisualStep */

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
 * History access for vi, internal to the package. Public Document undo/redo
 * take no visual state and return only the buffer step.
 * @type {(document: Document, visual: VisualMarks | null) => void}
 */
export let noteVisual;
/** @type {(document: Document, direction: 'undo' | 'redo', visual: VisualMarks | null) => VisualStep} */
export let walkDocumentVisualHistory;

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
    /** @type {Selection | null} */
    this.openSelection = null;
    this.#depth = 0;
    /** @type {number | null} */
    this.limit = null;
  }

  #depth;
  /** @type {VisualMarks | null} */
  #openVisual = null;
  /** @type {VisualMarks | null} Marks offered by vi for the next replacement. */
  #nextVisual = null;
  /** @type {WeakMap<Group, VisualMarks>} */
  #savedVisuals = new WeakMap();

  static {
    noteVisual = (document, visual) => { document.#nextVisual = visual; };
    walkDocumentVisualHistory = (document, direction, visual) =>
      direction === 'undo' ? document.#undo(visual) : document.#redo(visual);
  }

  /** Number of currently open undo groups. @returns {number} */
  get depth() {
    return this.#depth;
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
    const visual = this.#nextVisual;
    this.#nextVisual = null;
    if (isNoop(change)) return;
    if (this.#depth > 0) {
      if (this.open.length === 0) this.#openVisual = visual;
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
      }, visual);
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
      this.openCursor = cursor;
      this.openSelection = selection;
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
      }, this.#openVisual);
      this.open = [];
      this.#openVisual = null;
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
    if (this.open.length > 0) this.#finishOpen(null, null);
  }

  /**
   * Changes that undo the most recent step, or an empty step when exhausted.
   * @returns {Step}
   */
  undo() {
    return this.#undo();
  }

  /** @param {VisualMarks | null} [visual] @returns {VisualStep} */
  #undo(visual) {
    this.#commitOpen();
    if (this.at === 0) return EMPTY_STEP;
    this.openSelection = null;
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
      ...(visual === undefined ? {} : this.#swapVisual(group, visual)),
    };
  }

  /**
   * Changes that reapply the most recently undone step.
   * @returns {Step}
   */
  redo() {
    return this.#redo();
  }

  /** @param {VisualMarks | null} [visual] @returns {VisualStep} */
  #redo(visual) {
    // No #commitOpen: recording a change discards the redo tail, so while an
    // open group holds changes there is nothing to redo, and an exhausted redo
    // must not split the group.
    if (this.at >= this.groups.length) return EMPTY_STEP;
    this.openSelection = null;
    const group = this.groups[this.at];
    this.at += 1;
    for (const change of group.changes) this.buffer.apply(change);
    return {
      changes: group.changes,
      cursor: group.afterCursor,
      selection: group.afterSelection,
      ...(visual === undefined ? {} : this.#swapVisual(group, visual)),
    };
  }

  /**
   * A step that saved no visual area leaves the live marks alone. A host
   * reset can clear the live marks, so keep the saved area in that case.
   * @param {Group} group
   * @param {VisualMarks | null} current
   * @returns {{ visual?: VisualMarks }}
   */
  #swapVisual(group, current) {
    const visual = this.#savedVisuals.get(group);
    if (!visual) return {};
    if (current !== null) this.#savedVisuals.set(group, current);
    return { visual };
  }

  /** @param {Group} group @param {VisualMarks | null} visual */
  #push(group, visual) {
    if (visual !== null) this.#savedVisuals.set(group, visual);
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
