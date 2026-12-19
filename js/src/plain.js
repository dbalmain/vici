// The non-modal input interpreter (`Plain`): VS Code-style editing primitives.
//
// Step 5 defines the primitives and their fixture contract before step 6 wires
// key bindings and Plain's undo-grouping policy on top of them. Mirrors Rust's
// `plain.rs`.

import * as C from './command.js';
import * as M from './motion.js';
import { BLANK, classOf } from './unicode.js';
import { shift } from './buffer.js';
import { surfaceOf } from './surface.js';

/** @typedef {import('./buffer.js').TextBuffer} TextBuffer */
/** @typedef {import('./document.js').Step} Step */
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
 *   | { op: 'insertText', text: string }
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

/** Non-modal editing interpreter. */
export class Plain {
  constructor() {
    /**
     * Post-edit checkpoint of the open undo group, when Plain holds one open.
     * @type {{ cursor: number, anchor: number | null } | null}
     */
    this.openGroup = null;
  }

  /**
   * The active selection as a non-empty half-open byte range `[start, end]`,
   * or `null` when collapsed.
   * @param {Surface} surface
   * @returns {[number, number] | null}
   */
  selection(surface) {
    const anchor = this.anchor(surface);
    if (anchor === null) return null;
    return [Math.min(anchor, surface.cursor), Math.max(anchor, surface.cursor)];
  }

  /**
   * The selection's fixed end, or `null` when collapsed.
   * @param {Surface} surface
   * @returns {number | null}
   */
  anchor(surface) {
    return surface.anchor !== null && surface.anchor !== surface.cursor ? surface.anchor : null;
  }

  /**
   * Run one primitive operation on `surface`.
   * @param {Surface} surface
   * @param {PlainOp} action
   * @returns {Effect[]}
   */
  perform(surface, action) {
    switch (action.op) {
      case 'moveLeft':
        this.moveLeft(surface, action.extend);
        return [];
      case 'moveRight':
        this.moveRight(surface, action.extend);
        return [];
      case 'moveUp':
        this.moveUp(surface, action.extend);
        return [];
      case 'moveDown':
        this.moveDown(surface, action.extend);
        return [];
      case 'moveWordLeft':
        this.moveWordLeft(surface, action.extend);
        return [];
      case 'moveWordRight':
        this.moveWordRight(surface, action.extend);
        return [];
      case 'moveRowStart':
        this.moveRowStart(surface, action.extend);
        return [];
      case 'moveRowEnd':
        this.moveRowEnd(surface, action.extend);
        return [];
      case 'moveDocStart':
        this.moveDocStart(surface, action.extend);
        return [];
      case 'moveDocEnd':
        this.moveDocEnd(surface, action.extend);
        return [];
      case 'pageUp':
        return this.pageUp(surface, action.extend);
      case 'pageDown':
        return this.pageDown(surface, action.extend);
      case 'selectAll':
        this.selectAll(surface);
        return [];
      case 'insertText':
        return this.insertText(surface, action.text);
      case 'insertNewline':
        return this.insertNewline(surface);
      case 'deleteBack':
        return this.deleteBack(surface);
      case 'deleteForward':
        return this.deleteForward(surface);
      case 'deleteWordBack':
        return this.deleteWordBack(surface);
      case 'deleteWordForward':
        return this.deleteWordForward(surface);
      case 'indent':
        return this.indent(surface);
      case 'dedent':
        return this.dedent(surface);
      case 'breakGroup':
        this.breakGroup(surface);
        return [];
      case 'undo':
        return this.undo(surface);
      case 'redo':
        return this.redo(surface);
      default:
        throw new Error(`unknown plain op: ${String(/** @type {{ op?: unknown }} */ (action).op)}`);
    }
  }

  // -- movement --------------------------------------------------------

  /**
   * Move one grapheme left, crossing row ends (LF and CRLF). Without `extend`,
   * an active selection collapses to its start without stepping.
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveLeft(surface, extend = false) {
    if (!extend) {
      const sel = this.selection(surface);
      if (sel !== null) {
        surface.anchor = null;
        surface.place(sel[0], M.PAST_END);
        return;
      }
    }
    moveTo(surface, graphemeLeftAcross(surface.buffer, surface.cursor), extend, null);
  }

  /**
   * Move one grapheme right, crossing row ends (LF and CRLF). Without `extend`,
   * an active selection collapses to its end without stepping.
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveRight(surface, extend = false) {
    if (!extend) {
      const sel = this.selection(surface);
      if (sel !== null) {
        surface.anchor = null;
        surface.place(sel[1], M.PAST_END);
        return;
      }
    }
    moveTo(surface, graphemeRightAcross(surface.buffer, surface.cursor), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveUp(surface, extend = false) {
    this.#moveVertical(surface, -1, extend);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveDown(surface, extend = false) {
    this.#moveVertical(surface, 1, extend);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveWordLeft(surface, extend = false) {
    moveTo(surface, wordLeft(surface.buffer, surface.cursor), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveWordRight(surface, extend = false) {
    moveTo(surface, wordRight(surface.buffer, surface.cursor), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveRowStart(surface, extend = false) {
    const row = surface.buffer.rowOf(surface.cursor);
    moveTo(surface, surface.buffer.rowStart(row), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveRowEnd(surface, extend = false) {
    const row = surface.buffer.rowOf(surface.cursor);
    moveTo(surface, surface.buffer.rowContentEnd(row), extend, M.STICKY_END);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveDocStart(surface, extend = false) {
    moveTo(surface, 0, extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   */
  moveDocEnd(surface, extend = false) {
    const last = surface.buffer.rowCount - 1;
    moveTo(surface, surface.buffer.rowContentEnd(last), extend, null);
  }

  /**
   * @param {Surface} surface
   * @param {boolean} [extend]
   * @returns {Effect[]}
   */
  pageUp(surface, extend = false) {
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
  pageDown(surface, extend = false) {
    if (surface.viewport.height !== 0) {
      const rows = Math.max(surface.viewport.height - 2, 1);
      this.#moveVertical(surface, rows, extend);
    }
    return [{ type: 'scroll', scroll: C.PAGE_DOWN }];
  }

  /** @param {Surface} surface */
  selectAll(surface) {
    const last = surface.buffer.rowCount - 1;
    const end = surface.buffer.rowContentEnd(last);
    surface.place(end, M.PAST_END);
    surface.anchor = surface.cursor > 0 ? 0 : null;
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
      const sel = this.selection(surface);
      if (sel !== null) {
        base = delta < 0 ? sel[0] : sel[1];
        sticky = M.graphemeCol(buf, base);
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
        target = M.byteAtCol(buf, targetRow, sticky, M.PAST_END);
        stickyOverride = sticky;
      }
    } else if (row === lastRow) {
      target = buf.rowContentEnd(lastRow);
      stickyOverride = null;
    } else {
      const targetRow = Math.min(row + delta, lastRow);
      target = M.byteAtCol(buf, targetRow, sticky, M.PAST_END);
      stickyOverride = sticky;
    }
    moveTo(surface, target, extend, stickyOverride);
  }

  // -- edits -----------------------------------------------------------

  /**
   * @param {Surface} surface
   * @param {string} text
   * @returns {Effect[]}
   */
  insertText(surface, text) {
    if (text.length === 0) return [];
    const sel = this.selection(surface);
    const start = sel === null ? surface.cursor : sel[0];
    const end = sel === null ? surface.cursor : sel[1];
    return this.#replaceAndCollapse(surface, start, end, text);
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  insertNewline(surface) {
    const sel = this.selection(surface);
    const start = sel === null ? surface.cursor : sel[0];
    const end = sel === null ? surface.cursor : sel[1];
    const indent = leadingWhitespace(surface.buffer, start);
    return this.#replaceAndCollapse(surface, start, end, `\n${indent}`);
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  deleteBack(surface) {
    const sel = this.selection(surface);
    if (sel !== null) return this.#deleteRange(surface, sel[0], sel[1]);
    const start = graphemeLeftAcross(surface.buffer, surface.cursor);
    if (start === surface.cursor) return [];
    return this.#deleteRange(surface, start, surface.cursor);
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  deleteForward(surface) {
    const sel = this.selection(surface);
    if (sel !== null) return this.#deleteRange(surface, sel[0], sel[1]);
    const end = graphemeRightAcross(surface.buffer, surface.cursor);
    if (end === surface.cursor) return [];
    return this.#deleteRange(surface, surface.cursor, end);
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  deleteWordBack(surface) {
    const sel = this.selection(surface);
    if (sel !== null) return this.#deleteRange(surface, sel[0], sel[1]);
    const start = wordLeft(surface.buffer, surface.cursor);
    if (start === surface.cursor) return [];
    return this.#deleteRange(surface, start, surface.cursor);
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  deleteWordForward(surface) {
    const sel = this.selection(surface);
    if (sel !== null) return this.#deleteRange(surface, sel[0], sel[1]);
    const end = wordRight(surface.buffer, surface.cursor);
    if (end === surface.cursor) return [];
    return this.#deleteRange(surface, surface.cursor, end);
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  indent(surface) {
    const sel = this.selection(surface);
    if (sel === null) {
      return this.insertText(surface, tabInsertion(surface.buffer, surface.cursor, surface.indent));
    }
    const unit = surface.indent.useTabs ? '\t' : ' '.repeat(surface.indent.shiftWidth);
    if (unit.length === 0) return [];
    const [first, last] = coveredRows(surface.buffer, sel[0], sel[1]);
    let any = false;
    for (let row = first; row <= last; row += 1) {
      if (surface.buffer.rowStart(row) < surface.buffer.rowContentEnd(row)) {
        any = true;
        break;
      }
    }
    if (!any) return [];
    this.#ensureGroup(surface);
    let anchor = /** @type {number} */ (surface.anchor);
    let cursor = surface.cursor;
    /** @type {Effect[]} */
    const effects = [];
    for (let row = last; row >= first; row -= 1) {
      const start = surface.buffer.rowStart(row);
      if (start === surface.buffer.rowContentEnd(row)) continue;
      const edit = surface.replace(start, start, unit);
      anchor = shift(edit, anchor);
      cursor = shift(edit, cursor);
      effects.push({ type: 'edit', edit });
    }
    surface.place(cursor, M.PAST_END);
    surface.anchor = anchor !== surface.cursor ? anchor : null;
    this.#noteGroupEnd(surface);
    return effects;
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  dedent(surface) {
    const sel = this.selection(surface);
    const [first, last] =
      sel !== null
        ? coveredRows(surface.buffer, sel[0], sel[1])
        : (() => {
            const row = surface.buffer.rowOf(surface.cursor);
            return [row, row];
          })();
    const shiftWidth = surface.indent.shiftWidth;
    let any = false;
    for (let row = first; row <= last; row += 1) {
      if (dedentBytes(surface.buffer, row, shiftWidth) > 0) {
        any = true;
        break;
      }
    }
    if (!any) return [];
    this.#ensureGroup(surface);
    let anchor = this.anchor(surface);
    let cursor = surface.cursor;
    /** @type {Effect[]} */
    const effects = [];
    for (let row = last; row >= first; row -= 1) {
      const remove = dedentBytes(surface.buffer, row, shiftWidth);
      if (remove === 0) continue;
      const start = surface.buffer.rowStart(row);
      const edit = surface.replace(start, start + remove, '');
      cursor = shift(edit, cursor);
      if (anchor !== null) anchor = shift(edit, anchor);
      effects.push({ type: 'edit', edit });
    }
    surface.place(cursor, M.PAST_END);
    if (anchor !== null) {
      const clamped = M.clamp(surface.buffer, anchor, M.PAST_END);
      surface.anchor = clamped !== surface.cursor ? clamped : null;
    } else {
      surface.anchor = null;
    }
    this.#noteGroupEnd(surface);
    return effects;
  }

  // -- history ---------------------------------------------------------

  /** @param {Surface} surface */
  breakGroup(surface) {
    if (this.openGroup !== null) {
      const { cursor, anchor } = this.openGroup;
      this.openGroup = null;
      surface.endGroupAt(cursor, anchor);
    }
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  undo(surface) {
    this.breakGroup(surface);
    return applyStep(surface, surface.undo());
  }

  /**
   * @param {Surface} surface
   * @returns {Effect[]}
   */
  redo(surface) {
    if (surface.doc.redoDepth === 0) return [];
    this.breakGroup(surface);
    return applyStep(surface, surface.redo());
  }

  /**
   * @param {Surface} surface
   * @param {number} start
   * @param {number} end
   * @param {string} text
   * @returns {Effect[]}
   */
  #replaceAndCollapse(surface, start, end, text) {
    if (end > start && surface.buffer.textIn(start, end) === text) {
      surface.anchor = null;
      surface.place(end, M.PAST_END);
      return [];
    }
    this.#ensureGroup(surface);
    const edit = surface.replace(start, end, text);
    surface.anchor = null;
    surface.place(edit.newEndByte, M.PAST_END);
    this.#noteGroupEnd(surface);
    return [{ type: 'edit', edit }];
  }

  /** @param {Surface} surface */
  #ensureGroup(surface) {
    if (this.openGroup === null) {
      const anchor = this.anchor(surface);
      surface.beginGroupAt(surface.cursor, anchor);
      this.openGroup = { cursor: surface.cursor, anchor };
    }
  }

  /** @param {Surface} surface */
  #noteGroupEnd(surface) {
    if (this.openGroup !== null) {
      this.openGroup = { cursor: surface.cursor, anchor: this.anchor(surface) };
    }
  }

  /**
   * @param {Surface} surface
   * @param {number} start
   * @param {number} end
   * @returns {Effect[]}
   */
  #deleteRange(surface, start, end) {
    this.#ensureGroup(surface);
    const edit = surface.replace(start, end, '');
    surface.anchor = null;
    surface.place(start, M.PAST_END);
    this.#noteGroupEnd(surface);
    return [{ type: 'edit', edit }];
  }

  // -- Input interface -------------------------------------------------

  /**
   * @param {Surface} _surface
   * @param {InputKey} _key
   * @returns {Effect[]}
   */
  handleInput(_surface, _key) {
    // Key bindings land in step 6.
    return [];
  }

  /** @returns {import('./input.js').Status} */
  status() {
    return { name: 'plain' };
  }

  /** @returns {number} */
  bound() {
    return M.PAST_END;
  }

  /**
   * @param {HostView} view
   * @param {Readonly<EditBatch>} batch
   */
  beforeHostEdit(view, batch) {
    if (batch.changes.length > 0) this.breakGroup(surfaceOf(view));
  }

  /** @param {HostView} view */
  beforeReset(view) {
    const surface = surfaceOf(view);
    this.breakGroup(surface);
    surface.beginGroupAt(surface.cursor, this.anchor(surface));
  }

  /** @param {HostView} view */
  afterReset(view) {
    const surface = surfaceOf(view);
    surface.endGroupAt(surface.cursor, null);
  }

  /**
   * @param {HostView} view
   * @param {number} before
   * @param {number} after
   */
  onJump(view, before, after) {
    if (before !== after) this.breakGroup(surfaceOf(view));
  }
}

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

/**
 * @param {Surface} surface
 * @param {number} target
 * @param {boolean} extend
 * @param {number | null} sticky
 */
function moveTo(surface, target, extend, sticky) {
  if (extend) {
    if (surface.anchor === null || surface.anchor === surface.cursor) {
      surface.anchor = surface.cursor;
    }
    surface.cursor = target;
    if (surface.anchor === surface.cursor) surface.anchor = null;
  } else {
    surface.anchor = null;
    surface.cursor = target;
  }
  surface.sticky = sticky ?? M.graphemeCol(surface.buffer, target);
}

/**
 * @param {Surface} surface
 * @param {Step} step
 * @returns {Effect[]}
 */
function applyStep(surface, step) {
  if (step.changes.length === 0) return [];
  const at = step.cursor ?? step.changes[step.changes.length - 1].edit.startByte;
  surface.place(at, M.PAST_END);
  if (step.selection !== null) {
    const clamped = M.clamp(surface.buffer, step.selection.anchor, M.PAST_END);
    surface.anchor = clamped !== surface.cursor ? clamped : null;
  } else {
    surface.anchor = null;
  }
  return step.changes.map((change) => ({ type: 'edit', edit: change.edit }));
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
    return row === 0 ? 0 : buf.rowContentEnd(row - 1);
  }
  return M.byteAtCol(buf, row, M.graphemeCol(buf, byte) - 1, M.PAST_END);
}

/**
 * @param {TextBuffer} buf
 * @param {number} byte
 * @returns {number}
 */
function graphemeRightAcross(buf, byte) {
  const row = buf.rowOf(byte);
  const end = buf.rowContentEnd(row);
  if (byte >= end) {
    return row + 1 < buf.rowCount ? buf.rowStart(row + 1) : end;
  }
  return M.byteAtCol(buf, row, M.graphemeCol(buf, byte) + 1, M.PAST_END);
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
    return row === 0 ? 0 : buf.rowContentEnd(row - 1);
  }
  if (buf.asciiRow(row)) {
    let at = byte;
    while (at > start && classOf(buf.byteAt(at - 1), false) === BLANK) at -= 1;
    if (at === start) return start;
    const run = classOf(buf.byteAt(at - 1), false);
    while (at > start && classOf(buf.byteAt(at - 1), false) === run) at -= 1;
    return at;
  }
  const bounds = M.boundaries(buf, row);
  let col = M.graphemeCol(buf, byte);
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
  const end = buf.rowContentEnd(row);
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
  const bounds = M.boundaries(buf, row);
  const last = bounds.length - 1;
  let col = M.graphemeCol(buf, byte);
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
  const limit = Math.min(at, buf.rowContentEnd(row));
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
 * @param {TextBuffer} buf
 * @param {number} byte
 * @param {number} tabWidth
 * @returns {number}
 */
function visualCol(buf, byte, tabWidth) {
  const row = buf.rowOf(byte);
  const width = Math.max(tabWidth, 1);
  let col = 0;
  if (buf.asciiRow(row)) {
    for (let at = buf.rowStart(row); at < byte; at += 1) {
      col += buf.byteAt(at) === 0x09 ? width - (col % width) : 1;
    }
    return col;
  }
  const bounds = M.boundaries(buf, row);
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const at = bounds[i];
    if (at >= byte) break;
    col += buf.byteAt(at) === 0x09 ? width - (col % width) : 1;
  }
  return col;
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
  const col = visualCol(buf, byte, indent.tabWidth);
  return ' '.repeat(indent.shiftWidth - (col % indent.shiftWidth));
}

/**
 * @param {TextBuffer} buf
 * @param {number} row
 * @param {number} shiftWidth
 * @returns {number}
 */
function dedentBytes(buf, row, shiftWidth) {
  const start = buf.rowStart(row);
  const end = buf.rowContentEnd(row);
  if (start === end) return 0;
  if (buf.byteAt(start) === 0x09) return 1;
  const limit = Math.min(start + shiftWidth, end);
  let at = start;
  while (at < limit && buf.byteAt(at) === 0x20) at += 1;
  return at - start;
}
