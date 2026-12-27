// A host's keys that work across its page as well as in its editor: read from
// the window outside the editor, and bound in vi's keymap inside it.

import { coreKey, keys as parseKeys } from "@dbalmain/vici";
import { isFocused } from "./dom-text.js";
import { inputKeyOf } from "./host.js";

/** Whether keys typed at `target` are text, or choose something. */
function takesText(target) {
  if (!(target instanceof Element)) return false;
  return /** @type {HTMLElement} */ (target).isContentEditable || target.closest("input, select, textarea, [role=textbox]") !== null;
}

/** Whether `binding` works in the editor's `mode`. */
const worksIn = ({ modes = ["normal"] }, mode) => modes.includes(mode === "visual-line" ? "visual" : mode);

/** Those of `bindings` whose keys start with `path`. */
const starting = (bindings, path) =>
  bindings.filter((binding) => path.every((key, i) => binding.path[i] === key));

/** What is left to type of each of `bindings` after the first `count` keys. */
const rests = (bindings, count) => bindings.map(({ path }) => path.slice(count).join(""));

export class PageKeys {
  #options;
  #bindings;
  /** @type {import("./editor.js").VimEditor|null} */
  #editor = null;
  /** The keys half typed outside the editor. */
  #path = [];
  /** What can follow the keys half typed, on the page and in the editor. */
  #next = { page: [], editor: [] };
  #told = "";
  #listeners = new AbortController();
  /** Takes the keys out of the editor again. */
  #detach = () => {};

  constructor(options) {
    this.#options = options;
    this.#bindings = this.#parse(options.keys);
    const { signal } = this.#listeners;
    const drop = () => this.#wait([]);
    window.addEventListener("keydown", (event) => this.#onKeyDown(event), { capture: true, signal });
    window.addEventListener("pointerdown", drop, { capture: true, signal });
    window.addEventListener("blur", drop, { signal });
  }

  #parse(bindings) {
    const { group } = this.#options;
    return Object.entries(bindings).map(([keys, binding]) => ({ group, ...binding, keys, path: parseKeys(keys) }));
  }

  /** Bind the keys in `editor` too, in place of the one before, and `own`, which work only there. */
  attach(editor, own = {}) {
    this.#detach();
    this.#editor = editor;
    const parts = [editor.addHook({ onDestroy: () => this.#detach() })];
    this.#detach = () => {
      for (const end of parts.splice(0)) end();
      this.#editor = null;
      this.#tell("editor", []);
    };
    if (editor.mode === "plain") return;
    try {
      this.#bindIn(editor, own, parts);
    } catch (error) {
      this.#detach();
      throw error;
    }
  }

  /** Bind the keys in `editor`, adding to `parts` what undoes each step. */
  #bindIn(editor, own, parts) {
    const bindings = [...this.#bindings.filter(({ where }) => where !== "page"), ...this.#parse(own)];
    const next = () => {
      const path = editor.editor.pendingPath();
      const ours = new Set(rests(starting(bindings, path).filter((each) => worksIn(each, editor.mode)), path.length));
      return path.length === 0 ? [] : editor.keysAfter().map(({ keys }) => keys).filter((keys) => ours.has(keys));
    };
    for (const { keys, does, group, modes, run } of bindings) {
      parts.push(editor.bind(keys, { does, group, modes, run }));
    }
    const onFocusOut = () => {
      if (next().length > 0) editor.handle("<Esc>");
    };
    editor.view.addEventListener("focusout", onFocusOut);
    parts.push(() => editor.view.removeEventListener("focusout", onFocusOut));
    parts.push(editor.addHook({ onRender: () => this.#tell("editor", next()) }));
  }

  /**
   * Open the editor's list of keys, with those that it doesn't know of: the
   * `rows`, and outside the editor the ones that work only there.
   */
  list() {
    const editor = this.#editor;
    if (editor === null) return;
    const { group, rows = [] } = this.#options;
    const inside = isFocused(editor.view);
    const unbound = this.#bindings.filter((binding) =>
      editor.mode === "plain" || (!inside && (binding.where === "page" || !worksIn(binding, editor.mode))));
    editor.showKeys([...unbound, ...rows].map((row) => ({ keys: row.keys, does: row.does, group: row.group ?? group })));
  }

  destroy() {
    this.#listeners.abort();
    this.#detach();
    this.#wait([]);
  }

  #onKeyDown(event) {
    // In the spelling that the bindings' own keys are parsed to.
    const input = inputKeyOf(event);
    const key = input && coreKey(input);
    // A modifier on its own may be on the way to the next key.
    if (key === null) return;
    const { active = () => true, before } = this.#options;
    const [target] = event.composedPath();
    if (event.metaKey || event.altKey || this.#editor?.showsKeys || takesText(target) || !active()) {
      this.#wait([]);
      return;
    }
    const dropped = this.#path.length > 0 && key === "<Esc>";
    let path = [...this.#path, key];
    // Keys that lead nowhere are forgotten, and the last may start again.
    if (starting(this.#bindings, path).length === 0) path = [key];
    const found = dropped ? [] : starting(this.#bindings, path);
    const binding = found.find((each) => each.path.length === path.length);
    this.#wait(binding === undefined && found.length > 0 ? path : []);
    if (binding === undefined && !dropped) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (binding === undefined) return;
    before?.();
    binding.run(this.#editor, { count: null });
  }

  #wait(path) {
    this.#path = path;
    this.#tell("page", path.length === 0 ? [] : rests(starting(this.#bindings, path), path.length));
  }

  #tell(where, next) {
    this.#next[where] = next;
    const all = [...this.#next.page, ...this.#next.editor];
    const told = all.join(" ");
    if (told === this.#told) return;
    this.#told = told;
    this.#options.onNext?.(all);
  }
}
