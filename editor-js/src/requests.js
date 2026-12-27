// Asking a service about the text while the user keeps typing in it.

import { EditError } from "@dbalmain/vici";

/**
 * Tells whether a service's answer is still wanted. It isn't once the text or
 * the mode has moved on, since its edits describe a buffer that is gone, while
 * a composition owns the screen, once something newer was asked, or once the
 * editor is destroyed.
 */
export class Requests {
  #editor;
  #last = 0;

  constructor(editor) {
    this.#editor = editor;
  }

  /** Note what is asked about, making every earlier request old. */
  start() {
    const editor = this.#editor;
    const number = ++this.#last;
    const text = editor.text();
    const { mode } = editor;
    const newest = () => number === this.#last && !editor.destroyed;
    const unmoved = () => !editor.composing && editor.text() === text && editor.mode === mode;
    return { text, newest, current: () => newest() && unmoved() };
  }

  /** Want no answer that is still to come. */
  cancel() {
    this.#last += 1;
  }
}

/**
 * Apply a service's edits, which may not fit the text. Returns what is wrong
 * with them, or null when they were applied. An error of a host's own hook is
 * thrown on.
 */
export function applyAnswer(editor, edits) {
  try {
    editor.applyEdits(edits);
    return null;
  } catch (error) {
    if (!(error instanceof EditError)) throw error;
    return error.message;
  }
}
