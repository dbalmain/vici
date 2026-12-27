// vici's modes as this package names them, and the reports of one changing.

import { INSERT, NORMAL, REPLACE, VISUAL, VISUAL_LINE } from "@dbalmain/vici";

/**
 * vici's mode constants as the public names `VimEditor#mode` reports.
 * @type {Map<number, string>}
 */
export const MODE_KEY = new Map([
  [NORMAL, "normal"],
  [INSERT, "insert"],
  [REPLACE, "replace"],
  [VISUAL, "visual"],
  [VISUAL_LINE, "visual-line"],
]);

/** @param {number} mode @returns {string} */
export const modeKey = (mode) => MODE_KEY.get(mode) ?? "";

/**
 * What the status line says of each.
 * @type {Map<number, string>}
 */
export const MODE_NAME = new Map([
  [NORMAL, ""],
  [INSERT, "-- INSERT --"],
  [REPLACE, "-- REPLACE --"],
  [VISUAL, "-- VISUAL --"],
  [VISUAL_LINE, "-- VISUAL LINE --"],
]);

/**
 * Reports each change of mode once, in order.
 *
 * A listener may change the mode, or replace the buffer, from inside a report.
 * The report that causes is queued and delivered to every listener after the
 * current one has reached them all. Without the queue, the nested report would
 * reach every listener first, and those after the one that re-entered would get
 * the stale report last and believe the editor was in the wrong mode (review
 * finding 8).
 */
export class ModeReports {
  #last = NORMAL;
  /**
   * Reports not yet delivered to every listener; [0] is being delivered.
   * @type {[mode: string, previous: string][]}
   */
  #queue = [];
  #deliver;

  /** @param {(mode: string, previous: string) => void} deliver */
  constructor(deliver) {
    this.#deliver = deliver;
  }

  /** Report `mode`, unless it is the one last reported. */
  report(mode) {
    if (mode === this.#last) return;
    this.#queue.push([modeKey(mode), modeKey(this.#last)]);
    this.#last = mode;
    if (this.#queue.length > 1) return; // a drain further up the stack delivers it
    try {
      while (this.#queue.length > 0) {
        this.#deliver(...this.#queue[0]);
        this.#queue.shift();
      }
    } finally {
      // A listener threw: drop what is left rather than deliver it after a
      // later report. `#last` is already the editor's mode.
      this.#queue.length = 0;
    }
  }
}
