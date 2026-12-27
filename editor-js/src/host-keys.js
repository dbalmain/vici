// The keys a host binds. vici's keymap holds them as data and hands back an id;
// the function that goes with each is kept here.

import { B_HOST, L_NORMAL, L_VISUAL, NORMAL, PREFIX, REPLACE, vim } from "@dbalmain/vici";
import { KeyPanel, continuations, extraRows, gather, keyGroups } from "./key-help.js";
import { layerOf } from "./modes.js";

const LAYERS = { normal: L_NORMAL, visual: L_VISUAL };

export class HostKeys {
  #owner;
  /**
   * In the order they were bound.
   * @type {{ id: string, keys: string, layers: number[], does: string, group: string, run: Function }[]}
   */
  #bindings = [];
  #count = 0;
  /** The id of `<leader>F`, which the list leaves out without a formatter. */
  #formatId = "";
  /** @type {KeyPanel|null} */
  #panel = null;

  /** @param {import("./editor.js").VimEditor} owner */
  constructor(owner) {
    this.#owner = owner;
  }

  /** The editor's own, bound as a host's are, so that a host can replace them. */
  bindOwn(leader) {
    const owner = this.#owner;
    if (leader) {
      this.bind(`${leader === "<" ? "<lt>" : leader}F`, {
        does: "format the text",
        group: "Commands",
        run: () => owner.runFormat(),
      });
      this.#formatId = this.#bindings[0].id;
    }
    this.bind("g?", {
      modes: ["normal", "visual"],
      does: "show these keys",
      group: "Commands",
      run: () => owner.showKeys(),
    });
  }

  bind(keys, { modes = ["normal"], does, group, run }) {
    const layers = modes.map((mode) => LAYERS[mode]);
    if (layers.length === 0 || layers.includes(undefined)) {
      throw new TypeError(`keys are bound in "normal" and "visual" modes, not ${JSON.stringify(modes)}`);
    }
    if (typeof run !== "function") throw new TypeError("a binding needs a `run` function");
    this.#count += 1;
    const added = { id: `host-${this.#count}`, keys, layers, does, group, run };
    // Built first: keys or words that are refused leave the editor as it was.
    this.#use([...this.#bindings, added]);
    return () => {
      if (this.#bindings.includes(added)) this.#use(this.#bindings.filter((other) => other !== added));
    };
  }

  /** Make vi's own keys plus `bindings`, in order, the keymap. */
  #use(bindings) {
    const keymap = vim();
    for (const { id, keys, layers, does, group } of bindings) {
      for (const layer of layers) keymap.bind(layer, keys, { b: B_HOST, id, does, group });
    }
    const core = this.#owner.editor;
    core.keymap.layers = keymap.layers;
    this.#bindings = bindings;
    // Keys half typed may lead nowhere now, and would swallow the next one.
    const path = core.pendingPath();
    if (path.length > 0 && core.keymap.walk(layerOf(core.mode), path, 0) !== PREFIX) {
      this.#owner.dispatch("<Esc>");
      this.#owner.render();
    }
  }

  /** Run the bindings vici reported, unless one before it removed it. */
  run(effects) {
    for (const { id, count } of effects) {
      this.#bindings.find((binding) => binding.id === id)?.run(this.#owner, { count });
    }
  }

  /** What can follow the keys half typed. */
  after(comments) {
    const core = this.#owner.editor;
    return continuations(core.keymap, layerOf(core.mode), core.pendingPath(), comments);
  }

  /** Whether the list is open, and so has the keyboard. */
  get shown() {
    return this.#panel?.open ?? false;
  }

  /** Open the list of keys, or draw it again. `vi` is false for a host's `extra` rows alone. */
  show(extra, { vi, comments, formats }) {
    this.#panel ??= new KeyPanel(this.#owner.host);
    if (!vi) {
      this.#panel.show("Keys", gather(extraRows(extra), []));
      return;
    }
    const { keymap, mode, recording } = this.#owner.editor;
    const layer = layerOf(mode);
    const kind = mode === NORMAL ? "normal" : layer === L_VISUAL ? "visual" : "insert";
    this.#panel.show(`Keys in ${mode === REPLACE ? "replace" : kind} mode`, keyGroups({
      keymap,
      layer,
      kind,
      recording: recording !== null,
      comments,
      formats,
      formatId: this.#formatId,
      extra,
    }));
  }
}
