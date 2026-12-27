// The line `:` opens: what is typed on it, and the lines run before.

import { keyText } from "@dbalmain/vici";
import { isEscape } from "./host.js";

/** How many lines `<Up>` can bring back. */
const REMEMBERED = 100;

export class ExLine {
  /**
   * What has been typed after the `:`, or null while the line is closed.
   * @type {string|null}
   */
  text = null;
  /**
   * Lines that were run, oldest first, each once.
   * @type {string[]}
   */
  #lines = [];
  /**
   * While `<Up>` walks them: what was typed first, and the index shown.
   * @type {{ typed: string, at: number }|null}
   */
  #recall = null;

  open(text) {
    this.text = text;
    this.#recall = null;
  }

  close() {
    this.open(null);
  }

  /** Type `key`. Returns the line when that ran it, else null. */
  type(key) {
    if (key === "<Up>" || key === "<Down>") {
      this.#walk(key === "<Up>" ? -1 : 1);
      return null;
    }
    this.#recall = null;
    const line = this.text ?? "";
    if (isEscape(key)) this.close();
    else if (key === "<CR>") {
      this.close();
      if (line.trim() !== "") {
        this.#lines = [...this.#lines.filter((old) => old !== line), line].slice(-REMEMBERED);
      }
      return line;
    } else if (key === "<BS>") {
      // By code point: a printable key outside the BMP appends two UTF-16
      // units, and removing one would leave a lone surrogate behind.
      this.text = line === "" ? null : Array.from(line).slice(0, -1).join("");
    } else this.text = line + (keyText(key) ?? "");
    return null;
  }

  /**
   * Show the next remembered line that starts with what was typed before the
   * first `<Up>`, as Vim does. Past the newest is that text again.
   */
  #walk(step) {
    const lines = this.#lines;
    const typed = this.#recall?.typed ?? this.text ?? "";
    let at = (this.#recall?.at ?? lines.length) + step;
    while (at >= 0 && at < lines.length && !lines[at].startsWith(typed)) at += step;
    if (at < 0 || at > lines.length) return;
    this.#recall = { typed, at };
    this.text = lines[at] ?? typed;
  }
}
