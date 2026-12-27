// The editor hosts hold: a `Surface` and the `Input` interpreter that drives
// it.
//
// An `Editor` built with `new Editor(text, keymap)` is vi, and keeps vi's API:
// `mode`, `selection()`, the register and key notation. The host operations —
// `applyEdits`, `setText`, `jumpTo` — are the same for every interpreter: the
// surface prepares and applies them, and the interpreter is told at the points
// where its state has to follow. `Editor.withInput` takes any other.

import * as M from './motion.js';
import { checkedText } from './buffer.js';
import { keys as parseKeys } from './keys.js';
import { HostView, Surface, applyHostBatch, assertBound, assertByteOffset, beginGroupAt, carrySurface, checkedIndent, checkedLineComment, checkedViewport, clampAnchor, endGroupAt, placeSurface, prepareHostBatch } from './surface.js';
import { Plain, performPlain, plainAnchor, plainClaimsKey, plainDriver, plainSelection, plainUndoGroupId } from './plain.js';
import { Vi, viDriver, viHandleKey, viInsertGroupEdits, viSelect, viSelection, viSubstitute, viUndoGroupId } from './vi.js';

export { EditError } from './surface.js';

/** @typedef {import('./keys.js').Key} Key */
/** @typedef {import('./buffer.js').Edit} Edit */
/** @typedef {import('./surface.js').TextEdit} TextEdit */
/** @typedef {import('./input.js').Input} Input */
/**
 * What an edit is told as.
 * @typedef {{ type: 'edit', edit: Edit }} EditEffect
 */
/**
 * @typedef {EditEffect | { type: 'mode', mode: number } |
 *   { type: 'scroll', scroll: number } | { type: 'prompt', text: string } | { type: 'bell' } |
 *   { type: 'searchFailed', message: string } |
 *   { type: 'host', id: string, count: number | null } |
 *   { type: 'recordingStarted', register: string } |
 *   { type: 'recordingStopped', register: string }} Effect
 */
/**
 * What a `:s` did: one edit effect per changed match, applied last to first;
 * how many matches were replaced, ones replaced by the same text included; and
 * how many rows those were on.
 * @typedef {{ effects: EditEffect[], count: number, rows: number }} Substituted
 */

/**
 * A frozen copy of `edit`, points included, for a hook to read.
 * @param {Edit} edit
 * @returns {Readonly<Edit>}
 */
function frozenEdit(edit) {
  return Object.freeze({
    ...edit,
    startPoint: Object.freeze({ ...edit.startPoint }),
    oldEndPoint: Object.freeze({ ...edit.oldEndPoint }),
    newEndPoint: Object.freeze({ ...edit.newEndPoint }),
  });
}

/**
 * Every interpreter installed in an editor, from the moment its installation
 * starts. An interpreter's state (vi's mode, its open undo group, its insert
 * session) describes one document, so installing is one-way: a second editor
 * may not take it, even after the first is gone.
 * @type {WeakSet<object>}
 */
const INSTALLED = new WeakSet();

/**
 * What the editor drives: a built-in interpreter's package-private door, or
 * a third-party `Input` itself.
 * @param {Input | Plain | Vi} input
 * @returns {Input}
 */
function driverOf(input) {
  if (input instanceof Plain) return plainDriver(input);
  if (input instanceof Vi) return viDriver(input);
  return input;
}

/**
 * The interpreter `withInput` hands the constructor, which takes it in place
 * of a new `Vi`; null otherwise.
 * @type {Input | Plain | Vi | null}
 */
let given = null;

/** An editing surface driven by an input interpreter, vi by default. */
export class Editor {
  /** @type {Input | Plain | Vi} */
  #input;
  /** @type {Input} What the editor calls; see `driverOf`. */
  #drive;
  #surface;

  // The JSDoc must sit directly on the constructor: the published
  // declarations are emitted from it (test/types.test.js).
  /**
   * A vi editor.
   * @param {string} [text]
   * @param {import('./keymap.js').Keymap} [keymap]
   */
  constructor(text = '', keymap = undefined) {
    const surface = new Surface(text);
    const input = given ?? new Vi(keymap);
    given = null;
    if (INSTALLED.has(input)) {
      throw new TypeError('this interpreter already drives an editor; give each editor its own');
    }
    // Reserved through the hook, so the hook cannot install it elsewhere,
    // and released if no editor comes of it.
    INSTALLED.add(input);
    try {
      const drive = driverOf(input);
      drive.attach?.(new HostView(surface));
      this.#drive = drive;
    } catch (error) {
      INSTALLED.delete(input);
      throw error;
    }
    this.#surface = surface;
    this.#input = input;
  }

  /**
   * An editor driven by `input` instead of vi. The vi queries — `mode`,
   * `selection()` and the rest — are vi's alone and throw here unless `input`
   * is a `Vi`.
   *
   * Installing is a fresh start and one-way. The editor calls `input.attach`,
   * where the built-in interpreters drop everything they knew about another
   * document and keep only their configuration (vi's keymap, register,
   * macros and last find and search). An interpreter installed in one editor
   * cannot be installed in another: this throws a `TypeError`. If `attach`
   * throws, no editor is made and `input` may be installed again.
   * @param {string} text
   * @param {Input | Plain | Vi} input
   * @returns {Editor}
   */
  static withInput(text, input) {
    given = input;
    try {
      return new Editor(text);
    } finally {
      given = null;
    }
  }

  /** A Plain editor. @param {string} [text] */
  static plain(text = '') {
    return Editor.withInput(text, new Plain());
  }

  // -- queries ---------------------------------------------------------

  /** The interpreter, fixed for the editor's life. @returns {Input | Plain | Vi} */
  get input() {
    return this.#input;
  }

  /** The surface paired with this editor's interpreter. */
  get surface() {
    return this.#surface;
  }

  get #plain() {
    if (this.#input instanceof Plain) return this.#input;
    throw new TypeError('this editor does not use Plain');
  }

  /** The active half-open selection in a Plain editor, if any. */
  plainSelection() {
    void this.#plain; // throws unless Plain drives this editor
    return plainSelection(this.#surface);
  }

  /** The fixed end of a Plain selection, if any. */
  plainAnchor() {
    void this.#plain; // throws unless Plain drives this editor
    return plainAnchor(this.#surface);
  }

  /** Run an operation on the attached Plain interpreter.
   * @param {import('./plain.js').PlainOp} action
   */
  performPlain(action) {
    return performPlain(this.#plain, this.#surface, action);
  }

  /** Whether Plain claims a key in the editor's current state.
   * @param {import('./input-key.js').InputKey} input
   */
  claimsPlainKey(input) {
    void this.#plain; // throws unless Plain drives this editor
    return plainClaimsKey(this.#surface, input);
  }

  /** Close the Plain group if it is still the one the host armed.
   * @param {number} id
   */
  breakPlainIdleGroup(id) {
    if (plainUndoGroupId(this.#plain, this.#surface) === id) {
      performPlain(this.#plain, this.#surface, { op: 'breakGroup' });
    }
  }

  /**
   * The interpreter's open undo group, for a host to arm an idle timeout
   * for or tag its edit reports with: Plain's group, or vi's insert
   * session's. A host edit that splits vi's session starts a new one. Null
   * when none is open, and for other interpreters.
   * @returns {number | null}
   */
  get undoGroupId() {
    const input = this.#input;
    if (input instanceof Plain) return plainUndoGroupId(input, this.#surface);
    if (input instanceof Vi) return viUndoGroupId(input, this.#surface);
    return null;
  }

  /** @returns {import('./buffer.js').TextBuffer} */
  get buffer() {
    return this.#surface.buffer;
  }

  /** The caret, as a byte offset. @returns {number} */
  get cursor() {
    return this.#surface.cursor;
  }

  /** Remembered jump positions, oldest first. @returns {number[]} */
  get jumps() {
    return this.#surface.jumps;
  }

  /** Host-supplied viewport facts. */
  get viewport() {
    return this.#surface.viewport;
  }

  /** Host-supplied indentation policy, frozen; see `setIndent`. */
  get indent() {
    return this.#surface.indent;
  }

  /** What the host says starts a line comment, or null; see `setLineComment`. */
  get lineComment() {
    return this.#surface.lineComment;
  }

  /** The document and its history. @returns {import('./document.js').Document} */
  get doc() {
    return this.#surface.doc;
  }

  /**
   * What made the text: one object for each undo step now applied, oldest
   * first, after one that stands for the text the editor opened with. Undo
   * takes the last away and redo brings the same object back, so a host can
   * remember something about a step by its identity. A group still open that
   * holds changes is the last step, and keeps its object when it closes.
   * @returns {readonly object[]}
   */
  undoPath() {
    const { doc } = this.#surface;
    const steps = doc.groups.slice(0, doc.at).map((group) => group.changes);
    return [doc, ...steps, ...(doc.open.length > 0 ? [doc.open] : [])];
  }

  /** @returns {string} */
  text() {
    return this.#surface.buffer.toString();
  }

  /** Cursor position as a row and byte column. @returns {import('./buffer.js').Point} */
  cursorPoint() {
    return this.#surface.buffer.pointAt(this.#surface.cursor);
  }

  /** What a host shows of the interpreter's state. @returns {import('./input.js').Status} */
  status() {
    return this.#drive.status();
  }

  // -- vi's queries ----------------------------------------------------

  /** The interpreter, when it is vi. @returns {Vi} */
  get vi() {
    return this.#vi;
  }

  // Every internal use goes through this, never the public getter, which a
  // subclass can override: it would pair another editor's vi with this
  // editor's surface. Plain's route is `#plain`.
  get #vi() {
    if (!(this.#input instanceof Vi)) throw new TypeError('this editor is not driven by vi');
    return this.#input;
  }

  /** vi's mode. @returns {number} */
  get mode() {
    return this.#vi.mode;
  }

  /** @returns {import('./keymap.js').Keymap} */
  get keymap() {
    return this.#vi.keymap;
  }

  /** The unnamed register. @returns {import('./buffer.js').Register} */
  get register() {
    return this.#vi.register;
  }

  /** The macro being recorded. @returns {{ register: string, script: Key[] } | null} */
  get recording() {
    return this.#vi.recording;
  }

  /** Keys of the last buffer-changing command, for `.`. @returns {Key[]} */
  get lastChange() {
    return this.#vi.lastChange;
  }

  /** Keys accumulated while an insert session is open. @returns {Key[] | null} */
  get changeKeys() {
    return this.#vi.changeKeys;
  }

  /**
   * The visual selection as a byte range, inclusive of the character under the
   * cursor — which is what makes `vd` delete what you can see.
   * @returns {[number, number] | null}
   */
  selection() {
    return viSelection(this.#vi, this.#surface);
  }

  /**
   * While vi's insert group is open, the edits this insert session has made
   * so far and still applies, in application order: undo inside the session
   * takes edits out, and redo puts them back. This can include the command
   * that entered insert, such as the deletion from `cw`. A host group open around several
   * sessions undoes them together, but only the current session's edits are
   * returned. Hosts can recognize their own edits by
   * identity. The records are the history's own: read them, never change
   * them.
   * @returns {readonly import('./document.js').ReadonlyEdit[]}
   */
  insertGroupEdits() {
    return viInsertGroupEdits(this.#vi, this.#surface);
  }

  /**
   * The offset remembered under a named or automatic mark.
   * @param {string} name
   * @returns {number | null}
   */
  mark(name) {
    return this.#vi.mark(name);
  }

  /** Keys of a partially-typed command, for a `showcmd` indicator. @returns {Key[]} */
  pendingKeys() {
    return this.#vi.pendingKeys();
  }

  /**
   * The keys of a half-typed binding, without its count: `g` once `2g` is
   * typed. Empty when the next key is something else, such as an operator's
   * target, the character `f` looks for, or part of a search.
   * @returns {Key[]}
   */
  pendingPath() {
    return this.#vi.pendingPath();
  }

  /**
   * The `/` or `?` line being typed, for a host that shows it as it does its
   * `:` line; null otherwise. `pendingKeys` holds its keys too.
   * @returns {string | null}
   */
  pendingSearch() {
    return this.#vi.pendingSearch();
  }

  // -- host operations -------------------------------------------------

  /**
   * Move to a host-supplied location, remembering the position left behind.
   * @param {number} offset
   */
  jumpTo(offset) {
    assertByteOffset(offset);
    // The interpreter's policy first: a custom `bound` may throw, and the jump
    // must not be remembered for a move that never happened.
    const bound = this.#drive.bound();
    assertBound(bound);
    const eofCr = Boolean(this.#drive.eofIncludesCr?.() ?? false);
    this.#surface.pushJump();
    const before = this.#surface.cursor;
    placeSurface(this.#surface, offset, bound, eofCr);
    if (bound === M.PAST_END && this.#surface.anchor === this.#surface.cursor) this.#surface.anchor = null;
    this.#drive.onJump?.(new HostView(this.#surface), before, this.#surface.cursor);
  }

  /**
   * Make the bytes from `start` to `end` vi's visual selection, with the caret
   * at `end`: put `end` first for one that runs backwards. Both are clamped,
   * and with nothing between them only the caret moves.
   *
   * Keys half typed are dropped and an insert session ends, whatever the keymap
   * binds, and a macro being recorded sees none of it. The position left behind
   * goes on the jump list, and `.` repeats an operator on this selection as it
   * does after `gv`.
   * @param {number} start
   * @param {number} end
   * @returns {Effect[]} the change of mode, if there was one
   */
  select(start, end) {
    assertByteOffset(start);
    assertByteOffset(end);
    return viSelect(this.#vi, this.#surface, start, end);
  }

  /**
   * Replace the whole buffer, resetting cursor and history-independent state.
   *
   * This is an undo step of its own. An open insert session ends here: what it
   * typed is the step before, and `.` still repeats the change before it.
   * @param {string} text
   * @returns {Edit}
   */
  setText(text) {
    // Before the hook: an interpreter's beforeReset closes its insert group or
    // opens a bracket around the reset, which a throw in between would strand.
    checkedText(text);
    this.#drive.beforeReset?.(new HostView(this.#surface));
    const edit = this.#surface.reset(text);
    this.#drive.afterReset?.(new HostView(this.#surface));
    return edit;
  }

  /**
   * Apply edits made outside the editor — a formatter's, a language server's —
   * as one undo step of their own.
   *
   * Offsets are UTF-8 byte offsets into the buffer as it stands now, like
   * every other offset here. The edits must not overlap; they may touch, and
   * several may start at the same offset if all but the last are insertions
   * (LSP's rule), in which case they land in list order. Anything else, an
   * offset past the buffer or inside a character, or a `cursorAfter` that
   * names no edit, throws an {@link EditError} and changes nothing.
   *
   * Each edit is first trimmed to the bytes it actually changes, so an edit
   * that rewrites a whole row or the whole buffer with mostly the same text
   * touches only what differs, and one that changes nothing is dropped. A
   * batch that changes nothing returns no effects and leaves no undo step. To
   * turn a formatter's whole-text answer into edits, see `editsBetween`.
   *
   * The caret stays on the character it was on: an insertion exactly at it
   * pushes it along, and a replacement that covers it pulls it to the
   * replacement's start. A visual anchor follows the same rule. Marks and the
   * jump list are carried through by {@link shift}, as for any edit. The
   * remembered column for `j`/`k` survives unless the caret's row or column
   * changed. `.` and macros never see the edits.
   *
   * During an insert session the edits still get their own undo step, so the
   * typing before them and after them undo separately — unless `joinInsert`
   * asks for them to belong to the session, as an accepted completion does.
   * `cursorAfter: i` puts the caret at the end of `edits[i]`'s text instead of
   * carrying it.
   *
   * @param {readonly TextEdit[]} edits
   * @param {{ cursorAfter?: number, joinInsert?: boolean }} [options]
   * @returns {EditEffect[]} one edit effect per changed edit, applied last to
   *   first, so each is in the coordinates of the buffer it was applied to
   */
  applyEdits(edits, options = {}) {
    // Every host getter is read exactly once, into plain values, before
    // anything is validated or changed; a getter that edits the document has
    // run before the batch exists, so the batch is checked against its result.
    const batch = prepareHostBatch(this.#surface, edits, options);
    // Frozen, so a hook can read the batch but not rewrite what was validated.
    for (const change of batch.changes) Object.freeze(change);
    Object.freeze(batch.changes);
    const buffer = this.#surface.buffer;
    const stamp = buffer.stamp;
    const unchanged = () => this.#surface.buffer === buffer && buffer.stamp === stamp;
    // Everything that may throw before the interpreter is told: a built-in
    // interpreter's hook opens a group the rest of this call closes.
    const bound = this.#drive.bound();
    assertBound(bound);
    const eofCr = Boolean(this.#drive.eofIncludesCr?.() ?? false);
    if (!unchanged()) throw new TypeError('the document changed during host edit validation');
    this.#drive.beforeHostEdit?.(new HostView(this.#surface), Object.freeze(batch));
    // Only a third-party hook holding the editor can get here; its own state
    // is its own to restore.
    if (!unchanged()) throw new TypeError('the document changed during host edit validation');
    const start = this.#surface.cursor;
    /** @type {Edit[]} */
    let applied = [];
    let carried = start;
    if (batch.changes.length > 0) {
      const before = M.graphemeCol(this.#surface.buffer, start, eofCr);
      const group = beginGroupAt(this.#surface, start, null);
      ({ edits: applied, caret: carried } = applyHostBatch(this.#surface, batch, start));
      if (batch.placed !== null) placeSurface(this.#surface, batch.placed, bound, eofCr);
      else carrySurface(this.#surface, carried, before, bound, eofCr);
      clampAnchor(this.#surface, bound, eofCr);
      endGroupAt(this.#surface, group, this.#surface.cursor, null);
    } else if (batch.placed !== null) {
      placeSurface(this.#surface, batch.placed, bound, eofCr);
      clampAnchor(this.#surface, bound, eofCr);
    }
    // Copies: the applied edits are the history's own records and the effects
    // the host gets, so a hook must not be able to rewrite them.
    const done = { edits: Object.freeze(applied.map(frozenEdit)), placed: batch.placed !== null, carried };
    this.#drive.afterHostEdit?.(new HostView(this.#surface), Object.freeze(done));
    return applied.map((edit) => /** @type {EditEffect} */ ({ type: 'edit', edit }));
  }

  /**
   * Replace the viewport facts. Throws a `RangeError`, changing nothing,
   * unless both are nonnegative integers. The editor keeps a frozen copy.
   * @param {{ topRow: number, height: number }} viewport
   */
  setViewport(viewport) {
    this.#surface.viewport = checkedViewport(viewport);
  }

  /**
   * Replace the indentation policy shift operators use. Throws a
   * `RangeError`, changing nothing, unless both widths are integers from 0 to
   * `MAX_INDENT_WIDTH`. The editor keeps a frozen copy.
   * @param {{ shiftWidth: number, tabWidth: number, useTabs: boolean }} indent
   */
  setIndent(indent) {
    this.#surface.indent = checkedIndent(indent);
  }

  /**
   * Say what starts a line comment (`#`, `//`), for `gc`. With null, `gc`
   * rings the bell. Throws a `RangeError`, changing nothing, when the marker
   * is empty or holds ASCII whitespace.
   * @param {string | null} marker
   */
  setLineComment(marker) {
    this.#surface.lineComment = checkedLineComment(marker);
  }

  // -- input -----------------------------------------------------------

  /**
   * Feed one key as the host reported it, Shift and all. vi reads it through
   * `coreKey`.
   * @param {import('./input-key.js').InputKey} input
   * @returns {Effect[]}
   */
  handleInput(input) {
    return this.#drive.handleInput(this.#surface, input);
  }

  /**
   * Feed one key in vi's spelling.
   * @param {Key} key
   * @returns {Effect[]}
   */
  handleKey(key) {
    return viHandleKey(this.#vi, this.#surface, key);
  }

  /**
   * Run an ex line, without its `:`, if it is a substitute command:
   * `[range]s/pattern/replacement/[flags]`. Null means it is some other
   * command, for the host to try.
   *
   * The range is `%`, or one or two of a row number, `.`, `$`, `'<` and `'>`;
   * with none it is the caret's row. The first match on each row is replaced,
   * or every one with the flag `g`; `i` and `I` ignore case and heed it. An
   * empty pattern is the last search, and any other becomes it. The delimiter
   * may be `#` as well as `/`.
   *
   * The whole change is one undo step. The caret goes to the last row changed,
   * and where it was goes on the jump list. `.` and macros never see it. An
   * error, which is a message for the user, changes no text; a pattern that
   * matched nothing still becomes the last search.
   * @param {string} line
   * @returns {Substituted | { error: string } | null}
   */
  substitute(line) {
    return viSubstitute(this.#vi, this.#surface, checkedText(line));
  }

  /**
   * @param {readonly Key[]} sequence
   * @returns {Effect[]}
   */
  handleKeys(sequence) {
    /** @type {Effect[]} */
    const out = [];
    for (const key of sequence) {
      const effects = this.handleKey(key);
      for (const effect of effects) out.push(effect);
    }
    return out;
  }

  /**
   * Feed a key sequence written in vi notation.
   * @param {string} spec
   * @returns {Effect[]}
   */
  typeKeys(spec) {
    return this.handleKeys(parseKeys(spec));
  }
}
