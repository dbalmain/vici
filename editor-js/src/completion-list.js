// The items a completion popup offers, and which is selected. No DOM.

/** Whether what the user has typed, `prefix`, could still become `item`. */
export function startsWith(item, prefix) {
  return (item.filterText ?? item.label ?? "").toLowerCase().startsWith(prefix.toLowerCase());
}

/**
 * An open list always has an item. A list that opened by itself selects none
 * until the user steps through it, as with Vim's `completeopt=noselect`, so
 * that Enter still breaks the line.
 */
export class CompletionList {
  items = [];
  /** The selected item's index, or -1. */
  selected = -1;
  /** Still on screen, but for a text that has since changed. */
  stale = false;

  get open() {
    return this.items.length > 0;
  }

  clear() {
    this.#hold([]);
  }

  /** Keep the list up while a newer one is on its way; nothing in it can be accepted. */
  markStale() {
    this.stale = true;
    this.selected = -1;
  }

  /**
   * Take new items. `steps` were made with the arrows before they came, and
   * `pick` is the end an explicit request selects. With neither, what the user
   * had selected stays selected, and nothing is if it's gone: Enter must not
   * accept an item they haven't seen.
   */
  show(items, { pick = null, steps = [] } = {}) {
    const chosen = pick === null && steps.length === 0 && !this.stale ? this.#identity() : null;
    this.#hold(items);
    if (steps.length > 0) for (const delta of steps) this.step(delta);
    else if (pick !== null) this.selected = pick === "first" ? 0 : items.length - 1;
    else if (chosen !== null) this.selected = this.#find(chosen);
  }

  /** Keep what `prefix` could still become. An item with a range of its own can't: the range is old. */
  narrow(prefix) {
    this.#hold(this.items.filter((item) => !item.textEdit && startsWith(item, prefix)));
  }

  /** Move the selection by `delta`, wrapping; from none, forward to the first and back to the last. */
  step(delta) {
    const { length } = this.items;
    if (this.selected < 0) this.selected = delta > 0 ? 0 : length - 1;
    else this.selected = (this.selected + delta + length) % length;
  }

  /** The item to accept: the first when none is selected. */
  get chosen() {
    return this.items[Math.max(this.selected, 0)];
  }

  #hold(items) {
    this.items = items;
    this.selected = -1;
    this.stale = false;
  }

  /** The selected item's label, and how many before it have the same one. */
  #identity() {
    if (this.selected < 0) return null;
    const { label } = this.items[this.selected];
    return { label, nth: this.items.slice(0, this.selected).filter((item) => item.label === label).length };
  }

  #find({ label, nth }) {
    const same = this.items.flatMap((item, index) => (item.label === label ? [index] : []));
    return same[nth] ?? -1;
  }
}
