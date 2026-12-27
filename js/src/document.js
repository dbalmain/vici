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
export let noteCheckpoint;
/** @type {(document: Document, direction: 'undo' | 'redo', walk: Walk) => Step} */
export let walkDocumentHistory;
/**
 * Open a group and return this begin's token, for `endOwned`. Groups nest
 * and collapse into the outermost, so every begin still outstanding adds to
 * the same undo step, but each has its own token: whoever opened a level
 * closes that level and no other, and an interpreter can tell when a host
 * closed its level instead. Tokens count up per document and are only
 * compared with the document that issued them.
 * @type {(document: Document, cursor: number | null, selection: Selection | null) => number}
 */
export let beginOwned;
/**
 * End `token`'s begin, wherever it is among those outstanding; nothing if
 * it has already ended. The group closes when no begin is left.
 * @type {(document: Document, token: number, cursor: number | null, selection: Selection | null) => void}
 */
export let endOwned;
/**
 * Whether `token`'s begin is still outstanding: false once it has ended,
 * whoever ended it.
 * @type {(document: Document, token: number) => boolean}
 */
export let holdsBegin;
/**
 * The edits of the changes the open group took in since `token`'s begin and
 * still applies, or none if that begin has ended. A begin nested inside
 * another's sees only its own part of the group they share. Undo inside the
 * group commits what it holds as a step; that step's changes stay this
 * begin's while they are applied, so redo gives them back. The edits are the
 * history's own frozen records.
 * @type {(document: Document, token: number) => readonly ReadonlyEdit[]}
 */
export let editsSince;

/** A buffer paired with a linear undo history. */
export class Document {
  /** @param {string} [text] */
  constructor(text = '') {
    this.#buffer = new TextBuffer(text);
  }

  /** @type {Group[]} `groups[..at]` are applied; `groups[at..]` are the redo tail. */
  #groups = [];
  #at = 0;
  /** @type {Change[]} */
  #open = [];
  /** @type {number | null} Caret at the moment the outermost open group began. */
  #openCursor = null;
  /** @type {Readonly<Selection> | null} The history's own copy, frozen. */
  #openSelection = null;
  /** @type {number | null} */
  #limit = null;
  #buffer;
  /** @type {number[]} Every begin not yet ended, oldest first; a group is open while any is. */
  #begins = [];
  /** @type {number[]} For each of `#begins`, how many of `#open`'s changes came before it. */
  #from = [];
  /**
   * @type {Edit[][]} For each of `#begins`, the edits of its changes that undo
   * inside the group committed as steps and are still applied, in application
   * order: the part of its share that is no longer in `#open`. Edits only,
   * as in Rust, where keeping changes would copy their text once per begin.
   */
  #kept = [];
  /** The last token issued. */
  #serial = 0;
  /** @type {unknown} */
  #openCheckpoint = null;
  /** @type {unknown} Offered by the interpreter for the next change, including host edits. */
  #nextCheckpoint = null;
  /** @type {WeakMap<Group, unknown>} Dropped with their groups. */
  #checkpoints = new WeakMap();
  /**
   * @type {WeakMap<Group, [number, number][]>} For a step committed while its
   * group stayed open, each begin then outstanding and where its share of the
   * step's changes starts. Walking the step takes that share from, or gives it
   * back to, the begin's `#kept`. Mirrors Rust's `Group::shares`.
   */
  #shares = new WeakMap();
  /** Stands for the text before `groups[0]`, in `undoPath`. @type {object} */
  #base = Object.freeze({});
  /** @type {WeakMap<readonly Change[], object>} What stands for the step with these changes, in `undoPath`. */
  #tokens = new WeakMap();

  static {
    noteCheckpoint = (document, checkpoint) => { document.#nextCheckpoint = checkpoint; };
    beginOwned = (document, cursor, selection) => document.#begin(cursor, selection);
    endOwned = (document, token, cursor, selection) => document.#end(token, cursor, selection);
    holdsBegin = (document, token) => document.#begins.includes(token);
    editsSince = (document, token) => {
      const at = document.#begins.indexOf(token);
      if (at < 0) return [];
      const edits = document.#kept[at].slice();
      appendEdits(edits, document.#open, document.#from[at]);
      return edits;
    };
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
  // were recorded in. `groups` and `open` hand out the history's own records,
  // not copies, so reading them costs nothing on every keystroke; they are
  // live, and typed read-only all the way down: bytes are `ReadonlyBytes`,
  // which has no view onto writable memory. Their edits are frozen; the rest
  // is not, so never change them through a cast: a change through them is a
  // change to what undo applies.

  /** Committed steps; `groups[..at]` are applied. Live; never change them. @returns {readonly ReadonlyGroup[]} */
  get groups() {
    return this.#groups;
  }

  /** How many of `groups` are applied. @returns {number} */
  get at() {
    return this.#at;
  }

  /** Changes the open group holds so far. Live; never change them. @returns {readonly ReadonlyChange[]} */
  get open() {
    return this.#open;
  }

  /** Caret at the moment the outermost open group began. @returns {number | null} */
  get openCursor() {
    return this.#openCursor;
  }

  /** @returns {Readonly<Selection> | null} */
  get openSelection() {
    return this.#openSelection;
  }

  /** The step limit; see `setLimit`. @returns {number | null} */
  get limit() {
    return this.#limit;
  }

  /** Number of currently open undo groups. @returns {number} */
  get depth() {
    return this.#begins.length;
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
   * What made the text: one object for each step now applied, oldest first,
   * after one for the text before them. Undo takes the last away and redo
   * brings the same object back, so a host can remember something about a step
   * by its identity, which is all there is to it. A group still open that holds
   * changes is the last step, and keeps its object when it closes. When the
   * limit drops the oldest step, that step's object comes first.
   * @returns {readonly object[]}
   */
  undoPath() {
    const steps = this.#groups.slice(0, this.#at).map((group) => this.#tokenOf(group.changes));
    if (this.#open.length > 0) steps.push(this.#tokenOf(this.#open));
    return [this.#base, ...steps];
  }

  /** @param {readonly Change[]} changes the step's own array, which an open group keeps when it closes @returns {object} */
  #tokenOf(changes) {
    const token = this.#tokens.get(changes) ?? Object.freeze({});
    this.#tokens.set(changes, token);
    return token;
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
    const change = this.#buffer.stage(start, end, text);
    this.#record(change);
    this.#buffer.apply(change);
    return change.edit;
  }

  /**
   * Observe a change about to be applied. Its edit is frozen here: the same
   * record reaches hosts in edit effects and `insertGroupEdits`, which they
   * match by identity, and undo applies it.
   * @param {Change} change
   */
  #record(change) {
    freezeEdit(change.edit);
    const checkpoint = this.#nextCheckpoint;
    this.#nextCheckpoint = null;
    if (isNoop(change)) return;
    if (this.#begins.length > 0) {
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
    this.#begin(cursor, selection);
  }

  /**
   * @param {number | null} cursor
   * @param {Selection | null} selection
   * @returns {number}
   */
  #begin(cursor, selection) {
    // Read the caller's selection before anything moves: a getter that
    // throws must leave the history as it was.
    const owned = ownSelection(selection);
    if (cursor !== null) checkOffset(cursor);
    if (this.#begins.length === 0) {
      this.#openCursor = cursor;
      this.#openSelection = owned;
    }
    const token = ++this.#serial;
    this.#begins.push(token);
    this.#from.push(this.#open.length);
    this.#kept.push([]);
    return token;
  }

  /**
   * Close the innermost open group: the begin most recently made and not yet
   * ended, whoever made it. `cursor` and `selection` are restored by redo
   * when the outermost group closes.
   * @param {number | null} cursor
   * @param {Selection | null} [selection]
   */
  endGroup(cursor, selection = null) {
    const innermost = this.#begins.at(-1);
    if (innermost !== undefined) this.#end(innermost, cursor, selection);
  }

  /**
   * @param {number} token
   * @param {number | null} cursor
   * @param {Selection | null} selection
   */
  #end(token, cursor, selection) {
    // As in #begin, before anything moves.
    const owned = ownSelection(selection);
    if (cursor !== null) checkOffset(cursor);
    const at = this.#begins.lastIndexOf(token);
    if (at < 0) return;
    this.#begins.splice(at, 1);
    this.#from.splice(at, 1);
    this.#kept.splice(at, 1);
    if (this.#begins.length === 0) this.#finishOpen(cursor, owned);
  }

  /**
   * The shares go on the step before `#push` can trim it, so a step the
   * limit evicts at once takes them with it. Mirrors Rust's
   * `finish_open_sharing`.
   * @param {number | null} cursor
   * @param {Readonly<Selection> | null} selection already owned
   * @param {[number, number][]} [shares]
   */
  #finishOpen(cursor, selection, shares = []) {
    const beforeCursor = this.#openCursor;
    const beforeSelection = this.#openSelection;
    const checkpoint = this.#openCheckpoint;
    this.#openCursor = null;
    this.#openSelection = null;
    this.#openCheckpoint = null;
    if (this.#open.length > 0) {
      /** @type {Group} */
      const group = {
        changes: this.#open,
        beforeCursor,
        afterCursor: cursor,
        beforeSelection,
        afterSelection: selection,
      };
      this.#open = [];
      if (shares.length > 0) this.#shares.set(group, shares);
      this.#push(group, checkpoint);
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
    if (this.#open.length === 0) return;
    const open = this.#open;
    /** @type {[number, number][]} */
    const shares = [];
    this.#begins.forEach((token, at) => {
      const from = this.#from[at];
      if (from < open.length) {
        appendEdits(this.#kept[at], open, from);
        shares.push([token, from]);
      }
    });
    // Every outstanding begin now starts at the new step's start.
    this.#from.fill(0);
    this.#finishOpen(null, null, shares);
  }

  /**
   * Changes that undo the most recent step, or an empty step when exhausted.
   * @returns {Step}
   */
  undo() {
    return ownStep(this.#undo());
  }

  /**
   * `walk` sees the step's checkpoint before its changes apply, and only when
   * there is a step to walk. The step returned shares the history's records:
   * fine for an interpreter's walk, which only reads its edits and caret;
   * `undo` copies it for a host.
   * @param {Walk} [walk] @returns {Step}
   */
  #undo(walk) {
    this.#commitOpen();
    if (this.#at === 0) return emptyStep();
    const group = this.#groups[this.#at - 1];
    // The walk runs interpreter code, so it goes before anything here moves:
    // if it throws, the history still matches the buffer.
    if (walk) this.#walk(group, walk);
    this.#openSelection = null;
    this.#at -= 1;
    for (const [token, from] of this.#shares.get(group) ?? []) {
      const at = this.#begins.indexOf(token);
      if (at >= 0) this.#kept[at].length -= group.changes.length - from;
    }
    // Reverse order: a group applied c1, c2, c3 is undone by inv(c3), inv(c2),
    // inv(c1).
    const changes = group.changes.map(invertChange).reverse();
    for (const change of changes) {
      // Frozen like the recorded edits: either direction's edit effects are
      // read-only records.
      Object.freeze(change.edit);
      this.#buffer.apply(change);
    }
    return { changes, cursor: group.beforeCursor, selection: group.beforeSelection };
  }

  /**
   * Changes that reapply the most recently undone step.
   * @returns {Step}
   */
  redo() {
    return ownStep(this.#redo());
  }

  /** As `#undo`, sharing the history's records. @param {Walk} [walk] @returns {Step} */
  #redo(walk) {
    // No #commitOpen: recording a change discards the redo tail, so while an
    // open group holds changes there is nothing to redo, and an exhausted redo
    // must not split the group.
    if (this.#at >= this.#groups.length) return emptyStep();
    const group = this.#groups[this.#at];
    // As in #undo, before anything moves.
    if (walk) this.#walk(group, walk);
    this.#openSelection = null;
    for (const [token, from] of this.#shares.get(group) ?? []) {
      const at = this.#begins.indexOf(token);
      if (at >= 0) appendEdits(this.#kept[at], group.changes, from);
    }
    this.#at += 1;
    for (const change of group.changes) this.#buffer.apply(change);
    return { changes: group.changes, cursor: group.afterCursor, selection: group.afterSelection };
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
    this.#trim();
  }

  /**
   * Keep at most `limit` steps, applied and undone together, discarding the
   * excess immediately: the oldest applied steps first, then the far end of
   * the redo tail. Each undone step redoes onto the one before it, so the
   * redo tail is cut from its far end and never loses a step a kept one
   * needs. Mirrors Rust's `LinearHistory::set_limit`. Throws a `RangeError`,
   * changing nothing, unless `limit` is null or a nonnegative safe integer.
   * @param {number | null} limit
   */
  setLimit(limit) {
    if (limit !== null && !(Number.isSafeInteger(limit) && limit >= 0)) {
      throw new RangeError(`undo limit must be null or a nonnegative integer, not ${String(limit)}`);
    }
    this.#limit = limit;
    this.#trim();
  }

  #trim() {
    if (this.#limit === null || this.#groups.length <= this.#limit) return;
    const excess = this.#groups.length - this.#limit;
    const applied = Math.min(excess, this.#at);
    this.#groups.length -= excess - applied;
    if (applied > 0) this.#base = this.#tokenOf(this.#groups[applied - 1].changes);
    this.#groups.splice(0, applied);
    this.#at -= applied;
  }
}

/** A fresh empty step, for an exhausted undo or redo: like any step, the caller's own. @returns {Step} */
function emptyStep() {
  return { changes: [], cursor: null, selection: null };
}

/**
 * Append the edits of `changes[from..]` to `target` one by one: spreading
 * them into `push` passes each as an argument, and one open group can hold
 * more changes than an engine takes arguments.
 * @param {Edit[]} target
 * @param {readonly Change[]} changes
 * @param {number} from
 */
function appendEdits(target, changes, from) {
  for (let i = from; i < changes.length; i += 1) target.push(changes[i].edit);
}

/** @param {import('./buffer.js').Edit} edit */
function freezeEdit(edit) {
  Object.freeze(edit.startPoint);
  Object.freeze(edit.oldEndPoint);
  Object.freeze(edit.newEndPoint);
  Object.freeze(edit);
}

/**
 * A selection the history keeps: its own, so the caller that offered it
 * cannot change a step afterwards, and frozen, since inspection hands it out.
 * @param {Selection | null} selection
 * @returns {Readonly<Selection> | null}
 */
function ownSelection(selection) {
  if (selection === null) return null;
  // Each field read once, and checked, before the history keeps it.
  const { anchor, cursor } = selection;
  checkOffset(anchor);
  checkOffset(cursor);
  return Object.freeze({ anchor, cursor });
}

/**
 * Throw a `RangeError` unless `value` is a nonnegative safe integer: a caret
 * the history hands back must be one. One past the buffer is the caller's to
 * clamp when it is restored, as Rust's `usize` allows.
 * @param {number} value
 */
function checkOffset(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`a caret must be a nonnegative integer, not ${String(value)}`);
  }
}

/**
 * The host's copy of a walked step, sharing nothing writable with the
 * history. Only the public walk pays for it: an interpreter's private walk
 * reads the step and drops it.
 * @param {Step} step
 * @returns {Step}
 */
function ownStep({ changes, cursor, selection }) {
  return {
    changes: changes.map(detach),
    cursor,
    selection: selection === null ? null : { anchor: selection.anchor, cursor: selection.cursor },
  };
}

/**
 * A copy of `change` that shares nothing writable with the history: the
 * arrays are copied, and the edit is frozen.
 * Copying the bytes costs no more than applying them did.
 * @param {Change} change
 * @returns {Change}
 */
function detach(change) {
  return {
    ...change,
    removedBytes: change.removedBytes.slice(),
    insertedBytes: change.insertedBytes.slice(),
    insertedRows: change.insertedRows.slice(),
  };
}
