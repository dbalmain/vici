// The reducer: `(state, key) -> (state, effects)`.
//
// This is the only stateful type here. It owns the cursor, the mode, the
// pending parser, the register and the jump list, and it drives the document
// and the motion layer.
//
// # Why the reducer shape earns its keep
//
// Because a keystroke is the unit of input and every resolution hands back the
// keys it consumed, three features collapse into one mechanism: dot-repeat
// stores the keys of the last change and re-feeds them, macros store the keys
// between `q{reg}` and `q` and re-feed them, and tests are keystroke scripts.
// Replaying keys rather than re-executing commands is what makes `.` correct
// for `ciwfoo<Esc>` without any special handling of the typed text.

import * as C from './command.js';
import * as M from './motion.js';
import { Document } from './document.js';
import { shift, encode, Register } from './buffer.js';
import { commonEnds, decodeMiddle, utf8Length } from './diff.js';
import { keys as parseKeys } from './keys.js';
import { vim } from './keymap.js';
import { PENDING, COMMAND, REJECTED, Pending } from './pending.js';
import { recase, isSpace } from './unicode.js';

/** How deep `.` and `@` may nest before the editor refuses, so a self-playing macro terminates. */
const MAX_REPLAY_DEPTH = 64;
/**
 * What one keystroke may repeat, in bytes of text. Past it, the command that
 * would repeat more does nothing and rings the bell.
 *
 * A count, or a macro that plays itself, can ask for more text than a string can
 * hold. Refusing beats making as many copies as fit, because nobody asked for
 * that number either. The size is what fits in well under a gigabyte here when
 * the text is all line breaks, and Rust must agree on it.
 */
const MAX_REPEATED = 16 * 1024 * 1024;
/**
 * What replaying one key costs of `MAX_REPEATED`. An undo entry and an effect
 * take far more room than the character they insert.
 */
const REPLAYED_KEY_COST = 128;
/** Oldest jump entries are discarded once the list reaches this size. */
const MAX_JUMPS = 100;
/** Automatic marks occupy the slots after the lowercase user marks. */
const AUTO_MARKS = '<>[]^';

/** @typedef {import('./keys.js').Key} Key */
/** @typedef {import('./buffer.js').Edit} Edit */
/** @typedef {import('./motion.js').Span} Span */
/**
 * @typedef {{ type: 'edit', edit: Edit } | { type: 'mode', mode: number } |
 *   { type: 'scroll', scroll: number } | { type: 'prompt' } | { type: 'bell' } |
 *   { type: 'recordingStarted', register: string } |
 *   { type: 'recordingStopped', register: string }} Effect
 */

/**
 * A replacement of `[from, to)` by `text`, made outside the editor.
 * @typedef {{ from: number, to: number, text: string }} TextEdit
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

/** @typedef {{ from: number, to: number }} Range */

// The chords a terminal sends as the bytes of Tab and Esc. SHIFT makes no
// difference to a character, so it changes neither.
const CTRL_I = /^<(?:C-|C-S-|S-C-)[iI]>$/;
const CTRL_BRACKET = /^<(?:C-|C-S-|S-C-)\[>$/;

/**
 * What an insert or replace session has to remember until it ends.
 *
 * - `start`: where its text starts, carried through every edit. The text from
 *   there to the cursor is what `<C-u>` deletes and what a count repeats.
 * - `copies`: how many copies of the text `<Esc>` leaves behind: the count of
 *   `3i`, or 1 once the caret has moved somewhere the session did not type to.
 * - `rows`: `o` and `O` put each copy on a row of its own.
 * - `column`: the column `<Up>` and `<Down>` aim for instead of the caret's. In
 *   vi a counted insert leaves the remembered column where it was before the
 *   command, until the caret first moves; then it is the one reached. `null` without a count.
 *
 * @typedef {{ start: number, copies: number, rows: boolean, column: number | null }} InsertSession
 */

/**
 * Throw unless `value` can be a byte offset. `jumpTo` and `applyEdits` are the
 * only ways a host offset reaches the caret, and both check theirs, so a
 * fractional or string caret cannot be stored.
 * @param {unknown} value
 * @returns {number}
 */
function byteOffset(value) {
  if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 0) {
    throw new TypeError(`not a byte offset: ${String(value)}`);
  }
  return /** @type {number} */ (value);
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

/** @type {Effect} */
const BELL = { type: 'bell' };

/**
 * @param {string} name
 * @returns {number} slot, or -1
 */
function markIndex(name) {
  if (name >= 'a' && name <= 'z') return name.charCodeAt(0) - 97;
  const auto = AUTO_MARKS.indexOf(name);
  return auto < 0 ? -1 : 26 + auto;
}

/**
 * The delimiters and padding convention selected by a surround key.
 * @param {string} delimiter
 * @returns {[string, string, boolean] | null}
 */
function surroundPair(delimiter) {
  switch (delimiter) {
    case '(':
      return ['(', ')', true];
    case '[':
      return ['[', ']', true];
    case '{':
      return ['{', '}', true];
    case '<':
      return ['<', '>', true];
    case ')':
      return ['(', ')', false];
    case ']':
      return ['[', ']', false];
    case '}':
      return ['{', '}', false];
    case '>':
      return ['<', '>', false];
    case '"':
    case "'":
    case '`':
      return [delimiter, delimiter, false];
    default:
      return null;
  }
}

/** Motions that cross enough of the buffer to deserve a return point. */
function pushesJump(motion) {
  switch (motion.k) {
    case M.GOTO_ROW:
    case M.GOTO_FIRST_ROW:
    case M.PARAGRAPH:
    case M.MATCH_PAIR:
    case M.SCREEN_TOP:
    case M.SCREEN_MIDDLE:
    case M.SCREEN_BOTTOM:
    case M.TO_OFFSET:
    case M.SEARCH:
    case M.REPEAT_SEARCH:
      return true;
    default:
      return false;
  }
}

/** A vi-like editor over a document. */
export class Editor {
  /**
   * @param {string} [text]
   * @param {import('./keymap.js').Keymap} [keymap]
   */
  constructor(text = '', keymap = vim()) {
    this.doc = new Document(text);
    this.keymap = keymap;
    /** Host-supplied indentation policy. Shift width, tab width, and whether to render tabs. */
    this.indent = { shiftWidth: 4, tabWidth: 8, useTabs: false };
    /** Host-supplied viewport facts. Height zero means no host has reported one. */
    this.viewport = { topRow: 0, height: 0 };
    this.pending = new Pending();
    this.mode = C.NORMAL;
    this.cursor = 0;
    /** Remembered column for `j`/`k`. `STICKY_END` means "row end". */
    this.sticky = 0;
    /** @type {number | null} Visual-mode anchor; the other end of the selection. */
    this.anchor = null;
    /** The unnamed register. */
    this.register = new Register(EMPTY_BYTES, false);
    /** @type {number[]} Places left by far motions and host-side jumps. */
    this.jumps = [];
    /** An entry being visited, or `jumps.length` when the caret is at the present. */
    this.jumpAt = 0;
    /** @type {(number | null)[]} Named and automatic positions, shifted through every edit. */
    this.marks = new Array(31).fill(null);
    /** @type {import('./motion.js').Find | null} */
    this.lastFind = null;
    /** @type {[string, boolean] | null} */
    this.lastSearch = null;
    /** @type {Key[]} Keys of the last buffer-changing command, for `.`. */
    this.lastChange = [];
    /**
     * Where the edit begins in `lastChange`, past the keys that shaped the
     * selection it ran on. Zero when the change had no selection.
     * @type {number}
     */
    this.lastChangeEdit = 0;
    /** @type {Key[] | null} Keys accumulated while an insert session is open. */
    this.changeKeys = null;
    /**
     * `lastChangeEdit` for the session `changeKeys` is collecting, since a
     * visual `c` opens one and the seam has to outlive it.
     * @type {number}
     */
    this.changeEdit = 0;
    /** @type {Key[]} Keys that have shaped the current visual selection, for `.` to replay. */
    this.visualKeys = [];
    /** @type {{ register: string, script: Key[] } | null} */
    this.recording = null;
    /** @type {Map<string, Key[]>} */
    this.macros = new Map();
    this.replayDepth = 0;
    /**
     * The command being run asked for more than `MAX_REPEATED` and did nothing,
     * so `.` must not remember it either.
     */
    this.refused = false;
    /** What is left of `MAX_REPEATED` for the keystroke being handled. */
    this.allowance = MAX_REPEATED;
    /** True while an insert session's undo group is open. */
    this.insertGroup = false;
    /**
     * Non-null exactly while in insert or replace mode.
     * @type {InsertSession | null}
     */
    this.session = null;
    /**
     * Reused motion context: `resolve` never retains it.
     * @type {import('./motion.js').Context}
     */
    this.ctx = { sticky: 0, lastFind: null, lastSearch: null, viewport: this.viewport, bound: M.ON_CHAR };
  }

  // -- queries ---------------------------------------------------------

  /** @returns {import('./buffer.js').TextBuffer} */
  get buffer() {
    return this.doc.buffer;
  }

  /** @returns {string} */
  text() {
    return this.doc.buffer.toString();
  }

  /** Cursor position as a row and byte column. @returns {import('./buffer.js').Point} */
  cursorPoint() {
    return this.buffer.pointAt(this.cursor);
  }

  /**
   * The visual selection as a byte range, inclusive of the character under the
   * cursor — which is what makes `vd` delete what you can see.
   * @returns {[number, number] | null}
   */
  selection() {
    if (this.anchor === null) return null;
    const buf = this.buffer;
    const anchor = this.anchor;
    if (this.mode === C.VISUAL) {
      const start = Math.min(anchor, this.cursor);
      const end = Math.max(anchor, this.cursor);
      return [start, M.resolve(buf, end, RIGHT, null, this.#ctx(M.PAST_END)) ?? end];
    }
    if (this.mode === C.VISUAL_LINE) {
      return M.rowSpan(buf, buf.rowOf(Math.min(anchor, this.cursor)), buf.rowOf(Math.max(anchor, this.cursor)));
    }
    return null;
  }

  /**
   * The offset remembered under a named or automatic mark.
   * @param {string} name
   * @returns {number | null}
   */
  mark(name) {
    const index = markIndex(name);
    return index < 0 ? null : this.marks[index];
  }

  /** Keys of a partially-typed command, for a `showcmd` indicator. @returns {Key[]} */
  pendingKeys() {
    return this.pending.keys;
  }

  /**
   * Move to a host-supplied location, remembering the position left behind.
   * @param {number} offset
   */
  jumpTo(offset) {
    byteOffset(offset);
    this.#pushJump();
    const before = this.cursor;
    this.#place(offset);
    this.#noteSessionMove(before);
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
    this.#closeInsertGroup();
    this.changeKeys = null;
    const edit = this.doc.replace(0, this.buffer.length, text);
    this.cursor = 0;
    this.sticky = 0;
    this.anchor = null;
    this.pending.reset();
    this.mode = C.NORMAL;
    this.jumps = [];
    this.jumpAt = 0;
    this.marks.fill(null);
    this.session = null;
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
   * @returns {Effect[]} one edit effect per changed edit, applied last to
   *   first, so each is in the coordinates of the buffer it was applied to
   */
  applyEdits(edits, options = {}) {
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
    /** @type {Effect[]} */
    const effects = [];
    if (changes.length === 0) {
      if (placed !== null) this.#placeSessionCursor(placed, this.cursor);
      return effects;
    }
    const split = this.insertGroup && !joinInsert;
    if (split) {
      // The count's copies have to undo with the text they copy, and this is
      // about to put that text in a step of its own.
      this.#dropCopies();
      this.#closeInsertGroup();
    }
    const before = M.graphemeCol(this.buffer, this.cursor);
    this.doc.beginGroup(this.cursor);
    let cursor = this.cursor;
    for (let i = changes.length - 1; i >= 0; i -= 1) {
      const { from, to, text } = changes[i];
      this.#edit(from, to, text, effects);
      const edit = /** @type {{ edit: Edit }} */ (effects[effects.length - 1]).edit;
      cursor = stayOnChar(edit, cursor);
    }
    this.#rememberChange(effects);
    if (placed !== null) this.#placeSessionCursor(placed, cursor);
    else this.#carryCursor(cursor, before);
    this.doc.endGroup(this.cursor);
    if (split) this.#openInsertGroup();
    return effects;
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

  /**
   * Put the caret where outside edits carried it. The remembered column for
   * `j`/`k` is refreshed only if the caret's grapheme column (`before` was it)
   * changed, and `$` survives while the caret is still at its row's end: an
   * edit elsewhere, including a line added or removed above, must not change
   * where the next `j` goes.
   * @param {number} byte
   * @param {number} before
   */
  #carryCursor(byte, before) {
    const sticky = this.sticky;
    this.#place(byte);
    const row = this.buffer.rowOf(this.cursor);
    const rowEnd = M.clamp(this.buffer, this.buffer.rowContentEnd(row), this.#bound());
    if (M.graphemeCol(this.buffer, this.cursor) === before || (sticky === M.STICKY_END && this.cursor === rowEnd)) {
      this.sticky = sticky;
    }
  }

  /** @param {{ topRow: number, height: number }} viewport */
  setViewport(viewport) {
    this.viewport = viewport;
    this.ctx.viewport = viewport;
  }

  /** @param {{ shiftWidth: number, tabWidth: number, useTabs: boolean }} indent */
  setIndent(indent) {
    this.indent = indent;
  }

  // -- input -----------------------------------------------------------

  /**
   * Feed one key.
   * @param {Key} key
   * @returns {Effect[]}
   */
  handleKey(key) {
    // Rust folds `<C-i>` into `<Tab>` and `<C-[>` into `<Esc>` inside
    // `Key::new`, which every key it builds goes through. Keys here are plain
    // strings a host may write by hand, so this is the equivalent door — and it
    // has to be before the recorder, or a macro would store a spelling the
    // keymap never answers.
    if (CTRL_I.test(key)) key = '<Tab>';
    else if (CTRL_BRACKET.test(key)) key = '<Esc>';
    // A bare `q` stops recording, so it must be caught before the parser can
    // treat it as "await a register". Recording is editor state, which is why
    // the parser cannot decide this.
    if (
      this.replayDepth === 0 &&
      this.mode === C.NORMAL &&
      this.recording !== null &&
      key === 'q' &&
      this.pending.idle
    ) {
      const { register, script } = this.recording;
      this.recording = null;
      this.macros.set(register, script);
      return [/** @type {Effect} */ ({ type: 'recordingStopped', register })];
    }

    // Record raw keys, not resolved commands. Replayed keys are excluded, so
    // `@a` inside a recording stores `@a` rather than its expansion.
    if (this.replayDepth === 0 && this.recording !== null) this.recording.script.push(key);
    if (this.changeKeys !== null) this.changeKeys.push(key);

    if (this.replayDepth === 0) this.allowance = MAX_REPEATED;

    const resolution = this.pending.feed(key, this.mode, this.keymap);
    if (resolution.r === PENDING) return [];
    if (resolution.r === REJECTED) return [BELL];
    if (resolution.r !== COMMAND) return [];

    const command = resolution.command;
    const consumed = /** @type {Key[]} */ (resolution.keys);
    const wasVisual = C.isVisual(this.mode);
    this.refused = false;
    const effects = this.#run(command, /** @type {number | null} */ (resolution.count));
    if (this.refused) return effects;
    // Everything typed since the selection opened, so that `.` can replay the
    // shape and not just the operator. The operator's own key is not among
    // them: by the time it runs, visual mode is over.
    if (C.isVisual(this.mode)) {
      if (!wasVisual) this.visualKeys.length = 0;
      for (const k of consumed) this.visualKeys.push(k);
    }
    this.#noteChange(command, consumed);
    return effects;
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

  // -- execution -------------------------------------------------------

  /**
   * @param {number} bound
   * @returns {import('./motion.js').Context}
   */
  #ctx(bound) {
    const ctx = this.ctx;
    ctx.sticky = this.sticky;
    ctx.lastFind = this.lastFind;
    ctx.lastSearch = this.lastSearch;
    ctx.bound = bound;
    return ctx;
  }

  /** @returns {number} */
  #bound() {
    return this.mode === C.INSERT || this.mode === C.REPLACE ? M.PAST_END : M.ON_CHAR;
  }

  /**
   * Apply `motion` `times` from `at`, under `bound`.
   * @param {number} at
   * @param {import('./motion.js').Motion} motion
   * @param {number} times
   * @param {number} bound
   * @returns {number}
   */
  #step(at, motion, times, bound) {
    return M.resolve(this.buffer, at, motion, times, this.#ctx(bound)) ?? at;
  }

  /**
   * @param {number} mode
   * @param {Effect[]} effects
   */
  #setMode(mode, effects) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.cursor = M.clamp(this.buffer, this.cursor, this.#bound());
    effects.push({ type: 'mode', mode });
  }

  /**
   * Whether `times` copies of `size` bytes fit in what is left of
   * `MAX_REPEATED`, which they then use up. Everything that multiplies text or
   * replays keys has to ask here before it does either.
   * @param {number} size
   * @param {number} times
   * @returns {boolean}
   */
  #mayRepeat(size, times) {
    const cost = size * times;
    if (cost > this.allowance) return false;
    this.allowance -= cost;
    return true;
  }

  /**
   * Turn down a command that asked for too much, before it changed anything.
   * @param {Effect[]} effects
   */
  #refuse(effects) {
    this.refused = true;
    effects.push(BELL);
  }

  /**
   * `#mayRepeat` for a command whose count of one is no repetition: a `p` typed
   * directly puts back what was yanked, however large. Inside a replay even one
   * counts, or a macro could double a register without end.
   * @param {number} size
   * @param {number} times
   * @returns {boolean}
   */
  #mayRun(size, times) {
    return (times <= 1 && this.replayDepth === 0) || this.#mayRepeat(size, times);
  }

  /**
   * @param {number} start
   * @param {number} end
   * @param {string} text
   * @param {Effect[]} effects
   */
  #edit(start, end, text, effects) {
    if (start === end && text === '') return;
    const edit = this.doc.replace(start, end, text);
    this.#shiftPositions(edit);
    effects.push({ type: 'edit', edit });
  }

  /**
   * Every command runs inside an undo group, bracketed by the caret on either
   * side so undo and redo can put it back where the user was. Groups nest, so
   * this is safe while an insert session's group is already open. An empty
   * group is never pushed, so non-editing commands cost nothing.
   * @param {any} command
   * @param {number | null} count
   * @returns {Effect[]}
   */
  #run(command, count) {
    this.doc.beginGroup(this.cursor);
    const effects = this.#dispatch(command, count);
    this.#rememberChange(effects);
    this.doc.endGroup(this.cursor);
    return effects;
  }

  /**
   * @param {any} command
   * @param {number | null} count
   * @returns {Effect[]}
   */
  #dispatch(command, count) {
    /** @type {Effect[]} */
    const effects = [];
    const repeat = count ?? 1;

    switch (command.c) {
      case C.MOVE: {
        const target = this.#resolveMark(command.motion);
        if (target === null) {
          effects.push(BELL);
          break;
        }
        // A submitted pattern becomes the last search even when it has no
        // match; `n` then repeats that same failed search, as vi does.
        this.#rememberSearch(target);
        const vertical = target.k === M.UP || target.k === M.DOWN;
        const column = vertical ? (this.session?.column ?? null) : null;
        if (column !== null) this.sticky = column;
        let landed = M.resolve(this.buffer, this.cursor, target, count, this.#ctx(this.#bound()));
        if (landed === null) {
          effects.push(BELL);
          break;
        }
        const before = this.cursor;
        // With no row to go to the caret stays, even if it is not at the column
        // aimed for.
        if (vertical && this.buffer.rowOf(landed) === this.buffer.rowOf(before)) landed = before;
        if (landed !== before && pushesJump(target)) this.#pushJump();
        this.cursor = landed;
        this.#noteSessionMove(before);
        if (target.k === M.FIND) this.lastFind = /** @type {import('./motion.js').Find} */ (target);
        // Vertical movement consumes the sticky column without changing it;
        // `$` sticks to row ends, so a subsequent `j` stays at the end. After a
        // counted insert's own column, where it led is the one to keep.
        if (target.k === M.LAST_COLUMN) this.sticky = M.STICKY_END;
        else if (!vertical || column !== null) {
          this.sticky = M.graphemeCol(this.buffer, this.cursor);
        }
        break;
      }

      case C.OPERATE: {
        const target = command.target;
        if (target.t === C.T_MOTION) {
          if (target.motion.k === M.FIND) this.lastFind = target.motion;
          this.#rememberSearch(target.motion);
        }
        const span = this.#spanOf(command.operator, target, count);
        if (span === null) {
          effects.push(BELL);
          break;
        }
        this.#operate(command.operator, span, C.isVisual(this.mode) ? repeat : 1, effects);
        break;
      }

      case C.SELECT_OBJECT: {
        const span = M.objectSpan(this.buffer, this.cursor, command.around, command.object, repeat);
        if (span === null) {
          effects.push(BELL);
          break;
        }
        const start = span.lines ? this.buffer.rowStart(span.a) : span.a;
        const end = span.lines ? this.buffer.rowEnd(span.b) : span.b;
        this.anchor = start;
        this.#place(M.clamp(this.buffer, Math.max(end - 1, 0), M.ON_CHAR));
        break;
      }

      case C.ENTER_INSERT:
        this.#enterInsert(command.at, repeat, effects);
        break;

      case C.ENTER_REPLACE:
        this.#openInsertGroup();
        this.#setMode(C.REPLACE, effects);
        this.#openSession(1, false, null);
        break;

      case C.ENTER_VISUAL:
        if (this.mode === command.kind) {
          this.#leaveVisual(true, effects);
        } else {
          this.anchor = this.cursor;
          this.#setMode(command.kind, effects);
        }
        break;

      case C.ENTER_NORMAL:
        this.#leaveMode(true, effects);
        break;

      case C.ABORT_INSERT:
        // The interrupt stops the copies being made, not the count from being
        // part of the change: `.` and a macro still make them all.
        this.#leaveMode(this.replayDepth > 0, effects);
        break;

      case C.DELETE_CHAR: {
        const start = command.before ? this.#step(this.cursor, LEFT, repeat, M.ON_CHAR) : this.cursor;
        const end = command.before ? this.cursor : this.#step(this.cursor, RIGHT, repeat, M.PAST_END);
        if (start === end) {
          effects.push(BELL);
          break;
        }
        this.#yank({ lines: false, a: start, b: end });
        this.#edit(start, end, '', effects);
        this.#place(start);
        break;
      }

      case C.REPLACE_CHAR: {
        const end = this.#step(this.cursor, RIGHT, repeat, M.PAST_END);
        if (end === this.cursor) effects.push(BELL);
        else if (!this.#mayRepeat(utf8Length(command.text), repeat)) this.#refuse(effects);
        else this.#edit(this.cursor, end, command.text.repeat(repeat), effects);
        break;
      }

      case C.CHANGE_SURROUND:
        this.#changeSurround(command.from, command.to, effects);
        break;

      case C.DELETE_SURROUND:
        this.#deleteSurround(command.target, effects);
        break;

      case C.SURROUND_SELECTION:
        this.#surroundSelection(command.delimiter, effects);
        break;

      case C.SWAP_CASE: {
        const end = this.#step(this.cursor, RIGHT, repeat, M.PAST_END);
        if (end === this.cursor) {
          effects.push(BELL);
          break;
        }
        this.#edit(this.cursor, end, recase(this.buffer.textIn(this.cursor, end), 0), effects);
        this.#place(end);
        break;
      }

      case C.JOIN_ROWS:
        this.#joinRows(Math.max(repeat, 2), effects);
        break;

      case C.JOIN_SELECTION:
        this.#joinSelection(effects);
        break;

      case C.PUT:
        this.#put(command.before, repeat, effects);
        break;

      case C.UNDO:
        this.#revert(this.doc.undo(), effects);
        break;

      case C.REDO:
        this.#revert(this.doc.redo(), effects);
        break;

      case C.REPEAT: {
        const script = this.lastChange;
        if (C.isVisual(this.mode)) {
          // In visual mode `.` repeats the *edit* against the selection in
          // hand, so the keys that shaped the old one are dropped: `viwS)`
          // then `viw.` surrounds the second word too. A change with no
          // selection behind it has no edit to lift out of it, and replaying
          // the whole of `dw` here would leave a stray motion after the
          // operator.
          if (this.lastChangeEdit === 0 || this.lastChangeEdit >= script.length) {
            effects.push(BELL);
          } else {
            // The selection is spent by the first application, so a count
            // could only repeat the tail in normal mode afterwards — not what
            // asking for it means.
            for (const effect of this.#replay(script.slice(this.lastChangeEdit), 1)) effects.push(effect);
          }
        } else if (script.length === 0) effects.push(BELL);
        else for (const effect of this.#replay(script, repeat)) effects.push(effect);
        break;
      }

      case C.RECORD_MACRO:
        this.recording = { register: command.register, script: [] };
        effects.push(/** @type {Effect} */ ({ type: 'recordingStarted', register: command.register }));
        break;

      case C.PLAY_MACRO: {
        const script = this.macros.get(command.register);
        if (script === undefined) effects.push(BELL);
        else for (const effect of this.#replay(script, repeat)) effects.push(effect);
        break;
      }

      case C.SET_MARK: {
        const index = markIndex(command.name);
        if (index < 0) effects.push(BELL);
        else this.marks[index] = this.cursor;
        break;
      }

      case C.JUMP_BACK:
        this.#jumpBack(effects);
        break;

      case C.JUMP_FORWARD:
        this.#jumpForward(effects);
        break;

      case C.SCROLL: {
        const scroll = command.scroll;
        if (this.viewport.height !== 0 && scroll <= C.PAGE_UP) {
          const height = this.viewport.height;
          const down = scroll === C.HALF_PAGE_DOWN || scroll === C.PAGE_DOWN;
          // vi preserves two rows of overlap between full pages.
          const rows =
            scroll <= C.HALF_PAGE_UP ? Math.max(height >> 1, 1) : Math.max(height - 2, 1);
          const landed = this.#step(this.cursor, down ? DOWN : UP, rows, this.#bound());
          if (landed !== this.cursor) {
            this.#pushJump();
            this.cursor = landed;
          }
        }
        effects.push({ type: 'scroll', scroll });
        break;
      }

      case C.COMMAND_PROMPT:
        effects.push({ type: 'prompt' });
        break;

      case C.INSERT_TEXT: {
        const text = command.text;
        const end =
          this.mode === C.REPLACE ? this.#step(this.cursor, RIGHT, 1, M.PAST_END) : this.cursor;
        this.#edit(this.cursor, end, text, effects);
        this.cursor += byteLength(text);
        this.sticky = M.graphemeCol(this.buffer, this.cursor);
        break;
      }

      case C.INSERT_NEWLINE:
        this.#edit(this.cursor, this.cursor, '\n', effects);
        this.cursor += 1;
        this.sticky = 0;
        break;

      case C.DELETE_BACK: {
        const start = this.#prevPosition();
        if (start === this.cursor) {
          effects.push(BELL);
          break;
        }
        this.#edit(start, this.cursor, '', effects);
        this.cursor = start;
        this.sticky = M.graphemeCol(this.buffer, this.cursor);
        break;
      }

      case C.DELETE_WORD_BACK: {
        const start = M.resolve(this.buffer, this.cursor, WORD_BACK, null, this.#ctx(M.PAST_END)) ?? this.cursor;
        if (start >= this.cursor) {
          effects.push(BELL);
          break;
        }
        this.#edit(start, this.cursor, '', effects);
        this.cursor = start;
        this.sticky = M.graphemeCol(this.buffer, this.cursor);
        break;
      }

      default: {
        const point = this.cursorPoint();
        let start;
        if (point.col === 0) {
          start = this.#prevPosition();
        } else {
          const rowStart = this.buffer.rowStart(point.row);
          const entered = this.session?.start ?? rowStart;
          // Nothing entered on this row, so all of it goes.
          start = entered >= rowStart && entered < this.cursor ? entered : rowStart;
        }
        if (start === this.cursor) {
          effects.push(BELL);
          break;
        }
        this.#edit(start, this.cursor, '', effects);
        this.#place(start);
        break;
      }
    }

    return effects;
  }

  // -- helpers ---------------------------------------------------------

  /**
   * One position back, crossing a row boundary if need be — which plain `h`
   * deliberately will not do.
   * @returns {number}
   */
  #prevPosition() {
    const point = this.cursorPoint();
    if (point.col > 0) return this.#step(this.cursor, LEFT, 1, M.PAST_END);
    if (point.row === 0) return this.cursor;
    return this.buffer.rowContentEnd(point.row - 1);
  }

  /**
   * The grapheme immediately before an exclusive selection or edit endpoint.
   * `h` stops at a row boundary, but a linewise selection's end can be the
   * start of the following row.
   * @param {number} byte
   * @returns {number}
   */
  #previousGrapheme(byte) {
    const at = Math.min(byte, this.buffer.length);
    const point = this.buffer.pointAt(at);
    // The row above ends at its content end, not at `byte - 1`: a `\r\n`
    // terminator is two bytes and one grapheme.
    if (at > 0 && point.col === 0) return this.buffer.rowContentEnd(point.row - 1);
    return this.#step(at, LEFT, 1, M.PAST_END);
  }

  /**
   * @param {string} name
   * @param {number} offset
   */
  #setMark(name, offset) {
    const index = markIndex(name);
    if (index >= 0) this.marks[index] = offset;
  }

  /**
   * Remember the outer extent of every edit emitted by one command.
   * @param {Effect[]} effects
   */
  #rememberChange(effects) {
    /** @type {Edit[]} */
    const edits = [];
    for (const effect of effects) if (effect.type === 'edit') edits.push(effect.edit);
    if (edits.length === 0) return;
    // Shifting edits run from bottom to top, and each edit's coordinates are in
    // the buffer as it stood when that one happened, so carry the extent so far
    // through each later edit before widening it. `shift` never reorders two
    // offsets, so carrying only the extent's ends is exact, and linear. The
    // start needs no carrying: `shift` leaves an offset before an edit alone and
    // moves one past it to no less than its start.
    let start = edits[0].startByte;
    let end = edits[0].newEndByte;
    for (const edit of edits.slice(1)) {
      start = Math.min(start, edit.startByte);
      end = Math.max(shift(edit, end), edit.newEndByte);
    }
    this.#setMark('[', start);
    this.#setMark(']', this.#previousGrapheme(end));
  }

  /** Capture visual marks before an operator changes the selection's buffer. */
  #rememberVisualSelection() {
    const selection = this.selection();
    if (selection === null) return;
    this.#setMark('<', selection[0]);
    this.#setMark('>', this.#previousGrapheme(selection[1]));
  }

  /**
   * The operator semantics `;` or `,` inherits from the remembered find.
   * Without this, an inclusive check has no direction to answer from and falls
   * back to exclusive, which silently costs `d;` a character.
   * @param {import('./motion.js').Motion} motion
   * @returns {[boolean, boolean]}
   */
  #semantics(motion) {
    if (motion.k === M.REPEAT_FIND && this.lastFind !== null) {
      const effective = {
        k: M.FIND,
        backward: this.lastFind.backward !== Boolean(motion.reverse),
        till: this.lastFind.till,
        target: this.lastFind.target,
      };
      return [M.isLinewise(effective), M.isInclusive(effective)];
    }
    return [M.isLinewise(motion), M.isInclusive(motion)];
  }

  /**
   * Turn an editor-owned mark into the pure resolver's concrete vocabulary.
   * @param {import('./motion.js').Motion} motion
   * @returns {import('./motion.js').Motion | null}
   */
  #resolveMark(motion) {
    if (motion.k !== M.MARK) return motion;
    // `''` and ``` `` ``` return to where the latest jump started, which is the
    // newest ring entry. Going there pushes the position being left in turn, so
    // repeating the key toggles between the two rather than walking further
    // back as `<C-o>` does.
    const name = /** @type {string} */ (motion.name);
    const offset =
      name === "'" || name === '`' ? (this.jumps.length > 0 ? this.jumps[this.jumps.length - 1] : null) : this.mark(name);
    if (offset === null || offset === undefined) return null;
    return { k: M.TO_OFFSET, offset, linewise: !motion.exact };
  }

  /**
   * @param {import('./motion.js').Motion} motion
   */
  #rememberSearch(motion) {
    if (motion.k === M.SEARCH) {
      this.lastSearch = [/** @type {string} */ (motion.pattern), Boolean(motion.backward)];
    }
  }

  /**
   * Reposition the cursor and refresh the remembered column with it. Anything
   * that moves the cursor *other than a motion* comes through here: leaving
   * `sticky` behind makes the next `j`/`k` aim at where the cursor used to be.
   * @param {number} byte
   */
  #place(byte) {
    this.cursor = M.clamp(this.buffer, byte, this.#bound());
    this.sticky = M.graphemeCol(this.buffer, this.cursor);
    if (this.session !== null && this.session.start > this.cursor) this.session.start = this.cursor;
  }

  /** Remember the current position and discard destinations beyond it. */
  #pushJump() {
    this.jumps.length = this.jumpAt;
    this.jumps.push(this.cursor);
    if (this.jumps.length > MAX_JUMPS) this.jumps.shift();
    this.jumpAt = this.jumps.length;
  }

  /**
   * @param {Effect[]} effects
   */
  #jumpBack(effects) {
    if (this.jumps.length === 0) {
      effects.push(BELL);
      return;
    }
    if (this.jumpAt === this.jumps.length) {
      // Add the present so `<C-i>` can return here, then skip it to reach the
      // position before the jump that started this traversal.
      this.#pushJump();
      this.jumpAt = this.jumps.length - 2;
    } else if (this.jumpAt === 0) {
      effects.push(BELL);
      return;
    } else {
      this.jumpAt -= 1;
    }
    this.#place(this.jumps[this.jumpAt]);
  }

  /**
   * Return towards the present, ringing at the newest position as `#jumpBack`
   * does at the oldest.
   * @param {Effect[]} effects
   */
  #jumpForward(effects) {
    const next = this.jumpAt + 1;
    if (next >= this.jumps.length) {
      effects.push(BELL);
      return;
    }
    this.#place(this.jumps[next]);
    // Landing on the last entry means we are back at the present.
    this.jumpAt = next + 1 === this.jumps.length ? this.jumps.length : next;
  }

  /**
   * Shift every editor-owned remembered position through an applied edit.
   * @param {Edit} edit
   */
  #shiftPositions(edit) {
    for (let i = 0; i < this.jumps.length; i += 1) this.jumps[i] = shift(edit, this.jumps[i]);
    for (let i = 0; i < this.marks.length; i += 1) {
      const mark = this.marks[i];
      if (mark !== null) this.marks[i] = shift(edit, mark);
    }
    // Some commands (`X`, `p`, `r`) edit and stay in visual mode.
    if (this.anchor !== null) this.anchor = stayOnChar(edit, this.anchor);
    const session = this.session;
    if (session !== null) {
      // `<BS>`, say, went back past where the session started: what is left is
      // no longer only what was typed.
      if (edit.startByte < session.start && edit.oldEndByte >= session.start) session.copies = 1;
      session.start = shift(edit, session.start);
    }
  }

  /**
   * Apply the outcome of an undo or redo. The caret goes back to where the
   * history says it was; failing that, to the last edit's site.
   * @param {import('./document.js').Step} step
   * @param {Effect[]} effects
   */
  #revert(step, effects) {
    if (step.changes.length === 0) {
      effects.push(BELL);
      return;
    }
    for (const change of step.changes) {
      this.#shiftPositions(change.edit);
      effects.push({ type: 'edit', edit: change.edit });
    }
    this.#place(step.cursor ?? step.changes[step.changes.length - 1].edit.startByte);
  }

  /**
   * @param {Span} span
   */
  #yank(span) {
    const buf = this.buffer;
    const start = span.lines ? buf.rowStart(span.a) : span.a;
    const end = span.lines ? buf.rowEnd(span.b) : span.b;
    let bytes = buf.slice(start, end).slice();
    // A linewise yank always ends in a row break, even when taken from a file
    // whose final row has none.
    if (span.lines && (bytes.length === 0 || bytes[bytes.length - 1] !== 0x0a)) {
      const terminated = new Uint8Array(bytes.length + 1);
      terminated.set(bytes);
      terminated[bytes.length] = 0x0a;
      bytes = terminated;
    }
    this.register = new Register(bytes, span.lines);
    this.#setMark('[', start);
    this.#setMark(']', this.#previousGrapheme(end));
  }

  // -- operators -------------------------------------------------------

  /**
   * Resolve an operator's target to a span.
   * @param {number} operator
   * @param {any} target
   * @param {number | null} count
   * @returns {Span | null}
   */
  #spanOf(operator, target, count) {
    const buf = this.buffer;
    /** @type {Span | null} */
    let span = null;

    if (target.t === C.T_MOTION) {
      let motion = this.#resolveMark(target.motion);
      if (motion === null) return null;
      // vi's one famous irregularity: `cw` behaves like `ce`, so that changing
      // a word does not swallow the space after it.
      if (operator === C.CHANGE && motion.k === M.WORD_FORWARD) {
        motion = { k: M.WORD_END, big: motion.big };
      }
      // Resolution keeps the repeat-find form, because that is what tells the
      // resolver to skip the target a `t` is already parked on. Operator
      // semantics have to come from the concrete find it stands for.
      const [linewise, inclusive] = this.#semantics(motion);
      // An exclusive motion's landing place is the span's *end boundary*, not
      // somewhere the cursor has to be able to sit, so it may be one past the
      // last character — otherwise `dw` on the last word of the file leaves its
      // final character behind.
      const landed = M.resolve(buf, this.cursor, motion, count, this.#ctx(inclusive ? M.ON_CHAR : M.PAST_END));
      if (landed === null) return null;
      if (linewise) {
        span = {
          lines: true,
          a: buf.rowOf(Math.min(this.cursor, landed)),
          b: buf.rowOf(Math.max(this.cursor, landed)),
        };
      } else {
        let end = Math.max(this.cursor, landed);
        if (inclusive) end = M.resolve(buf, end, RIGHT, null, this.#ctx(M.PAST_END)) ?? end;
        span = { lines: false, a: Math.min(this.cursor, landed), b: end };
      }
    } else if (target.t === C.T_CURRENT_ROW) {
      const first = this.cursorPoint().row;
      span = { lines: true, a: first, b: Math.min(first + (count ?? 1) - 1, buf.rowCount - 1) };
    } else if (target.t === C.T_OBJECT) {
      span = M.objectSpan(buf, this.cursor, target.around, target.object, count ?? 1);
    } else if (this.mode === C.VISUAL) {
      const selection = this.selection();
      if (selection === null) return null;
      span = { lines: false, a: selection[0], b: selection[1] };
    } else if (this.mode === C.VISUAL_LINE) {
      const anchor = /** @type {number} */ (this.anchor);
      span = {
        lines: true,
        a: buf.rowOf(Math.min(anchor, this.cursor)),
        b: buf.rowOf(Math.max(anchor, this.cursor)),
      };
    }

    if (span === null) return null;
    if (C.forcesLinewise(operator) && !span.lines) {
      return { lines: true, a: buf.rowOf(span.a), b: buf.rowOf(Math.max(span.b - 1, span.a)) };
    }
    return span;
  }

  /**
   * @param {number} operator
   * @param {Span} span
   * @param {number} amount
   * @param {Effect[]} effects
   */
  #operate(operator, span, amount, effects) {
    if (operator === C.SHIFT_RIGHT) {
      // What every row would get; a row that is empty gets nothing.
      const width = this.indent.shiftWidth * (span.b - span.a + 1);
      if (!this.#mayRepeat(width, amount)) {
        this.#refuse(effects);
        return;
      }
    }
    const wasVisual = C.isVisual(this.mode);
    if (wasVisual) this.#rememberVisualSelection();
    const empty = span.lines ? this.buffer.length === 0 : span.a === span.b;
    if (empty && operator !== C.CHANGE && !C.forcesLinewise(operator)) {
      effects.push(BELL);
      // Still drop the selection: a no-op operator must not strand the editor
      // in visual mode, or the next keystroke is interpreted against a
      // selection the user thinks they have dismissed.
      if (C.isVisual(this.mode)) this.#leaveVisual(false, effects);
      return;
    }
    if (C.yanks(operator)) this.#yank(span);

    switch (operator) {
      case C.SHIFT_RIGHT:
      case C.SHIFT_LEFT: {
        this.#shiftRows(span.a, span.b, operator === C.SHIFT_RIGHT, amount, effects);
        this.cursor = this.#step(this.buffer.rowStart(span.a), FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      }
      case C.LOWER:
      case C.UPPER:
      case C.SWAP: {
        const [start, end] = M.contentRange(this.buffer, span);
        const home = M.spanHome(this.buffer, span);
        const how = operator === C.LOWER ? -1 : operator === C.UPPER ? 1 : 0;
        this.#edit(start, end, recase(this.buffer.textIn(start, end), how), effects);
        this.cursor = M.clamp(this.buffer, home, this.#bound());
        if (span.lines) this.cursor = this.#step(this.cursor, FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      }
      case C.YANK:
        this.cursor = M.clamp(this.buffer, M.spanHome(this.buffer, span), this.#bound());
        break;
      case C.DELETE: {
        const [start, end] = M.deleteRange(this.buffer, span);
        const home = M.spanHome(this.buffer, span);
        this.#edit(start, end, '', effects);
        this.cursor = M.clamp(this.buffer, home, this.#bound());
        if (span.lines) this.cursor = this.#step(this.cursor, FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      }
      default: {
        // Linewise change empties the rows but keeps one, so insert begins on a
        // blank row rather than joining the next one up. That is exactly the
        // content range: it stops short of the terminator.
        const [start, end] = M.contentRange(this.buffer, span);
        this.#edit(start, end, '', effects);
        this.cursor = start;
        this.#openInsertGroup();
        this.#setMode(C.INSERT, effects);
        this.#openSession(1, false, null);
        break;
      }
    }

    if (wasVisual && C.isVisual(this.mode)) this.#leaveVisual(false, effects);
    this.sticky = M.graphemeCol(this.buffer, this.cursor);
  }

  /**
   * Shift rows from bottom to top so replacing one indent cannot invalidate an
   * offset still needed by an earlier row. Empty rows stay untouched, while a
   * whitespace-only row is deliberately still an indent worth changing.
   * @param {number} first
   * @param {number} last
   * @param {boolean} right
   * @param {number} amount
   * @param {Effect[]} effects
   */
  #shiftRows(first, last, right, amount, effects) {
    const columns = this.indent.shiftWidth * amount;
    const tabWidth = Math.max(this.indent.tabWidth, 1);
    for (let row = last; row >= first; row -= 1) {
      const start = this.buffer.rowStart(row);
      const contentEnd = this.buffer.rowContentEnd(row);
      if (start === contentEnd) continue;
      let indentEnd = start;
      let old = 0;
      for (; indentEnd < contentEnd; indentEnd += 1) {
        const byte = this.buffer.byteAt(indentEnd);
        if (byte === 0x20) old += 1;
        else if (byte === 0x09) old += tabWidth - (old % tabWidth);
        else break;
      }
      const width = right ? old + columns : Math.max(old - columns, 0);
      const rendered = this.indent.useTabs
        ? '\t'.repeat(Math.floor(width / tabWidth)) + ' '.repeat(width % tabWidth)
        : ' '.repeat(width);
      if (rendered !== this.buffer.textIn(start, indentEnd)) {
        this.#edit(start, indentEnd, rendered, effects);
      }
    }
  }

  /**
   * @param {boolean} remember
   * @param {Effect[]} effects
   */
  #leaveVisual(remember, effects) {
    if (remember) this.#rememberVisualSelection();
    this.anchor = null;
    this.#setMode(C.NORMAL, effects);
  }

  // -- insert ----------------------------------------------------------

  /**
   * @param {number} at
   * @param {number} repeat
   * @param {Effect[]} effects
   */
  #enterInsert(at, repeat, effects) {
    const column = repeat > 1 ? this.sticky : null;
    this.#openInsertGroup();
    switch (at) {
      case C.AT_AFTER:
        this.cursor = this.#step(this.cursor, RIGHT, 1, M.PAST_END);
        break;
      case C.AT_FIRST_NON_BLANK:
        this.cursor = this.#step(this.cursor, FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      case C.AT_END_OF_ROW:
        this.cursor = this.buffer.rowContentEnd(this.cursorPoint().row);
        break;
      case C.AT_ROW_BELOW: {
        const end = this.buffer.rowContentEnd(this.cursorPoint().row);
        this.#edit(end, end, '\n', effects);
        this.cursor = end + 1;
        break;
      }
      case C.AT_ROW_ABOVE: {
        const start = this.buffer.rowStart(this.cursorPoint().row);
        this.#edit(start, start, '\n', effects);
        this.cursor = start;
        break;
      }
      default:
        break;
    }
    this.#setMode(C.INSERT, effects);
    this.sticky = M.graphemeCol(this.buffer, this.cursor);
    this.#openSession(repeat, at === C.AT_ROW_BELOW || at === C.AT_ROW_ABOVE, column);
  }

  /**
   * Return to normal mode, making a counted insert's other copies first if
   * `copy` says so.
   * @param {boolean} copy
   * @param {Effect[]} effects
   */
  #leaveMode(copy, effects) {
    const leavingInsert = this.mode === C.INSERT || this.mode === C.REPLACE;
    const session = this.session;
    this.session = null;
    if (session !== null && copy && session.copies > 1) {
      const typed = this.buffer.textIn(session.start, this.cursor);
      const text = session.rows ? `\n${typed}` : typed;
      const copies = session.copies - 1;
      const size = utf8Length(text);
      if (this.#mayRepeat(size, copies)) {
        // One edit, inside the session's undo group.
        this.#edit(this.cursor, this.cursor, text.repeat(copies), effects);
        this.cursor += size * copies;
      } else effects.push(BELL);
    }
    this.#closeInsertGroup();
    if (leavingInsert) {
      // vi's insert cursor sits *between* characters, so leaving puts it on the
      // character to the left. This has to happen before the mode switch:
      // `#setMode` clamps to `ON_CHAR`, and doing both would move the cursor
      // twice.
      this.cursor = this.#step(this.cursor, LEFT, 1, M.PAST_END);
      this.#setMark('^', this.cursor);
    }
    if (C.isVisual(this.mode)) {
      this.#leaveVisual(true, effects);
    } else {
      this.anchor = null;
      this.#setMode(C.NORMAL, effects);
    }
    // The cursor moved, so the column `j`/`k` aim for has to follow it.
    if (leavingInsert) this.sticky = M.graphemeCol(this.buffer, this.cursor);
  }

  /**
   * Start a session at the caret, whose text ends up there `copies` times.
   * @param {number} copies
   * @param {boolean} rows
   * @param {number | null} column
   */
  #openSession(copies, rows, column) {
    this.session = { start: this.cursor, copies, rows, column };
  }

  /** The count no longer applies, nor does what it did to the column. */
  #dropCopies() {
    if (this.session === null) return;
    this.session.copies = 1;
    this.session.column = null;
  }

  /**
   * The caret moved from `before` without typing. As in vi that ends the count.
   * The session starts again from here if nothing lay between its start and the
   * caret, or if the caret left the row; otherwise what was typed still counts
   * as entered.
   * @param {number} before
   */
  #noteSessionMove(before) {
    if (this.session === null || this.cursor === before) return;
    this.#dropCopies();
    const start = this.session.start;
    if (start === before || this.buffer.rowOf(this.cursor) !== this.buffer.rowOf(start)) {
      this.#openSession(1, false, null);
    }
  }

  /**
   * Put the caret where the host asked. Anywhere but `carried`, where the edits
   * alone would have left it, the session's text may hold text nobody typed, so
   * a count must not copy it.
   * @param {number} at
   * @param {number} carried
   */
  #placeSessionCursor(at, carried) {
    this.#place(at);
    if (this.cursor !== carried) this.#dropCopies();
  }

  /**
   * Open the undo group that spans a whole insert session. This is the coarser
   * of the two granularities: the edit stream still reports one edit per
   * keystroke so highlighting keeps up, but the user gets one `u`.
   */
  #openInsertGroup() {
    if (this.insertGroup) return;
    this.doc.beginGroup(this.cursor);
    this.insertGroup = true;
  }

  #closeInsertGroup() {
    if (!this.insertGroup) return;
    this.doc.endGroup(this.cursor);
    this.insertGroup = false;
  }

  // -- edits that need more than a span --------------------------------

  /**
   * @param {string} target
   * @returns {[number, number, number, number] | null}
   */
  #surroundOffsets(target) {
    const object = this.keymap.object(target === '<' ? '<lt>' : target);
    if (object === undefined) return null;
    let openWidth;
    let closeWidth;
    if (object.o === M.OBJ_DELIMITED) {
      openWidth = byteLength(/** @type {string} */ (object.open));
      closeWidth = byteLength(/** @type {string} */ (object.close));
    } else if (object.o === M.OBJ_QUOTED) {
      openWidth = byteLength(/** @type {string} */ (object.quote));
      closeWidth = openWidth;
    } else {
      return null;
    }
    const pair = M.delimiters(this.buffer, this.cursor, object);
    return pair === null ? null : [pair[0], pair[1], openWidth, closeWidth];
  }

  /**
   * Remove one space from each edge only when both exist. Requiring two
   * distinct bytes avoids treating the sole payload of `( )` twice.
   * @param {number} open
   * @param {number} close
   * @param {number} openWidth
   * @returns {boolean}
   */
  #surroundPadding(open, close, openWidth) {
    const innerStart = open + openWidth;
    return (
      innerStart < close - 1 && this.buffer.byteAt(innerStart) === 0x20 && this.buffer.byteAt(close - 1) === 0x20
    );
  }

  /**
   * @param {string} from
   * @param {string} to
   * @param {Effect[]} effects
   */
  #changeSurround(from, to, effects) {
    const replacement = surroundPair(to);
    const offsets = this.#surroundOffsets(from);
    if (replacement === null || offsets === null) {
      effects.push(BELL);
      return;
    }
    const [newOpen, newClose, newPadding] = replacement;
    const [open, close, openWidth, closeWidth] = offsets;
    const oldPadding = this.#surroundPadding(open, close, openWidth);
    // Offsets belong to the original buffer. Editing the later delimiter first
    // keeps the opening edit from shifting the closing one.
    this.#edit(oldPadding ? close - 1 : close, close + closeWidth, newPadding ? ` ${newClose}` : newClose, effects);
    this.#edit(open, open + openWidth + (oldPadding ? 1 : 0), newPadding ? `${newOpen} ` : newOpen, effects);
    this.#place(open);
  }

  /**
   * @param {string} target
   * @param {Effect[]} effects
   */
  #deleteSurround(target, effects) {
    const offsets = this.#surroundOffsets(target);
    if (offsets === null) {
      effects.push(BELL);
      return;
    }
    // Open and close target spellings deliberately behave alike. Padding is a
    // property of the existing pair, not of the key used to name it.
    const [open, close, openWidth, closeWidth] = offsets;
    const padding = this.#surroundPadding(open, close, openWidth);
    this.#edit(padding ? close - 1 : close, close + closeWidth, '', effects);
    this.#edit(open, open + openWidth + (padding ? 1 : 0), '', effects);
    this.#place(open);
  }

  /**
   * @param {string} delimiter
   * @param {Effect[]} effects
   */
  #surroundSelection(delimiter, effects) {
    const pair = surroundPair(delimiter);
    const selection = this.selection();
    if (pair === null || selection === null) {
      effects.push(BELL);
      return;
    }
    const [open, close, padding] = pair;
    this.#rememberVisualSelection();
    let home;
    if (this.mode === C.VISUAL_LINE) {
      // A linewise selection puts its delimiters on rows of their own, as
      // surround.vim does. Wrapping the raw span instead would leave the
      // closing delimiter prefixed to the row *after* the selection. Padding is
      // meaningless once each delimiter owns a row, so `S(` and `S)` agree.
      const buf = this.buffer;
      const anchor = this.anchor ?? this.cursor;
      const start = buf.rowStart(buf.rowOf(Math.min(anchor, this.cursor)));
      const end = buf.rowContentEnd(buf.rowOf(Math.max(anchor, this.cursor)));
      this.#edit(end, end, `\n${close}`, effects);
      this.#edit(start, start, `${open}\n`, effects);
      home = start;
    } else {
      this.#edit(selection[1], selection[1], padding ? ` ${close}` : close, effects);
      this.#edit(selection[0], selection[0], padding ? `${open} ` : open, effects);
      home = selection[0];
    }
    this.#leaveVisual(false, effects);
    this.#place(home);
  }

  /**
   * @param {number} rows
   * @param {Effect[]} effects
   */
  #joinRows(rows, effects) {
    for (let i = 1; i < rows; i += 1) {
      const row = this.cursorPoint().row;
      if (row + 1 >= this.buffer.rowCount) {
        effects.push(BELL);
        return;
      }
      const end = this.buffer.rowContentEnd(row);
      const nextStart = this.buffer.rowEnd(row);
      const nextEnd = this.buffer.rowEnd(row + 1);
      let leading = nextStart;
      while (leading < nextEnd && isSpace(this.buffer.charAt(leading))) leading = this.buffer.nextChar(leading);
      // A single space replaces the newline and the next row's indent.
      const separator = leading === nextEnd || end === this.buffer.rowStart(row) ? '' : ' ';
      this.#edit(end, leading, separator, effects);
      this.cursor = end;
    }
    this.sticky = M.graphemeCol(this.buffer, this.cursor);
  }

  /**
   * Visual `J`: every selected row is joined onto the first, and the selection
   * is spent. A selection that never leaves one row still joins it with the row
   * below, so `VJ` means what `J` means. The count is deliberately ignored: the
   * selection already says how many rows this is about.
   * @param {Effect[]} effects
   */
  #joinSelection(effects) {
    if (this.anchor === null) {
      effects.push(BELL);
      return;
    }
    const buf = this.buffer;
    const first = buf.rowOf(Math.min(this.anchor, this.cursor));
    const last = buf.rowOf(Math.max(this.anchor, this.cursor));
    this.#rememberVisualSelection();
    // Join from the top of the selection downwards: `joinRows` works from
    // wherever the caret sits, and in visual mode that is either end.
    this.cursor = buf.rowStart(first);
    this.#joinRows(Math.max(last - first + 1, 2), effects);
    this.#leaveVisual(false, effects);
  }

  /**
   * @param {boolean} before
   * @param {number} repeat
   * @param {Effect[]} effects
   */
  #put(before, repeat, effects) {
    if (this.register.isEmpty) {
      effects.push(BELL);
      return;
    }
    if (!this.#mayRun(utf8Length(this.register.text), repeat)) {
      this.#refuse(effects);
      return;
    }
    let text = this.register.text.repeat(repeat);
    if (this.register.linewise) {
      const row = this.cursorPoint().row;
      const rowStart = this.buffer.rowStart(row);
      const rowEnd = this.buffer.rowEnd(row);
      // Ensure the pasted block is newline-terminated so rows stay whole.
      if (!text.endsWith('\n')) text += '\n';
      // A file that does not end in a newline has no row break to paste after,
      // so putting below its final row has to supply one — and give up its own
      // trailing newline in exchange, so the file ends as it began.
      const last = this.buffer.length;
      const breakFirst =
        !before && rowEnd === last && last > 0 && this.buffer.byteAt(last - 1) !== 0x0a;
      const at = before ? rowStart : rowEnd;
      if (breakFirst) text = `\n${text.slice(0, -1)}`;
      this.#edit(at, at, text, effects);
      // The pasted rows start after the break this had to open.
      this.cursor = this.#step(breakFirst ? at + 1 : at, FIRST_NON_BLANK, 1, M.ON_CHAR);
    } else {
      const at = before ? this.cursor : this.#step(this.cursor, RIGHT, 1, M.PAST_END);
      this.#edit(at, at, text, effects);
      this.cursor = M.clamp(this.buffer, at + byteLength(text) - 1, M.ON_CHAR);
    }
    this.sticky = M.graphemeCol(this.buffer, this.cursor);
  }

  // -- replay ----------------------------------------------------------

  /**
   * @param {readonly Key[]} script
   * @param {number} times
   * @returns {Effect[]}
   */
  #replay(script, times) {
    const cost = script.length * REPLAYED_KEY_COST;
    /** @type {Effect[]} */
    const effects = [];
    if (this.replayDepth >= MAX_REPLAY_DEPTH || !this.#mayRun(cost, times)) {
      this.#refuse(effects);
      return effects;
    }
    this.replayDepth += 1;
    for (let i = 0; i < times; i += 1) {
      for (const key of script) {
        for (const effect of this.handleKey(key)) effects.push(effect);
      }
    }
    this.replayDepth -= 1;
    // A replayed command's refusal is its own, not that of the replay.
    this.refused = false;
    return effects;
  }

  /**
   * Track what `.` should replay. Commands that enter insert mode open a
   * *session*: keys accumulate until the mode ends, so `.` after `ciwfoo<Esc>`
   * replays the typed text too. One-shot changes record immediately.
   * @param {any} command
   * @param {readonly Key[]} consumed
   */
  #noteChange(command, consumed) {
    // A visual operator is only half of what happened: replaying a bare `>`
    // would leave an operator pending for whatever gets typed next. The keys
    // that opened and shaped the selection go in front of it, so `Vj>` repeats
    // as `Vj>` — the same two rows, from wherever the caret now is.
    const visual =
      (command.c === C.OPERATE && command.target.t === C.T_SELECTION) ||
      command.c === C.SURROUND_SELECTION ||
      command.c === C.JOIN_SELECTION;
    /** @type {Key[]} */
    let script = [];
    if (visual) {
      script = this.visualKeys;
      this.visualKeys = [];
    }
    // Where the operator starts, so visual `.` can replay that half alone.
    const edit = script.length;
    for (const key of consumed) script.push(key);

    const c = command.c;
    if (c === C.ENTER_INSERT || c === C.ENTER_REPLACE || (c === C.OPERATE && command.operator === C.CHANGE)) {
      this.changeKeys = script;
      this.changeEdit = edit;
      return;
    }
    if (c === C.ENTER_NORMAL || c === C.ABORT_INSERT) {
      if (this.changeKeys !== null) {
        this.lastChange = this.changeKeys;
        this.lastChangeEdit = this.changeEdit;
        this.changeKeys = null;
      }
      return;
    }
    // One-shot changes record immediately — but only outside a session, whose
    // keys are already accumulating.
    if (this.changeKeys !== null) return;
    const oneShot =
      (c === C.OPERATE && command.operator !== C.YANK) ||
      c === C.DELETE_CHAR ||
      c === C.REPLACE_CHAR ||
      c === C.CHANGE_SURROUND ||
      c === C.DELETE_SURROUND ||
      c === C.SURROUND_SELECTION ||
      c === C.JOIN_ROWS ||
      c === C.JOIN_SELECTION ||
      c === C.PUT ||
      c === C.SWAP_CASE;
    if (oneShot) {
      this.lastChange = script;
      this.lastChangeEdit = edit;
    }
  }
}

const EMPTY_BYTES = new Uint8Array(0);

/**
 * Carry a caret-like position through `edit` so it stays on its character: an
 * insertion exactly at it goes before it, unlike `shift`.
 * @param {Edit} edit
 * @param {number} at
 * @returns {number}
 */
function stayOnChar(edit, at) {
  return edit.startByte === edit.oldEndByte && at === edit.startByte
    ? edit.newEndByte
    : shift(edit, at);
}

/** Frequently resolved motions, allocated once. */
const LEFT = { k: M.LEFT };
const RIGHT = { k: M.RIGHT };
const DOWN = { k: M.DOWN };
const UP = { k: M.UP };
const FIRST_NON_BLANK = { k: M.FIRST_NON_BLANK };
const WORD_BACK = { k: M.WORD_BACKWARD, big: false };

/**
 * UTF-8 length of a string.
 * @param {string} text
 * @returns {number}
 */
function byteLength(text) {
  let size = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) size += 1;
    else if (code < 0x800) size += 2;
    else if (code >= 0xd800 && code < 0xdc00) {
      size += 4;
      i += 1;
    } else size += 3;
  }
  return size;
}
