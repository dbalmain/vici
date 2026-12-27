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
  /** @type {(() => void)[]} */
  #after = [];
  #holds = 0;
  #telling = false;
  #failed;

  /** @param {() => void} [failed] runs before an error of what was told is thrown */
  constructor(failed = () => {}) {
    this.#failed = failed;
  }

  /** @param {() => void} run */
  tell(run) {
    this.#news.push(run);
    this.#drain();
  }

  /** Run `run` once everything has been told: now, if nothing waits. @param {() => void} run */
  whenTold(run) {
    this.#after.push(run);
    this.#drain();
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
    runEach([
      () => {
        try {
          result.push(run());
        } finally {
          this.#holds -= 1;
        }
      },
      () => this.#drain(),
    ], (step) => step());
    return result[0];
  }

  #drain() {
    if (this.#telling || this.#holds > 0) return; // a call further up the stack gets to it
    this.#telling = true;
    try {
      runEach(this.#waiting(), (next) => next());
    } catch (error) {
      this.#telling = false;
      this.#failed();
      throw error;
    } finally {
      this.#telling = false;
    }
  }

  *#waiting() {
    for (;;) {
      const next = this.#news.shift() ?? this.#after.shift();
      if (next === undefined) return;
      yield next;
    }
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
