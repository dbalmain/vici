// Running a host's formatter while its user goes on typing.

import { editsBetween } from "@dbalmain/vici";
import { Requests, applyAnswer } from "./requests.js";

export class Formatting {
  #editor;
  #requests;
  #whenTold;
  /**
   * What is asked for but hasn't begun.
   * @type {{ quiet: boolean }|null}
   */
  #waiting = null;

  /**
   * @param {import("./editor.js").VimEditor} editor
   * @param {(run: () => void) => void} whenTold runs `run` once the editor's hooks know of every edit
   */
  constructor(editor, whenTold) {
    this.#editor = editor;
    this.#whenTold = whenTold;
    this.#requests = new Requests(editor);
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
   *
   * A hook may ask for one while others have yet to hear of an edit. It starts
   * once they have, since the formatter may be a server that one of them
   * keeps up to date. The newest to ask has its turn, but a quiet one leaves
   * it to a command, and is dropped if the mode has changed by then.
   * @param {{ write?: boolean, quiet?: boolean }} [asked]
   * @returns {Promise<void>}
   */
  async run({ write = false, quiet = false } = {}) {
    const waiting = this.#waiting;
    if (quiet && waiting !== null && !waiting.quiet) return;
    const { mode } = this.#editor;
    const mine = { quiet };
    this.#waiting = mine;
    await new Promise((resolve, reject) => {
      this.#whenTold(() => {
        const wanted = this.#waiting === mine && !(quiet && this.#editor.mode !== mode);
        if (this.#waiting === mine) this.#waiting = null;
        if (wanted) this.#start(write, quiet).then(resolve, reject);
        else resolve(undefined);
      });
    });
  }

  async #start(write, quiet) {
    const editor = this.#editor;
    const { format } = editor;
    if (format === null) {
      if (!quiet) this.#say("no formatter attached");
      return;
    }
    const failed = write ? "not written" : "not formatted";
    const request = this.#requests.start();
    if (!quiet) this.#say("formatting…");
    if (!request.newest()) return;
    let edits;
    let note;
    try {
      const result = await format(request.text);
      const answer = typeof result === "string" ? { text: result } : result;
      edits = answer.edits ?? editsBetween(request.text, answer.text);
      note = answer.message;
    } catch (error) {
      const wanted = quiet ? request.current() && editor.format === format : request.newest();
      if (wanted) this.#say(`${failed}: ${error?.message ?? error}`);
      return;
    }
    if (!request.newest()) return;
    if (!request.current() || editor.format !== format) {
      if (!quiet) this.#say(`${failed}: the ${request.current() ? "formatter" : "buffer"} changed while formatting`);
      return;
    }
    if (!quiet) editor.message = "";
    try {
      const wrong = applyAnswer(editor, edits);
      if (wrong !== null) {
        editor.message = `${failed}: ${wrong}`;
        return;
      }
      const after = editor.text();
      const same = after === request.text;
      const status = write ? `written${same ? " (no change)" : ""}` : same ? "already formatted" : "formatted";
      if (!quiet) editor.message = note ? `${status} -- ${note}` : status;
      if (write && !editor.destroyed) editor.options.onWrite?.(after);
    } finally {
      editor.render();
    }
  }

  #say(message) {
    this.#editor.message = message;
    this.#editor.render();
  }
}
