// vi as an input interpreter: `(state, key) -> (state, effects)`.
//
// It owns vi's state (the mode, the pending parser, the register, marks and
// macros) and drives the `Surface` each call hands it, which owns the
// document, the caret, the selection's anchor and the jump list. The editor
// calls its hooks around the host operations, so vi only says what its own
// state does there; see `editor.js`.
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
import { compile, literal, PatternError } from './search.js';
import { ExError, parseSubstitute, template } from './ex.js';
import { shift, Register } from './buffer.js';
import { utf8Length } from './diff.js';
import { Keymap, L_OPERATOR, PREFIX, layerOf, vim } from './keymap.js';
import { reportedViKey } from './input-key.js';
import { editsSince, noteCheckpoint } from './document.js';
import { applyHostBatch, beginGroupAt, caretOf, endGroupAt, holdsGroup, prepareHostBatch, renderedLength, rowIndent, rowShift, surfaceOf, walkHistory } from './surface.js';
import { PENDING, COMMAND, REJECTED, Pending } from './pending.js';
import { recase, isSpace } from './unicode.js';
/** @typedef {import('./surface.js').Surface} Surface */
/** @typedef {import('./surface.js').HostView} HostView */


/**
 * Live gv endpoints normally keep their columns. Joining relocates the
 * tail row's columns as well. Insert-mode Enter keeps an endpoint in its
 * source row, even at column zero, where the byte edit looks like `O`.
 * @param {Point} point
 * @param {Edit} edit
 * @param {'split' | 'join' | undefined} visualEdit
 * @returns {Point}
 */
function shiftVisualPoint(point, { startPoint, oldEndPoint, newEndPoint }, visualEdit) {
  const { row } = point;
  let { col } = point;
  if (row < startPoint.row || oldEndPoint.row === newEndPoint.row) return point;
  if (visualEdit === 'split' && row === startPoint.row) return point;
  if (visualEdit === 'join' && row === oldEndPoint.row) {
    col = Math.max(startPoint.col, col + newEndPoint.col - oldEndPoint.col);
  }
  if (row >= oldEndPoint.row && (row > startPoint.row || startPoint.col === 0)) {
    return { row: row - oldEndPoint.row + newEndPoint.row, col };
  }
  return row > startPoint.row ? { row: startPoint.row, col } : point;
}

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
export const MAX_REPEATED = 16 * 1024 * 1024;
/**
 * What replaying one key costs of `MAX_REPEATED`. An undo entry and an effect
 * take far more room than the character they insert.
 */
const REPLAYED_KEY_COST = 128;
/** Automatic marks occupy the slots after the lowercase user marks. */
const AUTO_MARKS = '<>[]^';

/** @returns {(number | null)[]} */
const noMarks = () => new Array(26 + AUTO_MARKS.length).fill(null);

/** @type {Change} */
const NO_CHANGE = { keys: [], edit: 0, shape: null };

// How the current visual area was entered, including the synthetic area for a
// shaped dot-repeat. Vim remembers real visual selections, not that replay.
const VISUAL_KEYS = 0, VISUAL_RESELECTED = 1, VISUAL_REPEATED = 2;

/** @typedef {import('./keys.js').Key} Key */
/** @typedef {import('./buffer.js').Edit} Edit */
/** @typedef {import('./buffer.js').Point} Point */
/** @typedef {{ anchor: Point, cursor: Point, linewise: boolean }} VisualMarks */
/** @typedef {{ kind: number, rows: number, cols: number }} VisualShape */
/** @typedef {import('./motion.js').Span} Span */
/**
 * What `.` repeats.
 *
 * - `keys`: those of the command, after those that shaped the selection it ran on.
 * - `edit`: where the command begins in `keys`. Zero without a selection.
 * - `shape`: the selection's shape, when `gv` or a host made it and no keys did.
 *
 * @typedef {{ keys: Key[], edit: number, shape: VisualShape | null }} Change
 */
/** @typedef {import('./editor.js').Effect} Effect */
/** What `gc` does: the same text put over each range, one per row with text in it, top to bottom. */
/** @typedef {{ ranges: [number, number][], text: string }} CommentToggle */

/** @typedef {import('./surface.js').TextEdit} TextEdit */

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

/** What `status()` names each mode, indexed by mode. */
const MODE_NAMES = ['normal', 'insert', 'replace', 'visual', 'visual-line'];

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

/**
 * The editor's door into a Vi, package-private: the `Input` it drives, and
 * vi's own queries and keys on the editor's surface. Nothing else reaches
 * them, so a Vi is driven only by the editor it is installed in, as in Rust,
 * where they are crate-private.
 * @type {(vi: Vi) => import('./input.js').Input}
 */
export let viDriver;
/** @type {(vi: Vi, surface: Surface, key: Key) => Effect[]} */
export let viHandleKey;
/**
 * The visual selection on `surface`. A read: it changes nothing, not even an
 * insert group a host closed, which the next key replaces.
 * @type {(vi: Vi, surface: Surface) => [number, number] | null}
 */
export let viSelection;
/** @type {(vi: Vi, surface: Surface, line: string) => import('./editor.js').Substituted | { error: string } | null} */
export let viSubstitute;
/** @type {(vi: Vi, surface: Surface, start: number, end: number) => Effect[]} */
export let viSelect;
/** @type {(vi: Vi, surface: Surface) => number | null} */
export let viUndoGroupId;
/** @type {(vi: Vi, surface: Surface) => readonly import('./document.js').ReadonlyEdit[]} */
export let viInsertGroupEdits;

/**
 * vi's state, and what keys mean to it. Install it in an editor with
 * `new Editor(text, keymap)` or `Editor.withInput(text, new Vi(keymap))`,
 * and drive it through the editor.
 */
export class Vi {
  /** @type {number | null} */
  #insertGroup = null;
  /**
   * vi's begin of the insert group, checked before every use; see `#enter`.
   * @type {number | null}
   */
  #insertToken = null;
  /**
   * The running command's begin of its undo group, until an insert session
   * takes it over; see `#run`.
   * @type {number | null}
   */
  #command = null;
  #nextGroupId = 0;
  /**
   * The surface of the call in progress, and null between calls. Every entry
   * point sets it and puts it back in a `finally`, which is what Rust's
   * borrowed `Cx` does: vi keeps no surface of its own.
   * @type {Surface}
   */
  #surface = /** @type {Surface} */ (/** @type {unknown} */ (null));
  // A normal-mode dot is replaying keys, including any that enter Visual.
  #dotReplay = false;
  /** Writable only from here: assigning it from outside would strand the insert group. */
  #mode = C.NORMAL;
  /**
   * Non-null exactly while in insert or replace mode.
   * @type {InsertSession | null}
   */
  #session = null;

  // Configuration and text, which an installed vi keeps.
  /** @type {Keymap} */
  #keymap;
  /** The unnamed register. */
  #register = new Register(EMPTY_BYTES, false);
  /** @type {Map<string, Key[]>} */
  #macros = new Map();
  /** @type {import('./motion.js').Find | null} */
  #lastFind = null;
  /** @type {[string, boolean] | null} */
  #lastSearch = null;
  /** Keys half typed, and the patterns searched for. */
  #pending = new Pending();

  /** Named and automatic positions, shifted through every edit. */
  #marks = noMarks();
  /** Previous visual selection, for `gv`. @type {VisualMarks | null} */
  #lastVisual = null;
  /** The last buffer-changing command, for `.`. */
  #lastChange = NO_CHANGE;
  /** The change an open insert session is still adding keys to. @type {Change | null} */
  #change = null;
  /** Keys that have shaped the current visual selection, for `.` to replay. @type {Key[]} */
  #visualKeys = [];
  /** How the current visual selection was entered. */
  #visualOrigin = VISUAL_KEYS;
  /** @type {{ register: string, script: Key[] } | null} */
  #recording = null;
  #replayDepth = 0;
  /**
   * The command being run asked for more than `MAX_REPEATED` and did nothing,
   * so `.` must not remember it either.
   */
  #refused = false;
  /** What is left of `MAX_REPEATED` for the keystroke being handled. */
  #allowance = MAX_REPEATED;
  /** Whether the host batch being applied closed the insert group. */
  #hostSplit = false;
  /**
   * Reused motion context: `resolve` never retains it.
   * @type {import('./motion.js').Context}
   */
  #context = { sticky: 0, lastFind: null, lastSearch: null, viewport: { topRow: 0, height: 0 }, bound: M.ON_CHAR };

  /** @type {import('./input.js').Input} */
  #driver = {
    handleInput: (surface, input) => this.#handleInput(surface, input),
    // A subclass may relabel the status, which only a host displays, as with
    // Plain. Geometry takes the private route, not the public method a
    // subclass may override: the editor pairs that answer with its own
    // surface.
    status: () => this.status(),
    bound: () => this.#bound(),
    attach: () => this.#install(),
    beforeHostEdit: (view, batch) => this.#beforeHostEdit(view, batch),
    afterHostEdit: (view, edit) => this.#afterHostEdit(view, edit),
    beforeReset: (view) => this.#beforeReset(view),
    afterReset: (view) => this.#afterReset(view),
    onJump: (view, before, after) => this.#onJump(view, before, after),
  };

  static {
    viDriver = (vi) => vi.#driver;
    viHandleKey = (vi, surface, key) => vi.#handleKey(surface, key);
    viSubstitute = (vi, surface, line) => vi.#substituteLine(surface, line);
    viSelect = (vi, surface, start, end) => vi.#selectBytes(surface, start, end);
    viSelection = (vi, surface) => {
      const outer = vi.#surface;
      vi.#surface = surface;
      try {
        return vi.#selection();
      } finally {
        vi.#surface = outer;
      }
    };
    viUndoGroupId = (vi, surface) =>
      vi.#insertToken !== null && holdsGroup(surface, vi.#insertToken) ? vi.#insertGroup : null;
    viInsertGroupEdits = (vi, surface) =>
      vi.#insertToken === null ? [] : editsSince(surface.doc, vi.#insertToken);
  }

  /** @param {import('./keymap.js').Keymap} [keymap] */
  constructor(keymap = vim()) {
    if (!(keymap instanceof Keymap)) throw new TypeError('a Vi needs a Keymap');
    this.#keymap = keymap;
  }

  // -- queries ---------------------------------------------------------

  /** vi's mode; it changes only through keys and the editor's host operations. @returns {number} */
  get mode() {
    return this.#mode;
  }

  /**
   * The insert session, non-null exactly while in insert or replace mode.
   * A frozen copy: like `mode`, it changes only through keys.
   * @returns {Readonly<InsertSession> | null}
   */
  get session() {
    return this.#session === null ? null : Object.freeze({ ...this.#session });
  }

  /**
   * The text of the call in progress. Private: between calls there is no
   * surface; a host reads `editor.buffer`.
   * @returns {import('./buffer.js').TextBuffer}
   */
  get #buffer() {
    return this.#surface.buffer;
  }

  /** The surface's caret and selection, which vi moves. @returns {import('./surface.js').Caret} */
  get #caret() {
    return caretOf(this.#surface);
  }

  /** Cursor position as a row and byte column. @returns {import('./buffer.js').Point} */
  #cursorPoint() {
    return this.#buffer.pointAt(this.#caret.cursor);
  }

  /** @returns {[number, number] | null} */
  #selection() {
    if (this.#caret.anchor === null || !C.isVisual(this.#mode)) return null;
    return this.#visualRange(this.#caret.anchor, this.#caret.cursor, this.#mode);
  }

  /**
   * @param {number} anchor
   * @param {number} cursor
   * @param {number} kind
   * @returns {[number, number]}
   */
  #visualRange(anchor, cursor, kind) {
    const buf = this.#buffer;
    if (kind === C.VISUAL) {
      const start = Math.min(anchor, cursor);
      const end = Math.max(anchor, cursor);
      return [start, M.resolve(buf, end, RIGHT, null, this.#ctx(M.PAST_END)) ?? end];
    }
    return M.rowSpan(buf, buf.rowOf(Math.min(anchor, cursor)), buf.rowOf(Math.max(anchor, cursor)));
  }

  /**
   * The offset remembered under a named or automatic mark.
   * @param {string} name
   * @returns {number | null}
   */
  mark(name) {
    return this.#markAt(name);
  }

  /** @param {string} name @returns {number | null} */
  #markAt(name) {
    const index = markIndex(name);
    return index < 0 ? null : this.#marks[index];
  }

  /** What keys mean. Bind in it to change them, or see `setKeymap`. @returns {Keymap} */
  get keymap() {
    return this.#keymap;
  }

  /**
   * Have keys mean what `keymap` says. A half-typed binding it does not hold
   * is dropped, with its count and operator: it would swallow the next key.
   * @param {Keymap} keymap
   * @returns {boolean} whether one was dropped
   */
  setKeymap(keymap) {
    if (!(keymap instanceof Keymap)) throw new TypeError('not a Keymap');
    this.#keymap = keymap;
    const { binding, operator } = this.#pending;
    const layer = operator === null ? layerOf(this.#mode) : L_OPERATOR;
    if (binding.length === 0 || keymap.walk(layer, binding) === PREFIX) return false;
    this.#pending.reset();
    return true;
  }

  /** The unnamed register. @returns {Register} */
  get register() {
    return this.#register;
  }

  /** The macro being recorded, as it stands. @returns {{ register: string, script: Key[] } | null} */
  get recording() {
    return this.#recording && { register: this.#recording.register, script: [...this.#recording.script] };
  }

  /** The keys `.` would replay. @returns {Key[]} */
  get lastChange() {
    return [...this.#lastChange.keys];
  }

  /** Keys of a partially-typed command, for a `showcmd` indicator. @returns {Key[]} */
  pendingKeys() {
    return [...this.#pending.keys];
  }

  /** The keys of a half-typed binding, without its count. @returns {Key[]} */
  pendingPath() {
    return this.#pending.path;
  }

  /** The `/` or `?` line being typed, or null. @returns {string | null} */
  pendingSearch() {
    const { search } = this.#pending;
    return search === null ? null : `${search.backward ? '?' : '/'}${search.pattern}`;
  }

  /** What a host shows of vi's state: the mode's name. @returns {{ name: string }} */
  status() {
    return { name: MODE_NAMES[this.#mode] };
  }

  /** Where a host may place the caret: past a row's end only while typing. @returns {number} */
  bound() {
    return this.#bound();
  }

  // -- the Input seam --------------------------------------------------

  /**
   * Feed one key in vi's spelling.
   * @param {Surface} surface
   * @param {Key} key
   * @returns {Effect[]}
   */
  #handleKey(surface, key) {
    // Checked before `#enter`, which may reopen an insert group a host
    // closed: a refused key must leave the group depth as it found it, or
    // the next host edit joins vi's next undo step.
    if (typeof key !== 'string') throw new TypeError(`a key is a string, not ${String(key)}`);
    const outer = this.#enter(surface);
    try {
      return this.#key(key);
    } finally {
      this.#surface = outer;
    }
  }

  /**
   * Make `surface` the one this call works on, and return the one to put
   * back when it ends: null, unless a hook runs inside a key. An insert
   * group whose begin a host has ended is forgotten, and an insert session
   * still running gets a new one. Queries do not come here; see
   * `viSelection`.
   * @param {Surface} surface
   * @returns {Surface}
   */
  #enter(surface) {
    const outer = this.#surface;
    this.#surface = surface;
    if (this.#insertToken !== null && !holdsGroup(surface, this.#insertToken)) {
      this.#insertGroup = null;
      this.#insertToken = null;
      if (this.#session !== null) this.#openInsertGroup();
    }
    return outer;
  }

  /**
   * Everything vi knows about a document starts over: Normal mode, no
   * pending keys, insert session, count, marks, remembered selection or undo
   * group. It keeps configuration and text: the keymap, the register,
   * recorded macros, the last find and search, and the patterns searched for.
   */
  #install() {
    this.#pending.reset();
    this.#marks = noMarks();
    this.#lastVisual = null;
    this.#lastChange = NO_CHANGE;
    this.#change = null;
    this.#visualKeys = [];
    this.#visualOrigin = VISUAL_KEYS;
    this.#recording = null;
    this.#hostSplit = false;
    this.#insertGroup = null;
    this.#insertToken = null;
    this.#command = null;
    this.#dotReplay = false;
    this.#mode = C.NORMAL;
    this.#session = null;
  }

  /**
   * Feed one key as the host reported it. The keymap and recorder see its
   * canonical vi spelling, with the supported modifiers preserved.
   * @param {Surface} surface
   * @param {import('./input-key.js').InputKey} input
   * @returns {Effect[]}
   */
  #handleInput(surface, input) {
    const key = reportedViKey(input);
    return key === null ? [] : this.#handleKey(surface, key);
  }

  /**
   * A host batch is about to be applied. During an insert session it gets an
   * undo step of its own unless `joinInsert` asks for it to belong to the
   * session, so the session's group closes here, and the count's copies go
   * with it: they have to undo with the text they copy.
   * @param {HostView} view
   * @param {import('./surface.js').EditBatch} batch
   */
  #beforeHostEdit(view, batch) {
    const outer = this.#enter(surfaceOf(view));
    try {
      this.#hostSplit = batch.changes.length > 0 && this.#insertGroup !== null && !batch.joinInsert;
      if (this.#hostSplit) {
        this.#dropCopies();
        this.#closeInsertGroup();
      }
      if (batch.changes.length > 0) noteCheckpoint(this.#surface.doc, this.#lastVisual);
    } finally {
      this.#surface = outer;
    }
  }

  /**
   * Carry vi's positions through the applied edits, remember their extent as
   * the last change's marks, and keep the session's text ending at the caret.
   * Anywhere but `carried`, where the edits alone would have left the caret,
   * the session's text may hold text nobody typed, so a count must not copy
   * it. `.` and macros never see the edits.
   * @param {HostView} view
   * @param {import('./input.js').HostEdit} edit
   */
  #afterHostEdit(view, { edits, placed, carried }) {
    const outer = this.#enter(surfaceOf(view));
    try {
      for (const applied of edits) this.#shiftPositions(applied);
      this.#rememberEdits(edits);
      // A batch that neither changed text nor placed the caret left it where
      // the keys did, and the session's start with it: the start may lie past
      // the caret (Left over a combining mark), and `<C-u>` must still reach it.
      if (edits.length > 0 || placed) this.#noteCaret();
      if (placed && this.#caret.cursor !== carried) this.#dropCopies();
      if (this.#hostSplit) {
        this.#hostSplit = false;
        this.#openInsertGroup();
      }
    } finally {
      this.#surface = outer;
    }
  }

  /**
   * The host is replacing the whole text. An open insert session ends here:
   * what it typed is the step before, and `.` still repeats the change before
   * it. An active visual selection is captured as undo metadata for `gv` after
   * undo, while keeping reset's existing caret and live-mark behavior.
   * @param {HostView} view
   */
  #beforeReset(view) {
    const outer = this.#enter(surfaceOf(view));
    try {
      this.#closeInsertGroup();
      this.#change = null;
      noteCheckpoint(this.#surface.doc, this.#activeVisual() ?? this.#lastVisual);
    } finally {
      this.#surface = outer;
    }
  }

  /** @param {HostView} view */
  #afterReset(view) {
    const outer = this.#enter(surfaceOf(view));
    try {
      // Closed by `beforeReset` when the editor calls both; closing here too
      // keeps Normal mode from holding an insert group open.
      this.#closeInsertGroup();
    } finally {
      this.#surface = outer;
    }
    this.#pending.reset();
    this.#mode = C.NORMAL;
    this.#marks = noMarks();
    this.#lastVisual = null;
    this.#visualOrigin = VISUAL_KEYS;
    this.#session = null;
  }

  /**
   * As in vi, a jump that moves the caret ends an insert count.
   * @param {HostView} view
   * @param {number} before
   * @param {number} _after
   */
  #onJump(view, before, _after) {
    const outer = this.#enter(surfaceOf(view));
    try {
      this.#noteCaret();
      this.#noteSessionMove(before);
    } finally {
      this.#surface = outer;
    }
  }

  #key(key) {
    // Rust folds `<C-i>` into `<Tab>` and `<C-[>` into `<Esc>` inside
    // `Key::new`, which every key it builds goes through. Keys here are plain
    // strings a host may write by hand, so this is the equivalent door — and it
    // has to be before the recorder, or a macro would store a spelling the
    // keymap never answers.
    if (CTRL_I.test(key)) key = '<Tab>';
    else if (CTRL_BRACKET.test(key)) key = '<Esc>';
    // Browser hosts hand vi a space as ` ` and Ctrl+> as `<C->>` (`viKey`), after
    // their hooks have seen them so; the keymap is bound on the canonical
    // `<Space>` and `<C-gt>`, the keys `coreKey` reads for the same presses.
    else if (key === '<C->>') key = '<C-gt>';
    else if (key === '<C-<>') key = '<C-lt>';
    else if (key === '<C- >') key = '<C-Space>';
    else if (key === ' ') key = '<Space>';
    // A bare `q` stops recording, so it must be caught before the parser can
    // treat it as "await a register". Recording is editor state, which is why
    // the parser cannot decide this.
    if (
      this.#replayDepth === 0 &&
      this.#mode === C.NORMAL &&
      this.#recording !== null &&
      key === 'q' &&
      this.#pending.idle
    ) {
      const { register, script } = this.#recording;
      this.#recording = null;
      this.#macros.set(register, script);
      return [/** @type {Effect} */ ({ type: 'recordingStopped', register })];
    }

    // Record raw keys, not resolved commands. Replayed keys are excluded, so
    // `@a` inside a recording stores `@a` rather than its expansion.
    if (this.#replayDepth === 0 && this.#recording !== null) this.#recording.script.push(key);
    this.#change?.keys.push(key);

    if (this.#replayDepth === 0) this.#allowance = MAX_REPEATED;

    const resolution = this.#pending.feed(key, this.#mode, this.#keymap);
    if (resolution.r === PENDING) return [];
    if (resolution.r === REJECTED) return [BELL];
    if (resolution.r !== COMMAND) return [];

    const command = resolution.command;
    const consumed = /** @type {Key[]} */ (resolution.keys);
    const wasVisual = C.isVisual(this.#mode);
    const visualShape = wasVisual && this.#visualOrigin === VISUAL_RESELECTED ? this.#visualShape() : null;
    this.#refused = false;
    const effects = this.#run(command, /** @type {number | null} */ (resolution.count));
    // What the host does is not the editor's to repeat, so its keys are kept out
    // of what `.` replays.
    if (this.#refused || command.c === C.HOST) return effects;
    // Everything typed since the selection opened, so that `.` can replay the
    // shape and not just the operator. The operator's own key is not among
    // them: by the time it runs, visual mode is over.
    if (C.isVisual(this.#mode)) {
      if (!wasVisual) this.#visualKeys.length = 0;
      for (const k of consumed) this.#visualKeys.push(k);
    }
    this.#noteChange(command, consumed, visualShape);
    return effects;
  }


  // -- execution -------------------------------------------------------

  /**
   * @param {number} bound
   * @returns {import('./motion.js').Context}
   */
  #ctx(bound) {
    const ctx = this.#context;
    ctx.sticky = this.#caret.sticky;
    ctx.lastFind = this.#lastFind;
    ctx.lastSearch = this.#lastSearch;
    ctx.bound = bound;
    ctx.viewport = this.#surface.viewport;
    return ctx;
  }

  /** @returns {number} */
  #bound() {
    return this.#mode === C.INSERT || this.#mode === C.REPLACE ? M.PAST_END : M.ON_CHAR;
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
    return M.resolve(this.#buffer, at, motion, times, this.#ctx(bound)) ?? at;
  }

  /**
   * @param {number} mode
   * @param {Effect[]} effects
   */
  #setMode(mode, effects) {
    if (this.#mode === mode) return;
    this.#mode = mode;
    this.#caret.cursor = M.clamp(this.#buffer, this.#caret.cursor, this.#bound());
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
    if (cost > this.#allowance) return false;
    this.#allowance -= cost;
    return true;
  }

  /**
   * Turn down a command that asked for too much, before it changed anything.
   * @param {Effect[]} effects
   */
  #refuse(effects) {
    this.#refused = true;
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
    return (times <= 1 && this.#replayDepth === 0) || this.#mayRepeat(size, times);
  }

  /**
   * @param {number} start
   * @param {number} end
   * @param {string} text
   * @param {Effect[]} effects
   * @param {'split' | 'join'} [visualEdit]
   */
  #edit(start, end, text, effects, visualEdit) {
    if (start === end && text === '') return;
    noteCheckpoint(this.#surface.doc, this.#lastVisual);
    const edit = this.#surface.replace(start, end, text);
    this.#shiftPositions(edit, visualEdit);
    effects.push({ type: 'edit', edit });
  }

  /**
   * Every command runs inside an undo group, bracketed by the caret on either
   * side so undo and redo can put it back where the user was. Groups nest, so
   * this is safe while an insert session's group is already open. A command
   * that enters insert hands its begin to the session, which ends it when the
   * session closes, so undo puts the caret back where the command started. A
   * macro runs commands inside this one, each with a begin of its own. An
   * empty group is never pushed, so non-editing commands cost nothing.
   * @param {any} command
   * @param {number | null} count
   * @returns {Effect[]}
   */
  #run(command, count) {
    const outer = this.#command;
    this.#command = beginGroupAt(this.#surface, this.#caret.cursor, null);
    try {
      const effects = this.#dispatch(command, count);
      this.#rememberChange(effects);
      return effects;
    } finally {
      // Also when the command throws: a host that catches the error must not
      // be left typing into this command's group. Null when insert took it.
      const mine = this.#command;
      this.#command = outer;
      if (mine !== null) endGroupAt(this.#surface, mine, this.#caret.cursor, null);
    }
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
        const marked = this.#resolveMark(command.motion);
        if (marked === null) {
          effects.push(BELL);
          break;
        }
        const settled = this.#settleSearch(marked, count, effects);
        if (settled === null) break;
        const target = settled.motion;
        const vertical = target.k === M.UP || target.k === M.DOWN;
        const column = vertical ? (this.#session?.column ?? null) : null;
        if (column !== null) this.#caret.sticky = column;
        let landed = M.resolve(this.#buffer, this.#caret.cursor, target, settled.count, this.#ctx(this.#bound()));
        if (landed === null) {
          this.#motionFailed(target, effects);
          break;
        }
        const before = this.#caret.cursor;
        // With no row to go to the caret stays, even if it is not at the column
        // aimed for.
        if (vertical && this.#buffer.rowOf(landed) === this.#buffer.rowOf(before)) landed = before;
        if (landed !== before && pushesJump(target)) this.#surface.pushJump();
        this.#caret.cursor = landed;
        this.#noteSessionMove(before);
        if (target.k === M.FIND) this.#lastFind = /** @type {import('./motion.js').Find} */ (target);
        // Vertical movement consumes the sticky column without changing it;
        // `$` sticks to row ends, so a subsequent `j` stays at the end. After a
        // counted insert's own column, where it led is the one to keep.
        if (target.k === M.LAST_COLUMN) this.#caret.sticky = M.STICKY_END;
        else if (!vertical || column !== null) {
          this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
        }
        break;
      }

      case C.OPERATE: {
        let target = command.target;
        let times = count;
        if (target.t === C.T_MOTION) {
          if (target.motion.k === M.FIND) this.#lastFind = target.motion;
          const settled = this.#settleSearch(target.motion, count, effects);
          if (settled === null) break;
          target = { ...target, motion: settled.motion };
          times = settled.count;
        }
        const span = this.#spanOf(command.operator, target, times);
        if (span === null) {
          if (target.t === C.T_MOTION) this.#motionFailed(target.motion, effects);
          else effects.push(BELL);
          break;
        }
        this.#operate(command.operator, span, C.isVisual(this.#mode) ? repeat : 1, effects);
        break;
      }

      case C.SELECT_OBJECT: {
        const span = M.objectSpan(this.#buffer, this.#caret.cursor, command.around, command.object, repeat);
        if (span === null) {
          effects.push(BELL);
          break;
        }
        const start = span.lines ? this.#buffer.rowStart(span.a) : span.a;
        const end = span.lines ? this.#buffer.rowEnd(span.b) : span.b;
        this.#caret.anchor = start;
        this.#place(M.clamp(this.#buffer, Math.max(end - 1, 0), M.ON_CHAR));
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
        if (this.#mode === command.kind) {
          this.#leaveVisual(true, effects);
        } else {
          if (!C.isVisual(this.#mode)) this.#visualOrigin = VISUAL_KEYS;
          this.#caret.anchor = this.#caret.cursor;
          this.#setMode(command.kind, effects);
        }
        break;

      case C.RESELECT_VISUAL: {
        const prev = this.#lastVisual;
        if (prev === null) {
          effects.push(BELL);
          break;
        }
        if (C.isVisual(this.#mode)) this.#rememberVisualSelection();
        const [anchor, cursor, kind] = this.#visualOffsets(prev);
        this.#visualOrigin = VISUAL_RESELECTED;
        this.#caret.anchor = anchor;
        this.#caret.cursor = cursor;
        this.#caret.sticky = M.graphemeCol(this.#buffer, cursor);
        this.#setMode(kind, effects);
        break;
      }

      case C.ENTER_NORMAL:
        this.#leaveMode(true, effects);
        break;

      case C.ABORT_INSERT:
        // The interrupt stops the copies being made, not the count from being
        // part of the change: `.` and a macro still make them all.
        this.#leaveMode(this.#replayDepth > 0, effects);
        break;

      case C.DELETE_CHAR: {
        const start = command.before ? this.#step(this.#caret.cursor, LEFT, repeat, M.ON_CHAR) : this.#caret.cursor;
        const end = command.before ? this.#caret.cursor : this.#step(this.#caret.cursor, RIGHT, repeat, M.PAST_END);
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
        const end = this.#step(this.#caret.cursor, RIGHT, repeat, M.PAST_END);
        if (end === this.#caret.cursor) effects.push(BELL);
        else if (!this.#mayRepeat(utf8Length(command.text), repeat)) this.#refuse(effects);
        else this.#edit(this.#caret.cursor, end, command.text.repeat(repeat), effects);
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
        const end = this.#step(this.#caret.cursor, RIGHT, repeat, M.PAST_END);
        if (end === this.#caret.cursor) {
          effects.push(BELL);
          break;
        }
        this.#edit(this.#caret.cursor, end, recase(this.#buffer.textIn(this.#caret.cursor, end), 0), effects);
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
        this.#walk('undo', effects);
        break;

      case C.REDO:
        this.#walk('redo', effects);
        break;

      case C.REPEAT: {
        const { keys: script, edit, shape } = this.#lastChange;
        if (C.isVisual(this.#mode)) {
          // In visual mode `.` repeats the *edit* against the selection in
          // hand, so the keys that shaped the old one are dropped: `viwS)`
          // then `viw.` surrounds the second word too. A change with no
          // selection behind it has no edit to lift out of it, and replaying
          // the whole of `dw` here would leave a stray motion after the
          // operator. One made on a selection that no keys shaped, as after
          // `gv`, is all edit.
          const edits = edit > 0 || shape !== null;
          if (!edits || edit >= script.length) {
            effects.push(BELL);
          } else {
            // The selection is spent by the first application, so a count
            // could only repeat the tail in normal mode afterwards — not what
            // asking for it means.
            for (const effect of this.#replay(script.slice(edit), 1)) effects.push(effect);
          }
        } else if (script.length === 0) effects.push(BELL);
        else if (shape !== null) {
          const keys = script.slice(edit);
          if (keys.length === 0) effects.push(BELL);
          else for (const effect of this.#replayShaped(shape, keys, repeat)) effects.push(effect);
        } else {
          const outer = this.#dotReplay;
          this.#dotReplay = true;
          try {
            for (const effect of this.#replay(script, repeat)) effects.push(effect);
          } finally {
            this.#dotReplay = outer;
          }
        }
        break;
      }

      case C.RECORD_MACRO:
        this.#recording = { register: command.register, script: [] };
        effects.push(/** @type {Effect} */ ({ type: 'recordingStarted', register: command.register }));
        break;

      case C.PLAY_MACRO: {
        const script = this.#macros.get(command.register);
        if (script === undefined) effects.push(BELL);
        else for (const effect of this.#replay(script, repeat)) effects.push(effect);
        break;
      }

      case C.SET_MARK: {
        const index = markIndex(command.name);
        if (index < 0) effects.push(BELL);
        else this.#marks[index] = this.#caret.cursor;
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
        if (this.#surface.viewport.height !== 0 && scroll <= C.PAGE_UP) {
          const height = this.#surface.viewport.height;
          const down = scroll === C.HALF_PAGE_DOWN || scroll === C.PAGE_DOWN;
          // vi preserves two rows of overlap between full pages.
          const rows =
            scroll <= C.HALF_PAGE_UP ? Math.max(height >> 1, 1) : Math.max(height - 2, 1);
          const landed = this.#step(this.#caret.cursor, down ? DOWN : UP, rows, this.#bound());
          if (landed !== this.#caret.cursor) {
            this.#surface.pushJump();
            this.#caret.cursor = landed;
          }
        }
        effects.push({ type: 'scroll', scroll });
        break;
      }

      case C.COMMAND_PROMPT:
        if (C.isVisual(this.#mode)) {
          this.#leaveVisual(true, effects);
          effects.push({ type: 'prompt', text: "'<,'>" });
        } else {
          effects.push({ type: 'prompt', text: '' });
        }
        break;

      case C.HOST:
        effects.push({ type: 'host', id: command.id, count });
        break;

      case C.INSERT_TEXT: {
        const text = command.text;
        const end =
          this.#mode === C.REPLACE ? this.#step(this.#caret.cursor, RIGHT, 1, M.PAST_END) : this.#caret.cursor;
        this.#edit(this.#caret.cursor, end, text, effects);
        this.#caret.cursor += byteLength(text);
        this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
        break;
      }

      case C.INSERT_NEWLINE:
        this.#edit(this.#caret.cursor, this.#caret.cursor, '\n', effects, 'split');
        this.#caret.cursor += 1;
        this.#caret.sticky = 0;
        break;

      case C.DELETE_BACK: {
        const start = this.#prevPosition();
        if (start === this.#caret.cursor) {
          effects.push(BELL);
          break;
        }
        this.#edit(start, this.#caret.cursor, '', effects);
        this.#caret.cursor = start;
        this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
        break;
      }

      case C.DELETE_WORD_BACK: {
        const start = M.resolve(this.#buffer, this.#caret.cursor, WORD_BACK, null, this.#ctx(M.PAST_END)) ?? this.#caret.cursor;
        if (start >= this.#caret.cursor) {
          effects.push(BELL);
          break;
        }
        this.#edit(start, this.#caret.cursor, '', effects);
        this.#caret.cursor = start;
        this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
        break;
      }

      default: {
        const point = this.#cursorPoint();
        let start;
        if (point.col === 0) {
          start = this.#prevPosition();
        } else {
          const rowStart = this.#buffer.rowStart(point.row);
          const entered = this.#session?.start ?? rowStart;
          // Nothing entered on this row, so all of it goes.
          start = entered >= rowStart && entered < this.#caret.cursor ? entered : rowStart;
        }
        if (start === this.#caret.cursor) {
          effects.push(BELL);
          break;
        }
        this.#edit(start, this.#caret.cursor, '', effects);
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
    const point = this.#cursorPoint();
    if (point.col > 0) return this.#step(this.#caret.cursor, LEFT, 1, M.PAST_END);
    if (point.row === 0) return this.#caret.cursor;
    return this.#buffer.rowContentEnd(point.row - 1);
  }

  /**
   * The grapheme immediately before an exclusive selection or edit endpoint.
   * `h` stops at a row boundary, but a linewise selection's end can be the
   * start of the following row.
   * @param {number} byte
   * @returns {number}
   */
  #previousGrapheme(byte) {
    const at = Math.min(byte, this.#buffer.length);
    const point = this.#buffer.pointAt(at);
    // The row above ends at its content end, not at `byte - 1`: a `\r\n`
    // terminator is two bytes and one grapheme.
    if (at > 0 && point.col === 0) return this.#buffer.rowContentEnd(point.row - 1);
    const left = this.#step(at, LEFT, 1, M.PAST_END);
    // An edit can end inside a grapheme, as `s/e/a/` before a combining mark
    // does. That grapheme is then the last one changed.
    const right = this.#step(left, RIGHT, 1, M.PAST_END);
    return right < at ? right : left;
  }

  /**
   * @param {string} name
   * @param {number} offset
   */
  #setMark(name, offset) {
    const index = markIndex(name);
    if (index >= 0) this.#marks[index] = offset;
  }

  /**
   * Remember the outer extent of every edit emitted by one command.
   * @param {Effect[]} effects
   */
  #rememberChange(effects) {
    /** @type {Edit[]} */
    const edits = [];
    for (const effect of effects) if (effect.type === 'edit') edits.push(effect.edit);
    this.#rememberEdits(edits);
  }

  /**
   * Remember the outer extent of `edits`, applied in order, as the `[` and
   * `]` marks.
   * @param {readonly Edit[]} edits
   */
  #rememberEdits(edits) {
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

  /** @returns {VisualMarks | null} */
  #activeVisual() {
    if (!C.isVisual(this.#mode) || this.#caret.anchor === null) return null;
    return {
      anchor: this.#buffer.pointAt(this.#caret.anchor),
      cursor: this.#buffer.pointAt(this.#caret.cursor),
      linewise: this.#mode === C.VISUAL_LINE,
    };
  }

  /**
   * @param {VisualMarks} visual
   * @returns {[number, number, number]}
   */
  #visualOffsets(visual) {
    /** @param {Point} point */
    const at = (point) => M.clamp(this.#buffer, this.#buffer.byteOfPoint(point), M.ON_CHAR);
    return [at(visual.anchor), at(visual.cursor), visual.linewise ? C.VISUAL_LINE : C.VISUAL];
  }

  /** Capture visual marks before leaving Visual mode or changing its text. */
  #rememberVisualSelection() {
    const visual = this.#activeVisual();
    if (visual === null) return;
    // Dot supplies geometry and leaves the area remembered for gv alone.
    if (!this.#dotReplay && this.#visualOrigin !== VISUAL_REPEATED) this.#lastVisual = visual;
    this.#setVisualMarks(visual);
  }

  /** @param {VisualMarks} visual */
  #setVisualMarks(visual) {
    const [anchor, cursor, kind] = this.#visualOffsets(visual);
    const lo = Math.min(anchor, cursor);
    const hi = Math.max(anchor, cursor);
    if (kind === C.VISUAL) {
      this.#setMark('<', lo);
      this.#setMark('>', hi);
      return;
    }
    const buf = this.#buffer;
    const first = buf.rowOf(lo);
    const last = buf.rowOf(hi);
    const start = buf.rowStart(first);
    const lastStart = buf.rowStart(last);
    const end = Math.max(this.#previousGrapheme(buf.rowEnd(last)), lastStart);
    this.#setMark('<', start);
    this.#setMark('>', end);
  }

  /**
   * The operator semantics `;` or `,` inherits from the remembered find.
   * Without this, an inclusive check has no direction to answer from and falls
   * back to exclusive, which silently costs `d;` a character.
   * @param {import('./motion.js').Motion} motion
   * @returns {[boolean, boolean]}
   */
  #semantics(motion) {
    if (motion.k === M.REPEAT_FIND && this.#lastFind !== null) {
      const effective = {
        k: M.FIND,
        backward: this.#lastFind.backward !== Boolean(motion.reverse),
        till: this.#lastFind.till,
        target: this.#lastFind.target,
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
      name === "'" || name === '`' ? (this.#surface.jumps.length > 0 ? this.#surface.jumps[this.#surface.jumps.length - 1] : null) : this.#markAt(name);
    if (offset === null || offset === undefined) return null;
    return { k: M.TO_OFFSET, offset, linewise: !motion.exact };
  }

  /**
   * Settle what a search looks for, and the count it runs with, before anything
   * runs: an empty pattern is the last one, `*` looks for the word at the
   * cursor, and what is looked for becomes the last search, even when nothing
   * matches it. Any other motion passes through. Null, with the command refused
   * so `.` does not keep it, when there is nothing to look for or the pattern
   * is not valid.
   * @param {import('./motion.js').Motion} motion
   * @param {number | null} count
   * @param {Effect[]} effects
   * @returns {{ motion: import('./motion.js').Motion, count: number | null } | null}
   */
  #settleSearch(motion, count, effects) {
    if (motion.k !== M.SEARCH && motion.k !== M.SEARCH_WORD) return { motion, count };
    const backward = Boolean(motion.backward);
    let pattern = motion.pattern ?? '';
    try {
      if (motion.k === M.SEARCH_WORD) {
        const from = this.#caret.cursor;
        const word = M.wordToSearch(this.#buffer, from);
        if (word === null) throw new PatternError('no word at the cursor');
        // Looking from inside or before the word would find that word first.
        if (backward ? word[0] < from : word[0] > from) count = (count ?? 1) + 1;
        pattern = literal(this.#buffer.textIn(...word), Boolean(motion.whole));
        this.#pending.rememberSearch(pattern);
      } else if (pattern === '') {
        if (this.#lastSearch === null) throw new PatternError('no previous search');
        pattern = this.#lastSearch[0];
      } else {
        this.#pending.rememberSearch(pattern);
        compile(pattern);
      }
    } catch (error) {
      if (!(error instanceof PatternError)) throw error;
      effects.push({ type: 'searchFailed', message: error.message });
      this.#refuse(effects);
      return null;
    }
    this.#lastSearch = [pattern, backward];
    return { motion: { k: M.SEARCH, pattern, backward }, count };
  }

  /**
   * Say why a search went nowhere. Any other motion only rings the bell.
   * @param {import('./motion.js').Motion} motion
   * @param {Effect[]} effects
   */
  #motionFailed(motion, effects) {
    if (motion.k === M.SEARCH || motion.k === M.REPEAT_SEARCH) {
      const last = this.#lastSearch;
      effects.push({ type: 'searchFailed', message: last === null ? 'no previous search' : `no match: ${last[0]}` });
    }
    effects.push(BELL);
  }

  // -- a host's selection ----------------------------------------------

  /**
   * `Editor.select`, on the surface it pairs with this vi.
   * @param {Surface} surface
   * @param {number} start
   * @param {number} end
   * @returns {Effect[]}
   */
  #selectBytes(surface, start, end) {
    const outer = this.#enter(surface);
    try {
      const before = this.#mode;
      this.#endForHost();
      this.#surface.pushJump();
      const { length } = this.#buffer;
      const [low, to] = [Math.min(start, end, length), Math.min(Math.max(start, end), length)];
      const from = this.#firstCharacter(low);
      const last = Math.max(from, this.#previousGrapheme(to));
      // Compared with `low` too, which `from` can be before: an empty range
      // inside a character selects nothing.
      if (low < to && this.#hasCharacter(from, to)) {
        const [anchor, caret] = start <= end ? [from, last] : [last, from];
        this.#mode = C.VISUAL;
        this.#surface.placeSelection(anchor, caret, M.ON_CHAR);
        // No keys made it, so `.` repeats its shape, as after `gv`.
        this.#visualOrigin = VISUAL_RESELECTED;
        this.#visualKeys = [];
      } else {
        this.#place(low);
      }
      return this.#mode === before ? [] : [{ type: 'mode', mode: this.#mode }];
    } finally {
      this.#surface = outer;
    }
  }

  /**
   * The first character a range from `byte` takes in, or the empty row it is
   * on. The end of a row's text isn't one, so from there it is the next row's.
   * @param {number} byte
   * @returns {number}
   */
  #firstCharacter(byte) {
    const buffer = this.#buffer;
    const at = M.clamp(buffer, byte, M.PAST_END);
    const { row, col } = buffer.pointAt(at);
    if ((col === 0 && at === byte) || !this.#endsRow(at)) return at;
    return row + 1 < buffer.rowCount ? buffer.rowStart(row + 1) : buffer.length;
  }

  /** Whether anything but the ends of rows is between `from` and `to`. @param {number} from @param {number} to @returns {boolean} */
  #hasCharacter(from, to) {
    const buffer = this.#buffer;
    let at = from;
    while (at < to && this.#endsRow(at)) {
      const next = buffer.rowOf(at) + 1;
      if (next === buffer.rowCount) return false;
      at = buffer.rowStart(next);
    }
    return at < to;
  }

  /** Whether the text of `byte`'s row ends there. @param {number} byte @returns {boolean} */
  #endsRow(byte) {
    return byte === this.#buffer.rowContentEnd(this.#buffer.rowOf(byte));
  }

  /**
   * Go to normal mode for a host, dropping keys half typed. An insert session
   * ends as with `<Esc>`, but makes no more copies of a count: the host's
   * offsets are into the text as it is.
   */
  #endForHost() {
    this.#pending.reset();
    this.#leaveMode(false, []);
    this.#change?.keys.push('<Esc>');
    this.#noteChange({ c: C.ENTER_NORMAL }, [], null);
  }

  // -- `:s` ------------------------------------------------------------

  /**
   * `Editor.substitute`, on the surface it pairs with this vi.
   * @param {Surface} surface
   * @param {string} line
   * @returns {import('./editor.js').Substituted | { error: string } | null}
   */
  #substituteLine(surface, line) {
    const outer = this.#enter(surface);
    try {
      const command = parseSubstitute(line);
      return command === null ? null : this.#substitute(command);
    } catch (error) {
      if (error instanceof ExError || error instanceof PatternError) return { error: error.message };
      throw error;
    } finally {
      this.#surface = outer;
    }
  }

  /**
   * @param {import('./ex.js').Substitute} command
   * @returns {import('./editor.js').Substituted}
   */
  #substitute(command) {
    if (this.#mode !== C.NORMAL || !this.#pending.idle) throw new ExError('a substitution runs in normal mode');
    const first = this.#addressRow(command.first);
    const last = this.#addressRow(command.last);
    if (last < first) throw new ExError('the range is backwards');
    const pattern = command.pattern === '' ? this.#lastSearch?.[0] : command.pattern;
    if (pattern === undefined) throw new ExError('no previous search');
    this.#pending.rememberSearch(pattern);
    const regex = compile(pattern, command.ignoreCase);
    const replacement = template(command.replacement, regex);
    this.#lastSearch = [pattern, this.#lastSearch?.[1] ?? false];

    /** @type {import('./surface.js').TextEdit[]} */
    const edits = [];
    let count = 0;
    let rows = 0;
    for (let row = first; row <= last; row += 1) {
      const start = this.#buffer.rowStart(row);
      const text = this.#buffer.textIn(start, this.#buffer.rowContentEnd(row));
      const before = edits.length;
      let counted = 0;
      let replaced = '';
      let byte = start;
      for (const match of text.matchAll(regex)) {
        const kept = text.slice(counted, match.index);
        const from = byte + utf8Length(kept);
        const changed = replacement(match);
        replaced += kept + changed;
        byte = from + utf8Length(match[0]);
        counted = match.index + match[0].length;
        edits.push({ from, to: byte, text: changed });
        if (!command.every) break;
      }
      count += edits.length - before;
      if (edits.length > before) rows += 1;
      // Edits can cancel out: `aaaa` with `aaa` and `a` both made `aa`.
      if (replaced + text.slice(counted) === text) edits.length = before;
    }
    if (count === 0) throw new ExError(`no match: ${pattern}`);
    return { effects: this.#applySubstitution(edits), count, rows };
  }

  /**
   * Apply `edits` as one undo step that leaves the caret on the last row
   * changed. The caret is placed before the step closes, so redo returns there
   * too.
   * @param {import('./surface.js').TextEdit[]} edits
   * @returns {import('./editor.js').EditEffect[]}
   */
  #applySubstitution(edits) {
    const batch = prepareHostBatch(this.#surface, edits, {});
    if (batch.changes.length === 0) return [];
    const caret = this.#caret.cursor;
    const group = beginGroupAt(this.#surface, caret, null);
    try {
      noteCheckpoint(this.#surface.doc, this.#lastVisual);
      // Before the edits, which then carry it like any other jump.
      this.#surface.pushJump();
      const { edits: applied } = applyHostBatch(this.#surface, batch, caret);
      for (const edit of applied) this.#shiftPositions(edit);
      this.#rememberEdits(applied);
      // Applied last to first, so the first is the lowest in the text.
      let end = applied[0].newEndByte;
      for (const edit of applied.slice(1)) end = shift(edit, end);
      this.#place(M.firstNonBlank(this.#buffer, this.#buffer.rowOf(end)));
      return applied.map((edit) => ({ type: 'edit', edit }));
    } finally {
      endGroupAt(this.#surface, group, this.#caret.cursor, null);
    }
  }

  /**
   * @param {import('./ex.js').Address} address
   * @returns {number}
   */
  #addressRow(address) {
    const last = this.#buffer.rowCount - 1;
    if (address === '.') return this.#cursorPoint().row;
    if (address === '$') return last;
    if (typeof address === 'number') {
      if (address < 1 || address > last + 1) throw new ExError('the range is outside the text');
      return address - 1;
    }
    // The remembered selection, not the marks: its rows move with their text
    // when a row is opened above it, and a dot repeat keeps it.
    if (this.#lastVisual === null) throw new ExError('nothing has been selected');
    const { anchor, cursor } = this.#lastVisual;
    const pick = address === "'<" ? Math.min : Math.max;
    return Math.min(pick(anchor.row, cursor.row), last);
  }

  /**
   * Reposition the cursor and refresh the remembered column with it. Anything
   * that moves the cursor *other than a motion* comes through here: leaving
   * `sticky` behind makes the next `j`/`k` aim at where the cursor used to be.
   * @param {number} byte
   */
  #place(byte) {
    this.#surface.place(byte, this.#bound());
    this.#noteCaret();
  }

  /** The caret was placed: the session's text must still end at it. */
  #noteCaret() {
    if (this.#session !== null && this.#session.start > this.#caret.cursor) this.#session.start = this.#caret.cursor;
  }

  /**
   * @param {Effect[]} effects
   */
  #jumpBack(effects) {
    const offset = this.#surface.jumpBack();
    if (offset === null) effects.push(BELL);
    else this.#place(offset);
  }

  /**
   * Return towards the present, ringing at the newest position as `#jumpBack`
   * does at the oldest.
   * @param {Effect[]} effects
   */
  #jumpForward(effects) {
    const offset = this.#surface.jumpForward();
    if (offset === null) effects.push(BELL);
    else this.#place(offset);
  }

  /**
   * Shift the positions vi keeps through an applied edit. The surface has
   * already carried its own: the jump list, and the anchor, which some
   * commands (`X`, `p`, `r`) edit and stay in visual mode around.
   * @param {Edit} edit
   * @param {'split' | 'join'} [visualEdit]
   */
  #shiftPositions(edit, visualEdit) {
    for (let i = 0; i < this.#marks.length; i += 1) {
      const mark = this.#marks[i];
      if (mark !== null) this.#marks[i] = shift(edit, mark);
    }
    if (this.#lastVisual !== null) {
      // History can still hold this visual area. Replace it rather than
      // changing any object shared with a saved step.
      this.#lastVisual = {
        anchor: shiftVisualPoint(this.#lastVisual.anchor, edit, visualEdit),
        cursor: shiftVisualPoint(this.#lastVisual.cursor, edit, visualEdit),
        linewise: this.#lastVisual.linewise,
      };
    }
    const session = this.#session;
    if (session !== null) {
      // `<BS>`, say, went back past where the session started: what is left is
      // no longer only what was typed.
      if (edit.startByte < session.start && edit.oldEndByte >= session.start) session.copies = 1;
      session.start = shift(edit, session.start);
    }
  }

  /**
   * Undo or redo under Vim's rule for the area `gv` reselects: the step hands
   * back the area saved with it and keeps the live one in its place, so
   * walking it again exchanges them back. A step that saved no area leaves
   * the live marks alone. A host reset clears the live marks; with nothing to
   * exchange, the step keeps its saved area for the next walk.
   * @param {'undo' | 'redo'} direction
   * @param {Effect[]} effects
   */
  #walk(direction, effects) {
    const live = this.#lastVisual;
    /** @type {VisualMarks | null} */
    let saved = null;
    const step = walkHistory(this.#surface, direction, (checkpoint) => {
      saved = /** @type {VisualMarks | undefined} */ (checkpoint) ?? null;
      return saved !== null && live !== null ? live : checkpoint;
    });
    this.#revert(step, saved, effects);
  }

  /**
   * Apply the outcome of an undo or redo. The caret goes back to where the
   * history says it was; failing that, to the last edit's site.
   * @param {import('./document.js').Step} step
   * @param {VisualMarks | null} saved The area the step saved, if any.
   * @param {Effect[]} effects
   */
  #revert(step, saved, effects) {
    if (step.changes.length === 0) {
      effects.push(BELL);
      return;
    }
    for (const change of step.changes) {
      this.#shiftPositions(change.edit);
      effects.push({ type: 'edit', edit: change.edit });
    }
    this.#place(step.cursor ?? step.changes[step.changes.length - 1].edit.startByte);
    const visual = saved ?? this.#lastVisual;
    if (visual !== null) {
      this.#lastVisual = visual;
      this.#setVisualMarks(visual);
    }
  }

  /**
   * @param {Span} span
   */
  #yank(span) {
    const buf = this.#buffer;
    const start = span.lines ? buf.rowStart(span.a) : span.a;
    const end = span.lines ? buf.rowEnd(span.b) : span.b;
    let bytes = buf.slice(start, end);
    // A linewise yank always ends in a row break, even when taken from a file
    // whose final row has none.
    if (span.lines && (bytes.length === 0 || bytes[bytes.length - 1] !== 0x0a)) {
      const terminated = new Uint8Array(bytes.length + 1);
      terminated.set(bytes);
      terminated[bytes.length] = 0x0a;
      bytes = terminated;
    }
    this.#register = new Register(bytes, span.lines);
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
    const buf = this.#buffer;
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
      const landed = M.resolve(buf, this.#caret.cursor, motion, count, this.#ctx(inclusive ? M.ON_CHAR : M.PAST_END));
      if (landed === null) return null;
      if (linewise) {
        span = {
          lines: true,
          a: buf.rowOf(Math.min(this.#caret.cursor, landed)),
          b: buf.rowOf(Math.max(this.#caret.cursor, landed)),
        };
      } else {
        let end = Math.max(this.#caret.cursor, landed);
        if (inclusive) end = M.resolve(buf, end, RIGHT, null, this.#ctx(M.PAST_END)) ?? end;
        span = { lines: false, a: Math.min(this.#caret.cursor, landed), b: end };
      }
    } else if (target.t === C.T_CURRENT_ROW) {
      const first = this.#cursorPoint().row;
      span = { lines: true, a: first, b: Math.min(first + (count ?? 1) - 1, buf.rowCount - 1) };
    } else if (target.t === C.T_OBJECT) {
      span = M.objectSpan(buf, this.#caret.cursor, target.around, target.object, count ?? 1);
    } else if (this.#mode === C.VISUAL) {
      const selection = this.#selection();
      if (selection === null) return null;
      span = { lines: false, a: selection[0], b: selection[1] };
    } else if (this.#mode === C.VISUAL_LINE) {
      const anchor = /** @type {number} */ (this.#caret.anchor);
      span = {
        lines: true,
        a: buf.rowOf(Math.min(anchor, this.#caret.cursor)),
        b: buf.rowOf(Math.max(anchor, this.#caret.cursor)),
      };
    }

    if (span === null) return null;
    if (C.forcesLinewise(operator) && !span.lines) {
      return { lines: true, a: buf.rowOf(span.a), b: buf.rowOf(Math.max(span.b - 1, span.a)) };
    }
    return span;
  }

  /**
   * What shifting `span`'s rows renders beyond the indentation they hold and
   * the columns a right shift was already charged for. Re-rendering expands
   * tabs, so even a left shift can grow a row by up to a tab width per tab,
   * and that is counted before anything is rendered. Mirrors Rust's
   * `shift_growth`.
   * @param {Span} span
   * @param {number} operator
   * @param {number} amount
   */
  #shiftGrowth(span, operator, amount) {
    const indent = this.#surface.indent;
    const right = operator === C.SHIFT_RIGHT;
    const charged = right ? indent.shiftWidth * amount : 0;
    let growth = 0;
    for (let row = span.a; row <= span.b; row += 1) {
      const shifted = rowIndent(this.#buffer, row, indent, right, amount);
      if (shifted === null) continue;
      growth += Math.max(renderedLength(shifted.width, indent) - (shifted.end - shifted.start + charged), 0);
    }
    return growth;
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
      const width = this.#surface.indent.shiftWidth * (span.b - span.a + 1);
      if (!this.#mayRepeat(width, amount)) {
        this.#refuse(effects);
        return;
      }
    }
    if ((operator === C.SHIFT_RIGHT || operator === C.SHIFT_LEFT) && !this.#mayRepeat(this.#shiftGrowth(span, operator, amount), 1)) {
      this.#refuse(effects);
      return;
    }
    const comment = operator === C.COMMENT ? this.#commentToggle(span.a, span.b) : null;
    if (comment !== null && !this.#mayRepeat(utf8Length(comment.text), comment.ranges.length)) {
      this.#refuse(effects);
      return;
    }
    const wasVisual = C.isVisual(this.#mode);
    if (wasVisual) this.#rememberVisualSelection();
    const empty = span.lines ? this.#buffer.length === 0 : span.a === span.b;
    const doesNothing =
      operator === C.COMMENT ? comment === null : empty && operator !== C.CHANGE && !C.forcesLinewise(operator);
    if (doesNothing) {
      effects.push(BELL);
      // Still drop the selection: a no-op operator must not strand the editor
      // in visual mode, or the next keystroke is interpreted against a
      // selection the user thinks they have dismissed.
      if (C.isVisual(this.#mode)) this.#leaveVisual(false, effects);
      return;
    }
    if (C.yanks(operator)) this.#yank(span);

    switch (operator) {
      case C.SHIFT_RIGHT:
      case C.SHIFT_LEFT: {
        this.#shiftRows(span.a, span.b, operator === C.SHIFT_RIGHT, amount, effects);
        this.#caret.cursor = this.#step(this.#buffer.rowStart(span.a), FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      }
      case C.COMMENT: {
        const { ranges, text } = /** @type {CommentToggle} */ (comment);
        // Bottom to top, so that no edit moves a range still to come.
        for (const [start, end] of ranges.reverse()) this.#edit(start, end, text, effects);
        this.#caret.cursor = this.#step(this.#buffer.rowStart(span.a), FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      }
      case C.LOWER:
      case C.UPPER:
      case C.SWAP: {
        const [start, end] = M.contentRange(this.#buffer, span);
        const home = M.spanHome(this.#buffer, span);
        const how = operator === C.LOWER ? -1 : operator === C.UPPER ? 1 : 0;
        this.#edit(start, end, recase(this.#buffer.textIn(start, end), how), effects);
        this.#caret.cursor = M.clamp(this.#buffer, home, this.#bound());
        if (span.lines) this.#caret.cursor = this.#step(this.#caret.cursor, FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      }
      case C.YANK:
        this.#caret.cursor = M.clamp(this.#buffer, M.spanHome(this.#buffer, span), this.#bound());
        break;
      case C.DELETE: {
        const [start, end] = M.deleteRange(this.#buffer, span);
        const home = M.spanHome(this.#buffer, span);
        this.#edit(start, end, '', effects);
        this.#caret.cursor = M.clamp(this.#buffer, home, this.#bound());
        if (span.lines) this.#caret.cursor = this.#step(this.#caret.cursor, FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      }
      default: {
        // Linewise change empties the rows but keeps one, so insert begins on a
        // blank row rather than joining the next one up. That is exactly the
        // content range: it stops short of the terminator.
        const [start, end] = M.contentRange(this.#buffer, span);
        this.#edit(start, end, '', effects);
        this.#caret.cursor = start;
        this.#caret.anchor = null;
        this.#visualOrigin = VISUAL_KEYS;
        this.#openInsertGroup();
        this.#setMode(C.INSERT, effects);
        this.#openSession(1, false, null);
        break;
      }
    }

    if (wasVisual && C.isVisual(this.#mode)) this.#leaveVisual(false, effects);
    this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
  }

  /**
   * How `gc` changes rows `first` to `last`: uncomment them when every row
   * with text in it is commented, and otherwise comment each at the least
   * indentation among them, so the markers line up. Blank rows count for
   * nothing and are left alone. Null when no row has text, or the host has
   * given no marker.
   * @param {number} first
   * @param {number} last
   * @returns {CommentToggle | null}
   */
  #commentToggle(first, last) {
    const marker = this.#surface.lineComment;
    if (marker === null) return null;
    /** @type {{ start: number, indent: number, commented: number }[]} */
    const found = [];
    for (let row = first; row <= last; row += 1) {
      const start = this.#buffer.rowStart(row);
      const text = this.#buffer.textIn(start, this.#buffer.rowContentEnd(row));
      const body = text.replace(/^[ \t]+/, '');
      if (body === '') continue;
      // The marker's length and the space after it, or zero without one.
      const commented = body.startsWith(marker)
        ? utf8Length(marker) + Number(body.startsWith(' ', marker.length))
        : 0;
      found.push({ start, indent: text.length - body.length, commented });
    }
    if (found.length === 0) return null;
    if (found.every(({ commented }) => commented > 0)) {
      return {
        ranges: found.map(({ start, indent, commented }) => [start + indent, start + indent + commented]),
        text: '',
      };
    }
    const least = found.reduce((most, { indent }) => Math.min(most, indent), Infinity);
    return { ranges: found.map(({ start }) => [start + least, start + least]), text: `${marker} ` };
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
    const indent = this.#surface.indent;
    for (let row = last; row >= first; row -= 1) {
      const change = rowShift(this.#buffer, row, indent, right, amount);
      if (change !== null) this.#edit(change.start, change.end, change.text, effects);
    }
  }

  /**
   * @param {boolean} remember
   * @param {Effect[]} effects
   */
  #leaveVisual(remember, effects) {
    if (remember) this.#rememberVisualSelection();
    this.#visualOrigin = VISUAL_KEYS;
    this.#caret.anchor = null;
    this.#setMode(C.NORMAL, effects);
  }

  // -- insert ----------------------------------------------------------

  /**
   * @param {number} at
   * @param {number} repeat
   * @param {Effect[]} effects
   */
  #enterInsert(at, repeat, effects) {
    const column = repeat > 1 ? this.#caret.sticky : null;
    this.#openInsertGroup();
    switch (at) {
      case C.AT_AFTER:
        this.#caret.cursor = this.#step(this.#caret.cursor, RIGHT, 1, M.PAST_END);
        break;
      case C.AT_FIRST_NON_BLANK:
        this.#caret.cursor = this.#step(this.#caret.cursor, FIRST_NON_BLANK, 1, M.ON_CHAR);
        break;
      case C.AT_END_OF_ROW:
        this.#caret.cursor = this.#buffer.rowContentEnd(this.#cursorPoint().row);
        break;
      case C.AT_ROW_BELOW: {
        const end = this.#buffer.rowContentEnd(this.#cursorPoint().row);
        this.#edit(end, end, '\n', effects);
        this.#caret.cursor = end + 1;
        break;
      }
      case C.AT_ROW_ABOVE: {
        const start = this.#buffer.rowStart(this.#cursorPoint().row);
        this.#edit(start, start, '\n', effects);
        this.#caret.cursor = start;
        break;
      }
      default:
        break;
    }
    this.#setMode(C.INSERT, effects);
    this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
    this.#openSession(repeat, at === C.AT_ROW_BELOW || at === C.AT_ROW_ABOVE, column);
  }

  /**
   * Return to normal mode, making a counted insert's other copies first if
   * `copy` says so.
   * @param {boolean} copy
   * @param {Effect[]} effects
   */
  #leaveMode(copy, effects) {
    const leavingInsert = this.#mode === C.INSERT || this.#mode === C.REPLACE;
    const session = this.#session;
    this.#session = null;
    if (session !== null && copy && session.copies > 1) {
      const typed = this.#buffer.textIn(session.start, this.#caret.cursor);
      const text = session.rows ? `\n${typed}` : typed;
      const copies = session.copies - 1;
      const size = utf8Length(text);
      if (this.#mayRepeat(size, copies)) {
        // One edit, inside the session's undo group.
        this.#edit(this.#caret.cursor, this.#caret.cursor, text.repeat(copies), effects);
        this.#caret.cursor += size * copies;
      } else effects.push(BELL);
    }
    this.#closeInsertGroup();
    if (leavingInsert) {
      // vi's insert cursor sits *between* characters, so leaving puts it on the
      // character to the left. This has to happen before the mode switch:
      // `#setMode` clamps to `ON_CHAR`, and doing both would move the cursor
      // twice.
      this.#caret.cursor = this.#step(this.#caret.cursor, LEFT, 1, M.PAST_END);
      this.#setMark('^', this.#caret.cursor);
    }
    if (C.isVisual(this.#mode)) {
      this.#leaveVisual(true, effects);
    } else {
      this.#caret.anchor = null;
      this.#setMode(C.NORMAL, effects);
    }
    // The cursor moved, so the column `j`/`k` aim for has to follow it.
    if (leavingInsert) this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
  }

  /**
   * Start a session at the caret, whose text ends up there `copies` times.
   * @param {number} copies
   * @param {boolean} rows
   * @param {number | null} column
   */
  #openSession(copies, rows, column) {
    this.#session = { start: this.#caret.cursor, copies, rows, column };
  }

  /** The count no longer applies, nor does what it did to the column. */
  #dropCopies() {
    if (this.#session === null) return;
    this.#session.copies = 1;
    this.#session.column = null;
  }

  /**
   * The caret moved from `before` without typing. As in vi that ends the count.
   * The session starts again from here if nothing lay between its start and the
   * caret, or if the caret left the row; otherwise what was typed still counts
   * as entered.
   * @param {number} before
   */
  #noteSessionMove(before) {
    if (this.#session === null || this.#caret.cursor === before) return;
    this.#dropCopies();
    const start = this.#session.start;
    if (start === before || this.#buffer.rowOf(this.#caret.cursor) !== this.#buffer.rowOf(start)) {
      this.#openSession(1, false, null);
    }
  }

  /**
   * Open the undo group that spans a whole insert session. This is the coarser
   * of the two granularities: the edit stream still reports one edit per
   * keystroke so highlighting keeps up, but the user gets one `u`.
   */
  #openInsertGroup() {
    if (this.#insertGroup !== null) return;
    // Inside a command the session takes over the command's begin; outside
    // one (a host edit splitting the session) it begins its own.
    this.#insertToken = this.#command ?? beginGroupAt(this.#surface, this.#caret.cursor, null);
    this.#command = null;
    this.#insertGroup = ++this.#nextGroupId;
  }

  #closeInsertGroup() {
    if (this.#insertToken === null) return;
    endGroupAt(this.#surface, this.#insertToken, this.#caret.cursor, null);
    this.#insertGroup = null;
    this.#insertToken = null;
  }

  // -- edits that need more than a span --------------------------------

  /**
   * @param {string} target
   * @returns {[number, number, number, number] | null}
   */
  #surroundOffsets(target) {
    const object = this.#keymap.object(target === '<' ? '<lt>' : target);
    if (object === undefined) return null;
    let openWidth;
    let closeWidth;
    if (object.o === M.OBJ_DELIMITED) {
      openWidth = byteLength(object.open);
      closeWidth = byteLength(object.close);
    } else if (object.o === M.OBJ_QUOTED) {
      openWidth = byteLength(object.quote);
      closeWidth = openWidth;
    } else {
      return null;
    }
    const pair = M.delimiters(this.#buffer, this.#caret.cursor, object);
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
      innerStart < close - 1 && this.#buffer.byteAt(innerStart) === 0x20 && this.#buffer.byteAt(close - 1) === 0x20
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
    const selection = this.#selection();
    if (pair === null || selection === null) {
      effects.push(BELL);
      return;
    }
    const [open, close, padding] = pair;
    this.#rememberVisualSelection();
    let home;
    if (this.#mode === C.VISUAL_LINE) {
      // A linewise selection puts its delimiters on rows of their own, as
      // surround.vim does. Wrapping the raw span instead would leave the
      // closing delimiter prefixed to the row *after* the selection. Padding is
      // meaningless once each delimiter owns a row, so `S(` and `S)` agree.
      const buf = this.#buffer;
      const anchor = this.#caret.anchor ?? this.#caret.cursor;
      const start = buf.rowStart(buf.rowOf(Math.min(anchor, this.#caret.cursor)));
      const end = buf.rowContentEnd(buf.rowOf(Math.max(anchor, this.#caret.cursor)));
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
      const row = this.#cursorPoint().row;
      if (row + 1 >= this.#buffer.rowCount) {
        effects.push(BELL);
        return;
      }
      const end = this.#buffer.rowContentEnd(row);
      const nextStart = this.#buffer.rowEnd(row);
      const nextEnd = this.#buffer.rowEnd(row + 1);
      let leading = nextStart;
      while (leading < nextEnd && isSpace(this.#buffer.charAt(leading))) leading = this.#buffer.nextChar(leading);
      // A single space replaces the newline and the next row's indent.
      const separator = leading === nextEnd || end === this.#buffer.rowStart(row) ? '' : ' ';
      this.#edit(end, leading, separator, effects, 'join');
      this.#caret.cursor = end;
    }
    this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
  }

  /**
   * Visual `J`: every selected row is joined onto the first, and the selection
   * is spent. A selection that never leaves one row still joins it with the row
   * below, so `VJ` means what `J` means. The count is deliberately ignored: the
   * selection already says how many rows this is about.
   * @param {Effect[]} effects
   */
  #joinSelection(effects) {
    if (this.#caret.anchor === null) {
      effects.push(BELL);
      return;
    }
    const buf = this.#buffer;
    const first = buf.rowOf(Math.min(this.#caret.anchor, this.#caret.cursor));
    const last = buf.rowOf(Math.max(this.#caret.anchor, this.#caret.cursor));
    this.#rememberVisualSelection();
    // Join from the top of the selection downwards: `joinRows` works from
    // wherever the caret sits, and in visual mode that is either end.
    this.#caret.cursor = buf.rowStart(first);
    this.#joinRows(Math.max(last - first + 1, 2), effects);
    this.#leaveVisual(false, effects);
  }

  /**
   * @param {boolean} before
   * @param {number} repeat
   * @param {Effect[]} effects
   */
  #put(before, repeat, effects) {
    if (this.#register.isEmpty) {
      effects.push(BELL);
      return;
    }
    if (!this.#mayRun(utf8Length(this.#register.text), repeat)) {
      this.#refuse(effects);
      return;
    }
    let text = this.#register.text.repeat(repeat);
    if (this.#register.linewise) {
      const row = this.#cursorPoint().row;
      const rowStart = this.#buffer.rowStart(row);
      const rowEnd = this.#buffer.rowEnd(row);
      // Ensure the pasted block is newline-terminated so rows stay whole.
      if (!text.endsWith('\n')) text += '\n';
      // A file that does not end in a newline has no row break to paste after,
      // so putting below its final row has to supply one — and give up its own
      // trailing newline in exchange, so the file ends as it began.
      const last = this.#buffer.length;
      const breakFirst =
        !before && rowEnd === last && last > 0 && this.#buffer.byteAt(last - 1) !== 0x0a;
      const at = before ? rowStart : rowEnd;
      if (breakFirst) text = `\n${text.slice(0, -1)}`;
      this.#edit(at, at, text, effects);
      // The pasted rows start after the break this had to open.
      this.#caret.cursor = this.#step(breakFirst ? at + 1 : at, FIRST_NON_BLANK, 1, M.ON_CHAR);
    } else {
      const at = before ? this.#caret.cursor : this.#step(this.#caret.cursor, RIGHT, 1, M.PAST_END);
      this.#edit(at, at, text, effects);
      this.#caret.cursor = M.clamp(this.#buffer, at + byteLength(text) - 1, M.ON_CHAR);
    }
    this.#caret.sticky = M.graphemeCol(this.#buffer, this.#caret.cursor);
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
    if (this.#replayDepth >= MAX_REPLAY_DEPTH || !this.#mayRun(cost, times)) {
      this.#refuse(effects);
      return effects;
    }
    // The depth comes back even if a replayed key throws, or vi would stay
    // in replay and stop recording, resetting the allowance and catching `q`.
    this.#replayDepth += 1;
    try {
      for (let i = 0; i < times; i += 1) {
        for (const key of script) {
          for (const effect of this.#key(key)) effects.push(effect);
        }
      }
    } finally {
      this.#replayDepth -= 1;
    }
    // A replayed command's refusal is its own, not that of the replay.
    this.#refused = false;
    return effects;
  }

  /** @returns {VisualShape | null} */
  #visualShape() {
    if (!C.isVisual(this.#mode) || this.#caret.anchor === null) return null;
    const buf = this.#buffer;
    const start = Math.min(this.#caret.anchor, this.#caret.cursor);
    const end = Math.max(this.#caret.anchor, this.#caret.cursor);
    const startRow = buf.rowOf(start);
    const endRow = buf.rowOf(end);
    const rows = endRow - startRow;
    let cols = 0;
    if (this.#mode === C.VISUAL) {
      cols = rows === 0 ? M.graphemeCol(buf, end) - M.graphemeCol(buf, start) : M.graphemeCol(buf, end);
    }
    return { kind: this.#mode, rows, cols };
  }

  /**
   * @param {VisualShape} shape
   * @param {Effect[]} effects
   */
  #applyVisualShape(shape, effects) {
    const buf = this.#buffer;
    const start = this.#caret.cursor;
    const row = buf.rowOf(start);
    let target;
    if (shape.kind === C.VISUAL_LINE) {
      const targetRow = Math.min(row + shape.rows, buf.rowCount - 1);
      target = M.byteAtCol(buf, targetRow, 0, M.ON_CHAR);
    } else if (shape.rows === 0) {
      target = M.byteAtCol(buf, row, M.graphemeCol(buf, start) + shape.cols, M.ON_CHAR);
    } else {
      const targetRow = Math.min(row + shape.rows, buf.rowCount - 1);
      target = M.byteAtCol(buf, targetRow, shape.cols, M.ON_CHAR);
    }
    this.#visualOrigin = VISUAL_REPEATED;
    this.#caret.anchor = start;
    this.#caret.cursor = target;
    this.#caret.sticky = M.graphemeCol(this.#buffer, target);
    this.#setMode(shape.kind, effects);
  }

  /**
   * @param {VisualShape} shape
   * @param {readonly Key[]} edit
   * @param {number} times
   * @returns {Effect[]}
   */
  #replayShaped(shape, edit, times) {
    const cost = (edit.length + 1) * REPLAYED_KEY_COST;
    /** @type {Effect[]} */
    const effects = [];
    if (this.#replayDepth >= MAX_REPLAY_DEPTH || !this.#mayRun(cost, times)) {
      this.#refuse(effects);
      return effects;
    }
    const change = this.#lastChange;
    // As in #replay, and the change `.` repeats is restored too.
    this.#replayDepth += 1;
    try {
      for (let i = 0; i < times; i += 1) {
        this.#applyVisualShape(shape, effects);
        for (const key of edit) {
          for (const effect of this.#key(key)) effects.push(effect);
        }
      }
    } finally {
      this.#replayDepth -= 1;
      this.#lastChange = change;
    }
    // A replayed command's refusal is its own, not that of the replay.
    this.#refused = false;
    return effects;
  }

  /**
   * Track what `.` should replay. Commands that enter insert mode open a
   * *session*: keys accumulate until the mode ends, so `.` after `ciwfoo<Esc>`
   * replays the typed text too. One-shot changes record immediately.
   * @param {any} command
   * @param {readonly Key[]} consumed
   * @param {VisualShape | null} visualShape
   */
  #noteChange(command, consumed, visualShape) {
    // A visual operator is only half of what happened: replaying a bare `>`
    // would leave an operator pending for whatever gets typed next. The keys
    // that opened and shaped the selection go in front of it, so `Vj>` repeats
    // as `Vj>` — the same two rows, from wherever the caret now is.
    const visual =
      (command.c === C.OPERATE && command.target.t === C.T_SELECTION) ||
      command.c === C.SURROUND_SELECTION ||
      command.c === C.JOIN_SELECTION;
    /** @type {Change} */
    const change = visual
      ? { keys: [...this.#visualKeys, ...consumed], edit: this.#visualKeys.length, shape: visualShape }
      : { keys: [...consumed], edit: 0, shape: null };
    if (visual) this.#visualKeys = [];

    const c = command.c;
    if (c === C.ENTER_INSERT || c === C.ENTER_REPLACE || (c === C.OPERATE && command.operator === C.CHANGE)) {
      this.#change = change;
      return;
    }
    if (c === C.ENTER_NORMAL || c === C.ABORT_INSERT) {
      this.#lastChange = this.#change ?? this.#lastChange;
      this.#change = null;
      return;
    }
    // One-shot changes record immediately — but only outside a session, whose
    // keys are already accumulating.
    if (this.#change !== null) return;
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
    if (oneShot) this.#lastChange = change;
  }
}

const EMPTY_BYTES = new Uint8Array(0);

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
