// Opt-in completion for `VimEditor`: when to ask for a list, what the keys do
// while there is one or one is on its way, and accepting an item. Editors that
// don't import this module pay nothing for it.
//
// `completion-list.js` holds the items and the selection, `completion-popup.js`
// draws them, and each interpreter's side is `completionInput` in `vi-view.js` and
// `plain-view.js`.

import { CompletionList, startsWith } from "./completion-list.js";
import { CompletionPopup } from "./completion-popup.js";
import { completionInput } from "./editor.js";
import { isEscape, sliceToByte, utf8Length } from "./host.js";
import { Lifetime } from "./lifetime.js";
import { byteOffsetToPosition, rangeToByteSpan } from "./lsp-text.js";

const DEFAULT_WORD_PATTERN = /[A-Za-z0-9_@$]+$/;
/** What opens the popup when neither the host nor a server says. */
export const DEFAULT_TRIGGER_CHARS = [".", ":"];

/** LSP's `CompletionTriggerKind`. */
const INVOKED = 1;
const TRIGGER_CHARACTER = 2;

/** Keys that close the list and then do what they always do. */
const MOVES_AWAY = new Set(["<Left>", "<Right>", "<Home>", "<End>"]);

/**
 * Attach a completion popup to a `VimEditor`.
 *
 * Plain offers completion at a collapsed caret outside IME preedit. Up/Down
 * navigate. Unmodified Tab accepts a current visible item, Enter accepts a
 * selected item, and Escape dismisses. Ctrl+Y always goes to Plain for redo.
 *
 * Keyboard convention (vi insert mode):
 *   * Typing a word prefix or trigger character requests completions (debounced).
 *     An auto-opened popup selects nothing (`selectedIndex === -1`, Vim's
 *     `completeopt=noselect`): until the user navigates, `<CR>` inserts a
 *     newline instead of accepting item 0 and swallowing the line break
 *     (review Finding 3.3).
 *   * `<C-n>` / `<C-p>` open completions immediately (selecting first / last),
 *     or step through items when the popup is already open.
 *   * `<Tab>` triggers completions when after a non-whitespace character and
 *     accepts when the popup is open (otherwise inserts a literal tab; a
 *     Tab-triggered request that finds nothing also falls back to a
 *     literal tab, Finding 3.4).
 *   * `<CR>` accepts the selected item; `<Tab>` / `<C-y>` accept the
 *     selected item, or the first item when nothing is selected.
 *   * `<Esc>`, `<C-[>` and `<C-c>` dismiss the popup and go on to vici, which
 *     leaves insert mode, as in Vim.
 *   * `<C-e>` dismisses the popup, or the request about to open one, without
 *     leaving insert mode. It stays closed until the next edit.
 *   * While an answer for the current buffer is awaited, `<Tab>` / `<C-y>` ask
 *     for it at once and accept, when it lands, the item that the keys before
 *     them picked, or its first. Any other input takes that back. A second `<Tab>` is a literal tab; a second `<C-y>`
 *     cancels the wait and types nothing.
 *   * With `filter: false` the open list stays up, marked stale, until the
 *     server has answered for the new text. A stale item is never accepted.
 *
 * @param {import('./editor.js').VimEditor} editor
 * @param {object} options
 * @param {(ctx: { text: string, cursor: number, position: { line: number, character: number }, prefix: string, triggerKind: number, triggerCharacter: string|null }) => Promise<any>|any} options.complete
 * @param {string[]} [options.triggerCharacters]
 * @param {number} [options.debounceMs=80]
 * @param {number} [options.minPrefix=1] Word-prefix length that opens the popup while
 *   typing. Typing never opens it at an empty prefix, so 0 acts like 1 there; trigger
 *   characters and an explicit open still work at an empty prefix.
 * @param {RegExp} [options.wordPattern]
 * @param {boolean} [options.filter=true]
 */
export function attachCompletion(editor, options) {
  if (typeof options?.complete !== "function") {
    throw new TypeError("attachCompletion requires an options.complete function");
  }
  return new Completion(editor, options);
}

/**
 * What an interpreter tells and asks an attached completion.
 * @typedef {object} Attached
 * @property {(key: string|null) => boolean} onKey a key, or null for one with no use here; whether it was used
 * @property {() => void} onHostChange Plain's text or caret was changed, but not by typing
 * @property {() => boolean} takesEscape whether an Escape would be used
 */

/**
 * One question to the host's `complete`: the text and caret it was about, and
 * what to do with the answer.
 * @typedef {object} Asked
 * @property {string} text
 * @property {number} cursor
 * @property {unknown} state Plain's, which a change by the host replaces
 * @property {number} triggerKind
 * @property {string|null} triggerCharacter
 * @property {"first"|"last"|null} pick the item to select
 * @property {number[]} steps made with the arrows while the answer was still out
 * @property {boolean} sent
 * @property {boolean} accepts take the item picked, or the first, as soon as it comes
 * @property {boolean} isTab a Tab asked, so with no items it is a literal tab
 */

class Completion {
  #editor;
  #input;
  #complete;
  #triggers;
  #debounceMs;
  #minPrefix;
  #wordPattern;
  #filters;
  #list = new CompletionList();
  #popup;
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  #timer;
  /**
   * The newest question. It can be about a different text from the list still
   * on screen, which `#listState` is for.
   * @type {Asked|{ text: string, cursor: number, state: null }}
   */
  #asked = { text: "", cursor: 0, state: null };
  /** @type {Asked|null} the newest question, until it is answered */
  #pending = null;
  /** @type {unknown} */
  #listState = null;
  #life;

  constructor(editor, options) {
    this.#editor = editor;
    this.#life = new Lifetime(editor);
    this.#input = completionInput(editor);
    this.#complete = options.complete;
    this.#triggers = new Set(options.triggerCharacters ?? DEFAULT_TRIGGER_CHARS);
    this.#debounceMs = options.debounceMs ?? 80;
    // Typing never asks at an empty prefix: a space must keep the list closed.
    this.#minPrefix = Math.max(1, options.minPrefix ?? 1);
    this.#wordPattern = options.wordPattern ?? DEFAULT_WORD_PATTERN;
    this.#filters = options.filter ?? true;
    this.#popup = new CompletionPopup(editor.host, (index) => this.#onPress(index));
    this.#attach();
  }

  #attach() {
    const { view } = this.#editor;
    const life = this.#life;
    life.add(() => this.#popup.remove());
    life.add(() => this.close());
    life.add(this.#input.attach({
      onKey: (key) => this.#onKey(key),
      onHostChange: () => this.close(),
      takesEscape: () => this.#isActive,
    }));
    life.add(this.#editor.addHook({
      onEdit: (text, edits, _editor, context) => this.#onEdit(text, edits, context),
      onRender: () => this.#onRender(),
    }));
    // `position: fixed` is relative to the viewport. A page scroll moves the caret
    // and would leave the popup behind; the view's own scroll already follows.
    // The viewport's scroll event is fired at the document, and at the window
    // as well where the browser does that.
    for (const target of [view, document, window]) life.listen(target, "scroll", () => this.#place());
    life.listen(view, "blur", () => {
      if (this.#isActive) this.close();
    });
    // Input that never reaches `#onKey` and need not edit: a click, a paste of
    // nothing, the start of an IME composition.
    for (const type of ["mousedown", "paste"]) life.listen(view, type, () => this.#takeBackAccept());
    life.listen(view, "compositionstart", () => {
      if (this.#input.eligible()) this.#takeBackAccept();
      else this.close();
    });
  }

  destroy() {
    this.#life.end();
  }

  get isOpen() {
    return this.#list.open;
  }

  get items() {
    return this.#list.items;
  }

  get selectedIndex() {
    return this.#list.selected;
  }

  get popupEl() {
    return this.#popup.element;
  }

  get docEl() {
    return this.#popup.docElement;
  }

  setTriggerCharacters(chars) {
    this.#triggers = new Set(chars ?? []);
  }

  /** @param {{ triggerKind?: number, triggerCharacter?: string|null }} [options] */
  open({ triggerKind = INVOKED, triggerCharacter = null } = {}) {
    this.#request({ triggerKind, triggerCharacter, pick: "first", now: true });
  }

  close() {
    clearTimeout(this.#timer);
    this.#pending = null;
    this.#hideList();
  }

  select(delta) {
    if (!this.#list.open || this.#list.stale) return;
    this.#list.step(delta);
    this.#draw();
  }

  accept() {
    const list = this.#list;
    if (!list.open || list.stale) return false;
    if (!this.#isCurrent(this.#asked)) {
      this.close();
      return false;
    }
    const { chosen } = list;
    const { start, end, text } = this.#replacement(chosen);
    this.close();
    this.#input.apply(start, end, text);
    this.#editor.render();
    // An accepted `stream:` asks for what follows it, as typing the `:` would.
    const last = [...text].at(-1);
    if (this.#triggers.has(last) && this.#input.eligible() && this.#typed().last === last) {
      this.#request({ triggerKind: TRIGGER_CHARACTER, triggerCharacter: last });
    }
    return true;
  }

  /** What accepting `item` writes, over which bytes. */
  #replacement(item) {
    const { cursor } = this.#editor;
    if (item.textEdit?.range) {
      return { ...rangeToByteSpan(this.#editor.text(), item.textEdit.range), text: item.textEdit.newText ?? "" };
    }
    const start = Math.max(0, cursor - utf8Length(this.#typed().prefix));
    return { start, end: cursor, text: item.insertText ?? item.label ?? "" };
  }

  // -- the list --------------------------------------------------------

  /** The caret's line up to the caret, the word it ends in, and its last character. */
  #typed() {
    const { editor, cursor } = this.#editor;
    const { buffer } = editor;
    const row = buffer.rowOf(cursor);
    const start = buffer.rowStart(row);
    const before = sliceToByte(buffer.textIn(start, buffer.rowContentEnd(row)), Math.max(0, cursor - start));
    // By code point: an astral trigger character must match whole.
    return { before, prefix: this.#wordPattern.exec(before)?.[0] ?? "", last: [...before].at(-1) ?? "" };
  }

  /** Whether the text and caret are still those a question was about. */
  #isCurrent({ text, cursor }) {
    return this.#input.eligible() && this.#editor.cursor === cursor && this.#editor.text() === text;
  }

  #awaitsCurrent() {
    return this.#pending !== null && this.#isCurrent(this.#pending);
  }

  /** Whether a list is open, or on its way. */
  get #isActive() {
    return this.#list.open || this.#pending !== null;
  }

  #hideList() {
    this.#listState = null;
    this.#list.clear();
    this.#popup.hide();
  }

  #draw() {
    this.#popup.draw(this.#list, this.#editor.cursorEl);
  }

  #place() {
    if (this.#list.open) this.#popup.place(this.#editor.cursorEl);
  }

  #onPress(index) {
    if (index !== null && !this.#list.stale) {
      this.#list.selected = index;
      this.accept();
    }
    this.#takeBackAccept();
  }

  // -- asking ----------------------------------------------------------

  /**
   * Ask for items, once typing pauses or `now`. `now` still leaves the key that
   * asked to finish first.
   * @param {Partial<Asked> & { now?: boolean }} question
   */
  #request({ triggerKind = INVOKED, triggerCharacter = null, pick = null, isTab = false, now = false }) {
    if (this.#life.over || !this.#input.eligible()) return this.close();
    clearTimeout(this.#timer);
    /** @type {Asked} */
    const asked = {
      text: this.#editor.text(),
      cursor: this.#editor.cursor,
      state: this.#input.state(),
      triggerKind,
      triggerCharacter,
      pick,
      steps: [],
      sent: false,
      accepts: false,
      isTab,
    };
    this.#asked = asked;
    this.#pending = asked;
    if (now || this.#debounceMs <= 0) queueMicrotask(() => this.#send(asked));
    else this.#timer = setTimeout(() => this.#send(asked), this.#debounceMs);
  }

  /** @param {Asked} asked */
  async #send(asked) {
    if (asked.sent || asked !== this.#pending) return;
    asked.sent = true;
    clearTimeout(this.#timer);
    // Closed, not merely dropped: with no answer to come, a stale list
    // would stay on screen for good.
    if (!this.#isCurrent(asked)) return this.close();
    const { text, cursor, triggerKind, triggerCharacter } = asked;
    const { prefix } = this.#typed();
    const position = byteOffsetToPosition(text, cursor);
    let items = [];
    try {
      const answer = await this.#complete({ text, cursor, position, prefix, triggerKind, triggerCharacter });
      items = Array.isArray(answer) ? answer : (answer?.items ?? []);
    } catch {
      // A service that fails has nothing to offer.
    }
    if (asked !== this.#pending) return;
    if (!this.#isCurrent(asked)) return this.close();
    if (this.#filters) items = items.filter((item) => item.textEdit || startsWith(item, prefix));
    this.#answer(asked, items);
  }

  #answer(asked, items) {
    if (items.length === 0) {
      this.close();
      // A Tab that found nothing is a literal tab, not a swallowed key.
      if (asked.isTab) {
        this.#input.tab();
        this.#editor.render();
      }
      return;
    }
    this.#pending = null;
    this.#listState = asked.state;
    this.#list.show(items, asked);
    if (asked.accepts) this.accept();
    else this.#draw();
  }

  /** Anything but the awaited answer takes back a Tab or `<C-y>` still waiting for it. */
  #takeBackAccept() {
    if (this.#pending === null) return;
    this.#pending.accepts = false;
    this.#pending.isTab = false;
  }

  // -- keys ------------------------------------------------------------

  /** Whether `key` was for the list; null is one that Plain has modifiers for. */
  #onKey(key) {
    if (!this.#input.eligible()) {
      if (this.#isActive) this.close();
      return false;
    }
    const list = this.#list;
    if (key !== "<Tab>" && key !== "<C-y>") this.#takeBackAccept();
    if (list.open || this.#pending !== null) {
      if (isEscape(key) || key === "<C-c>") {
        const consumed = this.#input.escapeConsumes && key === "<Esc>" && list.open;
        this.close();
        return consumed;
      }
      if (key === "<C-e>") {
        this.close();
        return true;
      }
    }
    if (list.open && !list.stale && this.#isCurrent(this.#asked)) return this.#onListKey(key);
    // Plain keeps focus while a visible list refreshes. A fresh item needs
    // another Tab, so an answer the user has not seen cannot be committed.
    if (key === "<Tab>" && list.open && !this.#input.tabRequests) return true;
    const accepts = key === "<C-y>" || (key === "<Tab>" && this.#input.tabRequests);
    if (accepts && this.#awaitsCurrent()) return this.#acceptAwaited(key);
    if (list.open && list.stale) {
      if (key === "<CR>" || MOVES_AWAY.has(key)) {
        this.close();
        return false;
      }
      if (this.#awaitsCurrent() && this.#steerAwaited(key)) return true;
    }
    return this.#onAskingKey(key);
  }

  /** A key while a fresh list is open. */
  #onListKey(key) {
    switch (key) {
      case "<C-n>":
      case "<Down>":
        this.select(1);
        return true;
      case "<C-p>":
      case "<Up>":
        this.select(-1);
        return true;
      case "<Tab>":
      case "<C-y>":
        this.accept();
        return true;
      case "<CR>":
        if (this.#list.selected >= 0) {
          this.accept();
          return true;
        }
        this.close();
        return false;
      default:
        if (MOVES_AWAY.has(key)) this.close();
        return false;
    }
  }

  /** Tab or `<C-y>` before the answer: it is sent for now, and the item picked or its first accepted. */
  #acceptAwaited(key) {
    const asked = /** @type {Asked} */ (this.#pending);
    if (asked.accepts) {
      // A second Tab stops waiting and is a literal tab. A second <C-y>
      // stops waiting and types nothing, so the unseen item never lands.
      this.close();
      return key === "<C-y>";
    }
    asked.accepts = true;
    if (!this.#list.open && key === "<Tab>") asked.isTab = true;
    this.#send(asked);
    return true;
  }

  /**
   * Whether `key` chose from a list that is being refreshed. The arrows select
   * that far into the fresh list; `<C-n>` and `<C-p>` are its first and last item.
   */
  #steerAwaited(key) {
    const asked = /** @type {Asked} */ (this.#pending);
    if (key === "<Down>" || key === "<Up>") {
      asked.pick = null;
      asked.steps.push(key === "<Down>" ? 1 : -1);
    } else if (key === "<C-n>" || key === "<C-p>") {
      asked.steps = [];
      asked.pick = key === "<C-n>" ? "first" : "last";
    } else return false;
    this.#send(asked);
    return true;
  }

  /** A key that asks for a list. */
  #onAskingKey(key) {
    if (key === "<C-n>" || key === "<C-p>") {
      this.#request({ pick: key === "<C-n>" ? "first" : "last", now: true });
      return true;
    }
    if (key !== "<Tab>" || !this.#input.tabRequests || !/\S$/.test(this.#typed().before)) return false;
    this.#request({ pick: "first", now: true, isTab: true });
    return true;
  }

  // -- the editor's news -------------------------------------------------

  #onEdit(text, edits, context) {
    const { origin } = context;
    const refreshes = this.#input.refreshes(origin);
    const state = this.#input.state();
    if (!this.#input.isCurrentEdit(context) || (!refreshes && state !== null)) {
      // Plain host changes have already invalidated the old popup. A
      // request started after the last mutation can survive this report.
      if (this.#asked.state !== state || !this.#isCurrent(this.#asked)) this.close();
      else if (this.#listState !== state) this.#hideList();
      return;
    }
    if (text !== this.#editor.text()) return;
    if (origin === "completion" && this.#isCurrent(this.#asked)) return;
    if (edits === null || !refreshes || !this.#input.eligible()) return this.close();
    this.#onTyped();
  }

  /** Ask again after typing, and until the answer comes offer nothing that no longer fits. */
  #onTyped() {
    const { prefix, last } = this.#typed();
    const isTrigger = this.#triggers.has(last);
    if (!isTrigger && prefix.length < this.#minPrefix) return this.close();
    if (this.#list.open && !this.#filters) {
      // The host filters, so what is up stays until it has answered, rather
      // than closing and opening at every key.
      this.#list.markStale();
      this.#popup.markStale();
    } else if (this.#list.open) this.#narrow(isTrigger ? "" : prefix);
    if (isTrigger) this.#request({ triggerKind: TRIGGER_CHARACTER, triggerCharacter: last });
    else this.#request({});
  }

  /** Keep the items `prefix` could still become; a trigger character leaves no prefix, and none. */
  #narrow(prefix) {
    if (prefix === "") return this.#hideList();
    this.#list.narrow(prefix);
    if (!this.#list.open) return this.close();
    this.#listState = this.#input.state();
    this.#draw();
  }

  #onRender() {
    if (!this.#list.open && this.#pending === null) return;
    // A host's jumpTo moves the caret with no key and no edit. (A changed
    // text is an edit drawn before its `onEdit`, which deals with it.)
    const { text, cursor } = this.#asked;
    const moved = this.#editor.cursor !== cursor && this.#editor.text() === text;
    if (moved || !this.#input.eligible()) this.close();
    else this.#place();
  }
}
