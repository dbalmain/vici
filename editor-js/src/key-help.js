// `g?`: a panel listing the keys that work in the editor's mode.
//
// The rows come from the keymap, so a key that a host binds or moves is listed
// without anyone writing it down twice. Only what the grammar makes of keys
// (counts, `dd`, text objects, `:w`) is added here by hand.

import { B_HOST, bindingHelp, keys, objectDoes, render } from "@dbalmain/vici";

/** The built-in headings, in the order they are read. A host's come first. */
const GROUPS = ["Move", "Search", "Select", "Text objects", "Change", "Insert", "Repeat", "Scroll", "Commands", "Modes"];

const NAMES = {
  "<lt>": "<", "<CR>": "Enter", "<BS>": "Backspace", "<Del>": "Delete",
  "<Left>": "←", "<Right>": "→", "<Up>": "↑", "<Down>": "↓",
};
const MODIFIERS = { C: "Ctrl-", M: "Alt-", S: "Shift-" };

/** One key of a sequence as it is printed on a keyboard: `<C-d>` is `Ctrl-d`. */
function keyName(key) {
  if (key in NAMES) return NAMES[key];
  const named = /^<((?:[CMS]-)*)(.+)>$/.exec(key);
  if (named === null) return key;
  const [, modifiers, base] = named;
  return modifiers.replace(/([CMS])-/g, (_, letter) => MODIFIERS[letter]) + (NAMES[`<${base}>`] ?? base);
}

/** A key sequence in vici's spelling, as a reader sees it: `g?`, `Ctrl-w j`. */
export function keyLabel(spec) {
  const names = keys(spec).map(keyName);
  return names.join(names.some((name) => [...name].length > 1) ? " " : "");
}

/**
 * Where a binding goes in its group: motions as vici numbers them, which puts
 * `h l j k` first, then operators, then what waits for a character, then the
 * rest. The keymap's own order is by character, which scatters them.
 */
function rank({ b, motion, operator, command }) {
  if (motion !== undefined) return motion.k;
  if (operator !== undefined) return 100 + operator;
  return command === undefined ? 200 + b : 300 + command.c;
}

/** `<Left>` rather than `h`: listed second when both do the same. */
const isNamed = (path) => Number(path[0].length > 1);

/** What the keymap says works in `layer`. */
function boundRows(keymap, layer) {
  return keymap
    .entries(layer)
    .map(({ keys: path, binding }) => ({ path, binding, ...bindingHelp(binding) }))
    .sort((a, b) => rank(a.binding) - rank(b.binding) || isNamed(a.path) - isNamed(b.path))
    .map(({ path, does, group }) => ({
      // `f` waits for a character, which its words call `…`.
      label: keyLabel(render(path)) + (does.includes("…") && !/^the pair/.test(does) ? " …" : ""),
      does,
      group,
    }));
}

function objectRows(keymap) {
  const rows = [...keymap.objects].map(([key, object]) => ({
    label: `i${keyName(key)}`,
    does: `inside: ${objectDoes(object)}`,
    group: "Text objects",
  }));
  return [...rows, { label: "a …", does: "the same, with what is around it", group: "Text objects" }];
}

const NORMAL_ROWS = [
  { label: "3j", does: "a number repeats the key after it", group: "Repeat" },
  { label: "dw", does: "with a move: delete to the next word", group: "Change" },
  { label: "diw", does: "with a text object: delete the word", group: "Change" },
  { label: "dd", does: "twice: delete the line", group: "Change" },
  { label: "ds …", does: "delete the pair of … around the cursor", group: "Change" },
  { label: "cs … …", does: "change the pair of … to another", group: "Change" },
  { label: ":s/old/new/g", does: "replace on this line", group: "Commands" },
  { label: ":%s/old/new/g", does: "replace everywhere", group: "Commands" },
  { label: ":12", does: "go to line 12", group: "Commands" },
];

/**
 * The rows for one mode, gathered under their headings.
 * @param {object} from
 * @param {import("@dbalmain/vici").Keymap} from.keymap
 * @param {number} from.layer
 * @param {"normal"|"visual"|"insert"} from.kind
 * @param {boolean} from.recording
 * @param {boolean} from.formats whether the host has a formatter to run
 * @param {string[]} from.first headings to put first, in order
 * @param {{ keys: string, does: string, group: string }[]} from.extra
 * @returns {{ name: string, rows: { labels: string[], does: string }[] }[]}
 */
export function keyGroups({ keymap, layer, kind, recording, formats, first, extra }) {
  const rows = [
    ...boundRows(keymap, layer),
    ...(kind === "insert" ? [] : objectRows(keymap)),
    ...(kind === "normal" ? NORMAL_ROWS : []),
    ...(kind === "normal" && recording ? [{ label: "q", does: "stop recording", group: "Repeat" }] : []),
    ...(kind === "normal" && formats ? [{ label: ":w", does: "format the text and save it", group: "Commands" }] : []),
  ].filter((row) => !(recording && kind === "normal" && row.label === "q …"));
  return gather([...rows, ...extraRows(extra)], [...first, ...extra.map((row) => row.group), ...GROUPS]);
}

/** A host's rows for keys that the editor doesn't hold. */
export const extraRows = (extra) => extra.map(({ keys: spec, does, group }) => ({ label: keyLabel(spec), does, group }));

/** Rows under their headings in `order`; keys that do the same share a row. */
export function gather(rows, order) {
  /** @type {Map<string, Map<string, string[]>>} */
  const groups = new Map(order.map((name) => [name, new Map()]));
  for (const { label, does, group } of rows) {
    if (!groups.has(group)) groups.set(group, new Map());
    const found = groups.get(group);
    if (!found.has(does)) found.set(does, []);
    found.get(does).push(label);
  }
  return [...groups]
    .filter(([, found]) => found.size > 0)
    .map(([name, found]) => ({ name, rows: [...found].map(([does, labels]) => ({ labels, does })) }));
}

/** The keys that `keymap` finds after `path`, for `VimEditor#keysAfter`. */
export function continuations(keymap, layer, path) {
  if (path.length === 0) return [];
  return keymap
    .entries(layer)
    .filter(({ keys: whole }) => whole.length > path.length && path.every((key, i) => key === whole[i]))
    .map(({ keys: whole, binding }) => ({ keys: render(whole.slice(path.length)), ...bindingHelp(binding) }));
}

/** The headings a host's own bindings use, in the order it bound them. */
export const hostGroups = (keymap, layer, ids) =>
  keymap
    .entries(layer)
    .filter(({ binding }) => binding.b === B_HOST && ids.includes(binding.id))
    .sort((a, b) => ids.indexOf(a.binding.id) - ids.indexOf(b.binding.id))
    .map(({ binding }) => binding.group);

/** The panel itself: a modal dialog, so the browser holds focus and gives it back. */
export class KeyPanel {
  #dialog;
  #title;
  #body;
  /** True once `g` is typed, for the `g?` that closes the panel. */
  #g = false;

  /** @param {HTMLElement} parent an element that has the editor's `--editor-*` colours */
  constructor(parent) {
    const doc = parent.ownerDocument;
    this.#dialog = doc.createElement("dialog");
    this.#dialog.className = "vici-keys";
    const head = this.#add(this.#dialog, "div", "vici-keys-head");
    this.#title = this.#add(head, "h2", "vici-keys-title");
    this.#dialog.ariaLabel = "Keys";
    const close = this.#add(head, "button", "vici-keys-close", "Close");
    close.type = "button";
    close.addEventListener("click", () => this.#dialog.close());
    this.#body = this.#add(this.#dialog, "div", "vici-keys-body");
    // Focused first, so the browser's own scrolling keys work on it.
    this.#body.tabIndex = 0;
    this.#body.autofocus = true;
    this.#dialog.addEventListener("keydown", (event) => this.#onKeyDown(event));
    // The dialog has no padding, so only its backdrop is itself the target.
    this.#dialog.addEventListener("click", (event) => {
      if (event.target === this.#dialog) this.#dialog.close();
    });
    parent.append(this.#dialog);
  }

  /** @param {string} title @param {ReturnType<typeof gather>} groups */
  show(title, groups) {
    this.#title.textContent = title;
    this.#body.replaceChildren();
    for (const { name, rows } of groups) {
      const section = this.#add(this.#body, "section", "vici-keys-group");
      this.#add(section, "h3", "", name);
      const list = this.#add(section, "dl", "");
      for (const { labels, does } of rows) {
        const row = this.#add(list, "div", "");
        const term = this.#add(row, "dt", "");
        for (const label of labels) this.#add(term, "kbd", "", label);
        this.#add(row, "dd", "", does);
      }
    }
    if (this.#dialog.open) return;
    this.#g = false;
    this.#dialog.showModal();
    this.#body.scrollTop = 0;
  }

  #add(parent, tag, className, text = "") {
    const node = parent.ownerDocument.createElement(tag);
    if (className !== "") node.className = className;
    node.textContent = text;
    return parent.appendChild(node);
  }

  #onKeyDown(event) {
    if (event.key === "Shift" || event.altKey || event.metaKey) return;
    const afterG = this.#g;
    this.#g = false;
    const line = 40;
    const half = Math.round(this.#body.clientHeight / 2);
    const scroll = event.ctrlKey ? { d: half, u: -half }[event.key] : { j: line, k: -line }[event.key];
    if (scroll !== undefined) this.#body.scrollTop += scroll;
    else if (event.ctrlKey) return;
    else if (event.key === "q" || (event.key === "?" && afterG)) this.#dialog.close();
    else if (event.key === "g") this.#g = true;
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
}
