// What the browser's clipboard takes from vi, and where a paste goes.

import { VISUAL_LINE } from "@dbalmain/vici";
import { nativeSelection } from "./dom-text.js";

/**
 * vi's visual selection as drawn. A linewise range holding the last row
 * starts at the line ending before it, which is what `d` must remove; that
 * line is not selected, so the drawing starts on the next row.
 */
export function visualSelection(core) {
  const selection = core.selection();
  if (selection === null || core.mode !== VISUAL_LINE) return selection;
  const [start, end] = selection;
  const { buffer } = core;
  const row = buffer.rowOf(start);
  return [start === buffer.rowStart(row) ? start : buffer.rowStart(row + 1), end];
}

/**
 * Byte a normal-mode paste inserts at. The caret sits on a character. When
 * that character is the last one on its line, insert after it so the next
 * paste appends instead of splitting it. An empty line returns the caret.
 * @param {import("@dbalmain/vici").TextBuffer} buf
 * @param {number} cursor
 */
export function normalPasteAt(buf, cursor) {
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
    const cp = /** @type {number} */ (text.codePointAt(i));
    byte += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    i += cp > 0xffff ? 2 : 1;
  }
  return cursor === byte ? end : cursor;
}

export class ViClipboard {
  #core;
  #view;
  /**
   * What `put` is copying, for the `copy` event it causes.
   * @type {string|null}
   */
  #putting = null;

  constructor(core, view) {
    this.#core = core;
    this.#view = view;
    const refuse = (event) => event.preventDefault();
    view.addEventListener("cut", refuse);
    view.addEventListener("beforecopy", (event) => {
      if (this.#text() !== null) refuse(event);
    });
    view.addEventListener("copy", (event) => {
      const text = this.#text();
      if (text === null || event.clipboardData === null) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", text);
    });
  }

  /** Whether the browser has something of ours to copy: vi's selection, or the mouse's. */
  get copies() {
    return this.#text() !== null || nativeSelection(this.#view)?.isCollapsed === false;
  }

  /** What a browser copy takes from vi: a yank on its way out, or the visual selection. */
  #text() {
    if (this.#putting !== null) return this.#putting;
    const selection = visualSelection(this.#core);
    if (selection === null) return null;
    const text = this.#core.buffer.textIn(...selection);
    return this.#core.mode === VISUAL_LINE && !text.endsWith("\n") ? `${text}\n` : text;
  }

  /**
   * Put yanked text on the system clipboard. The copy command comes first: it
   * is done when the key is, and works on a page served over plain http, which
   * has no `navigator.clipboard`. A refusal by both is not reported, as the
   * register has the text either way.
   */
  put(text) {
    const doc = this.#view.ownerDocument;
    this.#putting = text;
    let copied = false;
    try {
      copied = doc.execCommand("copy");
    } finally {
      this.#putting = null;
    }
    if (!copied) doc.defaultView?.navigator.clipboard?.writeText(text).catch(() => {});
  }
}
