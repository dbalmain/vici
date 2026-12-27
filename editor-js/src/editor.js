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
// private is for the rest of this package. What it is made of is beside it: `plain-view.js` for the
// other interpreter, `draw.js`, `ex-line.js`, `host-keys.js`, `vi-clipboard.js`
// and `edit-reports.js`.

import { EditError, Editor, INSERT, NORMAL, REPLACE, editsBetween, keys } from "@dbalmain/vici";
import { splitAroundCaret } from "./caret-edits.js";
import { byteAtDomPoint, clientRect, isFocused, nativeSelection } from "./dom-text.js";
import { blockCaret, decorated, drawText, insertionCaret } from "./draw.js";
import { EditReports } from "./edit-reports.js";
import { ExLine } from "./ex-line.js";
import { guardExtensionEscape } from "./extension-escape.js";
import { keyOf, continuation, sliceToByte, EDITABLE, shiftSpans, DIAG_SELECTOR, drawnDiagnosticAt } from "./host.js";
import { HostKeys } from "./host-keys.js";
import { MODE_KEY, MODE_NAME, ModeReports, layerOf } from "./modes.js";
import { PlainView } from "./plain-view.js";
import { applyAnswer, Requests } from "./requests.js";
import { ViClipboard, normalPasteAt, visualSelection } from "./vi-clipboard.js";
import { applyViCompletion } from "./vi-completion.js";

function normalizeRanges(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  return list
    .filter((item) => item && Number.isFinite(item.start) && Number.isFinite(item.end) && item.start <= item.end)
    .map((item) => ({ ...item }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The characters a new line can start with that vici's key notation spells out. */
const TYPED = new Map([["\t", "<Tab>"], ["\n", "<CR>"], ["<", "<lt>"]]);

// Private to this package. The popup gets the browser interpreter's policy,
// rather than branching on vi modes or reaching into its history.
export let completionInput;

export class VimEditor {
  /** What a Plain interpreter needs of the browser; null for vi. @type {PlainView|null} */
  #plain;
  #spans = [];
  #diagnostics = [];
  #highlightGen = 0;
  #hooks = new Set();
  #hostKeys = new HostKeys(this);
  #formats = new Requests(this);
  #destroyed = false;
  #exLine = new ExLine();
  /** The shift width vici holds, which `syntax()` may since have changed. */
  #shiftWidth = null;
  /** The status line's parts. */
  #status;
  /** Whether a composition's text is already in the buffer. */
  #committed = false;
  /** @type {ViClipboard|null} */
  #clipboard = null;
  /** Takes the focus away without `extensionEscapeFallback` taking it back. */
  #release = () => this.view.blur();
  /** Host edits in the insert session's undo group, which completion must not mistake for typing. */
  #quietEdits = new WeakSet();
  #reports = new EditReports({
    text: () => this.editor.text(),
    edited: (origin) => this.#plain?.edited(origin),
    report: (edits, origin) => this.#reportEdit(edits, origin),
  });
  #modeReports = new ModeReports((mode, previous) => {
    for (const hook of [...this.#hooks]) hook.onModeChange?.(mode, previous, this);
  });

  static {
    completionInput = (editor) => editor.#completionInput();
  }

  #completionInput() {
    const apply = (from, to, text) => this.#applyCompletion(from, to, text);
    if (this.#plain !== null) return this.#plain.completionInput(apply);
    return {
      eligible: () => this.ex === null && this.editor.mode === INSERT,
      state: () => null,
      tabRequests: true,
      escapeConsumes: false,
      refreshes: (origin) => origin === "typed" || origin === "host",
      isCurrentEdit: () => true,
      hookKey: (onKey) => this.addHook({ onKey }),
      hookHostMutation: () => () => {},
      apply,
    };
  }

  #applyCompletion(from, to, text) {
    this.batch(() => this.#reports.as("completion", () => {
      if (this.#plain !== null) {
        this.replaceRange(from, to, text);
        return;
      }
      // These records include key replay and autoindent. Host replacements
      // are tracked by edit identity, so a split cannot mistake an old
      // index for an edit in the current undo group.
      const edits = this.editor.insertGroupEdits();
      applyViCompletion(this, from, to, text, edits, this.#quietEdits);
    }));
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
    this.#plain = plain === null
      ? null
      : new PlainView(this, {
        reports: this.#reports,
        shift: (edit) => this.#shiftDecorations(edit),
        clicked: (event) => this.#onClick(event),
      });
    this.language = options.language ?? null;
    this.#spans = normalizeRanges(options.spans);
    this.#diagnostics = normalizeRanges(options.diagnostics);
    this.applySyntax();
    this.composing = false;
    this.message = "";
    if (this.#plain === null) this.#hostKeys.bindOwn(this.options.leader);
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
    this.view.addEventListener("keydown", (event) => this.onKeyDown(event));
    if (this.#plain === null) {
      this.view.addEventListener("mousedown", () => this.view.focus());
      this.view.addEventListener("click", (event) => this.#onClick(event));
      this.#clipboard = new ViClipboard(this.editor, this.view);
    } else this.#plain.attach();
    this.#guardEditable();
  }

  /** Report a click on an underlined range, unless it ended a drag. */
  #onClick(event) {
    if (event.button !== 0 || this.composing || nativeSelection(this.view)?.isCollapsed === false) return;
    if (this.#plain !== null && this.editor.plainSelection() !== null) return;
    // Plain redraws as the button goes down, so what was pressed may be gone:
    // what is under the pointer now says what was clicked.
    const under = event.target.closest?.(DIAG_SELECTOR)
      ?? this.view.getRootNode().elementFromPoint(event.clientX, event.clientY)?.closest(DIAG_SELECTOR);
    if (!under || !this.code.contains(under)) return;
    const at = byteAtDomPoint(this, under, 0);
    const range = under.classList.contains("vici-diag-mark")
      ? { start: at, end: at }
      : drawnDiagnosticAt(this.editor.text(), this.#diagnostics, at);
    for (const hook of [...this.#hooks]) hook.onDiagnosticClick?.(range, this);
  }

  /**
   * Make the view editable to the page without letting the browser edit it.
   * See `EDITABLE` in `host.js` for why, and for why not a hidden textarea.
   *
   * Cancel browser mutations. Standalone text commits are fed through vici
   * in insert and replace modes, and plain-text pastes are routed through
   * vici in insert, replace and normal modes while still preventing native
   * DOM mutation. The browser draws live IME preedit and the editor redraws
   * from the buffer when it ends or after a noncancelable edit.
   */
  #guardEditable() {
    const view = this.view;
    for (const [name, value] of Object.entries(EDITABLE)) view.setAttribute(name, value);
    const plain = this.#plain;
    let pendingReplacement = null;
    view.addEventListener("beforeinput", (event) => {
      pendingReplacement = null;
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (plain !== null && event.inputType === "insertReplacementText" && !event.isComposing && !this.composing) {
        const replace = plain.replacement(event);
        if (!event.cancelable) pendingReplacement = replace;
        else if (replace !== null) {
          replace();
          this.render();
        }
        return;
      }
      if (!event.cancelable || event.isComposing) return;
      if (plain !== null && event.inputType !== "insertText" && !this.composing) {
        plain.runNative(event.inputType);
        return;
      }
      if (event.inputType !== "insertText") return;
      // Chromium can end a composition with a plain insertText and no
      // compositionend, when the native selection sits on the view itself
      // rather than in its text. Then this is the commit: take it, and let a
      // late compositionend know it has nothing left to add.
      // Redraw even when the mode refuses the text (normal mode): the
      // browser's preedit is still on screen and only a redraw removes it.
      const endedPreedit = this.composing;
      if (endedPreedit) {
        this.composing = false;
        this.#committed = true;
        this.forgetView();
        this.#commitComposed(event.data);
        this.#renderAfterPreedit();
      } else {
        const selected = plain?.takeNativeSelection() ?? false;
        if (this.commitText(event.data) || selected) this.render();
      }
    });
    view.addEventListener("paste", (event) => this.#onPaste(event));
    view.addEventListener("drop", (event) => event.preventDefault());
    view.addEventListener("input", (event) => {
      const replace = pendingReplacement;
      pendingReplacement = null;
      if (event.isComposing) return;
      if (event.inputType === "insertReplacementText") replace?.();
      this.forgetView();
      this.render();
    });
    view.addEventListener("compositionstart", () => {
      plain?.endDrag();
      this.composing = true;
      this.#committed = false;
    });
    view.addEventListener("compositionend", (event) => {
      this.composing = false;
      if (!this.#committed) this.#commitComposed(event.data);
      this.#committed = false;
      this.forgetView();
      this.#renderAfterPreedit();
    });

    if (this.options.extensionEscapeFallback) {
      this.#release = guardExtensionEscape(view, () => this.handle("<Esc>"));
    }
  }

  /**
   * Route plain-text clipboard pastes through vici without letting the browser
   * mutate the DOM. Insert and replace modes commit through vici's insert
   * session (no auto-indent, one undoable edit, `.` replays the pasted text);
   * normal mode inserts before the cursor as one undo step via `applyEdits`,
   * or after it when the caret is already on the last character of the line.
   * Normal mode cannot sit past that character, so a paste that ends the line
   * clamps onto it and the next paste would split it (`hell!o`). Inserting
   * after it makes two pastes concatenate. That differs from gvim's `"+gP`,
   * which inserts before the last character. An empty line has nothing to sit
   * past, so the first paste still clamps and the second then appends. The
   * mode does not change. Nothing is pasted in visual mode, on the ex line, or
   * while a command is half typed: `/` patterns live in pending keys, and
   * text landing in the buffer under them is not what the
   * user was typing at. An empty or non-text (e.g. image) clipboard does
   * nothing.
   */
  #onPaste(event) {
    event.preventDefault();
    const plain = this.#plain;
    if (plain === null && (this.ex !== null || this.editor.pendingKeys().length > 0)) return;
    const raw = event.clipboardData?.getData("text/plain");
    if (!raw) {
      // An empty clipboard has no edit, but a Plain paste still ends typing.
      plain?.breakGroup();
      return;
    }
    const mode = plain === null ? this.editor.mode : null;
    if (plain === null && mode !== INSERT && mode !== REPLACE && mode !== NORMAL) return;
    if (this.composing) {
      // The paste replaces the preedit, which the redraw below takes off the
      // screen. Marked committed, so that a compositionend still to come
      // cannot add it after the pasted text.
      this.composing = false;
      this.#committed = true;
      plain?.forgetPress();
      this.forgetView();
    }
    this.message = "";
    if (plain !== null) {
      plain.takeNativeSelection();
      plain.commit(raw, "host");
    } else if (mode === NORMAL) {
      const at = normalPasteAt(this.editor.buffer, this.editor.cursor);
      const text = raw.replace(/\r\n?/g, "\n");
      this.applyEdits([{ from: at, to: at, text }], { cursorAfter: 0 });
    } else {
      this.commitText(raw);
    }
    this.render();
  }

  /** Whether vici's keymap binds `key` in the current mode's layer. */
  #hasBinding(key) {
    return Boolean(this.editor.keymap.walk(layerOf(this.editor.mode), [key], 0));
  }

  // -- the host's own keys ---------------------------------------------

  /**
   * Run `run` when `keys`, in vici's spelling, are typed. A binding replaces
   * whatever had its keys, and returns a function that puts that back.
   */
  bind(keys, binding) {
    if (this.#plain !== null) throw new TypeError("Plain input has no keymap to bind keys in");
    return this.#hostKeys.bind(keys, binding);
  }

  /** Whether `gc` has a marker to write where the cursor is. */
  #comments() {
    return Boolean(this.syntax().lineComment);
  }

  /** What can follow the keys half typed, for a host that labels its buttons. */
  keysAfter() {
    if (this.#plain !== null || this.ex !== null) return [];
    return this.#hostKeys.after(this.#comments());
  }

  /** Whether vi has a use for `<Esc>`, so a page should leave it alone. */
  get needsEscape() {
    if (this.#plain !== null) return false;
    return this.ex !== null || this.editor.mode !== NORMAL || this.editor.pendingKeys().length > 0;
  }

  /** Whether the list of keys is open, and so has the keyboard. */
  get showsKeys() {
    return this.#hostKeys.shown;
  }

  /** Open the list of keys, with a host's `extra` rows, or draw it again. */
  showKeys(extra = []) {
    this.#hostKeys.show(extra, {
      vi: this.#plain === null,
      comments: this.#comments(),
      formats: this.format !== null,
    });
  }

  /**
   * Type browser text in Plain or in vi's insert and replace modes, keeping
   * the supplied indentation. Return whether the text was accepted.
   */
  commitText(text) {
    if (this.#plain !== null) return this.#plain.type(text);
    const mode = this.editor.mode;
    if (!text || this.ex !== null || (mode !== INSERT && mode !== REPLACE)) return false;
    const normalized = text.replace(/\r\n?/g, "\n");
    // One logical insertion: batching means `onChange`, the highlight hook
    // and extension `onEdit` hooks fire once with the final text, not once
    // per committed character (review Finding 3.5).
    this.batch(() => {
      for (const key of keys(normalized.replaceAll("<", "<lt>").replaceAll("\n", "<CR>"))) {
        this.dispatch(key, { autoIndent: false });
      }
    });
    return true;
  }

  /** Take a finished composition's text. */
  #commitComposed(text) {
    if (this.#plain === null) this.commitText(text);
    else this.#plain.commit(text);
  }

  /**
   * Run `run` as one logical edit: the per-keystroke notifications
   * (`options.onChange`, `options.highlight`, extension `onEdit` hooks) are
   * deferred until the outermost batch ends, then fire once with the final
   * text if the buffer changed at all. Batches nest; only the outermost
   * fires. Decorations still shift per edit inside the batch.
   */
  batch(run) {
    return this.#reports.batch(run);
  }

  /**
   * Apply byte-range edits `{ from, to, text }` with vici's `applyEdits`:
   * every range is in the current buffer's coordinates, edits trimmed to the
   * bytes they change, the caret kept on its character (or put after
   * `edits[cursorAfter]`), and the batch one undo step of its own unless
   * `joinInsert` folds it into the open insert session. Decorations, hooks
   * and the highlight follow as for a typed edit; the caller redraws.
   *
   * vici pulls a caret that an edit covers to the edit's start, and servers
   * often replace a whole word or line to change a character or two of it
   * (quoting `lo` as `"lo"` is one edit over the word). So the edit over the
   * caret is first split into the line and character changes it makes,
   * which vici then carries the caret through. Past the diff's size bounds
   * the caret keeps its row and column instead.
   *
   * Returns the edits that changed something, in the order applied (last
   * first). Throws vici's `EditError`, having changed nothing, when an edit
   * is malformed, reversed, past the end, splits a character or overlaps
   * another.
   */
  applyEdits(edits, options = undefined) {
    const ed = this.editor;
    const before = ed.text();
    const position = this.#plain?.position();
    const { cursorAfter = null } = options ?? {};
    // Plain uses the core's range mapping for both selection endpoints.
    const split =
      this.#plain === null && cursorAfter === null
        ? splitAroundCaret(edits, ed.cursor, (from, to) => ed.buffer.textIn(from, to), ed.buffer.length)
        : { edits, exact: true };
    const point = split.exact ? null : ed.cursorPoint();
    const applied = [];
    for (const effect of ed.applyEdits(split.edits, options)) {
      if (effect.type !== "edit") continue;
      if (this.#plain === null) this.#quietEdits.add(effect.edit);
      this.#shiftDecorations(effect.edit);
      applied.push(effect.edit);
    }
    if (point !== null) {
      const buffer = ed.buffer;
      const row = Math.min(point.row, buffer.rowCount - 1);
      ed.jumpTo(Math.min(buffer.rowStart(row) + point.col, buffer.rowContentEnd(row)));
    }
    if (this.#plain === null) this.#reports.after(applied, before, "host");
    else this.#plain.after(applied, before, "host", position);
    return applied;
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
      return this.applyEdits([{ from, to, text: newText }], { joinInsert: this.#plain === null, cursorAfter: 0 })[0] ?? null;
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
    const caret = this.#plain === null ? this.cursorEl : this.cursorEl?.firstElementChild;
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
    this.cursorEl = this.#plain === null ? blockCaret(under) : insertionCaret();
    return this.cursorEl;
  }

  /**
   * Append `text` to `into`, drawing the caret at `cursorByte` if the
   * cursor falls inside this run.
   *
   * A method because the markdown surface draws the same run of text inside a
   * per-block wrapper, and a second copy of the byte-offset arithmetic is
   * exactly the kind of thing that drifts.
   */
  drawText(into, text, cursorByte = null, selected = false) {
    drawText(into, text, {
      cursor: cursorByte,
      selected,
      covers: this.#plain === null,
      caret: (under) => this.caret(under),
    });
  }

  drawStatus(revealCaret = true) {
    // The language chip is how a fenced block announces itself: step into a
    // ```ruby block and the status line says ruby, because that is now what
    // <CR> continues, what >> shifts by, and what a parse of the region used.
    this.#status.lang.textContent = this.syntax().language ?? "";
    const vi = this.#plain === null;
    this.#status.mode.textContent = vi ? (MODE_NAME.get(this.editor.mode) ?? "") : "";
    this.#status.message.textContent = this.message;
    const search = vi ? this.editor.pendingSearch() : null;
    this.#status.ex.textContent = this.ex === null ? (search ?? "") : `:${this.ex}`;
    this.#status.pending.textContent = vi && search === null
      ? this.editor.pendingKeys().join("")
      : "";
    if (revealCaret) this.#reveal();
    for (const hook of this.#hooks) hook.onRender?.(this);
  }

  /**
   * Register an opt-in extension hook (`{ onKey?, onEdit?, onRender?,
   * onModeChange?, onDiagnosticClick?, onDestroy? }`). Returns an unsubscribe function.
   *
   * `onModeChange(mode, previous, editor)` fires once per actual change of
   * `mode`, whatever caused it: a key, a completion popup's `<Esc>`, or
   * `setText` (which always returns vici to normal mode).
   */
  addHook(hook) {
    this.#hooks.add(hook);
    return () => this.#hooks.delete(hook);
  }

  /** Supply external highlight spans (`{ start, end, scope }` in UTF-8 byte offsets). */
  setSpans(spans) {
    // An imperative supply supersedes any highlight promise still in flight
    // for the same text (review Finding 2.2.2): bump the generation so the
    // pending result is dropped instead of overwriting these spans.
    this.#highlightGen += 1;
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
    const gen = ++this.#highlightGen;
    const text = this.editor.text();
    Promise.resolve()
      .then(() => fn(text))
      .then((spans) => {
        if (gen !== this.#highlightGen || this.editor.text() !== text) return;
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
    if (!this.composing) this.draw();
  }

  /** Redraw over what is left of a composition's preedit. */
  #renderAfterPreedit() {
    this.render();
    // Hit-test the redrawn buffer once the browser's preedit is gone.
    this.#plain?.afterPreedit();
  }

  draw(revealCaret = true) {
    this.code.textContent = "";
    const text = this.editor.text();
    const { cursor } = this;
    const vi = this.#plain === null;
    const drawn = decorated(this, text, {
      cursor,
      selection: vi ? visualSelection(this.editor) : this.editor.plainSelection(),
      spans: this.#spans,
      diagnostics: this.#diagnostics,
      covers: vi,
    });
    if (drawn === null) this.drawText(this.code, text, cursor);
    else this.code.append(drawn);
    this.#plain?.drawn(text);
    this.drawStatus(revealCaret);
  }

  // -- input -----------------------------------------------------------

  onKeyDown(event) {
    // A key outside any composition while one is still marked live: the IME
    // was cancelled with neither compositionend nor a final insertText
    // (Chromium, native selection on the view). Drop the abandoned preedit,
    // or the guard in `render` would hide every later edit (Astra review).
    if (this.composing && !event.isComposing && event.keyCode !== 229) {
      this.composing = false;
      this.#committed = false;
      this.forgetView();
      // Now, not after the key: a modifier or a browser shortcut returns
      // below without drawing, and the preedit would stay on screen and in a
      // native copy.
      this.#renderAfterPreedit();
    }
    if (this.#plain !== null) {
      this.#plain.onKeyDown(event);
      return;
    }
    const key = keyOf(event);
    if (key === null) return;
    // A browser shortcut the page has no business eating. Ctrl-r is vici's
    // redo and is claimed; the rest of the ctrl range that browsers use for
    // navigation is left to the browser on purpose. When vici has no binding
    // for <C-v> in the current mode, let the browser fire its paste event.
    // A half-typed command is the exception: the paste is ignored, and vici
    // must not see an unbound <C-v>, which would cancel the command.
    if ((event.metaKey || event.altKey) && (key.length === 1 || key === "<lt>")) return;
    if (key === "<C-v>" && !event.metaKey && !event.altKey && !this.#hasBinding(key)) {
      if (this.ex !== null || this.editor.pendingKeys().length > 0) {
        event.preventDefault();
      }
      return;
    }
    if (key === "<C-c>" && this.#copies()) return;
    event.preventDefault();
    this.handle(key);
  }

  /**
   * Whether Ctrl+C is the browser's to copy with: something is selected, by vi
   * or by the mouse, no command is half typed, and vici has no use for the key.
   */
  #copies() {
    if (this.ex !== null || this.editor.pendingKeys().length > 0) return false;
    if (this.#hasBinding("<C-c>")) return false;
    return this.#clipboard.copies;
  }

  /** Feed one key, in vici's spelling. Also the entry point for tests. */
  handle(key) {
    if (this.#plain !== null) return;
    this.message = "";
    if (this.ex !== null) return this.#exKey(key);
    for (const hook of this.#hooks) {
      if (hook.onKey?.(key, this) === true) return;
    }
    const effects = this.dispatch(key);
    this.render();
    // Last, with the edit reported and drawn: it may edit, or take the focus.
    this.#hostKeys.run(effects);
  }

  /**
   * `handleKey` plus the host-side behaviours its effects imply. Returns the
   * effects of the host's own bindings, for `handle` to run.
   */
  dispatch(key, { autoIndent = true } = {}) {
    // Before the key, not after: `>>` shifts by the width in force where the
    // cursor already is, the same way it would in a file of that language.
    this.applySyntax();
    const before = this.#reports.before();
    const wasInsert = this.editor.mode === INSERT;
    const { register } = this.editor;
    const effects = this.editor.handleKey(key);
    const edits = [];
    const toRun = [];
    for (const effect of effects) {
      if (effect.type === "host") {
        toRun.push(effect);
      } else if (effect.type === "prompt") {
        this.#exLine.open(effect.text);
      } else if (effect.type === "searchFailed") {
        this.message = effect.message;
      } else if (effect.type === "edit") {
        this.#shiftDecorations(effect.edit);
        edits.push(effect.edit);
      }
    }
    // A yank fills the register and edits nothing. What a delete or a change
    // puts there stays out of the clipboard, so it can't replace what the user
    // copied from elsewhere to paste here.
    if (this.options.yankToClipboard && this.editor.register !== register && edits.length === 0) {
      this.#clipboard.put(this.editor.register.text);
    }
    if (autoIndent && (wasInsert || this.editor.mode === INSERT)) {
      // The core applied all the key's edits before returning. The host's
      // continuation follows those edits in both the buffer and the report.
      for (const edit of edits.slice()) {
        this.#autoIndent(edit, edits);
      }
    }
    // vici reports an `edit` effect even for a command that lands where it
    // started (`ra` on an `a`, `guw` on lowercase text). Only a buffer that
    // actually changed counts as an edit for hosts and reparses (review
    // Finding 1.1); decorations above already shifted by a zero delta.
    this.#reports.after(edits, before, "typed");
    this.#reportMode();
    return toRun;
  }

  /** Tell `onModeChange` hooks if the mode differs from the last one reported. */
  #reportMode() {
    if (this.#plain === null) this.#modeReports.report(this.editor.mode);
  }

  /** Tell the host about `edits`, or about a whole new text when null. */
  #reportEdit(edits, origin) {
    const text = this.editor.text();
    const undoGroupId = edits === null ? null : this.editor.undoGroupId;
    const context = Object.freeze({ origin, undoGroupId });
    const tell = () => {
      this.#refreshHighlight();
      if (edits !== null) this.options.onChange?.(text);
      for (const hook of this.#hooks) hook.onEdit?.(text, edits, this, context);
    };
    if (this.#plain === null) tell();
    else this.#plain.reporting(context, tell);
  }

  /**
   * Start a line an edit has just opened with what the host's `newLine` says,
   * or else with the previous line's indentation and comment marker.
   *
   * A keyboard edit that adds a row in insert mode comes from `<CR>`, `o`
   * or `O`. Feeding the indentation as keys keeps it in the insert session's
   * undo group and in what `.` replays.
   */
  #autoIndent(edit, edits) {
    if (edit.newEndPoint.row <= edit.startPoint.row) return;
    const text = this.editor.text();
    const before = sliceToByte(text, this.editor.cursor);
    const start = before.lastIndexOf("\n");
    if (before.slice(start + 1) !== "") return; // not at a fresh line's start
    const previous = before.slice(0, start);
    const line = previous.slice(previous.lastIndexOf("\n") + 1);
    const { indent, lineComment } = this.syntax();
    // `O` leaves the caret before the line break it adds; `o` and `<CR>` after theirs.
    const above = this.editor.cursor === edit.startByte;
    const prefix = this.options.newLine?.({ text, offset: this.editor.cursor, above })
      ?? continuation(line, { indent, lineComment: this.options.continueComments ? lineComment : null });
    if (prefix === "") return;
    for (const ch of prefix) {
      for (const e of this.editor.handleKey(TYPED.get(ch) ?? ch)) {
        if (e.type === "edit") {
          this.#shiftDecorations(e.edit);
          edits?.push(e.edit);
        }
      }
    }
  }

  // -- the ex line -----------------------------------------------------

  /** What has been typed after the `:`, or null while the line is closed. */
  get ex() {
    return this.#exLine.text;
  }

  #exKey(key) {
    const line = this.#exLine.type(key);
    if (line !== null) this.#runEx(line);
    this.render();
  }

  /**
   * Run an ex line: vici's `:s`, or one of the four commands this host
   * defines. Deliberately four, not an ex parser: anything beyond these belongs
   * in vici or in the app, and a half-built ex language is the kind of thing
   * that quietly becomes the product.
   */
  #runEx(typed) {
    // As typed: `:s/a/ ` replaces with a space.
    if (this.#substitute(typed)) return this.render();
    const line = typed.trim();
    if (line === "w" || line === "write") return this.runFormat({ write: true });
    if (line === "q" || line === "q!") {
      this.message = "nothing to quit -- this editor is the page";
      return this.render();
    }
    if (/^\d+$/.test(line)) {
      const buffer = this.editor.buffer;
      const row = Math.min(Math.max(Number(line) - 1, 0), buffer.rowCount - 1);
      this.editor.jumpTo(buffer.rowStart(row));
      return this.render();
    }
    this.message = line === "" ? "" : `not an editor command: ${line}`;
    this.render();
  }

  /** Offer an ex line to vici's `:s`. False when it is some other command. */
  #substitute(line) {
    const before = this.#reports.before();
    const outcome = this.editor.substitute(line);
    if (outcome === null) return false;
    if ("error" in outcome) {
      this.message = outcome.error;
      return true;
    }
    const { effects, count, rows } = outcome;
    const edits = effects.map((effect) => effect.edit);
    for (const edit of edits) this.#shiftDecorations(edit);
    this.message = `${count} substitution${count === 1 ? "" : "s"} on ${rows} row${rows === 1 ? "" : "s"}`;
    this.#reports.after(edits, before, "typed");
    return true;
  }

  // -- formatting ------------------------------------------------------

  /** What `:w` and `<leader>F` run, or null. */
  get format() {
    return this.options.format ?? null;
  }

  set format(format) {
    this.options.format = format ?? undefined;
  }

  /**
   * Run the host's formatter over the buffer and put the result back.
   *
   * Both `<leader>F` and `:w` land here; `write` only decides whether
   * `onWrite` fires, because "save" in this app means "format and keep",
   * and a save that skipped the format would be a different feature.
   *
   * `format(text)` returns the formatted text, or `{ text, message }` to add
   * a note to the status line ("formatted -- 2 tables realigned"). A formatter
   * that knows what it changed can return `{ edits }`, `applyEdits` edits.
   *
   * The formatter is awaited, and keys keep arriving meanwhile. If the
   * buffer or the mode changed during the await, the result is for a text
   * the user has moved past: putting it back would overwrite what they typed
   * (or, from insert mode, return them to normal mode mid-word). So it is
   * refused, the buffer is left alone and the status says so; `onWrite`
   * does not fire. A cursor that merely moved is not a change. Asking again
   * takes the place of a request still waiting.
   *
   * With `quiet`, for a format nobody typed a command for, the status line
   * says only what went wrong.
   */
  async runFormat({ write = false, quiet = false } = {}) {
    const { format } = this;
    if (format === null) {
      if (!quiet) this.#say("no formatter attached");
      return;
    }
    const failed = write ? "not written" : "not formatted";
    const request = this.#formats.start();
    if (!quiet) this.#say("formatting…");
    let edits;
    let note;
    try {
      const result = await format(request.text);
      const answer = typeof result === "string" ? { text: result } : result;
      edits = answer.edits ?? editsBetween(request.text, answer.text);
      note = answer.message;
    } catch (error) {
      const wanted = quiet ? request.current() && this.format === format : request.newest();
      if (wanted) this.#say(`${failed}: ${error?.message ?? error}`);
      return;
    }
    if (!request.newest()) return;
    if (!request.current() || this.format !== format) {
      if (!quiet) this.#say(`${failed}: the ${request.current() ? "formatter" : "buffer"} changed while formatting`);
      return;
    }
    if (!quiet) this.message = "";
    try {
      const wrong = applyAnswer(this, edits);
      if (wrong !== null) {
        this.message = `${failed}: ${wrong}`;
        return;
      }
      const after = this.editor.text();
      const same = after === request.text;
      const status = write ? `written${same ? " (no change)" : ""}` : same ? "already formatted" : "formatted";
      if (!quiet) this.message = note ? `${status} -- ${note}` : status;
      if (write) this.options.onWrite?.(after);
    } finally {
      this.render();
    }
  }

  #say(message) {
    this.message = message;
    this.render();
  }

  // -- host access -----------------------------------------------------

  /**
   * Take the editor off the page. Everything attached to it goes too, through
   * `onDestroy`, and an answer still to come from a service is dropped.
   */
  destroy() {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#formats.cancel();
    this.#highlightGen += 1;
    const hooks = [...this.#hooks];
    this.#hooks.clear();
    for (const hook of hooks) hook.onDestroy?.(this);
    this.#plain?.destroy();
    this.host.replaceChildren();
    this.host.classList.remove("vici");
  }

  text() {
    return this.editor.text();
  }

  /** Replace the whole buffer, and with it whatever is known about the old text. */
  setText(text) {
    this.#spans = [];
    this.#diagnostics = [];
    this.editor.setText(text);
    this.#plain?.invalidate();
    this.#reports.restart();
    this.#reportEdit(null, "host");
    this.#reportMode();
    this.message = "";
    this.#exLine.close();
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
    return this.#plain === null ? MODE_KEY.get(this.editor.mode) : "plain";
  }

  /**
   * Move the cursor to the UTF-8 byte offset `offset` and redraw. The offset
   * is clamped to the buffer and to a character the current mode can rest on,
   * and the move is recorded in the jump list, so `<C-o>` returns to where the
   * cursor was -- the same as vi's own `:123` and `G`. Focus is the host's
   * call: this does not take it.
   */
  jumpTo(offset) {
    const position = this.#plain?.position();
    this.editor.jumpTo(offset);
    this.#plain?.moved(position);
    this.render();
  }

  /**
   * Select the bytes from `start` to `end`: in vi's visual mode with the caret
   * on the last character, or with Plain's caret at the end. An empty range
   * only moves the caret there.
   */
  select(start, end) {
    if (this.#plain !== null) {
      this.#plain.select(start, end);
      this.render();
      return;
    }
    this.#exLine.close();
    this.editor.select(start, end);
    this.#reportMode();
    this.render();
  }
}
