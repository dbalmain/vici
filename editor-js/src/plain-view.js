// The browser's side of vici's Plain interpreter, which types as a text field
// does: its pointer, its clipboard, its native selection, and the state a
// completion popup needs to know that its answer is still about this caret.
//
// `VimEditor` makes one when it is given a Plain; vi has `vi-view.js`.

import { PAGE_DOWN, PAGE_UP } from "@dbalmain/vici";
import { byteAtDomPoint, byteAtPoint, clientRect, isFocused, nativeSelection } from "./dom-text.js";
import { insertionCaret } from "./draw.js";
import { plainInputKeyOf, unixLines } from "./host.js";
import { extraRows, gather } from "./key-help.js";

const IDLE_MS = 500;

/** The browser's editing commands, as Plain's. */
const NATIVE_EDIT = Object.freeze({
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

const COMPLETION_KEYS = new Map([
  ["Tab", "<Tab>"], ["Enter", "<CR>"], ["Esc", "<Esc>"],
  ["Up", "<Up>"], ["Down", "<Down>"],
  ["Left", "<Left>"], ["Right", "<Right>"], ["Home", "<Home>"], ["End", "<End>"],
]);

/** @typedef {import("./editor.js").Input} Input */

/** @implements {Input} */
export class PlainView {
  /** Its caret sits between characters. */
  covers = false;
  mode = "plain";
  needsEscape = false;
  #owner;
  #reports;
  #shift;
  #clicked;
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  #idleTimer;
  /** @type {(() => void)|null} */
  #endDrag = null;
  /** @type {{ x: number, y: number, extend: boolean }|null} */
  #preeditPress = null;
  #completionKeys = new Set();
  #completionInvalidators = new Set();
  // Identity changes on edits and moves, even if the text and caret return
  // to where they started. Completion uses it to order reentrant work.
  /** @type {{ cursor: number, anchor: number|null }|null} */
  #state = null;
  /**
   * The edit being reported, and the state it left.
   * @type {{ context: object, state: object }|null}
   */
  #reported = null;

  /**
   * @param {import("./editor.js").VimEditor} owner
   * @param {import("./editor.js").Doors} doors
   */
  constructor(owner, { reports, shift, clicked }) {
    this.#owner = owner;
    this.#reports = reports;
    this.#shift = shift;
    this.#clicked = clicked;
  }

  get #core() {
    return this.#owner.editor;
  }

  /** Stop what goes on without the view: a drag, and the wait for typing to stop. */
  destroy() {
    this.#ignoreNativeSelection();
    this.#endDrag?.();
    clearTimeout(this.#idleTimer);
  }

  // -- vi's keys, which Plain has none of -------------------------------

  handle() {}

  /** @returns {never} */
  bind() {
    throw new TypeError("Plain input has no keymap to bind keys in");
  }

  keysAfter() {
    return [];
  }

  /** @type {Input["keyList"]} */
  keyList(extra) {
    return ["Keys", gather(extraRows(extra), [])];
  }

  status() {
    return { mode: "", line: "", pending: "" };
  }

  // -- typing ----------------------------------------------------------

  /** Run a Plain operation: `performPlain`, or a key it claims. */
  #run(run, origin = "host") {
    const owner = this.#owner;
    owner.message = "";
    owner.applySyntax();
    const before = this.#reports.before();
    const position = this.#position();
    const edits = [];
    for (const effect of run()) {
      if (effect.type === "edit") {
        this.#shift(effect.edit);
        edits.push(effect.edit);
      } else if (effect.type === "scroll" && (effect.scroll === PAGE_UP || effect.scroll === PAGE_DOWN)) {
        // Match the core's two-row overlap before render reveals the caret.
        const rows = Math.max(this.#core.surface.viewport.height - 2, 1);
        const direction = effect.scroll === PAGE_UP ? -1 : 1;
        owner.view.scrollTop += direction * rows * this.#lineHeight();
      }
    }
    this.#watchIdle(edits.length > 0);
    this.#report(edits, before, origin, position);
  }

  /** End the undo group typing has open once it stops for a while. */
  #watchIdle(edited) {
    const group = this.#core.undoGroupId;
    if (group === null || edited) {
      if (this.#idleTimer !== undefined) clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    }
    if (group === null || !edited) return;
    const timer = setTimeout(() => {
      if (this.#idleTimer !== timer) return;
      this.#idleTimer = undefined;
      this.#core.breakPlainIdleGroup(group);
    }, IDLE_MS);
    this.#idleTimer = timer;
  }

  /** Report what an operation did: edits, or only a move from `position`. */
  #report(edits, before, origin, position) {
    if (edits.length === 0) this.#moved(position);
    else this.#reports.after(edits, before, origin);
  }

  #perform(op, origin) {
    this.#run(() => this.#core.performPlain(op), origin);
  }

  /** Type `text` over a selection of the browser's or its own. */
  type(text) {
    const selected = this.#takeNativeSelection();
    if (!text) return selected;
    this.#perform({ op: "insertText", text: unixLines(text) }, "typed");
    return true;
  }

  compose(text) {
    this.#commit(text, "typed");
  }

  takesPaste = true;

  paste(text) {
    // Without text there is no edit, but a paste still ends typing.
    if (text === "") return this.#breakGroup();
    // It took the place of a composition, and of a press made during one.
    this.#preeditPress = null;
    this.#takeNativeSelection();
    this.#commit(text, "host");
  }

  /** Put in text that arrived whole. */
  #commit(text, origin) {
    if (text) this.#perform({ op: "commitText", text: unixLines(text) }, origin);
  }

  /** End the open undo group, as an operation that changes nothing does. */
  #breakGroup() {
    this.#core.performPlain({ op: "breakGroup" });
  }

  /** Run one of the browser's own editing commands, from its `inputType`. */
  runNative(inputType) {
    const op = NATIVE_EDIT[inputType];
    if (op === undefined) return false;
    this.#takeNativeSelection();
    this.#perform({ op }, op === "undo" || op === "redo" ? "host" : "typed");
    return true;
  }

  onKeyDown(event) {
    const input = plainInputKeyOf(event);
    if (input === null) return;
    const selected = this.#takeNativeSelection();
    for (const handle of this.#completionKeys) {
      if (handle(input)) {
        event.preventDefault();
        return;
      }
    }
    if (!this.#core.claimsPlainKey(input)) {
      if (selected) this.#owner.render();
      return;
    }
    event.preventDefault();
    if (input.key === "PageUp" || input.key === "PageDown") this.#measureViewport();
    const typing = input.key === "Enter" || input.key === "Backspace" || input.key === "Delete"
      || (!input.ctrl && !input.meta && [...input.key].length === 1);
    this.#run(() => this.#core.handleInput(input), typing ? "typed" : "host");
    this.#owner.render();
  }

  #lineHeight() {
    const style = getComputedStyle(this.#owner.code);
    return Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.2;
  }

  #measureViewport() {
    const { view } = this.#owner;
    const lineHeight = this.#lineHeight();
    const style = getComputedStyle(view);
    const height = view.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
    this.#core.setViewport({
      topRow: Math.floor(view.scrollTop / lineHeight),
      height: Math.max(1, Math.floor(height / lineHeight)),
    });
  }

  // -- the view --------------------------------------------------------

  #onNativeSelection = () => {
    // A view taken out of the page is not told that it lost the focus.
    if (!this.#owner.view.isConnected) this.#ignoreNativeSelection();
    else if (this.#takeNativeSelection()) this.#owner.render();
  };

  #ignoreNativeSelection() {
    this.#owner.view.ownerDocument.removeEventListener("selectionchange", this.#onNativeSelection);
  }

  /** Listen for what only Plain takes from the browser. */
  attach() {
    const { view } = this.#owner;
    view.addEventListener("mousedown", (event) => this.#pointerDown(event));
    view.addEventListener("focus", () => {
      this.#placeNativeCaret();
      view.ownerDocument.addEventListener("selectionchange", this.#onNativeSelection);
    });
    view.addEventListener("blur", () => {
      this.#ignoreNativeSelection();
      this.#endDrag?.();
      this.#preeditPress = null;
    });
    view.addEventListener("compositionstart", () => this.#endDrag?.());
    this.#attachClipboard();
  }

  selection() {
    return this.#core.plainSelection();
  }

  caret() {
    return insertionCaret();
  }

  /** Finish a draw: what the browser needs to see where the caret is. */
  drawn(text) {
    // A contenteditable with only an empty caret span has no native text
    // insertion point. A break gives the empty buffer one without text.
    // A final line break makes no line box of its own inside `pre`, so the
    // trailing row would show only while the caret is on it; a break keeps
    // it.
    if (text === "" || text.endsWith("\n")) this.#owner.code.append(document.createElement("br"));
    this.#placeNativeCaret();
  }

  #placeNativeCaret() {
    const { view, cursorEl } = this.#owner;
    if (!isFocused(view) || !cursorEl) return;
    // IMEs need a DOM insertion point. The buffer still owns the selection,
    // so give the browser only a collapsed range at the drawn caret.
    const range = view.ownerDocument.createRange();
    range.setStartBefore(cursorEl);
    range.collapse(true);
    const selection = nativeSelection(view);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  #nativeRange() {
    const owner = this.#owner;
    if (owner.composing || !isFocused(owner.view)) return null;
    const selection = nativeSelection(owner.view);
    if (selection === null || selection.isCollapsed ||
        !owner.view.contains(selection.anchorNode) || !owner.view.contains(selection.focusNode)) return null;
    return [byteAtDomPoint(owner, selection.anchorNode, selection.anchorOffset),
      byteAtDomPoint(owner, selection.focusNode, selection.focusOffset)];
  }

  /**
   * A browser command such as Select All can create a native range between
   * redraws. Take its direction from the DOM and give ownership back to Plain.
   */
  #takeNativeSelection() {
    const range = this.#nativeRange();
    if (range === null) return false;
    this.select(...range);
    return true;
  }

  /** The edit a spelling correction asks for, to run now or when it arrives. */
  correction(event) {
    const owner = this.#owner;
    const transfer = event.dataTransfer;
    const text = transfer?.types.includes("text/plain") ? transfer.getData("text/plain") : event.data;
    if (text === null) return null;
    const ranges = event.getTargetRanges?.() ?? [];
    let target;
    if (ranges.length === 0) target = this.#nativeRange();
    else {
      const [{ startContainer, startOffset, endContainer, endOffset }] = ranges;
      if (ranges.length !== 1 || !owner.view.contains(startContainer) || !owner.view.contains(endContainer)) return null;
      target = [byteAtDomPoint(owner, startContainer, startOffset), byteAtDomPoint(owner, endContainer, endOffset)];
    }
    // Some engines report a noncancelable beforeinput for a correction. Save
    // its target from the intact DOM and commit when the native input arrives.
    return () => {
      if (target !== null) this.select(...target);
      if (text === "") this.#perform({ op: "cut" });
      else this.#commit(text, "host");
    };
  }

  #attachClipboard() {
    const owner = this.#owner;
    const { view } = owner;
    // Chromium asks whether a page handles these commands when it builds
    // its editing menu. The collapsed native caret alone disables both.
    const enable = (event) => {
      if (!owner.composing && this.#core.plainSelection() !== null) event.preventDefault();
    };
    view.addEventListener("beforecopy", enable);
    view.addEventListener("beforecut", enable);
    // With nothing selected, a text field leaves the clipboard alone. A
    // cancelled copy with no data would empty it instead.
    const copy = (event) => {
      const selection = this.#core.plainSelection();
      if (selection === null) return false;
      event.preventDefault();
      if (event.clipboardData === null) return false;
      event.clipboardData.setData("text/plain", this.#core.buffer.textIn(...selection));
      return true;
    };
    view.addEventListener("copy", (event) => {
      const selected = this.#takeNativeSelection();
      copy(event);
      if (selected) owner.render();
    });
    view.addEventListener("cut", (event) => {
      if (owner.composing) {
        event.preventDefault();
        return;
      }
      const selected = this.#takeNativeSelection();
      if (this.#core.plainSelection() === null) {
        this.#breakGroup();
        if (selected) owner.render();
        return;
      }
      if (!copy(event)) {
        if (selected) owner.render();
        return;
      }
      this.#perform({ op: "cut" });
      owner.render();
    });
  }

  // -- the pointer -----------------------------------------------------

  /** Take the pointer's press during a composition once its preedit is gone. */
  afterPreedit() {
    const press = this.#preeditPress;
    this.#preeditPress = null;
    if (press !== null && isFocused(this.#owner.view)) this.#selectPoint(press.x, press.y, press.extend);
  }

  /**
   * Plain takes the pointer the way a text field does: a press places the
   * caret, Shift extends from the selection's fixed end, and a drag selects.
   * The browser's own selection is cancelled, so the only selection on
   * screen is the one copy, cut and typing act on, and the native insertion
   * point an IME uses stays at Plain's caret.
   */
  #pointerDown(event) {
    const { view, composing } = this.#owner;
    const { clientX: x, clientY: y, shiftKey: extend } = event;
    const viewport = clientRect(this.#owner.view);
    if (x < viewport.left || x >= viewport.right || y < viewport.top || y >= viewport.bottom) return;
    event.preventDefault();
    view.focus({ preventScroll: true });
    if (event.button !== 0) return;
    if (composing) {
      this.#preeditPress = { x, y, extend };
      return;
    }
    const anchor = this.#selectPoint(x, y, extend);
    if (anchor === null || !isFocused(view)) return;

    const doc = view.ownerDocument;
    const listeners = new AbortController();
    const capture = { signal: listeners.signal, capture: true };
    const stop = () => {
      listeners.abort();
      this.#endDrag = null;
    };
    this.#endDrag = stop;
    doc.addEventListener("mousemove", (move) => {
      if ((move.buttons & 1) === 0 || !view.isConnected) return stop();
      this.#dragTo(anchor, move.clientX, move.clientY);
    }, capture);
    doc.addEventListener("mouseup", (up) => {
      if (up.button !== 0) return;
      stop();
      // The browser reports no click: drawing after the press removed what was
      // pressed. A drag that selected isn't one.
      if (this.#core.plainSelection() === null) this.#clicked(up);
    }, capture);
    // A new primary press also ends a gesture whose release was outside
    // this document, before the new press reaches the view or another host.
    doc.addEventListener("mousedown", (down) => {
      if (down.button === 0) stop();
    }, capture);
    doc.defaultView.addEventListener("blur", stop, { signal: listeners.signal });
  }

  #selectPoint(x, y, extend) {
    const at = byteAtPoint(this.#owner, x, y);
    if (at === null) return null;
    const anchor = extend ? (this.#core.plainAnchor() ?? this.#core.cursor) : at;
    this.select(anchor, at);
    this.#owner.render();
    return anchor;
  }

  // -- edits and moves by the host ---------------------------------------

  /** Core's range mapping carries both of the selection's endpoints. */
  applyEdits(edits, options) {
    const before = this.#reports.before();
    const position = this.#position();
    const applied = this.#core.applyEdits(edits, options).map(({ edit }) => edit);
    for (const edit of applied) this.#shift(edit);
    this.#report(applied, before, "host", position);
    return applied;
  }

  setText(text) {
    this.#core.setText(text);
    this.#invalidate();
    this.#reports.replaced();
  }

  jumpTo(offset) {
    const position = this.#position();
    this.#core.jumpTo(offset);
    this.#moved(position);
  }

  select(anchor, cursor) {
    this.#perform({ op: "select", anchor, cursor });
  }

  #dragTo(anchor, pointerX, pointerY) {
    // Outside the view, hit-test its visible edge. Status text and siblings
    // in DOM order say nothing about which buffer row the pointer is beside.
    const { left, top, right, bottom } = clientRect(this.#owner.view);
    const at = byteAtPoint(
      this.#owner,
      Math.max(left, Math.min(pointerX, right - 1)),
      Math.max(top, Math.min(pointerY, bottom - 1)),
    );
    if (at === null) return;
    this.select(anchor, at);
    this.#owner.draw(false);
  }

  // -- what completion asks --------------------------------------------

  /** Where the caret and the selection's fixed end are. */
  #position() {
    const { cursor, surface } = this.#core;
    return { cursor, anchor: surface.anchor };
  }

  #movedFrom({ cursor, anchor }) {
    const now = this.#position();
    return cursor !== now.cursor || anchor !== now.anchor;
  }

  /** The caret may have moved from `position` without an edit. */
  #moved(position) {
    if (!this.#movedFrom(position)) return;
    this.#invalidate();
    this.#reports.moved();
  }

  /** The text was edited by `origin`. */
  edited(origin) {
    if (origin === "typed") this.#state = null;
    else this.#invalidate();
  }

  #invalidate() {
    this.#state = null;
    // Cancel at the mutation. A batch can restore the original buffer and
    // skip onEdit, and a caller can try to accept before the next redraw.
    for (const invalidate of this.#completionInvalidators) invalidate();
  }

  #currentState() {
    if (this.#state === null || this.#movedFrom(this.#state)) this.#state = this.#position();
    return this.#state;
  }

  /** Run `run`, which tells hooks of the edit `context` is for. */
  reporting(context, run) {
    this.#reported = { context, state: this.#currentState() };
    try {
      run();
    } finally {
      this.#reported = null;
    }
  }

  completionInput() {
    const state = () => this.#currentState();
    const hook = (set, value) => {
      set.add(value);
      return () => set.delete(value);
    };
    return {
      eligible: () => !this.#owner.composing && this.#core.plainSelection() === null && this.#nativeRange() === null,
      state,
      tabRequests: false,
      escapeConsumes: true,
      refreshes: (origin) => origin === "typed",
      isCurrentEdit: (context) => this.#reported !== null && this.#reported.context === context && this.#reported.state === state(),
      hookKey: (onKey) => hook(this.#completionKeys, ({ key, ctrl, shift, alt, meta }) =>
        onKey(ctrl || shift || alt || meta ? null : COMPLETION_KEYS.get(key) ?? null)),
      hookHostMutation: (invalidate) => hook(this.#completionInvalidators, invalidate),
      apply: (from, to, text) => this.#owner.replaceRange(from, to, text),
    };
  }
}
