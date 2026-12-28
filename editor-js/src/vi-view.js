// The browser's side of vici's vi interpreter: its keys and what they imply for
// the view, the `:` line, new lines, a host's bindings and the clipboard.
//
// `VimEditor` makes one unless it is given a Plain, which has `plain-view.js`.

import { INSERT, NORMAL, REPLACE, keys, layerOf } from "@dbalmain/vici";
import { splitAroundCaret } from "./caret-edits.js";
import { blockCaret } from "./draw.js";
import { ExLine } from "./ex-line.js";
import { continuation, keyOf, sliceToByte, unixLines } from "./host.js";
import { HostKeys } from "./host-keys.js";
import { MODE_NAME, modeKey } from "./modes.js";
import { ViClipboard, normalPasteAt, visualSelection } from "./vi-clipboard.js";
import { applyViCompletion } from "./vi-completion.js";

/** The characters a new line can start with that vici's key notation spells out. */
const TYPED = new Map([["\t", "<Tab>"], ["\n", "<CR>"], ["<", "<lt>"]]);

/** @typedef {import("./editor.js").Input} Input */

/** @implements {Input} */
export class ViView {
  /** Its caret sits on a character. */
  covers = true;
  #owner;
  #reports;
  #hold;
  #shift;
  #clicked;
  #onKey;
  #keys;
  #onModeChange;
  /** The mode last reported. @type {number} */
  #toldMode = NORMAL;
  #exLine = new ExLine();
  /** @type {ViClipboard|null} */
  #clipboard = null;
  /** Host edits in the insert session's undo group, which completion must not mistake for typing. */
  #quietEdits = new WeakSet();

  /**
   * @param {import("./editor.js").VimEditor} owner
   * @param {import("./editor.js").Doors} doors
   */
  constructor(owner, { reports, hold, shift, clicked, onKey, onModeChange }) {
    this.#owner = owner;
    this.#reports = reports;
    this.#hold = hold;
    this.#shift = shift;
    this.#clicked = clicked;
    this.#onKey = onKey;
    this.#onModeChange = onModeChange;
    this.#keys = new HostKeys(owner);
    this.#keys.bindOwn(owner.options.leader);
  }

  get #core() {
    return this.#owner.editor;
  }

  get #ex() {
    return this.#exLine.text;
  }

  attach() {
    const { view } = this.#owner;
    view.addEventListener("mousedown", () => view.focus());
    view.addEventListener("click", (event) => this.#clicked(event));
    this.#clipboard = new ViClipboard(this.#core, view);
  }

  destroy() {}

  // -- what is drawn ---------------------------------------------------

  get mode() {
    return modeKey(this.#core.mode);
  }

  /** A `/` pattern shows on the line `:` has, and not again with the pending keys. */
  status() {
    const search = this.#ex === null ? this.#core.pendingSearch() : null;
    return {
      mode: MODE_NAME.get(this.#core.mode) ?? "",
      line: this.#ex === null ? (search ?? "") : `:${this.#ex}`,
      pending: search === null ? this.#core.pendingKeys().join("") : "",
    };
  }

  selection() {
    return visualSelection(this.#core);
  }

  caret(under) {
    return blockCaret(under);
  }

  drawn() {}

  // -- keys ------------------------------------------------------------

  /** Whether an ex line or a command is half typed. */
  get #isWaiting() {
    return this.#ex !== null || this.#core.pendingKeys().length > 0;
  }

  get needsEscape() {
    return this.#isWaiting || this.#core.mode !== NORMAL;
  }

  /** Whether vici's keymap binds `key` in the current mode's layer. */
  #hasBinding(key) {
    return Boolean(this.#core.keymap.walk(layerOf(this.#core.mode), [key]));
  }

  onKeyDown(event) {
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
      if (this.#isWaiting) event.preventDefault();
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
    if (this.#isWaiting || this.#hasBinding("<C-c>")) return false;
    return this.#clipboard?.copies ?? false;
  }

  handle(key) {
    this.#owner.message = "";
    if (this.#ex !== null) {
      const line = this.#exLine.type(key);
      if (line !== null) this.#runEx(line);
      this.#owner.render();
      return;
    }
    if (this.#onKey(key)) return;
    const effects = this.dispatch(key);
    this.#owner.render();
    // Last, with the edit reported and drawn: it may edit, or take the focus.
    this.#keys.run(effects);
  }

  /**
   * `handleKey` plus the host-side behaviours its effects imply. Returns the
   * effects of the host's own bindings, for `handle` to run.
   */
  dispatch(key, { autoIndent = true } = {}) {
    return this.#hold(() => {
      try {
        return this.#reports.batch(() => this.#feed(key, autoIndent));
      } finally {
        this.#reportMode();
      }
    });
  }

  #feed(key, autoIndent) {
    // Before the key, not after: `>>` shifts by the width in force where the
    // cursor already is, the same way it would in a file of that language.
    this.#owner.applySyntax();
    const { register } = this.#core;
    const effects = this.#core.handleKey(key);
    const toRun = [];
    for (const effect of effects) {
      if (effect.type === "host") toRun.push(effect);
      else if (effect.type === "prompt") this.#exLine.open(effect.text);
      else if (effect.type === "searchFailed") this.#owner.message = effect.message;
    }
    const edits = this.#typed(effects);
    // A yank fills the register and edits nothing. What a delete or a change
    // puts there stays out of the clipboard, so it can't replace what the user
    // copied from elsewhere to paste here.
    if (this.#owner.options.yankToClipboard && this.#core.register !== register && edits.length === 0) {
      this.#clipboard?.put(this.#core.register.text);
    }
    if (autoIndent) {
      for (const edit of edits) this.#autoIndent(edit);
      if (edits.length === 1) this.#reindent(edits[0]);
    }
    return toRun;
  }

  /** Put the edits among `effects` in the key's report, and return them. */
  #typed(effects) {
    const edits = effects.filter((effect) => effect.type === "edit").map((effect) => effect.edit);
    for (const edit of edits) this.#shift(edit);
    this.#reports.after(edits, null, "typed");
    return edits;
  }

  /**
   * Start a line an edit has just opened with what the host's `newLine` says,
   * or else with the previous line's indentation and comment marker.
   *
   * A keyboard edit that adds a row in insert mode comes from `<CR>`, `o`
   * or `O`. Feeding the indentation as keys keeps it in the insert session's
   * undo group and in what `.` replays.
   */
  #autoIndent(edit) {
    // `<Esc>` adds rows too, as the copies of a count, but in normal mode the
    // prefix would be commands.
    if (this.#core.mode !== INSERT || edit.newEndPoint.row <= edit.startPoint.row) return;
    const { options } = this.#owner;
    const text = this.#core.text();
    const before = sliceToByte(text, this.#core.cursor);
    const start = before.lastIndexOf("\n");
    if (before.slice(start + 1) !== "") return; // not at a fresh line's start
    const previous = before.slice(0, start);
    const line = previous.slice(previous.lastIndexOf("\n") + 1);
    const { indent, lineComment } = this.#owner.syntax();
    // `O` leaves the caret before the line break it adds; `o` and `<CR>` after theirs.
    const above = this.#core.cursor === edit.startByte;
    const prefix = options.newLine?.({ text, offset: this.#core.cursor, above })
      ?? continuation(line, { indent, lineComment: options.continueComments ? lineComment : null });
    // `newLine` is the host's code, which may have ended the insert.
    if (prefix === "" || this.#core.mode !== INSERT) return;
    for (const ch of prefix) this.#typed(this.#core.handleKey(TYPED.get(ch) ?? ch));
  }

  /**
   * Move a line whose first character was just typed to where the host's
   * `reindent` says it goes. Typed as keys, as `#autoIndent` does.
   */
  #reindent(edit) {
    const { options } = this.#owner;
    if (!options.reindent || this.#core.mode !== INSERT || this.#core.cursor !== edit.newEndByte) return;
    if (edit.newEndByte <= edit.startByte) return;
    const text = this.#core.text();
    const before = sliceToByte(text, this.#core.cursor);
    const [, indent, typed] = /(?:^|\n)([ \t]*)(\S)$/u.exec(before) ?? [];
    if (typed === undefined) return;
    const wanted = options.reindent({ text, offset: edit.startByte });
    // `reindent` is the host's code, which may have changed the text or ended the insert.
    if (typeof wanted !== "string" || wanted === indent || this.#core.mode !== INSERT || this.#core.text() !== text) return;
    const back = Array.from({ length: indent.length + 1 }, () => "<BS>");
    for (const ch of [...back, ...wanted, typed]) this.#typed(this.#core.handleKey(TYPED.get(ch) ?? ch));
  }

  /** Report the mode, unless it is the one last reported. */
  #reportMode() {
    const { mode } = this.#core;
    if (mode === this.#toldMode) return;
    const previous = this.#toldMode;
    this.#toldMode = mode;
    this.#onModeChange(modeKey(mode), modeKey(previous));
  }

  // -- a host's own keys -----------------------------------------------

  bind(spec, binding) {
    return this.#keys.bind(spec, binding);
  }

  /** Whether `gc` has a marker to write where the cursor is. */
  get #comments() {
    return Boolean(this.#owner.syntax().lineComment);
  }

  keysAfter() {
    return this.#ex === null ? this.#keys.after(this.#comments) : [];
  }

  /** @type {Input["keyList"]} */
  keyList(extra) {
    return this.#keys.list(extra, { comments: this.#comments, formats: this.#owner.format !== null });
  }

  // -- the ex line -----------------------------------------------------

  /**
   * Run an ex line: vici's `:s`, or one of the four commands this host
   * defines. Deliberately four, not an ex parser: anything beyond these belongs
   * in vici or in the app, and a half-built ex language is the kind of thing
   * that quietly becomes the product.
   */
  #runEx(typed) {
    // As typed: `:s/a/ ` replaces with a space.
    if (this.#substitute(typed)) return;
    const line = typed.trim();
    if (line === "w" || line === "write") return this.#owner.runFormat({ write: true });
    if (line === "q" || line === "q!") {
      this.#owner.message = "nothing to quit -- this editor is the page";
      return;
    }
    if (/^\d+$/.test(line)) {
      const buffer = this.#core.buffer;
      const row = Math.min(Math.max(Number(line) - 1, 0), buffer.rowCount - 1);
      this.#core.jumpTo(buffer.rowStart(row));
      return;
    }
    this.#owner.message = line === "" ? "" : `not an editor command: ${line}`;
  }

  /** Offer an ex line to vici's `:s`. False when it is some other command. */
  #substitute(line) {
    const before = this.#reports.before();
    const outcome = this.#core.substitute(line);
    if (outcome === null) return false;
    if ("error" in outcome) {
      this.#owner.message = outcome.error;
      return true;
    }
    const { effects, count, rows } = outcome;
    const edits = effects.map((effect) => effect.edit);
    for (const edit of edits) this.#shift(edit);
    this.#owner.message = `${count} substitution${count === 1 ? "" : "s"} on ${rows} row${rows === 1 ? "" : "s"}`;
    this.#reports.after(edits, before, "typed");
    return true;
  }

  // -- text that no key typed --------------------------------------------

  /** Type `text` in insert and replace modes, as it is, with no indentation added. */
  type(text) {
    const { mode } = this.#core;
    if (!text || this.#ex !== null || (mode !== INSERT && mode !== REPLACE)) return false;
    // One logical insertion: batching means `onChange`, the highlight hook
    // and extension `onEdit` hooks fire once with the final text, not once
    // per committed character (review Finding 3.5).
    this.#owner.batch(() => {
      for (const key of keys(unixLines(text).replaceAll("<", "<lt>").replaceAll("\n", "<CR>"))) {
        this.dispatch(key, { autoIndent: false });
      }
    });
    return true;
  }

  compose(text) {
    this.type(text);
  }

  /**
   * Nothing is pasted in visual mode, on the ex line, or while a command is
   * half typed: `/` patterns live in pending keys, and text landing in the
   * buffer under them is not what the user was typing at.
   */
  get takesPaste() {
    const { mode } = this.#core;
    return !this.#isWaiting && (mode === INSERT || mode === REPLACE || mode === NORMAL);
  }

  /**
   * Insert and replace modes commit through vici's insert session (no
   * auto-indent, one undoable edit, `.` replays the pasted text); normal mode
   * inserts before the cursor as one undo step via `applyEdits`, or after it
   * when the caret is already on the last character of the line.
   * Normal mode cannot sit past that character, so a paste that ends the line
   * clamps onto it and the next paste would split it (`hell!o`). Inserting
   * after it makes two pastes concatenate. That differs from gvim's `"+gP`,
   * which inserts before the last character. An empty line has nothing to sit
   * past, so the first paste still clamps and the second then appends. The
   * mode does not change.
   */
  paste(text) {
    if (text === "") return;
    if (this.#core.mode !== NORMAL) {
      this.type(text);
      return;
    }
    const at = normalPasteAt(this.#core.buffer, this.#core.cursor);
    this.#owner.applyEdits([{ from: at, to: at, text: unixLines(text) }], { cursorAfter: 0 });
  }

  // What only Plain takes from the browser.
  correction() {
    return null;
  }
  runNative() {
    return false;
  }
  afterPreedit() {}

  // -- edits and moves by the host ---------------------------------------

  /**
   * vici pulls a caret that an edit covers to the edit's start, and servers
   * often replace a whole word or line to change a character or two of it
   * (quoting `lo` as `"lo"` is one edit over the word). So the edit over the
   * caret is first split into the line and character changes it makes,
   * which vici then carries the caret through. Past the diff's size bounds
   * the caret keeps its row and column instead.
   */
  applyEdits(edits, options) {
    const before = this.#reports.before();
    const core = this.#core;
    const split = (options?.cursorAfter ?? null) === null
      ? splitAroundCaret(edits, core.cursor, (from, to) => core.buffer.textIn(from, to), core.buffer.length)
      : { edits, exact: true };
    const point = split.exact ? null : core.cursorPoint();
    const effects = core.applyEdits(split.edits, options);
    for (const { edit } of effects) this.#quietEdits.add(edit);
    if (point !== null) {
      const { buffer } = core;
      const row = Math.min(point.row, buffer.rowCount - 1);
      core.jumpTo(Math.min(buffer.rowStart(row) + point.col, buffer.rowContentEnd(row)));
    }
    const applied = effects.map(({ edit }) => edit);
    for (const edit of applied) this.#shift(edit);
    this.#reports.after(applied, before, "host");
    return applied;
  }

  jumpTo(offset) {
    this.#core.jumpTo(offset);
  }

  select(start, end) {
    this.#exLine.close();
    this.#core.select(start, end);
    this.#reportMode();
  }

  /** A whole new text leaves vici in normal mode, which hooks hear of after the text. */
  setText(text) {
    this.#hold(() => {
      this.#core.setText(text);
      this.#reports.replaced();
      this.#exLine.close();
      this.#reportMode();
    });
  }

  // Plain's, for a completion popup that must know its answer still fits.
  edited() {}

  reported() {}

  // -- what completion asks --------------------------------------------

  completionInput() {
    return {
      eligible: () => this.#ex === null && this.#core.mode === INSERT,
      state: () => null,
      tabRequests: true,
      escapeConsumes: false,
      refreshes: (origin) => origin === "typed" || origin === "host",
      isCurrentEdit: () => true,
      attach: ({ onKey }) => this.#owner.addHook({ onKey }),
      tab: () => this.dispatch("<Tab>", { autoIndent: false }),
      // These records include key replay and autoindent. Host replacements
      // are tracked by edit identity, so a split cannot mistake an old
      // index for an edit in the current undo group.
      apply: (from, to, text) =>
        applyViCompletion(this.#owner, this, { from, to, text }, this.#core.insertGroupEdits(), this.#quietEdits),
    };
  }
}
