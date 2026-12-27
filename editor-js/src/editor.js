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
// The whole component is one class with a small surface, because it has two
// hosts -- the discrepancy app and the markdown surface -- and anything either
// of them needs from it should be visible in one place.

import { EditError, Editor, PAGE_DOWN, PAGE_UP, Plain, editsBetween, keys, keyText } from "@dbalmain/vici";
import { splitAroundCaret } from "./caret-edits.js";
import { KeyPanel, continuations, extraRows, gather, keyGroups } from "./key-help.js";
import { applyViCompletion } from "./vi-completion.js";
import { NORMAL, INSERT, REPLACE, VISUAL, VISUAL_LINE, L_NORMAL, L_VISUAL, L_INSERT, B_HOST, PREFIX, vim } from "@dbalmain/vici";
import {
  keyOf,
  plainInputKeyOf,
  isEscape,
  continuation,
  sliceToByte,
  EDITABLE,
  extensionEscape,
  scopeClass,
  diagClass,
  shiftSpans,
  decorationPieces,
  displayDiagnostics,
  DIAG_SELECTOR,
} from "./host.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Byte a normal-mode paste inserts at. The caret sits on a character. When
 * that character is the last one on its line, insert after it so the next
 * paste appends instead of splitting it. An empty line returns the caret.
 * @param {import("@dbalmain/vici").TextBuffer} buf
 * @param {number} cursor
 */
function normalPasteAt(buf, cursor) {
  const row = buf.rowOf(cursor);
  const start = buf.rowStart(row);
  const end = buf.rowContentEnd(row);
  if (end <= start || cursor < start || cursor >= end) return cursor;
  if (buf.asciiRow(row)) return cursor + 1 === end ? end : cursor;
  const text = buf.textIn(start, end);
  const starts = buf.rowGraphemes(row);
  const last = starts.length > 0 ? starts[starts.length - 1] : 0;
  let byte = start;
  for (let i = 0; i < last; ) {
    const cp = text.codePointAt(i);
    byte += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    i += cp > 0xffff ? 2 : 1;
  }
  return cursor === byte ? end : cursor;
}

function normalizeRanges(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  return list
    .filter((item) => item && Number.isFinite(item.start) && Number.isFinite(item.end) && item.start <= item.end)
    .map((item) => ({ ...item }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

const lastPointerDown = new WeakMap();
const PLAIN_IDLE_MS = 500;
/** How many ex lines `<Up>` can bring back. */
const EX_LINES = 100;
const PLAIN_NATIVE_EDIT = Object.freeze({
  __proto__: null,
  deleteContentBackward: "deleteBack",
  deleteContentForward: "deleteForward",
  deleteWordBackward: "deleteWordBack",
  deleteWordForward: "deleteWordForward",
  insertLineBreak: "insertNewline",
  insertParagraph: "insertNewline",
  historyUndo: "undo",
  historyRedo: "redo",
});

/** The characters a new line can start with that vici's key notation spells out. */
const TYPED = new Map([["\t", "<Tab>"], ["\n", "<CR>"], ["<", "<lt>"]]);

const PLAIN_COMPLETION_KEYS = new Map([
  ["Tab", "<Tab>"], ["Enter", "<CR>"], ["Esc", "<Esc>"],
  ["Up", "<Up>"], ["Down", "<Down>"],
  ["Left", "<Left>"], ["Right", "<Right>"], ["Home", "<Home>"], ["End", "<End>"],
]);

// Private to this package. The popup gets the browser interpreter's policy,
// rather than branching on vi modes or reaching into its history.
export let completionInput;

/** vici's mode constants as the public names `VimEditor#mode` reports. */
export const MODE_KEY = new Map([
  [NORMAL, "normal"],
  [INSERT, "insert"],
  [REPLACE, "replace"],
  [VISUAL, "visual"],
  [VISUAL_LINE, "visual-line"],
]);

const MODE_NAME = new Map([
  [NORMAL, ""],
  [INSERT, "-- INSERT --"],
  [REPLACE, "-- REPLACE --"],
  [VISUAL, "-- VISUAL --"],
  [VISUAL_LINE, "-- VISUAL LINE --"],
]);

export class VimEditor {
  #plain;
  #plainIdleTimer = null;
  /** @type {(() => void)|null} */
  #endPlainDrag = null;
  /** @type {{ x: number, y: number, extend: boolean }|null} */
  #plainPreeditPress = null;
  #extensionEscapeTimer = null;
  #suppressExtensionEscape = false;
  #spans = [];
  #diagnostics = [];
  #hooks = new Set();
  /**
   * What `bind` holds, in the order it was bound.
   * @type {{ id: string, keys: string, layers: number[], does: string, group: string, run: Function }[]}
   */
  #bindings = [];
  #bindingCount = 0;
  /** The id of `<leader>F`, which the list leaves out without a formatter. */
  #formatId = "";
  /** @type {KeyPanel|null} */
  #keyPanel = null;
  /** Ex lines that were run, oldest first, each once. */
  #exLines = [];
  /** While `<Up>` walks them: what was typed first, and the index shown. */
  #exRecall = null;
  #plainCompletionKeys = new Set();
  #plainCompletionInvalidators = new Set();
  #highlightGen = 0;
  #batchDepth = 0;
  #batchEdits = null;
  #batchBeforeText = null;
  #batchOrigin = null;
  #editOrigin = null;
  #quietEdits = new WeakSet();
  // Identity changes on edits and moves, even if the text and caret return
  // to where they started. Completion uses it to order reentrant work.
  #plainCompletionState = null;
  #plainEditReport = null;
  /** What `#copyOut` is copying, for the `copy` event it causes. */
  #copying = null;
  /** The mode last reported to `onModeChange` hooks (a vici constant). */
  #reportedMode = NORMAL;
  /** Mode reports not yet delivered to every hook; [0] is being delivered. */
  #modeReports = [];

  static {
    completionInput = (editor) => editor.#completionInput();
  }

  #completionInput() {
    const plain = this.#plain;
    const eligible = () => plain === null
      ? this.ex === null && this.editor.mode === INSERT
      : !this.composing && this.editor.plainSelection() === null && this.#plainNativeRange() === null;
    const state = () => plain === null ? null : this.#completionState();
    return {
      eligible,
      state,
      tabRequests: plain === null,
      escapeConsumes: plain !== null,
      refreshes: (origin) => origin === "typed" || (plain === null && origin === "host"),
      isCurrentEdit: (context) => {
        const report = this.#plainEditReport;
        return plain === null || (report !== null && report.context === context && report.state === state());
      },
      hookKey: (onKey) => {
        if (plain === null) return this.addHook({ onKey });
        const handle = ({ key, ctrl, shift, alt, meta }) =>
          onKey(ctrl || shift || alt || meta ? null : PLAIN_COMPLETION_KEYS.get(key) ?? null);
        this.#plainCompletionKeys.add(handle);
        return () => this.#plainCompletionKeys.delete(handle);
      },
      hookHostMutation: (invalidate) => {
        if (plain === null) return () => {};
        this.#plainCompletionInvalidators.add(invalidate);
        return () => this.#plainCompletionInvalidators.delete(invalidate);
      },
      apply: (from, to, text) => this.#applyCompletion(from, to, text),
    };
  }

  #applyCompletion(from, to, text) {
    this.batch(() => {
      const previousOrigin = this.#editOrigin;
      this.#editOrigin = "completion";
      try {
        if (this.#plain !== null) this.replaceRange(from, to, text);
        else {
          // These records include key replay and autoindent. Host replacements
          // are tracked by edit identity, so a split cannot mistake an old
          // index for an edit in the current undo group.
          const edits = this.editor.insertGroupEdits();
          applyViCompletion(this, from, to, text, edits, this.#quietEdits);
        }
      } finally {
        this.#editOrigin = previousOrigin;
      }
    });
  }

  /**
   * @param {HTMLElement} host container to build the view in
   * @param {object} options
   * @param {string} [options.text]
   * @param {Plain} [options.input] optional Plain interpreter
   * @param {string} [options.language]
   * @param {number} [options.indent]
   * @param {string|null} [options.lineComment]
   * @param {boolean} [options.continueComments=true] a new line after a comment starts as one too
   * @param {string} [options.label] what a screen reader calls the view
   * @param {(line: { text: string, offset: number, above: boolean }) => string|null} [options.newLine] what a new line starts with
   * @param {(text: string) => Promise<string>|string} [options.format] what `:w` and `<leader>F` run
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
    this.#plain = options.input ?? null;
    this.editor = this.#plain === null
      ? new Editor(options.text ?? "")
      : Editor.withInput(options.text ?? "", this.#plain);
    this.language = options.language ?? null;
    this.#spans = normalizeRanges(options.spans);
    this.#diagnostics = normalizeRanges(options.diagnostics);
    /** The shift width vici currently holds, so `syntax()` changes reach `>>`. */
    this.shiftWidth = null;
    this.applySyntax();
    /** Non-null while the ex line is open; holds what has been typed after the `:`. */
    this.ex = null;
    /** True while `#feed` is replaying keys, so autoindent cannot recurse. */
    this.replaying = false;
    this.composing = false;
    this.message = "";
    if (this.#plain === null) this.#bindOwn();
    this.build(host);
    this.render();
    this.#refreshHighlight();
  }

  /**
   * The language rules in force **at the cursor**: which language, how far it
   * indents, and what it spells a line comment as.
   *
   * One method rather than three reads of `this.options`, because a buffer can
   * hold more than one language. The markdown surface overrides it so that
   * inside a ```ruby fence the answer is ruby -- see `markdown.js`.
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
    if (indent === this.shiftWidth) return;
    this.shiftWidth = indent;
    this.editor.setIndent({ shiftWidth: indent, tabWidth: 8, useTabs: false });
  }

  // -- view ------------------------------------------------------------

  build(host) {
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
    this.langEl = host.querySelector(".vici-lang");
    this.modeEl = host.querySelector(".vici-mode");
    this.messageEl = host.querySelector(".vici-message");
    this.exEl = host.querySelector(".vici-ex");
    this.pendingEl = host.querySelector(".vici-pending");
    this.view.addEventListener("keydown", (event) => this.onKeyDown(event));
    if (this.#plain === null) {
      this.view.addEventListener("mousedown", () => this.view.focus());
    } else {
      const view = this.view;
      const doc = view.ownerDocument;
      const selectionChanged = () => {
        if (!view.isConnected) doc.removeEventListener("selectionchange", selectionChanged);
        else if (this.#takePlainNativeSelection()) this.render();
      };
      view.addEventListener("mousedown", (event) => this.#plainPointerDown(event));
      view.addEventListener("focus", () => {
        this.#placePlainNativeCaret();
        doc.addEventListener("selectionchange", selectionChanged);
      });
      view.addEventListener("blur", () => {
        doc.removeEventListener("selectionchange", selectionChanged);
        this.#endPlainDrag?.();
        this.#plainPreeditPress = null;
      });
    }
    this.view.addEventListener("click", (event) => this.#onClick(event));
    this.guardEditable();
  }

  /** Report a click on an underlined range, unless it ended a drag. */
  #onClick(event) {
    if (event.button !== 0 || this.composing || !this.#nativeSelection().isCollapsed) return;
    if (this.#plain !== null && this.editor.plainSelection() !== null) return;
    const drawn = event.target.closest?.(DIAG_SELECTOR);
    if (!drawn || !this.code.contains(drawn)) return;
    const range = {
      start: this.#byteAtDomPoint(drawn, 0),
      end: this.#byteAtDomPoint(drawn, drawn.childNodes.length),
    };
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
   * from the buffer when it ends or after a noncancelable edit. Vi copies
   * the visual selection, or else the native one. Plain copies the buffer selection and handles cut,
   * and leaves a copy or cut with nothing selected to the browser.
   */
  guardEditable() {
    const view = this.view;
    for (const [name, value] of Object.entries(EDITABLE)) view.setAttribute(name, value);
    const refuse = (event) => event.preventDefault();
    const plain = this.#plain;
    let pendingReplacement = null;
    view.addEventListener("beforeinput", (event) => {
      pendingReplacement = null;
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (plain !== null && event.inputType === "insertReplacementText" && !event.isComposing && !this.composing) {
        const replace = this.#plainReplacement(event);
        if (!event.cancelable) pendingReplacement = replace;
        else if (replace !== null) {
          replace();
          this.render();
        }
        return;
      }
      if (!event.cancelable || event.isComposing) return;
      if (plain !== null && event.inputType !== "insertText" && !this.composing) {
        const op = PLAIN_NATIVE_EDIT[event.inputType];
        if (op !== undefined) {
          this.#takePlainNativeSelection();
          this.#runPlainNativeEdit(op);
          this.render();
        }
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
        this.committed = true;
        this.forgetView();
        this.#commitAtomicText(event.data);
        this.#renderAfterPreedit();
      } else {
        const selected = plain !== null && this.#takePlainNativeSelection();
        if (this.commitText(event.data) || selected) this.render();
      }
    });
    view.addEventListener("paste", (event) => this.#onPaste(event));
    if (plain === null) {
      view.addEventListener("cut", refuse);
      view.addEventListener("beforecopy", (event) => {
        if (this.#copyText() !== null) refuse(event);
      });
      view.addEventListener("copy", (event) => {
        const text = this.#copyText();
        if (text === null || event.clipboardData === null) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", text);
      });
    } else {
      // Chromium asks whether a page handles these commands when it builds
      // its editing menu. The collapsed native caret alone disables both.
      const enableClipboard = (event) => {
        if (!this.composing && this.editor.plainSelection() !== null) refuse(event);
      };
      view.addEventListener("beforecopy", enableClipboard);
      view.addEventListener("beforecut", enableClipboard);
      // With nothing selected, a text field leaves the clipboard alone. A
      // cancelled copy with no data would empty it instead.
      const copy = (event) => {
        const selection = this.editor.plainSelection();
        if (selection === null) return false;
        event.preventDefault();
        if (event.clipboardData === null) return false;
        event.clipboardData.setData("text/plain", this.editor.buffer.textIn(...selection));
        return true;
      };
      view.addEventListener("copy", (event) => {
        const selected = this.#takePlainNativeSelection();
        copy(event);
        if (selected) this.render();
      });
      view.addEventListener("cut", (event) => {
        if (this.composing) return refuse(event);
        const selected = this.#takePlainNativeSelection();
        if (this.editor.plainSelection() === null) {
          this.editor.performPlain({ op: "breakGroup" });
          if (selected) this.render();
          return;
        }
        if (!copy(event)) {
          if (selected) this.render();
          return;
        }
        this.#runPlain(() => this.editor.performPlain({ op: "cut" }));
        this.render();
      });
    }
    view.addEventListener("drop", refuse);
    view.addEventListener("input", (event) => {
      const replace = pendingReplacement;
      pendingReplacement = null;
      if (event.isComposing) return;
      if (event.inputType === "insertReplacementText") replace?.();
      this.forgetView();
      this.render();
    });
    view.addEventListener("compositionstart", () => {
      this.#endPlainDrag?.();
      this.composing = true;
      this.committed = false;
    });
    view.addEventListener("compositionend", (event) => {
      this.composing = false;
      if (!this.committed) this.#commitAtomicText(event.data);
      this.committed = false;
      this.forgetView();
      this.#renderAfterPreedit();
    });

    if (this.options.extensionEscapeFallback) this.guardExtensionEscape();
  }

  // A keyboard extension's Escape arrives as a blur. Check the settled focus
  // before taking it back, because the blur can precede a cross-frame handoff.
  guardExtensionEscape() {
    const view = this.view;
    const doc = view.ownerDocument;
    if (!lastPointerDown.has(doc)) {
      lastPointerDown.set(doc, -Infinity);
      doc.addEventListener("pointerdown", () => {
        lastPointerDown.set(doc, performance.now());
      }, true);
    }
    view.addEventListener("blur", (event) => {
      clearTimeout(this.#extensionEscapeTimer);
      if (this.#suppressExtensionEscape) return;
      const escape = extensionEscape({
        relatedTarget: event.relatedTarget !== null,
        documentHasFocus: doc.hasFocus(),
        connected: view.isConnected,
        sincePointer: performance.now() - lastPointerDown.get(doc),
      });
      if (!escape) return;
      this.#extensionEscapeTimer = setTimeout(() => {
        if (!view.isConnected || view.ownerDocument !== doc || !doc.hasFocus()) return;
        const active = doc.activeElement;
        if (active !== null && active !== doc.body) return;
        // The DOM selection and vici cursor can be at different positions.
        view.focus({ preventScroll: true });
        if (view.isConnected && doc.hasFocus() && view.getRootNode().activeElement === view) {
          this.handle("<Esc>");
        }
      }, 0);
    });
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
      if (plain !== null) this.editor.performPlain({ op: "breakGroup" });
      return;
    }
    const mode = plain === null ? this.editor.mode : null;
    if (plain === null && mode !== INSERT && mode !== REPLACE && mode !== NORMAL) return;
    if (this.composing) {
      // The paste replaces the preedit, which the redraw below takes off the
      // screen. Marked committed, so that a compositionend still to come
      // cannot add it after the pasted text.
      this.composing = false;
      this.committed = true;
      this.#plainPreeditPress = null;
      this.forgetView();
    }
    this.message = "";
    if (plain !== null) {
      this.#takePlainNativeSelection();
      this.#commitAtomicText(raw, "host");
    } else if (mode === NORMAL) {
      const at = normalPasteAt(this.editor.buffer, this.editor.cursor);
      const text = raw.replace(/\r\n?/g, "\n");
      this.applyEdits([{ from: at, to: at, text }], { cursorAfter: 0 });
    } else {
      this.commitText(raw);
    }
    this.render();
  }

  /** The keymap layer the current mode reads. */
  #layer() {
    const mode = this.editor.mode;
    return mode === NORMAL ? L_NORMAL : mode === VISUAL || mode === VISUAL_LINE ? L_VISUAL : L_INSERT;
  }

  /** Whether vici's keymap binds `key` in the current mode's layer. */
  #hasBinding(key) {
    return Boolean(this.editor.keymap.walk(this.#layer(), [key], 0));
  }

  // -- the host's own keys ---------------------------------------------

  /** The editor's own, bound as a host's are, so that a host can replace them. */
  #bindOwn() {
    const { leader } = this.options;
    if (leader) {
      this.bind(`${leader === "<" ? "<lt>" : leader}F`, {
        does: "format the text",
        group: "Commands",
        run: () => this.runFormat(),
      });
      this.#formatId = this.#bindings[0].id;
    }
    this.bind("g?", {
      modes: ["normal", "visual"],
      does: "show these keys",
      group: "Commands",
      run: () => this.showKeys(),
    });
  }

  /**
   * Run `run` when `keys`, in vici's spelling, are typed. A binding replaces
   * whatever had its keys, and returns a function that puts that back.
   */
  bind(keys, binding) {
    if (this.#plain !== null) throw new TypeError("Plain input has no keymap to bind keys in");
    const { modes = ["normal"], does, group, run } = binding;
    const layers = modes.map((mode) => ({ normal: L_NORMAL, visual: L_VISUAL })[mode]);
    if (layers.length === 0 || layers.includes(undefined)) {
      throw new TypeError(`keys are bound in "normal" and "visual" modes, not ${JSON.stringify(modes)}`);
    }
    if (typeof run !== "function") throw new TypeError("a binding needs a `run` function");
    this.#bindingCount += 1;
    const added = { id: `host-${this.#bindingCount}`, keys, layers, does, group, run };
    // Built first: keys or words that are refused leave the editor as it was.
    this.#useBindings([...this.#bindings, added]);
    return () => {
      if (this.#bindings.includes(added)) this.#useBindings(this.#bindings.filter((other) => other !== added));
    };
  }

  /** Make vi's own keys plus `bindings`, in order, the keymap. */
  #useBindings(bindings) {
    const keymap = vim();
    for (const { id, keys: spec, layers, does, group } of bindings) {
      for (const layer of layers) keymap.bind(layer, spec, { b: B_HOST, id, does, group });
    }
    const current = this.editor.keymap;
    current.layers = keymap.layers;
    this.#bindings = bindings;
    // Keys half typed may lead nowhere now, and would swallow the next one.
    const path = this.editor.pendingPath();
    if (path.length > 0 && current.walk(this.#layer(), path, 0) !== PREFIX) {
      this.dispatch("<Esc>");
      this.render();
    }
  }

  /** Run the bindings vici reported, unless one before it removed it. */
  #runBindings(effects) {
    for (const { id, count } of effects) {
      this.#bindings.find((binding) => binding.id === id)?.run(this, { count });
    }
  }

  /** Whether `gc` has a marker to write where the cursor is. */
  #comments() {
    return Boolean(this.syntax().lineComment);
  }

  /** What can follow the keys half typed, for a host that labels its buttons. */
  keysAfter() {
    if (this.#plain !== null || this.ex !== null) return [];
    return continuations(this.editor.keymap, this.#layer(), this.editor.pendingPath(), this.#comments());
  }

  /** Whether vi has a use for `<Esc>`, so a page should leave it alone. */
  get needsEscape() {
    if (this.#plain !== null) return false;
    return this.ex !== null || this.editor.mode !== NORMAL || this.editor.pendingKeys().length > 0;
  }

  /** Whether the list of keys is open, and so has the keyboard. */
  get showsKeys() {
    return this.#keyPanel?.open ?? false;
  }

  /** Open the list of keys, with a host's `extra` rows, or draw it again. */
  showKeys(extra = []) {
    this.#keyPanel ??= new KeyPanel(this.host);
    if (this.#plain !== null) {
      this.#keyPanel.show("Keys", gather(extraRows(extra), []));
      return;
    }
    const mode = this.editor.mode;
    const layer = this.#layer();
    const kind = mode === NORMAL ? "normal" : layer === L_VISUAL ? "visual" : "insert";
    const { keymap } = this.editor;
    this.#keyPanel.show(`Keys in ${mode === REPLACE ? "replace" : kind} mode`, keyGroups({
      keymap,
      layer,
      kind,
      recording: this.editor.recording !== null,
      comments: this.#comments(),
      formats: this.format !== null,
      formatId: this.#formatId,
      extra,
    }));
  }

  /**
   * Type browser text in Plain or in vi's insert and replace modes, keeping
   * the supplied indentation. Return whether the text was accepted.
   */
  commitText(text) {
    const plain = this.#plain;
    if (plain !== null) {
      if (!text) return false;
      this.#runPlain(() => this.editor.performPlain({ op: "insertText", text: text.replace(/\r\n?/g, "\n") }), "typed");
      return true;
    }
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

  #commitAtomicText(text, origin = "typed") {
    const plain = this.#plain;
    if (plain === null) {
      this.commitText(text);
    } else if (text) {
      this.#runPlain(() => this.editor.performPlain({ op: "commitText", text: text.replace(/\r\n?/g, "\n") }), origin);
    }
  }

  /**
   * Run `run` as one logical edit: the per-keystroke notifications
   * (`options.onChange`, `options.highlight`, extension `onEdit` hooks) are
   * deferred until the outermost batch ends, then fire once with the final
   * text if the buffer changed at all. Batches nest; only the outermost
   * fires. Decorations still shift per edit inside the batch.
   */
  batch(run) {
    if (this.#batchDepth > 0) return run();
    this.#batchDepth = 1;
    this.#batchBeforeText = this.editor.text();
    this.#batchEdits = [];
    this.#batchOrigin = null;
    try {
      return run();
    } finally {
      const edits = this.#batchEdits;
      const before = this.#batchBeforeText;
      const origin = this.#batchOrigin;
      this.#batchDepth = 0;
      this.#batchEdits = null;
      this.#batchBeforeText = null;
      this.#batchOrigin = null;
      if (edits.length > 0 && this.editor.text() !== before) this.onEdited(edits, origin);
    }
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
    const beforeText = ed.text();
    const beforePosition = this.#plain === null ? null : this.#plainPosition();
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
    this.#afterEdit(applied, beforeText, "host", beforePosition);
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

  /**
   * Report the edits of one dispatch, unless they left the text unchanged.
   * Inside a batch that comparison is left to the batch's end: making the
   * whole text for every key of a large paste is quadratic in its length.
   */
  #afterEdit(edits, beforeText, origin, beforePosition = null) {
    if (edits.length === 0) {
      this.#afterPlainMove(beforePosition);
      return;
    }
    origin = this.#editOrigin ?? origin;
    if (origin === "typed") this.#plainCompletionState = null;
    else this.#invalidatePlainCompletion();
    if (this.#batchDepth > 0) {
      // One by one: a host batch can hold more edits than `push` takes arguments.
      for (const edit of edits) this.#batchEdits.push(edit);
      this.#batchOrigin = this.#batchOrigin === null || this.#batchOrigin === origin ? origin : "host";
    } else if (this.editor.text() !== beforeText) this.onEdited(edits, origin);
  }

  focus() {
    this.view.focus();
    this.#reveal();
  }

  get #focused() {
    return this.view.getRootNode().activeElement === this.view;
  }

  /**
   * Bring the caret into sight. Only someone typing here gets the page
   * scrolled to it; otherwise the view scrolls and the page stays put.
   */
  #reveal() {
    const caret = this.#plain === null ? this.cursorEl : this.cursorEl?.firstElementChild;
    if (!caret) return;
    if (this.#focused) {
      caret.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    const seen = this.view.getBoundingClientRect();
    const at = caret.getBoundingClientRect();
    this.view.scrollTop += Math.max(0, at.bottom - seen.bottom) || Math.min(0, at.top - seen.top);
    this.view.scrollLeft += Math.max(0, at.right - seen.right) || Math.min(0, at.left - seen.left);
  }

  /** Release focus for a deliberate host handoff, bypassing the Escape fallback. */
  blur() {
    clearTimeout(this.#extensionEscapeTimer);
    this.#suppressExtensionEscape = true;
    try {
      this.view.blur();
    } finally {
      this.#suppressExtensionEscape = false;
    }
  }

  /**
   * Vi's block cursor covers the character `under` it, or a space that isn't
   * in the text when that is empty. Plain's caret sits between characters.
   */
  caret(under) {
    const node = document.createElement("span");
    if (this.#plain === null) {
      node.className = "vici-cursor";
      node.textContent = under || " ";
      if (!under) node.dataset.blank = "";
    } else {
      node.className = "vici-insertion-caret";
      const stroke = node.appendChild(document.createElement("span"));
      stroke.className = "vici-insertion-stroke";
    }
    this.cursorEl = node;
    return node;
  }

  #appendText(into, text, selected) {
    if (!selected) {
      into.append(document.createTextNode(text));
      return;
    }
    for (const part of text.split(/(\r?\n)/)) {
      if (part.endsWith("\n")) {
        const lineBreak = document.createElement("span");
        lineBreak.className = "vici-selection-break";
        lineBreak.textContent = part;
        into.append(lineBreak);
      } else if (part) {
        into.append(document.createTextNode(part));
      }
    }
  }

  /**
   * Append `text` to `into`, drawing the caret at `cursorByte` if the
   * cursor falls inside this run.
   *
   * Split into its own method because the markdown surface draws the same run
   * of text inside a per-block wrapper, and a second copy of the byte-offset
   * arithmetic is exactly the kind of thing that drifts.
   */
  drawText(into, text, cursorByte = null, selected = false) {
    if (cursorByte === null) {
      this.#appendText(into, text, selected);
      return;
    }
    const before = sliceToByte(text, cursorByte);
    const rest = text.slice(before.length);
    if (this.#plain !== null) {
      if (before) this.#appendText(into, before, selected);
      into.append(this.caret(""));
      if (rest) this.#appendText(into, rest, selected);
      return;
    }
    // The character *under* the cursor, which is what a block cursor covers.
    // At end of text, and on an empty line, there is none -- draw a space, so
    // the block still has something to be.
    const atBreak = rest === "" || rest.startsWith("\n");
    const under = atBreak ? "" : [...rest][0];
    if (before) this.#appendText(into, before, selected);
    into.append(this.caret(under));
    // The block already fills the cell a selected line ending would paint.
    const lineEnd = rest.startsWith("\n") ? "\n" : "";
    if (lineEnd) into.append(document.createTextNode(lineEnd));
    const after = rest.slice(atBreak ? lineEnd.length : under.length);
    if (after) this.#appendText(into, after, selected);
  }

  drawStatus(revealCaret = true) {
    // The language chip is how a fenced block announces itself: step into a
    // ```ruby block and the status line says ruby, because that is now what
    // <CR> continues, what >> shifts by, and what a parse of the region used.
    this.langEl.textContent = this.syntax().language ?? "";
    const vi = this.#plain === null;
    this.modeEl.textContent = vi ? (MODE_NAME.get(this.editor.mode) ?? "") : "";
    this.messageEl.textContent = this.message;
    const search = vi ? this.editor.pendingSearch() : null;
    this.exEl.textContent = this.ex === null ? (search ?? "") : `:${this.ex}`;
    this.pendingEl.textContent = vi && search === null
      ? this.editor.pendingKeys().join("")
      : "";
    if (revealCaret) this.#reveal();
    for (const hook of this.#hooks) hook.onRender?.(this);
  }

  /**
   * Register an opt-in extension hook (`{ onKey?, onEdit?, onRender?,
   * onModeChange? }`). Returns an unsubscribe function.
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
   * Draw `text` with highlight spans, diagnostics and the selection
   * merged in one pass. Ignore stale decorations that split a UTF-8 character.
   */
  drawDecorated(into, text, cursor, selection = null) {
    const bytes = encoder.encode(text);
    const { ranges, marks } = displayDiagnostics(bytes, this.#diagnostics);
    let pieces = decorationPieces(bytes.length, this.#spans, ranges);
    if (selection !== null && pieces?.some(({ end }) =>
      !Number.isInteger(end) || (bytes[end] & 0xc0) === 0x80)) {
      // A stale decoration cannot stop a valid selection from drawing.
      pieces = null;
    }
    if (pieces === null) {
      if (marks.length === 0 && selection === null) {
        this.drawText(into, text, cursor);
        return;
      }
      pieces = bytes.length > 0 ? [{ start: 0, end: bytes.length, scope: null, severity: null }] : [];
    }
    // Empty-line markers and selection endpoints both sit between pieces.
    for (const at of [...marks.map(({ at }) => at), ...(selection ?? [])]) {
      const i = pieces.findIndex((piece) => piece.start < at && at < piece.end);
      if (i >= 0) pieces.splice(i, 1, { ...pieces[i], end: at }, { ...pieces[i], start: at });
    }
    const texts = pieces.map(({ start, end }) => decoder.decode(bytes.subarray(start, end)));
    if (texts.join("") !== text) {
      this.drawText(into, text, cursor);
      return;
    }
    const frag = document.createDocumentFragment();
    const markAt = new Map(marks.map(({ at, severity }) => [at, severity]));
    // Vi's block cursor takes the marker's cell. Plain's zero-width caret
    // sits in front, leaving the marker visible.
    const drawMark = (at) => {
      if (!markAt.has(at)) return false;
      const mark = document.createElement("span");
      mark.className = `vici-diag-mark ${diagClass(markAt.get(at))}`;
      if (cursor === at) {
        if (this.#plain === null) mark.append(this.caret(""));
        else frag.append(this.caret(""));
      }
      frag.append(mark);
      return cursor === at;
    };
    for (let i = 0; i < pieces.length; i += 1) {
      const { start, end, scope, severity } = pieces[i];
      const caretDrawn = drawMark(start);
      // An EOF cursor (`cursor === bytes.length` === the last piece's end)
      // is drawn after the loop, outside the final decorated span (review
      // Finding 2.1.4); every other cursor belongs to exactly one piece.
      const here = cursor !== null && cursor >= start && cursor < end && !caretDrawn;
      const selected = selection !== null && start >= selection[0] && end <= selection[1];
      const cls = [scopeClass(scope), severity === null ? "" : diagClass(severity),
        selected ? "vici-selection" : ""].filter(Boolean).join(" ");
      let target = frag;
      if (cls) {
        target = document.createElement("span");
        target.className = cls;
        frag.append(target);
      }
      this.drawText(target, texts[i], here ? cursor - start : null, selected);
    }
    if (!drawMark(bytes.length) && cursor !== null && cursor === bytes.length) frag.append(this.caret(""));
    into.append(frag);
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

  #placePlainNativeCaret() {
    const doc = this.view.ownerDocument;
    // The root's, not the document's: inside a shadow root the document
    // reports the host as active.
    if (!this.#focused || !this.cursorEl) return;
    // IMEs need a DOM insertion point. The buffer still owns the selection,
    // so give the browser only a collapsed range at the drawn caret.
    const range = doc.createRange();
    range.setStartBefore(this.cursorEl);
    range.collapse(true);
    const selection = this.#nativeSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  #nativeSelection() {
    return this.view.getRootNode().getSelection?.() ?? this.view.ownerDocument.getSelection();
  }

  #plainNativeRange() {
    if (this.composing || !this.#focused) return null;
    const selection = this.#nativeSelection();
    if (selection === null || selection.isCollapsed ||
        !this.view.contains(selection.anchorNode) || !this.view.contains(selection.focusNode)) return null;
    return [this.#byteAtDomPoint(selection.anchorNode, selection.anchorOffset),
      this.#byteAtDomPoint(selection.focusNode, selection.focusOffset)];
  }

  // A browser command such as Select All can create a native range between
  // redraws. Take its direction from the DOM and give ownership back to Plain.
  #takePlainNativeSelection() {
    const range = this.#plainNativeRange();
    if (range === null) return false;
    this.#selectPlain(...range);
    return true;
  }

  #plainReplacement(event) {
    const transfer = event.dataTransfer;
    const text = transfer?.types.includes("text/plain") ? transfer.getData("text/plain") : event.data;
    if (text === null) return null;
    const ranges = event.getTargetRanges?.() ?? [];
    let target;
    if (ranges.length === 0) target = this.#plainNativeRange();
    else {
      const [{ startContainer, startOffset, endContainer, endOffset }] = ranges;
      if (ranges.length !== 1 || !this.view.contains(startContainer) || !this.view.contains(endContainer)) return null;
      target = [this.#byteAtDomPoint(startContainer, startOffset), this.#byteAtDomPoint(endContainer, endOffset)];
    }
    // Some engines report a noncancelable beforeinput for a correction. Save
    // its target from the intact DOM and commit when the native input arrives.
    return () => {
      if (target !== null) this.#selectPlain(...target);
      if (text === "") this.#runPlain(() => this.editor.performPlain({ op: "cut" }));
      else this.#commitAtomicText(text, "host");
    };
  }

  #renderAfterPreedit() {
    const press = this.#plainPreeditPress;
    this.#plainPreeditPress = null;
    this.render();
    // Hit-test the redrawn buffer once the browser's preedit is gone.
    if (press !== null && this.#focused) {
      this.#selectPlainPoint(press.x, press.y, press.extend);
    }
  }

  /**
   * Plain takes the pointer the way a text field does: a press places the
   * caret, Shift extends from the selection's fixed end, and a drag selects.
   * The browser's own selection is cancelled, so the only selection on
   * screen is the one copy, cut and typing act on, and the native insertion
   * point an IME uses stays at Plain's caret.
   */
  #plainPointerDown(event) {
    const { clientX: x, clientY: y, shiftKey: extend } = event;
    const viewport = this.#plainClientRect();
    if (x < viewport.left || x >= viewport.right || y < viewport.top || y >= viewport.bottom) return;
    event.preventDefault();
    this.view.focus({ preventScroll: true });
    if (event.button !== 0) return;
    if (this.composing) {
      this.#plainPreeditPress = { x, y, extend };
      return;
    }
    const anchor = this.#selectPlainPoint(x, y, extend);
    if (anchor === null || !this.#focused) return;

    const doc = this.view.ownerDocument;
    const listeners = new AbortController();
    const capture = { signal: listeners.signal, capture: true };
    const stop = () => {
      listeners.abort();
      this.#endPlainDrag = null;
    };
    this.#endPlainDrag = stop;
    doc.addEventListener("mousemove", (move) => {
      if ((move.buttons & 1) === 0 || !this.view.isConnected) return stop();
      this.#dragPlainTo(anchor, move.clientX, move.clientY);
    }, capture);
    doc.addEventListener("mouseup", (up) => {
      if (up.button === 0) stop();
    }, capture);
    // A new primary press also ends a gesture whose release was outside
    // this document, before the new press reaches the view or another host.
    doc.addEventListener("mousedown", (down) => {
      if (down.button === 0) stop();
    }, capture);
    doc.defaultView.addEventListener("blur", stop, { signal: listeners.signal });
  }

  #selectPlainPoint(x, y, extend) {
    const at = this.#byteAtPoint(x, y);
    if (at === null) return null;
    const anchor = extend ? (this.editor.plainAnchor() ?? this.cursor) : at;
    this.#selectPlain(anchor, at);
    this.render();
    return anchor;
  }

  #selectPlain(anchor, cursor) {
    this.#runPlain(() => this.editor.performPlain({ op: "select", anchor, cursor }));
  }

  #plainClientRect() {
    const { left, top, right, bottom } = this.view.getBoundingClientRect();
    const x = left + this.view.clientLeft;
    const y = top + this.view.clientTop;
    // clientWidth and clientHeight round to integer pixels. Cap them at the
    // actual edge. The resulting rectangle excludes native scrollbar gutters.
    return { left: x, top: y, right: Math.min(right, x + this.view.clientWidth),
      bottom: Math.min(bottom, y + this.view.clientHeight) };
  }

  #dragPlainTo(anchor, pointerX, pointerY) {
    // Outside the view, hit-test its visible edge. Status text and siblings
    // in DOM order say nothing about which buffer row the pointer is beside.
    const { left, top, right, bottom } = this.#plainClientRect();
    const at = this.#byteAtPoint(
      Math.max(left, Math.min(pointerX, right - 1)),
      Math.max(top, Math.min(pointerY, bottom - 1)),
    );
    if (at === null) return;
    this.#selectPlain(anchor, at);
    this.draw(false);
  }

  /**
   * The buffer byte nearest a viewport point, or null when the browser
   * cannot say. In Plain the drawn text is exactly the buffer: the caret and
   * diagnostic markers hold no text, and breaks are elements. A point before
   * or after the text maps to its start or end.
   */
  #byteAtPoint(x, y) {
    const doc = this.view.ownerDocument;
    const root = this.view.getRootNode();
    let node;
    let offset;
    if (typeof doc.caretPositionFromPoint === "function") {
      const shadowRoots = root !== doc && root.host !== undefined ? [root] : [];
      const position = doc.caretPositionFromPoint(x, y, { shadowRoots });
      if (position === null) return null;
      ({ offsetNode: node, offset } = position);
    } else if (typeof doc.caretRangeFromPoint === "function") {
      const range = doc.caretRangeFromPoint(x, y);
      if (range === null) return null;
      ({ startContainer: node, startOffset: offset } = range);
    } else {
      return null;
    }
    if (!this.code.contains(node) && node.getRootNode() !== this.code.getRootNode()) return null;
    return this.#byteAtDomPoint(node, offset);
  }

  #byteAtDomPoint(node, offset) {
    const before = this.view.ownerDocument.createRange();
    before.selectNodeContents(this.code);
    if (!this.code.contains(node)) {
      return before.comparePoint(node, offset) < 0 ? 0 : this.editor.buffer.length;
    }
    before.setEnd(node, offset);
    const { length } = encoder.encode(before.toString());
    // The space of a caret with nothing under it is drawn, but not in the text.
    const blank = this.cursorEl?.dataset.blank === undefined ? null : this.cursorEl.firstChild;
    return blank !== null && before.comparePoint(blank, 1) === 0 ? length - 1 : length;
  }

  /**
   * vi's visual selection as drawn. A linewise range holding the last row
   * starts at the line ending before it, which is what `d` must remove; that
   * line is not selected, so the drawing starts on the next row.
   */
  #visualSelection() {
    const selection = this.editor.selection();
    if (selection === null || this.editor.mode !== VISUAL_LINE) return selection;
    const [start, end] = selection;
    const { buffer } = this.editor;
    const row = buffer.rowOf(start);
    return [start === buffer.rowStart(row) ? start : buffer.rowStart(row + 1), end];
  }

  draw(revealCaret = true) {
    this.code.textContent = "";
    const text = this.editor.text();
    const cursor = this.editor.cursor;
    const selection = this.#plain === null ? this.#visualSelection() : this.editor.plainSelection();
    if (selection === null && this.#spans.length === 0 && this.#diagnostics.length === 0) {
      this.drawText(this.code, text, cursor);
    } else {
      this.drawDecorated(this.code, text, cursor, selection);
    }
    if (this.#plain !== null) {
      // A contenteditable with only an empty caret span has no native text
      // insertion point. A break gives the empty buffer one without text.
      // A final line break makes no line box of its own inside `pre`, so the
      // trailing row would show only while the caret is on it; a break keeps
      // it.
      if (text === "" || text.endsWith("\n")) this.code.append(document.createElement("br"));
      this.#placePlainNativeCaret();
    }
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
      this.committed = false;
      this.forgetView();
      // Now, not after the key: a modifier or a browser shortcut returns
      // below without drawing, and the preedit would stay on screen and in a
      // native copy.
      this.#renderAfterPreedit();
    }
    if (this.#plain !== null) {
      const input = plainInputKeyOf(event);
      if (input === null) return;
      const selected = this.#takePlainNativeSelection();
      for (const handle of this.#plainCompletionKeys) {
        if (handle(input)) {
          event.preventDefault();
          return;
        }
      }
      if (!this.editor.claimsPlainKey(input)) {
        if (selected) this.render();
        return;
      }
      event.preventDefault();
      if (input.key === "PageUp" || input.key === "PageDown") this.#plainViewport();
      if (input.key === "Enter") {
        this.#runPlainNativeEdit("insertNewline", () => this.editor.handleInput(input));
      } else {
        const typing = input.key === "Backspace" || input.key === "Delete"
          || (!input.ctrl && !input.meta && [...input.key].length === 1);
        this.#runPlain(() => this.editor.handleInput(input), typing ? "typed" : "host");
      }
      this.render();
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
    return this.#copyText() !== null || this.view.ownerDocument.getSelection()?.isCollapsed === false;
  }

  /** What a browser copy takes from vi: a yank on its way out, or the visual selection. */
  #copyText() {
    if (this.#copying !== null) return this.#copying;
    const selection = this.#visualSelection();
    if (selection === null) return null;
    const text = this.editor.buffer.textIn(...selection);
    return this.editor.mode === VISUAL_LINE && !text.endsWith("\n") ? `${text}\n` : text;
  }

  /**
   * Put yanked text on the system clipboard. The copy command comes first: it
   * is done when the key is, and works on a page served over plain http, which
   * has no `navigator.clipboard`. A refusal by both is not reported, as the
   * register has the text either way.
   */
  #copyOut(text) {
    const doc = this.view.ownerDocument;
    this.#copying = text;
    let copied = false;
    try {
      copied = doc.execCommand("copy");
    } finally {
      this.#copying = null;
    }
    if (!copied) doc.defaultView?.navigator.clipboard?.writeText(text).catch(() => {});
  }

  #plainLineHeight() {
    const style = getComputedStyle(this.code);
    return Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.2;
  }

  #plainViewport() {
    const lineHeight = this.#plainLineHeight();
    const viewStyle = getComputedStyle(this.view);
    const padding = Number.parseFloat(viewStyle.paddingTop) + Number.parseFloat(viewStyle.paddingBottom);
    const height = this.view.clientHeight - padding;
    this.editor.setViewport({
      topRow: Math.floor(this.view.scrollTop / lineHeight),
      height: Math.max(1, Math.floor(height / lineHeight)),
    });
  }

  #runPlainNativeEdit(op, run = () => this.editor.performPlain({ op })) {
    const origin = op === "undo" || op === "redo" ? "host" : "typed";
    this.#runPlain(run, origin);
  }

  #runPlain(run, origin = "host") {
    this.message = "";
    this.applySyntax();
    const beforeText = this.#batchDepth > 0 ? null : this.editor.text();
    const beforePosition = this.#plainPosition();
    const edits = [];
    for (const effect of run()) {
      if (effect.type === "edit") {
        this.#shiftDecorations(effect.edit);
        edits.push(effect.edit);
      } else if (effect.type === "scroll" && (effect.scroll === PAGE_UP || effect.scroll === PAGE_DOWN)) {
        // Match the core's two-row overlap before render reveals the caret.
        const rows = Math.max(this.editor.surface.viewport.height - 2, 1);
        const direction = effect.scroll === PAGE_UP ? -1 : 1;
        this.view.scrollTop += direction * rows * this.#plainLineHeight();
      }
    }
    const group = this.editor.undoGroupId;
    if (group === null || edits.length > 0) {
      if (this.#plainIdleTimer !== null) clearTimeout(this.#plainIdleTimer);
      this.#plainIdleTimer = null;
    }
    if (group !== null && edits.length > 0) {
      const timer = setTimeout(() => {
        if (this.#plainIdleTimer !== timer) return;
        this.#plainIdleTimer = null;
        this.editor.breakPlainIdleGroup(group);
      }, PLAIN_IDLE_MS);
      this.#plainIdleTimer = timer;
    }
    this.#afterEdit(edits, beforeText, origin, beforePosition);
  }

  /** Feed one key, in vici's spelling. Also the entry point for tests. */
  handle(key) {
    if (this.#plain !== null) return;
    this.message = "";
    if (this.ex !== null) return this.exKey(key);
    for (const hook of this.#hooks) {
      if (hook.onKey?.(key, this) === true) return;
    }
    const effects = this.dispatch(key);
    this.render();
    // Last, with the edit reported and drawn: it may edit, or take the focus.
    this.#runBindings(effects);
  }

  /**
   * `handleKey` plus the host-side behaviours its effects imply. Returns the
   * effects of the host's own bindings, for `handle` to run.
   */
  dispatch(key, { autoIndent = true } = {}) {
    // Before the key, not after: `>>` shifts by the width in force where the
    // cursor already is, the same way it would in a file of that language.
    this.applySyntax();
    const beforeText = this.#batchDepth > 0 ? null : this.editor.text();
    const wasInsert = this.editor.mode === INSERT;
    const { register } = this.editor;
    const effects = this.editor.handleKey(key);
    const edits = [];
    const toRun = [];
    for (const effect of effects) {
      if (effect.type === "host") {
        toRun.push(effect);
      } else if (effect.type === "prompt") {
        this.ex = effect.text;
        this.#exRecall = null;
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
      this.#copyOut(this.editor.register.text);
    }
    if (autoIndent && (wasInsert || this.editor.mode === INSERT)) {
      // The core applied all the key's edits before returning. The host's
      // continuation follows those edits in both the buffer and the report.
      for (const edit of edits.slice()) {
        this.autoIndent(edit, edits);
      }
    }
    // vici reports an `edit` effect even for a command that lands where it
    // started (`ra` on an `a`, `guw` on lowercase text). Only a buffer that
    // actually changed counts as an edit for hosts and reparses (review
    // Finding 1.1); decorations above already shifted by a zero delta.
    this.#afterEdit(edits, beforeText, "typed");
    this.#reportMode();
    return toRun;
  }

  /**
   * Tell `onModeChange` hooks if the mode differs from the last one reported.
   *
   * Reports queue and drain in order. A hook may change the mode, or replace
   * the buffer, from inside `onModeChange`; the report that causes is queued
   * and delivered to every hook after the current one has reached them all.
   * Without the queue, the nested report would reach every hook first and
   * the hooks after the one that re-entered would then get the stale report
   * last, so they would believe the editor was in the wrong mode (review
   * finding 8).
   */
  #reportMode() {
    if (this.#plain !== null) return;
    const now = this.editor.mode;
    if (now === this.#reportedMode) return;
    this.#modeReports.push([MODE_KEY.get(now), MODE_KEY.get(this.#reportedMode)]);
    this.#reportedMode = now;
    if (this.#modeReports.length > 1) return; // a drain further up the stack delivers it
    try {
      while (this.#modeReports.length > 0) {
        const [mode, previous] = this.#modeReports[0];
        for (const hook of [...this.#hooks]) hook.onModeChange?.(mode, previous, this);
        this.#modeReports.shift();
      }
    } finally {
      // A hook threw: drop what is left rather than deliver it after a later
      // report. `#reportedMode` is already the editor's mode.
      this.#modeReports.length = 0;
    }
  }

  /** Called after one or more buffer edits inside `dispatch`. */
  onEdited(edits, origin = "host") {
    this.#reportEdit(this.editor.text(), edits, origin);
  }

  #plainPosition() {
    return { cursor: this.cursor, anchor: this.editor.surface.anchor };
  }

  #plainPositionChanged({ cursor, anchor }) {
    return cursor !== this.cursor || anchor !== this.editor.surface.anchor;
  }

  #afterPlainMove(before) {
    if (before === null || !this.#plainPositionChanged(before)) return;
    this.#invalidatePlainCompletion();
    if (this.#batchOrigin !== null) this.#batchOrigin = "host";
  }

  #invalidatePlainCompletion() {
    this.#plainCompletionState = null;
    // Cancel at the mutation. A batch can restore the original buffer and
    // skip onEdit, and a caller can try to accept before the next redraw.
    for (const invalidate of this.#plainCompletionInvalidators) invalidate();
  }

  #completionState() {
    const state = this.#plainCompletionState;
    if (state === null || this.#plainPositionChanged(state)) this.#plainCompletionState = this.#plainPosition();
    return this.#plainCompletionState;
  }

  #reportEdit(text, edits, origin) {
    const undoGroupId = edits === null ? null : this.editor.undoGroupId;
    const context = Object.freeze({ origin, undoGroupId });
    if (this.#plain !== null) {
      this.#plainEditReport = { context, state: this.#completionState() };
    }
    try {
      this.#refreshHighlight();
      if (edits !== null) this.options.onChange?.(text);
      for (const hook of this.#hooks) hook.onEdit?.(text, edits, this, context);
    } finally {
      this.#plainEditReport = null;
    }
  }

  /**
   * Start a line an edit has just opened with what the host's `newLine` says,
   * or else with the previous line's indentation and comment marker.
   *
   * A keyboard edit that adds a row in insert mode comes from `<CR>`, `o`
   * or `O`. Feeding the indentation as keys keeps it in the insert session's
   * undo group and in what `.` replays.
   */
  autoIndent(edit, edits) {
    if (this.replaying) return;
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
    this.replaying = true;
    try {
      for (const ch of prefix) {
        for (const e of this.editor.handleKey(TYPED.get(ch) ?? ch)) {
          if (e.type === "edit") {
            this.#shiftDecorations(e.edit);
            edits?.push(e.edit);
          }
        }
      }
    } finally {
      this.replaying = false;
    }
  }

  // -- the ex line -----------------------------------------------------

  exKey(key) {
    if (key === "<Up>" || key === "<Down>") {
      this.#recallEx(key === "<Up>" ? -1 : 1);
      return this.render();
    }
    this.#exRecall = null;
    if (isEscape(key)) {
      this.ex = null;
    } else if (key === "<CR>") {
      const line = this.ex;
      this.ex = null;
      if (line.trim() !== "") {
        this.#exLines = [...this.#exLines.filter((old) => old !== line), line].slice(-EX_LINES);
      }
      this.runEx(line);
    } else if (key === "<BS>") {
      // By code point: a printable key outside the BMP appends two UTF-16
      // units, and removing one would leave a lone surrogate behind.
      if (this.ex === "") this.ex = null;
      else this.ex = Array.from(this.ex).slice(0, -1).join("");
    } else {
      this.ex += keyText(key) ?? "";
    }
    this.render();
  }

  /**
   * Show the next line of the history that starts with what was typed before
   * the first `<Up>`, as Vim does. Past the newest is that text again.
   */
  #recallEx(step) {
    const lines = this.#exLines;
    const typed = this.#exRecall?.typed ?? this.ex;
    let at = (this.#exRecall?.at ?? lines.length) + step;
    while (at >= 0 && at < lines.length && !lines[at].startsWith(typed)) at += step;
    if (at < 0 || at > lines.length) return;
    this.#exRecall = { typed, at };
    this.ex = lines[at] ?? typed;
  }

  /**
   * Run an ex line: vici's `:s`, or one of the four commands this host
   * defines. Deliberately four, not an ex parser: anything beyond these belongs
   * in vici or in the app, and a half-built ex language is the kind of thing
   * that quietly becomes the product.
   */
  runEx(typed) {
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
    const beforeText = this.#batchDepth > 0 ? null : this.editor.text();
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
    this.#afterEdit(edits, beforeText, "typed");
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
   * does not fire. A cursor that merely moved is not a change.
   */
  async runFormat({ write = false } = {}) {
    const { format } = this;
    if (format === null) {
      this.message = "no formatter attached";
      return this.render();
    }
    const before = this.editor.text();
    const mode = this.editor.mode;
    this.message = "formatting…";
    this.render();
    let result;
    try {
      result = await format(before);
    } catch (error) {
      this.message = error?.message ?? String(error);
      return this.render();
    }
    if (this.editor.text() !== before || this.editor.mode !== mode) {
      this.message = `${write ? "not written" : "not formatted"}: the buffer changed while formatting`;
      return this.render();
    }
    const { text, edits, message: note } = typeof result === "string" ? { text: result } : result;
    this.applyEdits(edits ?? editsBetween(before, text));
    const after = this.editor.text();
    const status = write
      ? after === before
        ? "written (no change)"
        : "written"
      : after === before
        ? "already formatted"
        : "formatted";
    this.message = note ? `${status} -- ${note}` : status;
    if (write) this.options.onWrite?.(after);
    this.render();
  }

  // -- host access -----------------------------------------------------

  text() {
    return this.editor.text();
  }

  /**
   * Replace the whole buffer. The one seam a subclass needs, because a
   * wholesale replacement invalidates anything cached about the old text --
   * which is exactly what the markdown surface caches.
   */
  replaceAll(text) {
    this.#spans = [];
    this.#diagnostics = [];
    this.editor.setText(text);
    this.#invalidatePlainCompletion();
    // Discard any pre-replacement edits collected by an enclosing batch()
    // so its finally block does not emit a stale onEdited after wholesale
    // replacement (Finding 2.7).
    if (this.#batchDepth > 0) {
      this.#batchEdits = [];
      this.#batchBeforeText = this.editor.text();
      this.#batchOrigin = null;
    }
    this.#reportEdit(text, null, "host");
    this.#reportMode();
  }

  setText(text) {
    this.replaceAll(text);
    this.message = "";
    this.ex = null;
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

  /** The cursor's byte offset -- what the markdown surface asks the tree about. */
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
    const beforePosition = this.#plain === null ? null : this.#plainPosition();
    this.editor.jumpTo(offset);
    this.#afterPlainMove(beforePosition);
    this.render();
  }

  /**
   * Select the bytes from `start` to `end`: in vi's visual mode with the caret
   * on the last character, or with Plain's caret at the end. An empty range
   * only moves the caret there.
   */
  select(start, end) {
    if (this.#plain !== null) {
      this.#selectPlain(start, end);
      this.render();
      return;
    }
    this.ex = null;
    // Not dispatched from visual mode, so that selecting again isn't reported
    // as leaving it.
    while (this.needsEscape) {
      if (this.editor.mode === NORMAL || this.editor.mode === INSERT || this.editor.mode === REPLACE) this.dispatch("<Esc>");
      else this.editor.handleKey("<Esc>");
    }
    this.editor.jumpTo(start);
    if (end > start) {
      this.editor.handleKey("v");
      this.editor.jumpTo(end - 1);
    }
    this.#reportMode();
    this.render();
  }
}
