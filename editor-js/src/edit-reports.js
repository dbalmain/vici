// When the edits made to a buffer are told to the host: once for each change,
// once for a whole batch, and not at all when the text comes back the same.

/** @typedef {{ before: string, edits: object[], origin: string|null }} Batch */

export class EditReports {
  #text;
  #edited;
  #report;
  /**
   * The open batch: its text before, its edits so far, and what made them.
   * @type {Batch|null}
   */
  #batch = null;
  /**
   * What makes the edits at the moment, when that isn't what the caller says.
   * @type {string|null}
   */
  #origin = null;

  /**
   * @param {object} owner
   * @param {() => string} owner.text the buffer's text
   * @param {(origin: string) => void} owner.edited an edit was made, to report now or later
   * @param {(edits: object[]|null, origin: string) => void} owner.report tell the host; null for a whole new text
   */
  constructor({ text, edited, report }) {
    this.#text = text;
    this.#edited = edited;
    this.#report = report;
  }

  /**
   * The text before an edit, to give to `after`. Null inside a batch, which
   * compares once at its end: making the whole text for every key of a large
   * paste is quadratic in its length.
   */
  before() {
    return this.#batch === null ? this.#text() : null;
  }

  /** Report `edits`, unless there are none or they left the text unchanged. */
  after(edits, before, origin) {
    if (edits.length === 0) return;
    const from = this.#origin ?? origin;
    this.#edited(from);
    const batch = this.#batch;
    if (batch !== null) {
      // One by one: a host batch can hold more edits than `push` takes arguments.
      for (const edit of edits) batch.edits.push(edit);
      batch.origin = batch.origin === null || batch.origin === from ? from : "host";
    } else if (this.#text() !== before) this.#report(edits, from);
  }

  /** Run `run`, whose edits are all `origin`'s. */
  as(origin, run) {
    const previous = this.#origin;
    this.#origin = origin;
    try {
      return run();
    } finally {
      this.#origin = previous;
    }
  }

  /**
   * Run `run` as one edit. Batches nest, and only the outermost reports.
   * @template T
   * @param {() => T} run
   * @returns {T}
   */
  batch(run) {
    if (this.#batch !== null) return run();
    this.#batch = { before: this.#text(), edits: [], origin: null };
    try {
      return run();
    } finally {
      // `replaced` may have put another in the first one's place.
      const { before, edits, origin } = /** @type {Batch} */ (this.#batch);
      this.#batch = null;
      if (origin !== null && this.#text() !== before) this.#report(edits, origin);
    }
  }

  /** The caret moved between a batch's edits, so they are no longer one stretch of typing. */
  moved() {
    if (this.#batch !== null && this.#batch.origin !== null) this.#batch.origin = "host";
  }

  /**
   * Report that the whole buffer was replaced. An open batch's edits so far are
   * about a text that is gone.
   */
  replaced() {
    if (this.#batch !== null) this.#batch = { before: this.#text(), edits: [], origin: null };
    this.#report(null, "host");
  }
}
