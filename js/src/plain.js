// The non-modal input interpreter (`Plain`): VS Code-style editing primitives.
//
// Mirrors Rust's `plain.rs`.

import * as C from './command.js';
import * as M from './motion.js';
import { BLANK, classOf } from './unicode.js';
import { checkedText, shift } from './buffer.js';
import { assertByteOffset, beginGroupAt, caretOf, clampAnchor, endGroupAt, holdsGroup, indentGrowth, placeSurface, renderIndent, rowIndent, surfaceOf, walkWithSelection } from './surface.js';
import { MAX_REPEATED } from './vi.js';
import { checkedName } from './input-key.js';

/** @typedef {import('./buffer.js').TextBuffer} TextBuffer */
/** @typedef {import('./buffer.js').Edit} Edit */
/** @typedef {import('./editor.js').Effect} Effect */
/** @typedef {import('./surface.js').Surface} Surface */
/** @typedef {import('./surface.js').HostView} HostView */
/** @typedef {import('./surface.js').EditBatch} EditBatch */
/** @typedef {import('./input-key.js').InputKey} InputKey */

/**
 * One primitive operation of `Plain`.
 * @typedef {
 *   | { op: 'moveLeft', extend: boolean }
 *   | { op: 'moveRight', extend: boolean }
 *   | { op: 'moveUp', extend: boolean }
 *   | { op: 'moveDown', extend: boolean }
 *   | { op: 'moveWordLeft', extend: boolean }
 *   | { op: 'moveWordRight', extend: boolean }
 *   | { op: 'moveRowStart', extend: boolean }
 *   | { op: 'moveRowEnd', extend: boolean }
 *   | { op: 'moveDocStart', extend: boolean }
 *   | { op: 'moveDocEnd', extend: boolean }
 *   | { op: 'pageUp', extend: boolean }
 *   | { op: 'pageDown', extend: boolean }
 *   | { op: 'selectAll' }
 *   | { op: 'select', anchor: number, cursor: number }
 *   | { op: 'insertText', text: string }
 *   | { op: 'commitText', text: string }
 *   | { op: 'cut' }
 *   | { op: 'insertNewline' }
 *   | { op: 'deleteBack' }
 *   | { op: 'deleteForward' }
 *   | { op: 'deleteWordBack' }
 *   | { op: 'deleteWordForward' }
 *   | { op: 'indent' }
 *   | { op: 'dedent' }
 *   | { op: 'breakGroup' }
 *   | { op: 'undo' }
 *   | { op: 'redo' }
 * } PlainOp
 */

/** @typedef {'typing' | 'backspace' | 'delete' | 'wordBackspace' | 'wordDelete' | 'atomic'} EditKind */

/**
 * The active selection on `surface` as a non-empty half-open byte range, or
 * `null` when collapsed.
 * @param {Surface} surface
 * @returns {[number, number] | null}
 */
export function plainSelection(surface) {
  const anchor = plainAnchor(surface);
  if (anchor === null) return null;
  return [Math.min(anchor, surface.cursor), Math.max(anchor, surface.cursor)];
}

/**
 * The selection's fixed end on `surface`, or `null` when collapsed.
 * @param {Surface} surface
 * @returns {number | null}
 */
export function plainAnchor(surface) {
  return surface.anchor !== null && surface.anchor !== surface.cursor ? surface.anchor : null;
}

/**
 * Whether `key` has a Plain binding in `surface`'s selection state.
 * @param {Surface} surface
 * @param {InputKey} key
 */
export function plainClaimsKey(surface, key) {
  return binding(key, plainSelection(surface) !== null) !== null;
}

/**
 * The editor's door into a Plain, package-private: the `Input` it drives,
 * and Plain's own operations on the editor's surface. Nothing else reaches
 * them, so a Plain is driven only by the editor it is installed in, as in
 * Rust, where they are crate-private.
 * @type {(plain: Plain) => import('./input.js').Input}
 */
export let plainDriver;
/** @type {(plain: Plain, surface: Surface, action: PlainOp) => Effect[]} */
export let performPlain;
/** @type {(plain: Plain, surface: Surface) => number | null} */
export let plainUndoGroupId;

/**
 * Non-modal editing interpreter. Install it in an editor with
 * `Editor.withInput(text, new Plain())` or `Editor.plain(text)`, and drive
 * it through the editor.
 */
export class Plain {
  /**
   * The undo group Plain is extending, with Plain's begin of it, checked
   * before every use: once a host has ended that begin, the group is no
   * longer Plain's. See `#forgetEnded`.
   * @type {{ kind: EditKind, id: number, cursor: number, anchor: number | null, token: number } | null}
   */
  #openGroup = null;
  /**
   * The group Plain opens around a host batch or reset, from the hook before
   * it to the hook after.
   * @type {number | null}
   */
  #bracket = null;
  #nextGroupId = 0;

  /** @type {import('./input.js').Input} */
  #driver = {
    handleInput: (surface, key) => this.#handleInput(surface, key),
    // A subclass may relabel the status, which only a host displays. The
    // geometry is the built-in policy, not the overridable methods: the editor
    // asks for it inside the group a host batch opens, where a throwing
    // override would strand that group.
    status: () => this.status(),
    bound: () => M.PAST_END,
    eofIncludesCr: () => true,
    attach: () => this.#install(),
    beforeHostEdit: (view, batch) => this.#beforeHostEdit(view, batch),
    afterHostEdit: (view) => this.#afterHostEdit(view),
    beforeReset: (view) => this.#beforeReset(view),
    afterReset: (view) => this.#afterReset(view),
    onJump: (view, before, after) => this.#onJump(view, before, after),
  };

  static {
    plainDriver = (plain) => plain.#driver;
    performPlain = (plain, surface, action) => plain.#perform(surface, action);
    plainUndoGroupId = (plain, surface) => {
      const group = plain.#openGroup;
      return group !== null && holdsGroup(surface, group.token) ? group.id : null;
    };
  }

  /**
   * Run one primitive operation on `surface`.
   * @param {Surface} surface
   * @param {PlainOp} action
   * @returns {Effect[]}
   */
  #perform(surface, action) {
    const op = action.op;
    switch (op) {
      case 'moveLeft':
        this.#moveLeft(surface, action.extend);
        return [];
      case 'moveRight':
        this.#moveRight(surface, action.extend);
        return [];
      case 'moveUp':
        this.#moveUp(surface, action.extend);
        return [];
      case 'moveDown':
        this.#moveDown(surface, action.extend);
        return [];
      case 'moveWordLeft':
        this.#moveWordLeft(surface, action.extend);
        return [];
      case 'moveWordRight':
        this.#moveWordRight(surface, action.extend);
        return [];
      case 'moveRowStart':
        this.#moveRowStart(surface, action.extend);
        return [];
      case 'moveRowEnd':
        this.#moveRowEnd(surface, action.extend);
        return [];
      case 'moveDocStart':
        this.#moveDocStart(surface, action.extend);
        return [];
      case 'moveDocEnd':
        this.#moveDocEnd(surface, action.extend);
        return [];
      case 'pageUp':
        return this.#pageUp(surface, action.extend);
      case 'pageDown':
        return this.#pageDown(surface, action.extend);
      case 'selectAll':
        this.#selectAll(surface);
        return [];
      case 'select':
        this.#select(surface, action.anchor, action.cursor);
        return [];
      case 'insertText':
        return this.#insertText(surface, checkedText(action.text));
      case 'commitText':
        return this.#commitText(surface, checkedText(action.text));
      case 'cut':
        return this.#cut(surface);
      case 'insertNewline':
        return this.#insertNewline(surface);
      case 'deleteBack':
        return this.#deleteBack(surface);
      case 'deleteForward':
        return this.#deleteForward(surface);
      case 'deleteWordBack':
        return this.#deleteWordBack(surface);
      case 'deleteWordForward':
        return this.#deleteWordForward(surface);
      case 'indent':
        return this.#indent(surface);
      case 'dedent':
        return this.#dedent(surface);
      case 'breakGroup':
        this.#breakGroup(surface);
        return [];
      case 'undo':
        return this.#undo(surface);
      case 'redo':
        return this.#redo(surface);
      default:
        throw new Error(`unknown plain op: ${String(op)}`);
    }
  }

  // -- movement --------------------------------------------------------

  /**
   * Move one grapheme left, crossing row ends (LF and CRLF). Without `extend`,
   * an active selection collapses to its start without stepping.
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveLeft(surface, extend = false) {
    if (!extend) {
      const sel = plainSelection(surface);
      if (sel !== null) {
        this.#moveTo(surface, sel[0], false, null);
        return;
      }
    }
    this.#moveTo(surface, graphemeLeftAcross(surface.buffer, surface.cursor), extend, null);
  }

  /**
   * Move one grapheme right, crossing row ends (LF and CRLF). Without `extend`,
   * an active selection collapses to its end without stepping.
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveRight(surface, extend = false) {
    if (!extend) {
      const sel = plainSelection(surface);
      if (sel !== null) {
        this.#moveTo(surface, sel[1], false, null);
        return;
      }
    }
    this.#moveTo(surface, graphemeRightAcross(surface.buffer, surface.cursor), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveUp(surface, extend = false) {
    this.#moveVertical(surface, -1, extend);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveDown(surface, extend = false) {
    this.#moveVertical(surface, 1, extend);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveWordLeft(surface, extend = false) {
    this.#moveTo(surface, wordLeft(surface.buffer, surface.cursor), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveWordRight(surface, extend = false) {
    this.#moveTo(surface, wordRight(surface.buffer, surface.cursor), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveRowStart(surface, extend = false) {
    const row = surface.buffer.rowOf(surface.cursor);
    this.#moveTo(surface, surface.buffer.rowStart(row), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveRowEnd(surface, extend = false) {
    const row = surface.buffer.rowOf(surface.cursor);
    this.#moveTo(surface, plainRowEnd(surface.buffer, row), extend, M.STICKY_END);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveDocStart(surface, extend = false) {
    this.#moveTo(surface, 0, extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  #moveDocEnd(surface, extend = false) {
    this.#moveTo(surface, surface.buffer.length, extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   * @returns {Effect[]}
   */
  #pageUp(surface, extend = false) {
    if (surface.viewport.height !== 0) {
      const rows = Math.max(surface.viewport.height - 2, 1);
      this.#moveVertical(surface, -rows, extend);
    }
    return [{ type: 'scroll', scroll: C.PAGE_UP }];
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   * @returns {Effect[]}
   */
  #pageDown(surface, extend = false) {
    if (surface.viewport.height !== 0) {
      const rows = Math.max(surface.viewport.height - 2, 1);
      this.#moveVertical(surface, rows, extend);
    }
    return [{ type: 'scroll', scroll: C.PAGE_DOWN }];
  }

  /** @param {Surface} surface */
  #selectAll(surface) {
    const end = surface.buffer.length;
    const { cursor, anchor } = surface;
    placePlain(surface, end);
    caretOf(surface).anchor = end > 0 ? 0 : null;
    if (cursor !== surface.cursor || anchor !== surface.anchor) this.#breakGroup(surface);
  }

  /**
   * Set the directed selection from host byte offsets, such as a pointer's
   * press and its current position. Each end is clamped to the buffer and
   * moved back to a grapheme boundary, so it never splits a character or a
   * CRLF. Equal ends collapse to a caret. Invalid byte offsets throw before
   * changing the caret, selection or history.
   * @param {Surface} surface
   * @param {number} anchor
   * @param {number} cursor
   */
  #select(surface, anchor, cursor) {
    assertByteOffset(anchor);
    const before = { cursor: surface.cursor, anchor: surface.anchor };
    surface.placeSelection(anchor, cursor, M.PAST_END, true);
    if (before.cursor !== surface.cursor || before.anchor !== surface.anchor) this.#breakGroup(surface);
  }

  /**
   * @param {Surface} surface
   * @param {number} delta
   * @param {boolean} extend
   */
  #moveVertical(surface, delta, extend) {
    const buf = surface.buffer;
    let base = surface.cursor;
    let sticky = surface.sticky;
    if (!extend) {
      const sel = plainSelection(surface);
      if (sel !== null) {
        base = delta < 0 ? sel[0] : sel[1];
        sticky = plainGraphemeCol(buf, base);
      }
    }
    const row = buf.rowOf(base);
    const lastRow = buf.rowCount - 1;
    let target;
    /** @type {number | null} */
    let stickyOverride;
    if (delta < 0) {
      if (row === 0) {
        target = 0;
        stickyOverride = null;
      } else {
        const targetRow = Math.max(row + delta, 0);
        target = plainByteAtCol(buf, targetRow, sticky);
        stickyOverride = sticky;
      }
    } else if (row === lastRow) {
      target = plainRowEnd(buf, lastRow);
      stickyOverride = null;
    } else {
      const targetRow = Math.min(row + delta, lastRow);
      target = plainByteAtCol(buf, targetRow, sticky);
      stickyOverride = sticky;
    }
    this.#moveTo(surface, target, extend, stickyOverride);
  }

  /**
   * @param {Surface} surface
   * @param {number} target
   * @param {boolean} extend
   * @param {number | null} sticky
   */
  #moveTo(surface, target, extend, sticky) {
    const at = caretOf(surface);
    const { cursor, anchor } = at;
    at.anchor = extend && (anchor ?? cursor) !== target ? anchor ?? cursor : null;
    at.cursor = target;
    at.sticky = sticky ?? plainGraphemeCol(surface.buffer, target);
    if (cursor !== at.cursor || anchor !== at.anchor) this.#breakGroup(surface);
  }

  // -- edits -----------------------------------------------------------

  /**
   * @param {Surface} surface
   * @param {string} text
   * @returns {Effect[]}
   */
  #insertText(surface, text) {
    return this.#insert(surface, text, 'typing');
  }

  /**
   * Apply a clipboard or IME commit as a single, isolated step.
   * @param {Surface} surface
   * @param {string} text
   * @returns {Effect[]}
   */
  #commitText(surface, text) {
    this.#breakGroup(surface);
    return this.#insert(surface, text, 'atomic');
  }

  /**
   * @param {Surface} surface
   * @param {string} text
   * @param {EditKind} kind
   * @returns {Effect[]}
   */
  #insert(surface, text, kind) {
    if (text.length === 0) return [];
    const sel = plainSelection(surface);
    const start = sel === null ? surface.cursor : sel[0];
    const end = sel === null ? surface.cursor : sel[1];
    return this.#replaceAndCollapse(surface, start, end, text, kind);
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #insertNewline(surface) {
    const sel = plainSelection(surface);
    const start = sel === null ? surface.cursor : sel[0];
    const end = sel === null ? surface.cursor : sel[1];
    const indent = leadingWhitespace(surface.buffer, start);
    return this.#replaceAndCollapse(surface, start, end, `\n${indent}`, 'atomic');
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #deleteBack(surface) {
    const sel = plainSelection(surface);
    if (sel !== null) return this.#replaceAndCollapse(surface, sel[0], sel[1], '', 'backspace');
    const start = graphemeLeftAcross(surface.buffer, surface.cursor);
    if (start === surface.cursor) return [];
    return this.#replaceAndCollapse(surface, start, surface.cursor, '', 'backspace');
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #deleteForward(surface) {
    const sel = plainSelection(surface);
    if (sel !== null) return this.#replaceAndCollapse(surface, sel[0], sel[1], '', 'delete');
    const end = graphemeRightAcross(surface.buffer, surface.cursor);
    if (end === surface.cursor) return [];
    return this.#replaceAndCollapse(surface, surface.cursor, end, '', 'delete');
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #deleteWordBack(surface) {
    const sel = plainSelection(surface);
    if (sel !== null) return this.#replaceAndCollapse(surface, sel[0], sel[1], '', 'wordBackspace');
    const start = wordLeft(surface.buffer, surface.cursor);
    if (start === surface.cursor) return [];
    return this.#replaceAndCollapse(surface, start, surface.cursor, '', 'wordBackspace');
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #deleteWordForward(surface) {
    const sel = plainSelection(surface);
    if (sel !== null) return this.#replaceAndCollapse(surface, sel[0], sel[1], '', 'wordDelete');
    const end = wordRight(surface.buffer, surface.cursor);
    if (end === surface.cursor) return [];
    return this.#replaceAndCollapse(surface, surface.cursor, end, '', 'wordDelete');
  }

  /**
   * Cut the selection after the host has put its text on the clipboard.
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #cut(surface) {
    this.#breakGroup(surface);
    const sel = plainSelection(surface);
    return sel === null ? [] : this.#replaceAndCollapse(surface, sel[0], sel[1], '', 'atomic');
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #indent(surface) {
    const sel = plainSelection(surface);
    if (sel === null) {
      return this.#insert(surface, tabInsertion(surface.buffer, surface.cursor, surface.indent), 'atomic');
    }
    if (surface.indent.shiftWidth === 0) return [];
    const [first, last] = coveredRows(surface.buffer, sel[0], sel[1]);
    return this.#shiftRows(surface, first, last, true);
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #dedent(surface) {
    if (surface.indent.shiftWidth === 0) return [];
    const sel = plainSelection(surface);
    const [first, last] =
      sel !== null
        ? coveredRows(surface.buffer, sel[0], sel[1])
        : (() => {
            const row = surface.buffer.rowOf(surface.cursor);
            return [row, row];
          })();
    return this.#shiftRows(surface, first, last, false);
  }

  /**
   * @param {Surface} surface
   * @param {number} first
   * @param {number} last
   * @param {boolean} right
   * @returns {Effect[]}
   */
  #shiftRows(surface, first, last, right) {
    const indent = surface.indent;
    const buf = surface.buffer;
    /** @type {{ start: number, end: number, width: number }[]} */
    const rows = [];
    let growth = 0;
    for (let row = last; row >= first; row -= 1) {
      const shifted = rowIndent(buf, row, indent, right, 1);
      if (shifted === null) continue;
      rows.push(shifted);
      growth += indentGrowth(shifted, indent);
    }
    // Weighed before anything is rendered: a wide tab stop makes even a left
    // shift render each tab as that many spaces, past what a string can hold.
    // Past vi's limit on what one keystroke may add, the shift does nothing.
    if (growth > MAX_REPEATED) return [];
    /** @type {{ start: number, end: number, text: string }[]} */
    const edits = [];
    for (const shifted of rows) {
      const change = renderIndent(buf, shifted, indent);
      if (change !== null) edits.push(change);
    }
    if (edits.length === 0) return [];
    this.#ensureGroup(surface, 'atomic');
    let anchor = plainAnchor(surface);
    let cursor = surface.cursor;
    /** @type {Effect[]} */
    const effects = [];
    for (const { start, end, text } of edits) {
      const edit = surface.replace(start, end, text);
      cursor = shift(edit, cursor);
      if (anchor !== null) anchor = shift(edit, anchor);
      effects.push({ type: 'edit', edit });
    }
    placePlain(surface, cursor);
    caretOf(surface).anchor = anchor;
    clampAnchor(surface, M.PAST_END, true);
    this.#noteGroupEnd(surface);
    return effects;
  }

  // -- history ---------------------------------------------------------

  /**
   * Close the open undo group, recording the saved post-edit caret and
   * selection as its redo checkpoint.
   * @param {Surface} surface
   */
  #breakGroup(surface) {
    this.#forgetEnded(surface);
    if (this.#openGroup !== null) {
      const { cursor, anchor, token } = this.#openGroup;
      this.#openGroup = null;
      endGroupAt(surface, token, cursor, anchor);
    }
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #undo(surface) {
    this.#breakGroup(surface);
    return editEffects(walkWithSelection(surface, 'undo', M.PAST_END, true));
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  #redo(surface) {
    this.#breakGroup(surface);
    return editEffects(walkWithSelection(surface, 'redo', M.PAST_END, true));
  }

  /**
   * @param {Surface} surface
   * @param {number} start
   * @param {number} end
   * @param {string} text
   * @param {EditKind} kind
   * @returns {Effect[]}
   */
  #replaceAndCollapse(surface, start, end, text, kind) {
    if (end > start && surface.buffer.textIn(start, end) === text) {
      this.#moveTo(surface, end, false, null);
      return [];
    }
    this.#ensureGroup(surface, kind);
    const edit = surface.replace(start, end, text);
    let caret = edit.newEndByte;
    const clusterStart = clampPlain(surface.buffer, caret);
    if (text !== '' && clusterStart < caret) {
      // A combining mark can leave the edit end inside the new cluster.
      // Keep typing after the inserted text.
      caret = graphemeRightAcross(surface.buffer, clusterStart);
    }
    caretOf(surface).anchor = null;
    placePlain(surface, caret);
    this.#noteGroupEnd(surface);
    return [{ type: 'edit', edit }];
  }

  /**
   * @param {Surface} surface
   * @param {EditKind} kind
   */
  #ensureGroup(surface, kind) {
    this.#forgetEnded(surface);
    if (this.#openGroup?.kind === kind) return;
    this.#breakGroup(surface);
    const anchor = plainAnchor(surface);
    const token = beginGroupAt(surface, surface.cursor, anchor);
    this.#openGroup = { kind, id: ++this.#nextGroupId, cursor: surface.cursor, anchor, token };
  }

  /**
   * Forget a group whose begin a host has ended: the group, or the level
   * Plain had in it, is no longer Plain's to close. Every operation that
   * edits or groups reaches this before changing anything.
   * @param {Surface} surface
   */
  #forgetEnded(surface) {
    if (this.#openGroup !== null && !holdsGroup(surface, this.#openGroup.token)) this.#openGroup = null;
  }

  /**
   * Plain's state about a document is its open group and its bracket around
   * a host change; an editor that installs it starts with neither.
   */
  #install() {
    this.#openGroup = null;
    this.#bracket = null;
  }

  /** @param {Surface} surface */
  #noteGroupEnd(surface) {
    const group = this.#openGroup;
    if (group === null) throw new Error('Plain edit has no open group');
    group.cursor = surface.cursor;
    group.anchor = plainAnchor(surface);
    if (group.kind === 'atomic') this.#breakGroup(surface);
  }

  // -- Input interface -------------------------------------------------

  /**
   * @param {Surface} surface
   * @param {InputKey} key
   * @returns {Effect[]}
   */
  #handleInput(surface, key) {
    const action = binding(key, plainSelection(surface) !== null);
    return action === null ? [] : this.#perform(surface, action);
  }

  /**
   * What a host shows of Plain's state. A subclass may override it to relabel
   * the status `Editor.status()` reports.
   * @returns {import('./input.js').Status}
   */
  status() {
    return { name: 'plain' };
  }

  /**
   * Where a host may place the caret: always past a row's end. Reports the
   * policy; overriding it changes what this returns, not what the editor uses.
   * @returns {number}
   */
  bound() {
    return M.PAST_END;
  }

  /** Whether a final CR belongs to the last row; reports the policy, as `bound` does. @returns {boolean} */
  eofIncludesCr() {
    return true;
  }

  /**
   * @param {HostView} view
   * @param {Readonly<EditBatch>} batch
   */
  #beforeHostEdit(view, batch) {
    const surface = surfaceOf(view);
    this.#breakGroup(surface);
    if (batch.changes.length === 0) return;
    // Enclose the caret-only batch group with Plain's selection checkpoints.
    this.#bracket = beginGroupAt(surface, surface.cursor, plainAnchor(surface));
  }

  /** @param {HostView} view */
  #afterHostEdit(view) {
    if (this.#bracket === null) return;
    const surface = surfaceOf(view);
    endGroupAt(surface, this.#bracket, surface.cursor, plainAnchor(surface));
    this.#bracket = null;
  }

  /** @param {HostView} view */
  #beforeReset(view) {
    const surface = surfaceOf(view);
    this.#breakGroup(surface);
    this.#bracket = beginGroupAt(surface, surface.cursor, plainAnchor(surface));
  }

  /** @param {HostView} view */
  #afterReset(view) {
    if (this.#bracket === null) return;
    const surface = surfaceOf(view);
    endGroupAt(surface, this.#bracket, surface.cursor, null);
    this.#bracket = null;
  }

  /**
   * @param {HostView} view
   * @param {number} before
   * @param {number} after
   */
  #onJump(view, before, after) {
    if (before !== after) this.#breakGroup(surfaceOf(view));
  }
}

// ---------------------------------------------------------------------------
// key bindings
// ---------------------------------------------------------------------------

/**
 * @typedef {'exact' | 'extend' | 'any'} ShiftRule
 * @typedef {{
 *   readonly key: InputKey,
 *   readonly shift: ShiftRule,
 *   readonly selectedOnly: boolean,
 *   readonly op: (extend: boolean) => PlainOp,
 * }} PlainBindingSpec
 */

/**
 * @param {string} key
 * @param {{ ctrl?: boolean, alt?: boolean, shift?: boolean, meta?: boolean }} mods
 * @param {ShiftRule} shift
 * @param {boolean} selectedOnly
 * @param {(extend: boolean) => PlainOp} op
 * @returns {PlainBindingSpec}
 */
const plainSpec = (key, { ctrl = false, alt = false, shift: shifted = false, meta = false }, shift, selectedOnly, op) =>
  Object.freeze({
    key: Object.freeze({ key, ctrl, alt, shift: shifted, meta }),
    shift,
    selectedOnly,
    op,
  });

/**
 * Plain's key bindings in display order. Both key dispatch and `plainHelp`
 * read this table so they cannot disagree.
 * @type {readonly PlainBindingSpec[]}
 */
const PLAIN_BINDINGS = Object.freeze([
  plainSpec('Left', {}, 'extend', false, (extend) => ({ op: 'moveLeft', extend })),
  plainSpec('Right', {}, 'extend', false, (extend) => ({ op: 'moveRight', extend })),
  plainSpec('Up', {}, 'extend', false, (extend) => ({ op: 'moveUp', extend })),
  plainSpec('Down', {}, 'extend', false, (extend) => ({ op: 'moveDown', extend })),
  plainSpec('Left', { ctrl: true }, 'extend', false, (extend) => ({ op: 'moveWordLeft', extend })),
  plainSpec('Right', { ctrl: true }, 'extend', false, (extend) => ({ op: 'moveWordRight', extend })),
  plainSpec('Home', {}, 'extend', false, (extend) => ({ op: 'moveRowStart', extend })),
  plainSpec('End', {}, 'extend', false, (extend) => ({ op: 'moveRowEnd', extend })),
  plainSpec('Home', { ctrl: true }, 'extend', false, (extend) => ({ op: 'moveDocStart', extend })),
  plainSpec('End', { ctrl: true }, 'extend', false, (extend) => ({ op: 'moveDocEnd', extend })),
  plainSpec('PageUp', {}, 'extend', false, (extend) => ({ op: 'pageUp', extend })),
  plainSpec('PageDown', {}, 'extend', false, (extend) => ({ op: 'pageDown', extend })),
  plainSpec('a', { ctrl: true }, 'exact', false, () => ({ op: 'selectAll' })),
  plainSpec('a', { meta: true }, 'exact', false, () => ({ op: 'selectAll' })),
  plainSpec('Backspace', {}, 'exact', false, () => ({ op: 'deleteBack' })),
  plainSpec('Delete', {}, 'exact', false, () => ({ op: 'deleteForward' })),
  plainSpec('Backspace', { ctrl: true }, 'exact', false, () => ({ op: 'deleteWordBack' })),
  plainSpec('Delete', { ctrl: true }, 'exact', false, () => ({ op: 'deleteWordForward' })),
  plainSpec('Tab', {}, 'exact', true, () => ({ op: 'indent' })),
  plainSpec('Tab', { shift: true }, 'exact', true, () => ({ op: 'dedent' })),
  plainSpec('Enter', {}, 'any', false, () => ({ op: 'insertNewline' })),
  plainSpec('z', { ctrl: true }, 'exact', false, () => ({ op: 'undo' })),
  plainSpec('z', { meta: true }, 'exact', false, () => ({ op: 'undo' })),
  plainSpec('z', { ctrl: true, shift: true }, 'exact', false, () => ({ op: 'redo' })),
  plainSpec('z', { meta: true, shift: true }, 'exact', false, () => ({ op: 'redo' })),
  plainSpec('y', { ctrl: true }, 'exact', false, () => ({ op: 'redo' })),
]);

/**
 * Package-private access to Plain's binding table for `plainHelp`.
 * @returns {readonly PlainBindingSpec[]}
 */
export function plainBindings() {
  return PLAIN_BINDINGS;
}

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

/**
 * @param {InputKey} input
 * @param {boolean} selected
 * @returns {PlainOp | null}
 */
function binding({ key, ctrl, meta, alt, shift: extend }, selected) {
  checkedName(key);
  if (alt || (ctrl && meta)) return null;
  const asciiLetter = /^[a-zA-Z]$/.test(key);
  if (!ctrl && !meta) {
    // Match Rust char::is_control and reject lone UTF-16 surrogates.
    if (/^[^\p{Cc}\p{Cs}]$/u.test(key)) return { op: 'insertText', text: key };
  }
  const normalized = asciiLetter ? key.toLowerCase() : key;
  for (const spec of PLAIN_BINDINGS) {
    if (spec.selectedOnly && !selected) continue;
    if (spec.key.key !== normalized || spec.key.ctrl !== ctrl || spec.key.meta !== meta) continue;
    if (spec.shift === 'exact' && spec.key.shift !== extend) continue;
    return spec.op(extend);
  }
  return null;
}

/**
 * @param {TextBuffer} buf
 * @param {number} row
 * @returns {number}
 */
function plainRowEnd(buf, row) {
  return M.rowEnd(buf, row, true);
}

/**
 * @param {TextBuffer} buf
 * @param {number} row
 * @returns {number[]}
 */
function plainBoundaries(buf, row) {
  return M.boundaries(buf, row, true);
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @returns {number}
 */
function plainGraphemeCol(buf, byte) {
  return M.graphemeCol(buf, byte, true);
}

/**
 * @param {TextBuffer} buf
 * @param {number} row
 * @param {number} col
 * @returns {number}
 */
function plainByteAtCol(buf, row, col) {
  return M.byteAtCol(buf, row, col, M.PAST_END, true);
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @returns {number}
 */
function clampPlain(buf, byte) {
  return M.clamp(buf, byte, M.PAST_END, true);
}

/**
 * @param {Surface} surface
 * @param {number} byte
 */
function placePlain(surface, byte) {
  placeSurface(surface, byte, M.PAST_END, true);
}

/**
 * @param {readonly Edit[]} edits
 * @returns {Effect[]}
 */
function editEffects(edits) {
  return edits.map((edit) => ({ type: 'edit', edit }));
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @returns {number}
 */
function graphemeLeftAcross(buf, byte) {
  const row = buf.rowOf(byte);
  const start = buf.rowStart(row);
  if (byte <= start) {
    return row === 0 ? 0 : plainRowEnd(buf, row - 1);
  }
  return plainByteAtCol(buf, row, Math.max(plainGraphemeCol(buf, byte) - 1, 0));
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @returns {number}
 */
function graphemeRightAcross(buf, byte) {
  const row = buf.rowOf(byte);
  const end = plainRowEnd(buf, row);
  if (byte >= end) {
    return row + 1 < buf.rowCount ? buf.rowStart(row + 1) : end;
  }
  return plainByteAtCol(buf, row, plainGraphemeCol(buf, byte) + 1);
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @returns {number}
 */
function graphemeClass(buf, byte) {
  const cp = buf.charAt(byte);
  return cp < 0 ? BLANK : classOf(cp, false);
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @returns {number}
 */
function wordLeft(buf, byte) {
  const row = buf.rowOf(byte);
  const start = buf.rowStart(row);
  if (byte <= start) {
    return row === 0 ? 0 : plainRowEnd(buf, row - 1);
  }
  if (buf.asciiRow(row)) {
    let at = Math.min(byte, plainRowEnd(buf, row));
    while (at > start && classOf(buf.byteAt(at - 1), false) === BLANK) at -= 1;
    if (at === start) return start;
    const run = classOf(buf.byteAt(at - 1), false);
    while (at > start && classOf(buf.byteAt(at - 1), false) === run) at -= 1;
    return at;
  }
  const bounds = plainBoundaries(buf, row);
  let col = plainGraphemeCol(buf, byte);
  while (col > 0 && graphemeClass(buf, bounds[col - 1]) === BLANK) col -= 1;
  if (col === 0) return bounds[0];
  const run = graphemeClass(buf, bounds[col - 1]);
  while (col > 0 && graphemeClass(buf, bounds[col - 1]) === run) col -= 1;
  return bounds[col];
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @returns {number}
 */
function wordRight(buf, byte) {
  const row = buf.rowOf(byte);
  const end = plainRowEnd(buf, row);
  if (byte >= end) {
    return row + 1 < buf.rowCount ? buf.rowStart(row + 1) : end;
  }
  if (buf.asciiRow(row)) {
    let at = byte;
    while (at < end && classOf(buf.byteAt(at), false) === BLANK) at += 1;
    if (at === end) return end;
    const run = classOf(buf.byteAt(at), false);
    while (at < end && classOf(buf.byteAt(at), false) === run) at += 1;
    return at;
  }
  const bounds = plainBoundaries(buf, row);
  const last = bounds.length - 1;
  let col = plainGraphemeCol(buf, byte);
  while (col < last && graphemeClass(buf, bounds[col]) === BLANK) col += 1;
  if (col === last) return bounds[last];
  const run = graphemeClass(buf, bounds[col]);
  while (col < last && graphemeClass(buf, bounds[col]) === run) col += 1;
  return bounds[col];
}

/**
 * @param {TextBuffer} buf
 * @param {number} at
 * @returns {string}
 */
function leadingWhitespace(buf, at) {
  const row = buf.rowOf(at);
  const start = buf.rowStart(row);
  const limit = Math.min(at, plainRowEnd(buf, row));
  let end = start;
  while (end < limit) {
    const byte = buf.byteAt(end);
    if (byte === 0x20 || byte === 0x09) end += 1;
    else break;
  }
  return buf.textIn(start, end);
}

/**
 * @param {TextBuffer} buf
 * @param {number} start
 * @param {number} end
 * @returns {[number, number]}
 */
function coveredRows(buf, start, end) {
  const first = buf.rowOf(start);
  const endPoint = buf.pointAt(end);
  const last = endPoint.row > first && endPoint.col === 0 ? endPoint.row - 1 : endPoint.row;
  return [first, last];
}

/**
 * The visual column of `byte` on its row, modulo `shiftWidth`, which is all
 * `tabInsertion` needs. The column itself is a row's length times a tab width
 * and could pass 2^53, so it is carried modulo a period both widths divide:
 * at most 2^40, as each is at most `MAX_INDENT_WIDTH`. Rust's
 * `shift_remainder` does the same for a 32-bit `usize`.
 * @param {TextBuffer} buf
 * @param {number} byte
 * @param {{ shiftWidth: number, tabWidth: number }} indent
 * @returns {number}
 */
function shiftRemainder(buf, byte, { shiftWidth, tabWidth }) {
  const row = buf.rowOf(byte);
  const tab = Math.max(tabWidth, 1);
  const period = (tab / gcd(tab, shiftWidth)) * shiftWidth;
  let col = 0;
  if (buf.asciiRow(row)) {
    const limit = Math.min(byte, plainRowEnd(buf, row));
    for (let at = buf.rowStart(row); at < limit; at += 1) {
      col = (col + (buf.byteAt(at) === 0x09 ? tab - (col % tab) : 1)) % period;
    }
    return col % shiftWidth;
  }
  const bounds = plainBoundaries(buf, row);
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const at = bounds[i];
    if (at >= byte) break;
    col = (col + (buf.byteAt(at) === 0x09 ? tab - (col % tab) : 1)) % period;
  }
  return col % shiftWidth;
}

/** @param {number} a @param {number} b @returns {number} */
function gcd(a, b) {
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @param {{ shiftWidth: number, tabWidth: number, useTabs: boolean }} indent
 * @returns {string}
 */
function tabInsertion(buf, byte, indent) {
  if (indent.useTabs) return '\t';
  if (indent.shiftWidth === 0) return '';
  return ' '.repeat(indent.shiftWidth - shiftRemainder(buf, byte, indent));
}
