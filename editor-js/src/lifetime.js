// What ends when something attached to an editor goes, and in what order.

/**
 * Give each of `items` to `run`. One that throws doesn't keep the rest from
 * their turn: the first error is thrown once all have had it. An item added on
 * the way has one too.
 * @template T
 * @param {Iterable<T>} items
 * @param {(item: T) => void} run
 */
export function runEach(items, run) {
  /** @type {{ error: unknown }|null} */
  let failed = null;
  for (const item of items) {
    try {
      run(item);
    } catch (error) {
      failed ??= { error };
    }
  }
  if (failed !== null) throw failed.error;
}

/**
 * Runs what it is told in order: what one of them adds waits until that one is
 * done, and what an operation adds waits until the operation is.
 */
export class InOrder {
  /** @type {(() => void)[]} */
  #news = [];
  #holds = 0;
  #telling = false;
  #failed;

  /** @param {() => void} [failed] runs before an error of an operation or a report is thrown */
  constructor(failed = () => {}) {
    this.#failed = failed;
  }

  /** @param {() => void} run */
  tell(run) {
    this.#news.push(run);
    this.#finish([() => this.#drain()]);
  }

  /**
   * Run `run`, an operation that is told of as a whole: once it is over, even
   * if it throws.
   * @template T
   * @param {() => T} run
   * @returns {T}
   */
  hold(run) {
    /** @type {T[]} */
    const result = [];
    this.#holds += 1;
    this.#finish([
      () => {
        try {
          result.push(run());
        } finally {
          this.#holds -= 1;
        }
      },
      () => this.#drain(),
    ]);
    return result[0];
  }

  /** @param {(() => void)[]} steps */
  #finish(steps) {
    try {
      runEach(steps, (step) => step());
    } catch (error) {
      try {
        this.#failed();
      } catch {
        // The first error is the one to hear of.
      }
      throw error;
    }
  }

  #drain() {
    if (this.#telling || this.#holds > 0) return; // a call further up the stack gets to it
    this.#telling = true;
    try {
      runEach(this.#waiting(), (next) => next());
    } finally {
      this.#telling = false;
    }
  }

  *#waiting() {
    for (let next = this.#news.shift(); next !== undefined; next = this.#news.shift()) yield next;
  }
}

/** Holds what to take away when something ends, which it does once. */
export class Lifetime {
  /** @type {Set<{ end: () => void }>} */
  #ends = new Set();
  #over = false;

  /** @param {import("./editor.js").VimEditor} [editor] ends this too, if it goes first */
  constructor(editor) {
    if (editor !== undefined) this.add(editor.onDestroy(() => this.end()));
  }

  get over() {
    return this.#over;
  }

  /**
   * Run `end` when this ends, or now if it has. Returns a function that takes
   * it off again, without running it.
   * @param {() => void} end
   * @returns {() => void}
   */
  add(end) {
    if (this.#over) {
      end();
      return () => {};
    }
    const entry = { end };
    this.#ends.add(entry);
    return () => void this.#ends.delete(entry);
  }

  /** Listen to `target` until this ends. @param {EventTarget} target @param {string} type @param {(event: any) => void} run */
  listen(target, type, run) {
    target.addEventListener(type, run);
    this.add(() => target.removeEventListener(type, run));
  }

  /** End everything, the last added first. One that throws doesn't keep the rest. */
  end() {
    if (this.#over) return;
    this.#over = true;
    runEach([...this.#ends].reverse(), (entry) => {
      // An earlier one may have taken it off.
      if (this.#ends.delete(entry)) entry.end();
    });
  }
}
