// The editing surface: the document an interpreter edits, and the transactions
// that change it.
//
// An input interpreter (vi today) decides what a key means; the surface owns
// what every interpreter shares: the document with its history, the undo
// groups bracketing each change, the preparation of a host's batch of edits
// (validation, trimming and where `cursorAfter` puts the caret), the caret with
// the column vertical movement aims for, the selection's anchor, the jump
// list, and the host's viewport and indent facts. Every edit made through the
// surface carries the positions it owns; an interpreter carries its own
// through the edits it is handed. Mirrors Rust's `surface.rs`.

import { Document, beginOwned, endOwned, holdsBegin, walkDocumentHistory } from './document.js';
import { shift, encode } from './buffer.js';
import { commonEnds, decodeMiddle, utf8Length } from './diff.js';
import * as M from './motion.js';

/** Oldest jump entries are discarded once the list reaches this size. */
export const MAX_JUMPS = 100;

/** Throw unless a host supplied a nonnegative safe integer byte offset.
 * @param {number} value
 */
export function assertByteOffset(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`not a byte offset: ${String(value)}`);
  }
}

/** Throw unless `bound` is `ON_CHAR` or `PAST_END`.
 * @param {number} bound
 */
export function assertBound(bound) {
  if (bound !== M.ON_CHAR && bound !== M.PAST_END) {
    throw new TypeError(`not a caret bound (ON_CHAR or PAST_END): ${String(bound)}`);
  }
}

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
export function rowIndent(buf, row, indent, right, amount) {
  const start = buf.rowStart(row);
  const contentEnd = buf.rowContentEnd(row);
  if (start === contentEnd) return null;
  const columns = indent.shiftWidth * amount;
  const tabWidth = Math.max(indent.tabWidth, 1);
  let end = start;
  let old = 0;
  for (; end < contentEnd; end += 1) {
    const byte = buf.byteAt(end);
    if (byte === 0x20) old += 1;
    else if (byte === 0x09) old += tabWidth - (old % tabWidth);
    else break;
  }
  return { start, end, width: right ? old + columns : Math.max(old - columns, 0) };
}

/**
 * The bytes `width` columns of indentation render to under `indent`, without
 * rendering them.
 * @param {number} width
 * @param {Indent} indent
 */
export function renderedLength(width, indent) {
  const tabWidth = Math.max(indent.tabWidth, 1);
  return indent.useTabs ? Math.floor(width / tabWidth) + (width % tabWidth) : width;
}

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
export function rowShift(buf, row, indent, right, amount) {
  const shifted = rowIndent(buf, row, indent, right, amount);
  return shifted === null ? null : renderIndent(buf, shifted, indent);
}

/**
 * The bytes rendering `shifted` adds beyond the indentation the row holds.
 * Mirrors Rust's `RowIndent::growth`.
 * @param {{ start: number, end: number, width: number }} shifted
 * @param {Indent} indent
 */
export function indentGrowth(shifted, indent) {
  return Math.max(renderedLength(shifted.width, indent) - (shifted.end - shifted.start), 0);
}

/**
 * The replacement `shifted` renders to, or `null` when it changes nothing.
 * Mirrors Rust's `RowIndent::edit`.
 * @param {import('./buffer.js').TextBuffer} buf
 * @param {{ start: number, end: number, width: number }} shifted
 * @param {Indent} indent
 * @returns {{ start: number, end: number, text: string } | null}
 */
export function renderIndent(buf, shifted, indent) {
  const { start, end, width } = shifted;
  const tabWidth = Math.max(indent.tabWidth, 1);
  const rendered = indent.useTabs
    ? '\t'.repeat(Math.floor(width / tabWidth)) + ' '.repeat(width % tabWidth)
    : ' '.repeat(width);
  if (rendered === buf.textIn(start, end)) return null;
  return { start, end, text: rendered };
}

/**
 * `marker` when it can start a line comment: something, with no ASCII
 * whitespace in it. `gc` writes the space after it. Throws a `RangeError`
 * otherwise. Mirrors Rust's `is_line_comment`.
 * @param {string | null} marker
 */
export function checkedLineComment(marker) {
  if (marker !== null && (typeof marker !== 'string' || marker === '' || /[ \t\n\f\r]/.test(marker))) {
    throw new RangeError(`a line-comment marker must be something without whitespace, not ${JSON.stringify(marker)}`);
  }
  return marker;
}

/** The widest shift or tab stop an indent may ask for, in columns. Mirrors Rust's `MAX_INDENT_WIDTH`. */
export const MAX_INDENT_WIDTH = 1 << 20;

/**
 * `indent` as the editor keeps it: a frozen copy, so a host changes it only
 * through `setIndent`. Throws a `RangeError`, changing nothing, unless both
 * widths are integers from 0 to `MAX_INDENT_WIDTH`. Mirrors Rust's
 * `Indent::checked`.
 * @param {Indent} indent
 * @returns {Readonly<Indent>}
 */
export function checkedIndent(indent) {
  const { shiftWidth, tabWidth, useTabs } = indent;
  for (const width of [shiftWidth, tabWidth]) {
    if (!Number.isSafeInteger(width) || width < 0 || width > MAX_INDENT_WIDTH) {
      throw new RangeError(`indent widths must be integers from 0 to ${MAX_INDENT_WIDTH}, not ${String(width)}`);
    }
  }
  return Object.freeze({ shiftWidth, tabWidth, useTabs: Boolean(useTabs) });
}

/**
 * `viewport` as the editor keeps it: a frozen copy. Throws a `RangeError`,
 * changing nothing, unless both fields are nonnegative safe integers, the
 * values Rust's `usize` fields can hold here; a row number that is NaN or a
 * fraction would put the caret at no byte at all.
 * @param {{ topRow: number, height: number }} viewport
 * @returns {Readonly<{ topRow: number, height: number }>}
 */
export function checkedViewport(viewport) {
  const { topRow, height } = viewport;
  for (const value of [topRow, height]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`viewport rows must be nonnegative integers, not ${String(value)}`);
    }
  }
  return Object.freeze({ topRow, height });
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

/**
 * A host's edits as plain values, each field read exactly once, in list
 * order. Throws a `Malformed` `EditError` unless `edits` is an array of
 * objects; the fields are checked later, on the copy.
 * @param {readonly TextEdit[]} edits
 * @returns {readonly TextEdit[]}
 */
function snapshotEdits(edits) {
  if (!Array.isArray(edits)) {
    throw new EditError('Malformed', 'edits must be an array of { from, to, text }', { index: null });
  }
  const count = edits.length;
  /** @type {TextEdit[]} */
  const copy = [];
  for (let index = 0; index < count; index += 1) {
    const edit = edits[index];
    if (edit === null || typeof edit !== 'object') {
      throw new EditError('Malformed', `edit ${index} is not { from, to, text }`, { index });
    }
    const { from, to, text } = edit;
    copy.push(Object.freeze({ from, to, text }));
  }
  return Object.freeze(copy);
}

/**
 * A host's `applyEdits` options as plain values, each read exactly once.
 * Throws a `TypeError` unless `options` is an object (or absent) and
 * `joinInsert` a boolean (or absent); `cursorAfter` is checked against the
 * edits later.
 * @param {{ cursorAfter?: number, joinInsert?: boolean } | null | undefined} options
 * @returns {{ cursorAfter: number | undefined | null, joinInsert: boolean }}
 */
function snapshotOptions(options) {
  if (options === undefined || options === null) return { cursorAfter: undefined, joinInsert: false };
  if (typeof options !== 'object') throw new TypeError('applyEdits options must be an object');
  const { cursorAfter, joinInsert } = options;
  if (joinInsert !== undefined && typeof joinInsert !== 'boolean') {
    throw new TypeError(`joinInsert must be a boolean, not ${String(joinInsert)}`);
  }
  return { cursorAfter, joinInsert: joinInsert ?? false };
}

/** Each view's surface, for vi's hooks; see `surfaceOf`. */
const SURFACES = new WeakMap();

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
  /** @type {Surface} */
  #surface;

  /** @param {Surface} surface */
  constructor(surface) {
    this.#surface = surface;
    SURFACES.set(this, surface);
  }

  /** @returns {string} */
  text() {
    return bufferOf(this.#surface).toString();
  }

  /** Bytes in the buffer. @returns {number} */
  get length() {
    return bufferOf(this.#surface).length;
  }

  /** @returns {number} */
  get rowCount() {
    return bufferOf(this.#surface).rowCount;
  }

  /**
   * @param {number} start
   * @param {number} end
   * @returns {string}
   */
  textIn(start, end) {
    return bufferOf(this.#surface).textIn(start, end);
  }

  /**
   * @param {number} at
   * @returns {number}
   */
  byteAt(at) {
    return bufferOf(this.#surface).byteAt(at);
  }

  /**
   * @param {number} row
   * @returns {number}
   */
  rowStart(row) {
    return bufferOf(this.#surface).rowStart(row);
  }

  /**
   * @param {number} row
   * @returns {number}
   */
  rowContentEnd(row) {
    return bufferOf(this.#surface).rowContentEnd(row);
  }

  /**
   * @param {number} at
   * @returns {import('./buffer.js').Point}
   */
  pointAt(at) {
    return bufferOf(this.#surface).pointAt(at);
  }

  get cursor() {
    return this.#surface.cursor;
  }

  get sticky() {
    return this.#surface.sticky;
  }

  get anchor() {
    return this.#surface.anchor;
  }

  /** @returns {readonly number[]} */
  get jumps() {
    return this.#surface.jumps.slice();
  }

  get viewport() {
    return { ...this.#surface.viewport };
  }

  get indent() {
    return { ...this.#surface.indent };
  }

  get undoDepth() {
    return documentOf(this.#surface).undoDepth;
  }

  get redoDepth() {
    return documentOf(this.#surface).redoDepth;
  }

  /**
   * Open an undo group, or nest inside the open one, and return this begin's
   * token; see `Surface.beginGroup`.
   * @param {number} caret
   * @returns {number}
   */
  beginGroup(caret) {
    return this.#surface.beginGroup(caret);
  }

  /**
   * End `token`'s begin and no other; see `Surface.endOwnedGroup`.
   * @param {number} token
   * @param {number} caret
   */
  endOwnedGroup(token, caret) {
    this.#surface.endOwnedGroup(token, caret);
  }

  /**
   * Whether `token`'s begin is still outstanding; see `Surface.holdsGroup`.
   * @param {number} token
   * @returns {boolean}
   */
  holdsGroup(token) {
    return this.#surface.holdsGroup(token);
  }

  /**
   * Close the innermost undo group; see `Surface.endGroup`.
   * @param {number} caret
   */
  endGroup(caret) {
    this.#surface.endGroup(caret);
  }
}

/**
 * The surface behind `view`. Not exported from the package: vi runs its hooks
 * on the helpers its keys use, which take the whole surface, and only reads
 * and groups through them there; the shared fixtures pin what they do. Rust's
 * `HostView::surface_mut` is the same door, crate-private.
 * @param {HostView} view
 * @returns {Surface}
 */
export function surfaceOf(view) {
  return /** @type {Surface} */ (SURFACES.get(view));
}

/**
 * Open a group on `surface` with an explicit caret and selection anchor, and
 * return this begin's token: the caller ends this begin, and no other, with
 * `endGroupAt`. Package-private, like Rust's `Surface::begin_group_at`.
 * @param {Surface} surface
 * @param {number} caret
 * @param {number | null} anchor
 * @returns {number}
 */
export function beginGroupAt(surface, caret, anchor) {
  return beginOwned(documentOf(surface), caret, anchor === null ? null : { anchor, cursor: caret });
}

/**
 * End `token`'s begin with an explicit caret and selection anchor; nothing if
 * it has already ended.
 * @param {Surface} surface
 * @param {number} token
 * @param {number} caret
 * @param {number | null} anchor
 */
export function endGroupAt(surface, token, caret, anchor) {
  endOwned(documentOf(surface), token, caret, anchor === null ? null : { anchor, cursor: caret });
}

/**
 * Whether `token`'s begin is still outstanding on `surface`.
 * @param {Surface} surface
 * @param {number} token
 */
export function holdsGroup(surface, token) {
  return holdsBegin(documentOf(surface), token);
}

/**
 * Put `surface`'s caret at `byte`, clamped by `bound` and `includeEofCr`.
 * Package-private counterpart to `Surface.place` for interpreters with
 * `eofIncludesCr`.
 * @param {Surface} surface
 * @param {number} byte
 * @param {number} bound
 * @param {boolean} includeEofCr
 */
export function placeSurface(surface, byte, bound, includeEofCr) {
  const buffer = bufferOf(surface);
  const at = caretOf(surface);
  at.cursor = M.clamp(buffer, byte, bound, includeEofCr);
  at.sticky = M.graphemeCol(buffer, at.cursor, includeEofCr);
}

/**
 * Package-private counterpart to `Surface.carry` for interpreters with
 * `eofIncludesCr`.
 * @param {Surface} surface
 * @param {number} byte
 * @param {number} before
 * @param {number} bound
 * @param {boolean} includeEofCr
 */
export function carrySurface(surface, byte, before, bound, includeEofCr) {
  const at = caretOf(surface);
  const { sticky } = at;
  placeSurface(surface, byte, bound, includeEofCr);
  const buffer = bufferOf(surface);
  const row = buffer.rowOf(at.cursor);
  const rowEnd = M.clamp(buffer, M.rowEnd(buffer, row, includeEofCr), bound, includeEofCr);
  if (
    M.graphemeCol(buffer, at.cursor, includeEofCr) === before ||
    (sticky === M.STICKY_END && at.cursor === rowEnd)
  ) {
    at.sticky = sticky;
  }
}

/**
 * Normalize `surface`'s selection anchor against the current buffer so a host
 * edit that merges graphemes cannot leave it mid-cluster. Under `PAST_END`
 * (Plain), an anchor equal to the caret collapses.
 * @param {Surface} surface
 * @param {number} bound
 * @param {boolean} includeEofCr
 */
export function clampAnchor(surface, bound, includeEofCr) {
  const at = caretOf(surface);
  if (at.anchor === null) return;
  const clamped = M.clamp(bufferOf(surface), at.anchor, bound, includeEofCr);
  at.anchor = bound === M.ON_CHAR || clamped !== at.cursor ? clamped : null;
}

/**
 * The document `surface` owns, read through its private field. Package code
 * reads geometry through this, never through the `doc` or `buffer` getters,
 * which a subclass may override: an answer about some other buffer would
 * place the caret, or close a group, against the wrong text.
 * @type {(surface: Surface) => Document}
 */
let documentOf;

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
export let caretOf;

/** @param {Surface} surface */
function bufferOf(surface) {
  return documentOf(surface).buffer;
}

/**
 * Walk `surface`'s history one step for an interpreter, sharing the
 * history's records rather than copying them for a host.
 * @type {(surface: Surface, direction: 'undo' | 'redo', walk: import('./document.js').Walk) => import('./document.js').Step}
 */
export let walkHistory;
/**
 * `walkHistory` without a checkpoint walk, restoring the step's caret and
 * selection as `Surface.undoWithSelection` does. Returns the step's edits.
 * @type {(surface: Surface, direction: 'undo' | 'redo', bound: number, includeEofCr: boolean) => readonly Edit[]}
 */
export let walkWithSelection;

/** @type {(surface: Surface, edits: readonly TextEdit[], options?: {cursorAfter?: number, joinInsert?: boolean}) => EditBatch} */
export let prepareHostBatch;
/** @type {(surface: Surface, batch: EditBatch, caret: number) => {edits: Edit[], caret: number}} */
export let applyHostBatch;

/**
 * The document an interpreter edits, the transactions that change it, and the
 * positions every interpreter shares.
 */
export class Surface {
  #doc;
  /** @type {Caret} */
  #caret = { cursor: 0, sticky: 0, anchor: null };
  /** Places left by far moves and host jumps, oldest first. @type {number[]} */
  #jumps = [];
  /** An entry being visited, or `#jumps.length` when the caret is at the present. */
  #jumpAt = 0;
  /** @type {Readonly<Indent>} */
  #indent = Object.freeze({ shiftWidth: 4, tabWidth: 8, useTabs: false });
  /** @type {string | null} */
  #lineComment = null;
  /** @type {Readonly<{ topRow: number, height: number }>} */
  #viewport = Object.freeze({ topRow: 0, height: 0 });

  static {
    caretOf = (surface) => surface.#caret;
    documentOf = (surface) => surface.#doc;
    walkHistory = (surface, direction, walk) =>
      surface.#carryThrough(walkDocumentHistory(surface.#doc, direction, walk));
    walkWithSelection = (surface, direction, bound, includeEofCr) =>
      surface
        .#restoreSelection(walkHistory(surface, direction, () => undefined), bound, includeEofCr)
        .changes.map((change) => change.edit);
    prepareHostBatch = (surface, edits, options) => surface.#prepare(edits, options);
    applyHostBatch = (surface, batch, caret) => surface.#applyBatch(batch, caret);
  }

  /** @param {string} [text] */
  constructor(text = '') {
    this.#doc = new Document(text);
  }

  /**
   * The document and its history, fixed for the surface's life: an
   * interpreter's open undo group belongs to it.
   */
  get doc() {
    return this.#doc;
  }

  // -- what a host supplies ----------------------------------------------

  /** Shift width, tab width, and whether to render tabs. @returns {Readonly<Indent>} */
  get indent() {
    return this.#indent;
  }

  /**
   * Replace the indentation policy shift operators use. Throws a
   * `RangeError`, changing nothing, unless both widths are integers from 0 to
   * `MAX_INDENT_WIDTH`. The surface keeps a frozen copy.
   * @param {Indent} indent
   */
  setIndent(indent) {
    this.#indent = checkedIndent(indent);
  }

  /** What starts a line comment, when the host has said. @returns {string | null} */
  get lineComment() {
    return this.#lineComment;
  }

  /**
   * Say what starts a line comment (`#`, `//`). Throws a `RangeError`,
   * changing nothing, when the marker is empty or holds ASCII whitespace.
   * @param {string | null} marker
   */
  setLineComment(marker) {
    this.#lineComment = checkedLineComment(marker);
  }

  /** The rows on screen. Height zero means no host has reported them. @returns {Readonly<{ topRow: number, height: number }>} */
  get viewport() {
    return this.#viewport;
  }

  /**
   * Replace the viewport facts. Throws a `RangeError`, changing nothing,
   * unless both are nonnegative integers. The surface keeps a frozen copy.
   * @param {{ topRow: number, height: number }} viewport
   */
  setViewport(viewport) {
    this.#viewport = checkedViewport(viewport);
  }

  // -- the caret -------------------------------------------------------

  /** The caret, as a byte offset. @returns {number} */
  get cursor() {
    return this.#caret.cursor;
  }

  /** The column vertical movement aims for, in graphemes. `STICKY_END` means "row end". @returns {number} */
  get sticky() {
    return this.#caret.sticky;
  }

  /** The selection's other end; the caret is the end that moves. @returns {number | null} */
  get anchor() {
    return this.#caret.anchor;
  }

  /**
   * Put the caret at `byte`, clamped by `bound` to the buffer and a grapheme
   * boundary, and aim vertical movement at its new column. Throws a
   * `TypeError`, changing nothing, unless `byte` is a nonnegative integer and
   * `bound` is `ON_CHAR` or `PAST_END`; a `byte` past the buffer clamps.
   * @param {number} byte
   * @param {number} bound
   */
  place(byte, bound) {
    assertByteOffset(byte);
    assertBound(bound);
    placeSurface(this, byte, bound, false);
  }

  /**
   * Place a directed selection at grapheme boundaries. Under `PAST_END`,
   * equal endpoints collapse. Pass null for a caret with no selection.
   * @param {number | null} anchor
   * @param {number} caret
   * @param {number} bound
   * @param {boolean} [includeEofCr]
   */
  placeSelection(anchor, caret, bound, includeEofCr = false) {
    if (anchor !== null) assertByteOffset(anchor);
    assertByteOffset(caret);
    assertBound(bound);
    placeSurface(this, caret, bound, includeEofCr);
    this.#caret.anchor = anchor;
    clampAnchor(this, bound, includeEofCr);
  }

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
  carry(byte, before, bound) {
    assertByteOffset(byte);
    assertByteOffset(before);
    assertBound(bound);
    carrySurface(this, byte, before, bound, false);
  }

  // -- the jump list ---------------------------------------------------

  /** Places left by far moves and host jumps, oldest first. @returns {number[]} */
  get jumps() {
    return [...this.#jumps];
  }

  /** Remember the caret and discard destinations beyond it. */
  pushJump() {
    this.#pushJump();
  }

  #pushJump() {
    this.#jumps.length = this.#jumpAt;
    this.#jumps.push(this.#caret.cursor);
    if (this.#jumps.length > MAX_JUMPS) this.#jumps.shift();
    this.#jumpAt = this.#jumps.length;
  }

  /**
   * Step back through the jump list and return where to go, or null at the
   * oldest entry. Leaving the present remembers it first, so `jumpForward` can
   * return to it.
   * @returns {number | null}
   */
  jumpBack() {
    if (this.#jumps.length === 0) return null;
    if (this.#jumpAt === this.#jumps.length) {
      // Add the present, then skip it to reach the position before the jump
      // that started this traversal.
      this.#pushJump();
      this.#jumpAt = this.#jumps.length - 2;
    } else if (this.#jumpAt === 0) {
      return null;
    } else {
      this.#jumpAt -= 1;
    }
    return this.#jumps[this.#jumpAt];
  }

  /**
   * Step towards the present and return where to go, or null at the newest
   * entry.
   * @returns {number | null}
   */
  jumpForward() {
    const next = this.#jumpAt + 1;
    if (next >= this.#jumps.length) return null;
    // Landing on the last entry means we are back at the present.
    this.#jumpAt = next + 1 === this.#jumps.length ? this.#jumps.length : next;
    return this.#jumps[next];
  }

  /**
   * Carry every position the surface owns, other than the caret, through an
   * applied edit. The anchor stays on its character; jumps shift.
   * @param {Edit} edit
   */
  #shiftPositions(edit) {
    for (let i = 0; i < this.#jumps.length; i += 1) this.#jumps[i] = shift(edit, this.#jumps[i]);
    if (this.#caret.anchor !== null) this.#caret.anchor = stayOnChar(edit, this.#caret.anchor);
  }

  /** @returns {import('./buffer.js').TextBuffer} */
  get buffer() {
    return this.#doc.buffer;
  }

  // -- edits -----------------------------------------------------------

  /**
   * Replace `[start, end)` with `text`, recorded in the open undo group if
   * there is one. The jump list and the anchor are carried through it; the
   * caret is the caller's to place.
   * @param {number} start
   * @param {number} end
   * @param {string} text
   * @returns {Edit}
   */
  replace(start, end, text) {
    return this.#replace(start, end, text);
  }

  /** @param {number} start @param {number} end @param {string} text @returns {Edit} */
  #replace(start, end, text) {
    const edit = this.#doc.replace(start, end, text);
    this.#shiftPositions(edit);
    return edit;
  }

  /**
   * Replace the whole buffer, as an undo step of its own, and forget every
   * position: the caret goes to the start, with no selection or jumps.
   * @param {string} text
   * @returns {Edit}
   */
  reset(text) {
    const edit = this.#doc.replace(0, this.#doc.buffer.length, text);
    Object.assign(this.#caret, { cursor: 0, sticky: 0, anchor: null });
    this.#jumps = [];
    this.#jumpAt = 0;
    return edit;
  }

  /**
   * Validate a host's batch and trim it to what it changes, without changing
   * anything. Throws an `EditError` if a range is malformed, ends before it
   * starts, reaches past the buffer, splits a character, or overlaps another,
   * or `cursorAfter` names no edit.
   * @param {readonly TextEdit[]} hostEdits
   * @param {{ cursorAfter?: number, joinInsert?: boolean }} [hostOptions]
   * @returns {EditBatch}
   */
  #prepare(hostEdits, hostOptions = {}) {
    // Read once, before anything is checked: a getter may answer differently
    // on each read, and only the answers checked may be applied.
    const edits = snapshotEdits(hostEdits);
    const { cursorAfter, joinInsert } = snapshotOptions(hostOptions);
    const order = this.#checkEdits(edits);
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
  #applyBatch(batch, caret) {
    /** @type {Edit[]} */
    const edits = [];
    for (let i = batch.changes.length - 1; i >= 0; i -= 1) {
      const { from, to, text } = batch.changes[i];
      const edit = this.#replace(from, to, text);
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
    const buf = this.#doc.buffer;
    const size = buf.length;
    for (let index = 0; index < edits.length; index += 1) {
      const { from, to, text } = edits[index];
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
    const [prefix, suffix] = commonEnds(this.#doc.buffer.slice(from, to), bytes);
    if (prefix + suffix === to - from && prefix + suffix === bytes.length) return null;
    const trimmed = prefix === 0 && suffix === 0 ? text : decodeMiddle(bytes, prefix, suffix);
    return { from: from + prefix, to: to - suffix, text: trimmed };
  }

  // -- history ---------------------------------------------------------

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
  beginGroup(caret) {
    assertByteOffset(caret);
    return beginOwned(this.#doc, caret, this.#selectionAt(caret));
  }

  /**
   * End `token`'s begin, wherever it is among those outstanding; nothing if
   * it has already ended, whoever ended it. Redo puts the caret and any
   * active selection anchor at this boundary when this closes the group.
   * @param {number} token
   * @param {number} caret
   */
  endOwnedGroup(token, caret) {
    assertByteOffset(caret);
    endOwned(this.#doc, token, caret, this.#selectionAt(caret));
  }

  /**
   * Whether `token`'s begin is still outstanding: false once it has ended,
   * whoever ended it.
   * @param {number} token
   * @returns {boolean}
   */
  holdsGroup(token) {
    return holdsBegin(this.#doc, token);
  }

  /**
   * Close the innermost undo group: the begin most recently made and not yet
   * ended, whoever made it. Redo puts the caret and any active selection
   * anchor at this boundary when closing the outermost one. Only a caller
   * that knows its begin is the innermost one, such as a begin and end within
   * one call, can rely on this ending its own.
   * @param {number} caret
   */
  endGroup(caret) {
    assertByteOffset(caret);
    this.#doc.endGroup(caret, this.#selectionAt(caret));
  }

  /**
   * @param {number} caret
   * @returns {import('./document.js').Selection | null}
   */
  #selectionAt(caret) {
    return this.#caret.anchor === null ? null : { anchor: this.#caret.anchor, cursor: caret };
  }

  /**
   * Undo the most recent step, committing what an open group holds first. The
   * jump list and the anchor are carried through its changes; the caret is the
   * caller's to place.
   * @returns {import('./document.js').Step}
   */
  undo() {
    return this.#carryThrough(this.#doc.undo());
  }

  /**
   * Redo the most recently undone step, carrying positions as `undo` does.
   * @returns {import('./document.js').Step}
   */
  redo() {
    return this.#carryThrough(this.#doc.redo());
  }

  /**
   * Undo and restore the recorded caret and directed selection. Close any
   * typing group first to preserve its redo checkpoint.
   * @param {number} bound
   * @param {boolean} [includeEofCr]
   */
  undoWithSelection(bound, includeEofCr = false) {
    assertBound(bound);
    return this.#restoreSelection(this.#carryThrough(this.#doc.undo()), bound, includeEofCr);
  }

  /**
   * Redo and restore the recorded caret and directed selection.
   * @param {number} bound
   * @param {boolean} [includeEofCr]
   */
  redoWithSelection(bound, includeEofCr = false) {
    assertBound(bound);
    return this.#restoreSelection(this.#carryThrough(this.#doc.redo()), bound, includeEofCr);
  }

  /**
   * @param {import('./document.js').Step} step
   * @param {number} bound
   * @param {boolean} includeEofCr
   */
  #restoreSelection(step, bound, includeEofCr) {
    const last = step.changes.at(-1);
    if (last !== undefined) {
      placeSurface(this, step.cursor ?? last.edit.startByte, bound, includeEofCr);
      this.#caret.anchor = step.selection?.anchor ?? null;
      clampAnchor(this, bound, includeEofCr);
    }
    return step;
  }

  /**
   * @template {import('./document.js').Step} T
   * @param {T} step
   * @returns {T}
   */
  #carryThrough(step) {
    for (const change of step.changes) this.#shiftPositions(change.edit);
    return step;
  }
}
