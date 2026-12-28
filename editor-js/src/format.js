// Running a host's formatter while its user goes on typing.

import { editsBetween } from "@dbalmain/vici";
import { Requests, applyAnswer } from "./requests.js";

export class Formatting {
  #editor;
  #requests;
  /**
   * Tells whether what a command asked for is still wanted, until it is answered.
   * @type {(() => boolean)|null}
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
    if (quiet && this.#commanded?.()) return;
    const editor = this.#editor;
    const { format } = editor;
    if (format === null) {
      if (!quiet) this.#say("no formatter attached");
      return;
    }
    const failed = write ? "not written" : "not formatted";
    const request = this.#requests.start();
    const current = () => request.current() && editor.format === format;
    /** @type {{ edits?: readonly import("../types/index.d.ts").ByteEdit[], note?: string, wrong?: string }} */
    let answer = {};
    this.#commanded = quiet ? null : current;
    try {
      if (!quiet) this.#say("formatting…");
      // A host can draw things of its own, and change the text as it does.
      if (current()) answer = await asked(format, request.text);
    } finally {
      if (this.#commanded === current) this.#commanded = null;
    }
    if (!request.newest()) return;
    const moved = () => `${failed}: the ${editor.format === format ? "buffer" : "formatter"} changed while formatting`;
    if (!current()) {
      if (!quiet) this.#say(moved());
      return;
    }
    if (answer.edits === undefined) {
      this.#say(`${failed}: ${answer.wrong}`);
      return;
    }
    const { edits, note } = answer;
    if (!quiet) editor.message = "";
    try {
      let wrong = null;
      let after = request.text;
      // What it comes to is read before the host's hooks can change it.
      editor.batch(() => {
        wrong = applyAnswer(editor, edits);
        after = editor.text();
      });
      if (wrong !== null) {
        editor.message = `${failed}: ${wrong}`;
        return;
      }
      if (editor.text() !== after) {
        if (!quiet) editor.message = moved();
        return;
      }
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

/** What a formatter makes of `text`, or what went wrong with it. */
async function asked(format, text) {
  try {
    const result = await format(text);
    const answer = typeof result === "string" ? { text: result } : result;
    return { edits: answer.edits ?? editsBetween(text, answer.text), note: answer.message };
  } catch (error) {
    return { wrong: String(error?.message ?? error) };
  }
}
