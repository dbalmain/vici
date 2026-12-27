// The editor component: vici's editing core with a view, an ex line, and the
// four host-side behaviours vici deliberately does not own.
//
// vici is headless. It gives us modes, motions, operators, counts, text
// objects, visual mode, undo, dot-repeat, macros and marks, and it stops
// exactly where a host has to make a policy decision. Four things are
// therefore ours, and each is here because vici cannot do it rather than
// because it forgot to:
//
//   * `:` emits `{ type: 'prompt' }` and stops -- the line is the host's to
//     collect, so `:w` is ours to define. `:s` is vici's, handed back to it.
//   * A binding of the host's own is plain data: vici hands back its id. `bind`
//     keeps the function that goes with each, and runs it once the key is
//     dealt with. `<leader>F` and `g?` are bound this way.
//   * `setIndent` drives `>>` and `<<` only, and `setLineComment` `gc`. Autoindent and autocomment on
//     `<CR>`, `o` and `O` do not exist in vici, and are written here from the
//     language's indent width and comment marker.
//   * A view. `handleKey` returns effects; drawing them is the host's job.
//
// The class is the surface both of its kinds of host see: a page, through the
// public members `types/index.d.ts` declares, and a subclass that draws its own
// way, through the protected ones. A member that is in neither list and isn't
// private is for the rest of this package.
//
// Where vi and Plain differ, each has a class with the same members, `Input`
// below: `vi-view.js` and `plain-view.js`. This class asks the one it has, and
// never which it is.

import { EditError, Editor, editsBetween } from "@dbalmain/vici";
import { byteAtDomPoint, clientRect, isFocused, nativeSelection } from "./dom-text.js";
import { decorated, drawText } from "./draw.js";
import { EditReports } from "./edit-reports.js";
import { guardExtensionEscape } from "./extension-escape.js";
import { Formatting } from "./format.js";
import { shiftSpans, DIAG_SELECTOR, drawnDiagnosticAt } from "./host.js";
import { KeyPanel } from "./key-help.js";
import { InOrder, Lifetime, runEach } from "./lifetime.js";
import { NativeEdits } from "./native-edits.js";
import { PlainView } from "./plain-view.js";
import { Requests } from "./requests.js";
import { ViView } from "./vi-view.js";

/**
 * What an interpreter's side of the browser is told and can ask of the editor.
 * @typedef {object} Doors
 * @property {import("./edit-reports.js").EditReports} reports
 * @property {<T>(run: () => T) => T} hold run an operation, and tell the host of it once it is over
 * @property {(edit: object) => void} shift move decorations with an edit
 * @property {(event: MouseEvent) => void} clicked a press in the view was released
 * @property {(key: string) => boolean} onKey offer a vi key to the hooks; true when one took it
 * @property {(mode: string, previous: string) => void} onModeChange
 */

/**
 * An interpreter's side of the browser: `ViView` or `PlainView`.
 * @typedef {object} Input
 * @property {boolean} covers whether the caret is drawn over a character
 * @property {string} mode what `VimEditor#mode` says
 * @property {boolean} needsEscape
 * @property {() => void} attach listen to the view, once it is there
 * @property {() => void} destroy
 * @property {() => { mode: string, line: string, pending: string }} status
 * @property {() => [number, number]|null} selection the bytes to draw as selected
 * @property {(under: string) => HTMLElement} caret
 * @property {(text: string) => void} drawn the view has been redrawn
 * @property {(event: KeyboardEvent) => void} onKeyDown
 * @property {(key: string) => void} handle a key in vici's spelling
 * @property {(keys: string, binding: object) => () => void} bind
 * @property {() => object[]} keysAfter
 * @property {(extra: readonly object[]) => [title: string, groups: object[]]} keyList
 * @property {(text: string) => boolean} type text the browser committed; whether anything changed
 * @property {(text: string) => void} compose a finished composition's text
 * @property {boolean} takesPaste whether a paste would go anywhere now
 * @property {(text: string) => void} paste a clipboard's text, empty when it has none
 * @property {(event: InputEvent) => (() => void)|null} correction what a spelling correction does
 * @property {(inputType: string) => boolean} runNative one of the browser's editing commands; whether it is one
 * @property {() => void} afterPreedit a composition's preedit is off the screen
 * @property {(edits: readonly object[], options?: object) => object[]} applyEdits make, and report, a host's edits
 * @property {(text: string) => void} setText
 * @property {(offset: number) => void} jumpTo
 * @property {(start: number, end: number) => void} select
 * @property {(origin: string) => void} edited an edit was made, to report now or later
 * @property {(context: object) => void} reported a report of an edit was made, for hooks to hear of now or later
 * @property {() => object} completionInput
 */

function normalizeRanges(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  return list
    .filter((item) => item && Number.isFinite(item.start) && Number.isFinite(item.end) && item.start <= item.end)
    .map((item) => ({ ...item }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

// Private to this package. The popup gets the browser interpreter's policy,
// rather than branching on vi modes or reaching into its history.
export let completionInput;
// Runs something once the editor's hooks know of every edit.
export let whenTold;

export class VimEditor {
  /** @type {Input} */
  #input;
  /** @type {NativeEdits} */
  #native;
  #spans = [];
  #diagnostics = [];
  #highlights = new Requests(this);
  #hooks = new Set();
  /** Everything to take away with the editor. */
  #life = new Lifetime();
  /** Reports to the host, of edits and of the mode, in the order that they happened. */
  #news = new InOrder(() => this.render());
  #formatting = new Formatting(this, (run) => this.#news.whenTold(run));
  /** @type {KeyPanel|null} */
  #keyPanel = null;
  /**
   * The shift width vici holds, which `syntax()` may since have changed.
   * @type {number|null}
   */
  #shiftWidth = null;
  /** The status line's parts. */
  #status;
  /** Takes the focus away without `extensionEscapeFallback` taking it back. */
  #release = () => this.view.blur();
  #reports = new EditReports({
    text: () => this.editor.text(),
    edited: (origin) => this.#input.edited(origin),
    report: (edits, origin) => this.#reportEdit(edits, origin),
  });

  static {
    whenTold = (editor, run) => editor.#news.whenTold(run);
    completionInput = (editor) => {
      const input = editor.#input.completionInput();
      const apply = (...edit) =>
        editor.batch(() => editor.#reports.as("completion", () => input.apply(...edit)));
      return { ...input, apply };
    };
  }

  /**
   * @param {HTMLElement} host container to build the view in
   * @param {object} options
   * @param {string} [options.text]
   * @param {import("@dbalmain/vici").Plain} [options.input] optional Plain interpreter
   * @param {string} [options.language]
   * @param {number} [options.indent]
   * @param {string|null} [options.lineComment]
   * @param {boolean} [options.continueComments=true] a new line after a comment starts as one too
   * @param {string} [options.label] what a screen reader calls the view
   * @param {(line: { text: string, offset: number, above: boolean }) => string|null} [options.newLine] what a new line starts with
   * @param {(text: string) => any} [options.format] what `:w` and `<leader>F` run
   * @param {(text: string) => void} [options.onWrite] called after a successful `:w`
   * @param {(text: string) => void} [options.onChange] called whenever the buffer changes
   * @param {Array<{start: number, end: number, scope: string}>} [options.spans] initial highlight spans (UTF-8 byte offsets)
   * @param {Array<{start: number, end: number, severity?: number, message?: string}>} [options.diagnostics] initial diagnostics (UTF-8 byte offsets)
   * @param {(text: string) => Promise<Array<{start: number, end: number, scope: string}>|null>|Array<{start: number, end: number, scope: string}>|null} [options.highlight] optional host hook supplying highlight spans instead of a built-in parser
   * @param {string} [options.leader]
   * @param {boolean} [options.yankToClipboard=true] a yank also goes to the system clipboard
   * @param {boolean} [options.extensionEscapeFallback=false] handle a keyboard extension's Escape blur
   */
  constructor(host, options = {}) {
    this.options = { indent: 4, lineComment: null, continueComments: true, leader: "\\", yankToClipboard: true, ...options };
    const plain = options.input ?? null;
    this.editor = plain === null ? new Editor(options.text ?? "") : Editor.withInput(options.text ?? "", plain);
    const doors = {
      reports: this.#reports,
      hold: (run) => this.#news.hold(run),
      shift: (edit) => this.#shiftDecorations(edit),
      clicked: (event) => this.#onClick(event),
      onKey: (key) => {
        for (const hook of this.#hooked()) if (hook.onKey?.(key, this) === true) return true;
        // A hook that destroys the editor has used the key.
        return this.destroyed;
      },
      onModeChange: (mode, previous) => {
        this.#news.tell(() => runEach(this.#hooked(), (hook) => hook.onModeChange?.(mode, previous, this)));
      },
    };
    this.#input = plain === null ? new ViView(this, doors) : new PlainView(this, doors);
    this.#native = new NativeEdits(this, this.#input);
    this.language = options.language ?? null;
    this.#spans = normalizeRanges(options.spans);
    this.#diagnostics = normalizeRanges(options.diagnostics);
    this.applySyntax();
    this.message = "";
    this.#build(host);
    this.render();
    this.#refreshHighlight();
  }

  /**
   * The language rules in force **at the cursor**: which language, how far it
   * indents, and what it spells a line comment as.
   *
   * One method rather than three reads of `this.options`, because a buffer can
   * hold more than one language: the markdown editor overrides it so that
   * inside a ```ruby fence the answer is ruby.
   */
  syntax() {
    return {
      language: this.language,
      indent: this.options.indent,
      lineComment: this.options.lineComment,
    };
  }

  /** Push the cursor's shift width into vici, for `>>` and `<<`, and its comment marker, for `gc`. */
  applySyntax() {
    const { indent, lineComment } = this.syntax();
    // vici writes the space after a marker itself, so `# ` means `#`.
    this.editor.setLineComment(lineComment?.trim() || null);
    if (indent === this.#shiftWidth) return;
    this.#shiftWidth = indent;
    this.editor.setIndent({ shiftWidth: indent, tabWidth: 8, useTabs: false });
  }

  /** Whether `destroy` has run, after which nothing is drawn, asked or told. */
  get destroyed() {
    return this.#life.over;
  }

  // -- view ------------------------------------------------------------

  #build(host) {
    this.host = host;
    host.classList.add("vici");
    host.innerHTML =
      '<div class="vici-view" tabindex="0" role="textbox" aria-multiline="true">' +
      '<pre class="vici-code"></pre></div>' +
      '<div class="vici-status"><span class="vici-lang"></span>' +
      '<span class="vici-mode"></span>' +
      '<span class="vici-message"></span><span class="vici-ex"></span>' +
      '<span class="vici-pending"></span></div>';
    this.view = host.querySelector(".vici-view");
    if (this.options.label) this.view.ariaLabel = this.options.label;
    this.code = host.querySelector(".vici-code");
    this.#status = {
      lang: host.querySelector(".vici-lang"),
      mode: host.querySelector(".vici-mode"),
      message: host.querySelector(".vici-message"),
      ex: host.querySelector(".vici-ex"),
      pending: host.querySelector(".vici-pending"),
    };
    this.#life.add(() => {
      host.replaceChildren();
      host.classList.remove("vici");
    });
    this.#life.add(() => this.#keyPanel?.close());
    this.#life.add(() => this.#input.destroy());
    this.view.addEventListener("keydown", (event) => {
      // The page has used it.
      if (event.defaultPrevented) return;
      this.#native.dropAbandoned(event);
      this.#input.onKeyDown(event);
    });
    this.#input.attach();
    this.#native.attach();
    if (this.options.extensionEscapeFallback) {
      this.#release = guardExtensionEscape(this.view, () => this.handle("<Esc>"));
    }
  }

  get composing() {
    return this.#native.composing;
  }

  /** Report a click on an underlined range, unless it ended a drag. */
  #onClick(event) {
    if (event.button !== 0 || this.composing || nativeSelection(this.view)?.isCollapsed === false) return;
    // Plain redraws as the button goes down, so what was pressed may be gone:
    // what is under the pointer now says what was clicked.
    const under = event.target.closest?.(DIAG_SELECTOR)
      ?? this.view.getRootNode().elementFromPoint(event.clientX, event.clientY)?.closest(DIAG_SELECTOR);
    if (!under || !this.code.contains(under)) return;
    const at = byteAtDomPoint(this, under, 0);
    const range = under.classList.contains("vici-diag-mark")
      ? { start: at, end: at }
      : drawnDiagnosticAt(this.editor.text(), this.#diagnostics, at);
    for (const hook of this.#hooked()) hook.onDiagnosticClick?.(range, this);
  }

  // -- the host's own keys ---------------------------------------------

  /**
   * Run `run` when `keys`, in vici's spelling, are typed. A binding replaces
   * whatever had its keys, and returns a function that puts that back.
   */
  bind(keys, binding) {
    return this.#input.bind(keys, binding);
  }

  /** What can follow the keys half typed, for a host that labels its buttons. */
  keysAfter() {
    return this.#input.keysAfter();
  }

  /**
   * Whether `<Esc>` typed here would do something, so a page should leave it
   * alone: to vi, to an open completion list or to an IME.
   */
  get needsEscape() {
    return this.composing || this.#input.needsEscape;
  }

  /** Whether the text has the keyboard. */
  get focused() {
    return isFocused(this.view);
  }

  /** Whether the list of keys is open, and so has the keyboard. */
  get showsKeys() {
    return this.#keyPanel?.open ?? false;
  }

  /** Open the list of keys, with a host's `extra` rows, or draw it again. */
  showKeys(extra = []) {
    if (this.destroyed) return;
    this.#keyPanel ??= new KeyPanel(this.host);
    this.#keyPanel.show(...this.#input.keyList(extra));
  }

  /**
   * Run `run` as one logical edit: the per-keystroke notifications
   * (`options.onChange`, `options.highlight`, extension `onEdit` hooks) are
   * deferred until the outermost batch ends, then fire once with the final
   * text if the buffer changed at all. Batches nest; only the outermost
   * fires. Decorations still shift per edit inside the batch. A change of
   * mode inside it is told of when it ends too.
   */
  batch(run) {
    return this.#news.hold(() => this.#reports.batch(run));
  }

  /**
   * Apply byte-range edits `{ from, to, text }` with vici's `applyEdits`:
   * every range is in the current buffer's coordinates, edits trimmed to the
   * bytes they change, the caret kept on its character (or put after
   * `edits[cursorAfter]`), and the batch one undo step of its own unless
   * `joinInsert` folds it into the open insert session. Decorations, hooks
   * and the highlight follow as for a typed edit; the caller redraws.
   *
   * Returns the edits that changed something, in the order applied (last
   * first). Throws vici's `EditError`, having changed nothing, when an edit
   * is malformed, reversed, past the end, splits a character or overlaps
   * another.
   * @param {readonly import("../types/index.d.ts").ByteEdit[]} edits
   * @param {{ cursorAfter?: number, joinInsert?: boolean }} [options]
   */
  applyEdits(edits, options = undefined) {
    return this.#input.applyEdits(edits, options);
  }

  /**
   * Replace `[startByte, endByte)` with `newText` and leave the caret after it.
   * Vi joins the open insert session. This is the seam completion
   * acceptance uses for server `textEdit`s whose range does not end at the
   * cursor: replaying relative `<Right>`/`<BS>` keys cannot cross lines,
   * deletes text outside the range when the range ends before the cursor,
   * and records those keys into dot-repeat and macro replay, where they
   * corrupt other lines (review Findings 2.2.4, 3.1). The edit joins the
   * session's undo step but records no keys, so `.` replays only what was
   * typed.
   *
   * It runs inside key handlers, so it never throws an `EditError`: the
   * range is first clamped to the buffer, put in order and widened to whole
   * characters, and if vici still refuses it (a non-numeric offset) the edit
   * is dropped with a status message. Returns the applied edit, or null.
   */
  replaceRange(startByte, endByte, newText) {
    const buf = this.editor.buffer;
    const clamp = (at) => Math.max(0, Math.min(at, buf.length));
    let from = clamp(Math.min(startByte, endByte));
    let to = clamp(Math.max(startByte, endByte));
    const inside = (at) => at < buf.length && (buf.byteAt(at) & 0xc0) === 0x80;
    const empty = from === to;
    while (from > 0 && inside(from)) from -= 1;
    if (empty) to = from;
    while (inside(to)) to += 1;
    try {
      return this.applyEdits([{ from, to, text: newText }], { joinInsert: true, cursorAfter: 0 })[0] ?? null;
    } catch (error) {
      if (!(error instanceof EditError)) throw error;
      this.message = `edit dropped: ${error.message}`;
      return null;
    }
  }

  focus() {
    this.view.focus();
    this.#reveal();
  }

  /**
   * Bring the caret into sight. Only someone typing here gets the page
   * scrolled to it; otherwise the view scrolls and the page stays put.
   */
  #reveal() {
    // Plain's caret takes no room: what is seen of it is inside.
    const caret = this.cursorEl?.firstElementChild ?? this.cursorEl;
    if (!caret) return;
    if (isFocused(this.view)) {
      caret.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    const seen = clientRect(this.view);
    const at = caret.getBoundingClientRect();
    this.view.scrollTop += Math.max(0, at.bottom - seen.bottom) || Math.min(0, at.top - seen.top);
    this.view.scrollLeft += Math.max(0, at.right - seen.right) || Math.min(0, at.left - seen.left);
  }

  /** Release focus for a deliberate host handoff, bypassing the Escape fallback. */
  blur() {
    this.#release();
  }

  /**
   * The caret to draw: vi's block over the character `under` it, or over a
   * space that isn't in the text when that is empty. Plain's sits between
   * characters.
   */
  caret(under) {
    this.cursorEl = this.#input.caret(under);
    return this.cursorEl;
  }

  /**
   * Append `text` to `into`, drawing the caret at `cursorByte` if the
   * cursor falls inside this run.
   *
   * A method because the markdown surface draws the same run of text inside a
   * per-block wrapper, and a second copy of the byte-offset arithmetic is
   * exactly the kind of thing that drifts.
   * @param {Node & ParentNode} into
   * @param {string} text
   * @param {number|null} [cursorByte]
   * @param {boolean} [selected]
   */
  drawText(into, text, cursorByte = null, selected = false) {
    drawText(into, text, {
      cursor: cursorByte,
      selected,
      covers: this.#input.covers,
      caret: (under) => this.caret(under),
    });
  }

  drawStatus(revealCaret = true) {
    // The language chip is how a fenced block announces itself: step into a
    // ```ruby block and the status line says ruby, because that is now what
    // <CR> continues, what >> shifts by, and what a parse of the region used.
    this.#status.lang.textContent = this.syntax().language ?? "";
    const { mode, line, pending } = this.#input.status();
    this.#status.mode.textContent = mode;
    this.#status.message.textContent = this.message;
    this.#status.ex.textContent = line;
    this.#status.pending.textContent = pending;
    if (revealCaret) this.#reveal();
    for (const hook of this.#hooked()) hook.onRender?.(this);
  }

  /**
   * Register an opt-in extension hook (`{ onKey?, onEdit?, onRender?,
   * onModeChange?, onDiagnosticClick? }`). Returns an unsubscribe function.
   *
   * `onModeChange(mode, previous, editor)` fires once per actual change of
   * `mode`, whatever caused it: a key, a completion popup's `<Esc>`, or
   * `setText` (which always returns vici to normal mode).
   */
  addHook(hook) {
    this.#hooks.add(hook);
    return () => this.#hooks.delete(hook);
  }

  /**
   * The hooks to tell of something: those there are now, less any that one
   * before it has taken off by its turn, and none once one has destroyed the
   * editor.
   */
  *#hooked() {
    for (const hook of [...this.#hooks]) if (!this.destroyed && this.#hooks.has(hook)) yield hook;
  }

  /** Supply external highlight spans (`{ start, end, scope }` in UTF-8 byte offsets). */
  setSpans(spans) {
    // An imperative supply supersedes any highlight promise still in flight
    // for the same text (review Finding 2.2.2), instead of being
    // overwritten by it.
    this.#highlights.cancel();
    this.#spans = normalizeRanges(spans);
    this.render();
  }

  /** Current host-supplied highlight spans. */
  getSpans() {
    return this.#spans;
  }

  /** Supply diagnostic ranges (`{ start, end, severity?, message? }` in UTF-8 byte offsets). */
  setDiagnostics(diagnostics) {
    this.#diagnostics = normalizeRanges(diagnostics);
    this.render();
  }

  /** Current host-supplied diagnostics. */
  getDiagnostics() {
    return this.#diagnostics;
  }

  #shiftDecorations(edit) {
    if (this.#spans.length > 0) this.#spans = shiftSpans(this.#spans, edit);
    if (this.#diagnostics.length > 0) this.#diagnostics = shiftSpans(this.#diagnostics, edit);
  }

  #refreshHighlight() {
    const fn = this.options.highlight;
    if (!fn) return;
    const request = this.#highlights.start();
    const { text } = request;
    Promise.resolve()
      .then(() => (this.destroyed ? null : fn(text)))
      .then((spans) => {
        if (!request.newest() || this.text() !== text) return;
        if (spans != null) this.setSpans(spans);
      })
      .catch(() => {});
  }

  /**
   * The browser may have edited the view's DOM itself (IME preedit, an edit it
   * would not let us cancel), wherever its selection was. A subclass that
   * reuses DOM between draws must drop it here; this one rebuilds every draw.
   */
  forgetView() {}

  render() {
    // The browser owns the preedit range until compositionend. Replacing
    // its DOM, even from an idle reparse, can cancel the composition.
    if (!this.composing && !this.destroyed) this.draw();
  }

  draw(revealCaret = true) {
    this.code.textContent = "";
    const text = this.editor.text();
    const { cursor } = this;
    const drawn = decorated(this, text, {
      cursor,
      selection: this.#input.selection(),
      spans: this.#spans,
      diagnostics: this.#diagnostics,
      covers: this.#input.covers,
    });
    if (drawn === null) this.drawText(this.code, text, cursor);
    else this.code.append(drawn);
    this.#input.drawn(text);
    this.drawStatus(revealCaret);
  }

  // -- input -----------------------------------------------------------

  /** Feed one key, in vici's spelling. Also the entry point for tests. */
  handle(key) {
    if (!this.destroyed) this.#input.handle(key);
  }

  /** Tell the host about `edits`, or about a whole new text when null. */
  #reportEdit(edits, origin) {
    if (this.destroyed) return;
    const text = this.editor.text();
    // The report's own: `applyEdits` gives its caller the list it was made from.
    const told = edits === null ? null : Object.freeze(edits.slice());
    const undoGroupId = edits === null ? null : this.editor.undoGroupId;
    const context = Object.freeze({ origin, undoGroupId });
    this.#input.reported(context);
    this.#news.tell(() => {
      if (this.destroyed) return;
      this.#refreshHighlight();
      runEach(this.#editListeners(text, told, context), (tell) => tell());
    });
  }

  *#editListeners(text, edits, context) {
    if (edits !== null) yield () => this.options.onChange?.(text);
    for (const hook of this.#hooked()) yield () => hook.onEdit?.(text, edits, this, context);
  }

  // -- formatting ------------------------------------------------------

  /** What `:w` and `<leader>F` run, or null. */
  get format() {
    return this.options.format ?? null;
  }

  set format(format) {
    this.options.format = format ?? undefined;
  }

  runFormat(options = {}) {
    return this.#formatting.run(options);
  }

  // -- host access -----------------------------------------------------

  /**
   * Take the editor off the page. Everything attached to it goes too, and an
   * answer still to come from a service is dropped.
   */
  destroy() {
    this.#life.end();
  }

  /**
   * Run `end` when the editor is destroyed, before what was there before it is
   * taken away, or now if it has been. Returns a function that takes it off.
   * @param {() => void} end
   */
  onDestroy(end) {
    return this.#life.add(end);
  }

  text() {
    return this.editor.text();
  }

  /** Replace the whole buffer, and with it whatever is known about the old text. */
  setText(text) {
    this.#spans = [];
    this.#diagnostics = [];
    this.message = "";
    this.#input.setText(text);
    this.render();
  }

  /**
   * Make `text` the whole buffer as one undo step, changing only the lines
   * that differ, so that the mode, marks and the caret's character stay.
   */
  replaceText(text) {
    this.applyEdits(editsBetween(this.editor.text(), text));
    this.render();
  }

  /**
   * One object for each undo step that made the text, oldest first, after one
   * for the text the editor opened with. An open insert session that has
   * typed something is the last step.
   */
  undoPath() {
    return this.editor.undoPath();
  }

  /** The cursor's byte offset. */
  get cursor() {
    return this.editor.cursor;
  }

  /**
   * The vi mode or `"plain"`. A name rather than vici's numeric constant, so a host
   * never needs to import vici to read it.
   */
  get mode() {
    return this.#input.mode;
  }

  /**
   * Move the cursor to the UTF-8 byte offset `offset` and redraw. The offset
   * is clamped to the buffer and to a character the current mode can rest on,
   * and the move is recorded in the jump list, so `<C-o>` returns to where the
   * cursor was -- the same as vi's own `:123` and `G`. Focus is the host's
   * call: this does not take it.
   */
  jumpTo(offset) {
    this.#input.jumpTo(offset);
    this.render();
  }

  /**
   * Select the bytes from `start` to `end`: in vi's visual mode with the caret
   * on the last character, or with Plain's caret at the end. An empty range
   * only moves the caret there.
   */
  select(start, end) {
    this.#input.select(start, end);
    this.render();
  }
}
