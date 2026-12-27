// The view is editable to the page, so that keyboard extensions, IMEs and the
// browser's menus treat it as a place to type, but the browser must not edit
// it: what it would write goes to the interpreter, and the view is redrawn from
// the buffer.

import { EDITABLE } from "./host.js";

/**
 * Cancels the browser's own edits. Text it commits, corrections, commands such
 * as undo from a menu, and plain-text pastes go to `input` instead. The browser
 * draws a live IME preedit, and the editor redraws from the buffer when it ends
 * or after an edit that couldn't be cancelled.
 *
 * See `EDITABLE` in `host.js` for why the view is editable at all, and for why
 * not a hidden textarea.
 */
export class NativeEdits {
  /** Whether an IME composition is open, so the browser owns what it has drawn. */
  composing = false;
  /** Whether that composition's text is already in the buffer. */
  #committed = false;
  /** A correction that couldn't be cancelled, to make once the browser has. */
  /** @type {(() => void)|null} */
  #correction = null;
  #owner;
  #input;

  /**
   * @param {import("./editor.js").VimEditor} owner
   * @param {import("./editor.js").Input} input
   */
  constructor(owner, input) {
    this.#owner = owner;
    this.#input = input;
  }

  attach() {
    const { view } = this.#owner;
    for (const [name, value] of Object.entries(EDITABLE)) view.setAttribute(name, value);
    view.addEventListener("beforeinput", (event) => this.#beforeInput(event));
    view.addEventListener("input", (event) => this.#afterInput(event));
    view.addEventListener("paste", (event) => this.#paste(event));
    view.addEventListener("drop", (event) => event.preventDefault());
    view.addEventListener("compositionstart", () => {
      this.#input.endDrag();
      this.composing = true;
      this.#committed = false;
    });
    view.addEventListener("compositionend", (event) => {
      this.composing = false;
      if (!this.#committed) this.#input.compose(event.data);
      this.#committed = false;
      this.#redraw();
    });
  }

  /**
   * A key outside any composition while one is still marked live: the IME
   * was cancelled with neither compositionend nor a final insertText
   * (Chromium, native selection on the view). Drop the abandoned preedit,
   * or the guard in `render` would hide every later edit (Astra review).
   *
   * Now, not after the key: a modifier or a browser shortcut draws nothing,
   * and the preedit would stay on screen and in a native copy.
   */
  dropAbandoned(event) {
    if (!this.composing || event.isComposing || event.keyCode === 229) return;
    this.composing = false;
    this.#committed = false;
    this.#redraw();
  }

  /** Redraw over what is left of a composition's preedit. */
  #redraw() {
    this.#owner.forgetView();
    this.#owner.render();
    // Hit-test the redrawn buffer once the browser's preedit is gone.
    this.#input.afterPreedit();
  }

  #beforeInput(event) {
    this.#correction = null;
    if (event.defaultPrevented) return;
    event.preventDefault();
    const { inputType } = event;
    if (inputType === "insertReplacementText" && !event.isComposing && !this.composing) {
      const correct = this.#input.correction(event);
      if (!event.cancelable) this.#correction = correct;
      else if (correct !== null) {
        correct();
        this.#owner.render();
      }
      return;
    }
    if (!event.cancelable || event.isComposing) return;
    if (inputType !== "insertText") {
      if (!this.composing) this.#input.runNative(inputType);
      return;
    }
    // Chromium can end a composition with a plain insertText and no
    // compositionend, when the native selection sits on the view itself
    // rather than in its text. Then this is the commit: take it, and let a
    // late compositionend know it has nothing left to add.
    // Redraw even when the mode refuses the text (normal mode): the
    // browser's preedit is still on screen and only a redraw removes it.
    if (this.composing) {
      this.composing = false;
      this.#committed = true;
      this.#input.compose(event.data);
      this.#redraw();
      return;
    }
    const selected = this.#input.takeNativeSelection();
    if (this.#input.type(event.data) || selected) this.#owner.render();
  }

  #afterInput(event) {
    const correct = this.#correction;
    this.#correction = null;
    if (event.isComposing) return;
    if (event.inputType === "insertReplacementText") correct?.();
    this.#owner.forgetView();
    this.#owner.render();
  }

  /** Give the interpreter a paste's plain text, if it can take one now. An image has none. */
  #paste(event) {
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!this.#input.takesPaste(text)) return;
    if (this.composing) {
      // The paste replaces the preedit, which the redraw below takes off the
      // screen. Marked committed, so that a compositionend still to come
      // cannot add it after the pasted text.
      this.composing = false;
      this.#committed = true;
      this.#input.forgetPress();
      this.#owner.forgetView();
    }
    this.#owner.message = "";
    this.#input.paste(text);
    this.#owner.render();
  }
}
