// The editing surface: the document an interpreter edits, and the transactions
// that change it.
//
// An input interpreter (vi today) decides what a key means; the surface owns
// what every interpreter shares. Here that is the document with its history,
// the undo groups bracketing each change, and the preparation of a host's
// batch of edits: validation, trimming and where `cursorAfter` puts the caret.
// Mirrors Rust's `surface.rs`.

import { Document } from './document.js';
import { shift, encode } from './buffer.js';
import { commonEnds, decodeMiddle, utf8Length } from './diff.js';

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
  constructor(kind, message, fields) {
    super(message);
    this.name = 'EditError';
    this.kind = kind;
    this.edit = fields.edit;
    this.len = fields.len;
    this.at = fields.at;
    this.first = fields.first;
    this.second = fields.second;
    this.index = fields.index;
    this.count = fields.count;
  }
}

/**
 * Carry a caret-like position through `edit` so it stays on its character: an
 * insertion exactly at it goes before it, unlike `shift`.
 * @param {Edit} edit
 * @param {number} at
 * @returns {number}
 */
export function stayOnChar(edit, at) {
  return edit.startByte === edit.oldEndByte && at === edit.startByte
    ? edit.newEndByte
    : shift(edit, at);
}

/**
 * Where edit `index`'s text ends once the whole batch is applied, given the
 * batch's order by start. Edits before it in that order shift it by their
 * change in length; edits after it cannot reach it.
 * @param {readonly TextEdit[]} edits
 * @param {number[]} order
 * @param {number} index
 * @returns {number}
 */
function endAfterEdits(edits, order, index) {
  let end = edits[index].from + utf8Length(edits[index].text);
  for (const earlier of order) {
    if (earlier === index) break;
    end += utf8Length(edits[earlier].text) - (edits[earlier].to - edits[earlier].from);
  }
  return end;
}

/** The document an interpreter edits, and the transactions that change it. */
export class Surface {
  /** @param {string} [text] */
  constructor(text = '') {
    this.doc = new Document(text);
  }

  /** @returns {import('./buffer.js').TextBuffer} */
  get buffer() {
    return this.doc.buffer;
  }

  // -- edits -----------------------------------------------------------

  /**
   * Replace `[start, end)` with `text`, recorded in the open undo group if
   * there is one.
   * @param {number} start
   * @param {number} end
   * @param {string} text
   * @returns {Edit}
   */
  replace(start, end, text) {
    return this.doc.replace(start, end, text);
  }

  /**
   * Replace the whole buffer, as an undo step of its own.
   * @param {string} text
   * @returns {Edit}
   */
  reset(text) {
    return this.doc.replace(0, this.buffer.length, text);
  }

  /**
   * Validate a host's batch and trim it to what it changes, without changing
   * anything. Throws an `EditError` if a range is malformed, ends before it
   * starts, reaches past the buffer, splits a character, or overlaps another,
   * or `cursorAfter` names no edit.
   * @param {readonly TextEdit[]} edits
   * @param {{ cursorAfter?: number, joinInsert?: boolean }} [options]
   * @returns {EditBatch}
   */
  prepare(edits, options = {}) {
    const order = this.#checkEdits(edits);
    const { cursorAfter, joinInsert = false } = options ?? {};
    let placed = null;
    if (cursorAfter !== undefined && cursorAfter !== null) {
      if (!Number.isSafeInteger(cursorAfter) || cursorAfter < 0 || cursorAfter >= edits.length) {
        throw new EditError(
          'NoSuchEdit',
          `no edit ${cursorAfter} to put the caret after (${edits.length} edits)`,
          { index: cursorAfter, count: edits.length },
        );
      }
      placed = endAfterEdits(edits, order, cursorAfter);
    }
    /** @type {TextEdit[]} */
    const changes = [];
    for (const index of order) {
      const change = this.#trimEdit(edits[index]);
      if (change !== null) changes.push(change);
    }
    return { changes, placed, joinInsert };
  }

  /**
   * Apply a prepared batch last to first, so every edit's offsets still hold
   * when it is applied, and carry `caret` through it so it stays on its
   * character. Returns the applied edits in the order applied, each in the
   * coordinates of the buffer it was applied to, and the carried caret.
   * @param {EditBatch} batch
   * @param {number} caret
   * @returns {{ edits: Edit[], caret: number }}
   */
  applyBatch(batch, caret) {
    /** @type {Edit[]} */
    const edits = [];
    for (let i = batch.changes.length - 1; i >= 0; i -= 1) {
      const { from, to, text } = batch.changes[i];
      const edit = this.doc.replace(from, to, text);
      caret = stayOnChar(edit, caret);
      edits.push(edit);
    }
    return { edits, caret };
  }

  /**
   * Validate outside edits before any of them is applied, and return their
   * indices ordered by start, ties in list order.
   * @param {readonly TextEdit[]} edits
   * @returns {number[]}
   */
  #checkEdits(edits) {
    if (!Array.isArray(edits)) {
      throw new EditError('Malformed', 'edits must be an array of { from, to, text }', { index: null });
    }
    const buf = this.buffer;
    const size = buf.length;
    for (let index = 0; index < edits.length; index += 1) {
      const edit = edits[index];
      if (edit === null || typeof edit !== 'object') {
        throw new EditError('Malformed', `edit ${index} is not { from, to, text }`, { index });
      }
      const { from, to, text } = edit;
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || typeof text !== 'string') {
        throw new EditError('Malformed', `edit ${from}..${to} needs two byte offsets and a string`, { index });
      }
      const range = { from, to };
      if (to < from) throw new EditError('Reversed', `edit ${from}..${to} ends before it starts`, { edit: range });
      if (to > size) {
        throw new EditError('PastEnd', `edit ${from}..${to} is past the end of the buffer (${size} bytes)`, {
          edit: range,
          len: size,
        });
      }
      for (const at of [from, to]) {
        if (at < size && (buf.byteAt(at) & 0xc0) === 0x80) {
          throw new EditError('SplitsChar', `edit ${from}..${to} splits a character at byte ${at}`, {
            edit: range,
            at,
          });
        }
      }
    }
    // `sort` is stable, which is what keeps same-start edits in list order.
    const order = edits.map((_, index) => index).sort((a, b) => edits[a].from - edits[b].from);
    for (let i = 1; i < order.length; i += 1) {
      const a = edits[order[i - 1]];
      const b = edits[order[i]];
      if (b.from < a.to) {
        throw new EditError('Overlap', `edits ${a.from}..${a.to} and ${b.from}..${b.to} overlap`, {
          first: { from: a.from, to: a.to },
          second: { from: b.from, to: b.to },
        });
      }
    }
    return order;
  }

  /**
   * The part of a validated edit that changes something, or `null` if it
   * changes nothing. Trimming only moves a start right and an end left, so
   * trimmed edits stay in order and cannot overlap.
   * @param {TextEdit} edit
   * @returns {TextEdit | null}
   */
  #trimEdit({ from, to, text }) {
    const bytes = encode(text);
    const [prefix, suffix] = commonEnds(this.buffer.slice(from, to), bytes);
    if (prefix + suffix === to - from && prefix + suffix === bytes.length) return null;
    const trimmed = prefix === 0 && suffix === 0 ? text : decodeMiddle(bytes, prefix, suffix);
    return { from: from + prefix, to: to - suffix, text: trimmed };
  }

  // -- history ---------------------------------------------------------

  /**
   * Open an undo group, or nest inside the open one. Undo puts the caret back
   * at `caret` when this is the outermost group.
   * @param {number} caret
   */
  beginGroup(caret) {
    this.doc.beginGroup(caret);
  }

  /**
   * Close the innermost undo group. Redo puts the caret at `caret` when this
   * closes the outermost one.
   * @param {number} caret
   */
  endGroup(caret) {
    this.doc.endGroup(caret);
  }

  /**
   * Undo the most recent step, committing what an open group holds first.
   * @returns {import('./document.js').Step}
   */
  undo() {
    return this.doc.undo();
  }

  /**
   * Redo the most recently undone step.
   * @returns {import('./document.js').Step}
   */
  redo() {
    return this.doc.redo();
  }
}
