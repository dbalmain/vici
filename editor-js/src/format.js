// Running a host's formatter while its user goes on typing.

import { editsBetween } from "@dbalmain/vici";
import { Requests, applyAnswer } from "./requests.js";

export class Formatting {
  #editor;
  #requests;
  /**
   * What a command asked for, until it is answered.
   * @type {ReturnType<Requests["start"]>|null}
   */
  #commanded = null;

  /** @param {import("./editor.js").VimEditor} editor */
  constructor(editor) {
    this.#editor = editor;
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
   * says only what went wrong, and it leaves a command still waiting its turn.
   * @param {{ write?: boolean, quiet?: boolean }} [options]
   */
  async run({ write = false, quiet = false } = {}) {
    if (quiet && this.#commanded?.current()) return;
    const editor = this.#editor;
    const { format } = editor;
    if (format === null) {
      if (!quiet) this.#say("no formatter attached");
      return;
    }
    const failed = write ? "not written" : "not formatted";
    const request = this.#requests.start();
    this.#commanded = quiet ? null : request;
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
    } finally {
      if (this.#commanded === request) this.#commanded = null;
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
