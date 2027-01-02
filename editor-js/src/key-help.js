// `g?`: a panel listing the keys that work in the editor's mode.
//
// The rows come from the keymap, so a key that a host binds or moves is listed
// without anyone writing it down twice. Only what the grammar makes of keys
// (counts, `dd`, text objects, `:w`) is added here by hand.

import { B_AWAIT, B_HOST, COMMENT, bindingHelp, keys, objectDoes, plainHelp, render } from "@dbalmain/vici";

/** The built-in headings, in the order they are read. A host's come first. */
const GROUPS = [
  "Move", "Search", "Select", "Text objects", "Change", "Insert", "Repeat", "Suggestions", "Commands", "Modes",
];

const NAMES = {
  "<lt>": "<", "<gt>": ">", "<CR>": "Enter", "<BS>": "Backspace", "<Del>": "Delete",
  "<Left>": "←", "<Right>": "→", "<Up>": "↑", "<Down>": "↓",
};
const PLAIN_NAMES = { Left: "←", Right: "→", Up: "↑", Down: "↓" };
const MODIFIERS = { C: "Ctrl-", M: "Alt-", S: "Shift-" };

/** One `InputKey` as it is printed on a keyboard: `{ key: "z", meta: true }` is `Cmd-z`. */
export function inputKeyLabel({ key, ctrl, alt, shift, meta }) {
  return (ctrl ? "Ctrl-" : "")
    + (meta ? "Cmd-" : "")
    + (alt ? "Alt-" : "")
    + (shift ? "Shift-" : "")
    + (PLAIN_NAMES[key] ?? key);
}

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

/**
 * What the keymap says works in `layer`. The editor grows with its text and
 * doesn't scroll, so vi's keys for the screen do nothing here; nor does `gc`
 * without a comment marker to write.
 */
const helped = (keymap, layer, comments) =>
  keymap
    .entries(layer)
    .map(({ keys: path, binding }) => ({ path, binding, ...bindingHelp(binding) }))
    .filter(({ binding, group }) => binding.b === B_HOST || group !== "Screen")
    .filter(({ binding }) => comments || binding.operator !== COMMENT);

function boundRows(keymap, layer, { comments, without }) {
  return helped(keymap, layer, comments)
    .filter(({ binding }) => binding.b !== B_HOST || binding.id !== without)
    .sort((a, b) => rank(a.binding) - rank(b.binding) || isNamed(a.path) - isNamed(b.path))
    .map(({ path, binding, does, group }) => ({
      // `f` waits for a character, which its words call `…`.
      label: keyLabel(render(path)) + (binding.b === B_AWAIT ? " …" : ""),
      does,
      group,
    }));
}

const objectHeading = (kind) => (kind === "normal" ? "Text objects, after d, c or y" : "Text objects");

/** In normal mode an object only follows an operator: `iw` alone would insert a `w`. */
function objectRows(keymap, kind) {
  const group = objectHeading(kind);
  const rows = keymap.objects().map(([key, object]) => ({
    label: `i${keyName(key)}`,
    does: `inside: ${objectDoes(object)}`,
    group,
  }));
  return [...rows, { label: "a …", does: "the same, with what is around it", group }];
}

/** Each goes when a host binds the key that it starts with. */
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
 * @param {boolean} from.comments whether `gc` has a marker to write
 * @param {boolean} from.formats whether the host has a formatter to run
 * @param {string} from.formatId the binding to leave out when it hasn't
 * @param {{ keys: string, does: string, group: string }[]} from.extra
 * @returns {{ name: string, rows: { labels: string[], does: string }[] }[]}
 */
export function keyGroups({ keymap, layer, kind, recording, comments, formats, formatId, extra }) {
  const isVis = (key) => {
    const found = keymap.walk(layer, [key]);
    return typeof found === "object" && found.b !== B_HOST;
  };
  // A host may have taken `gc` or `c` for itself, which leaves no `gcc`.
  const comment = keymap.walk(layer, ["g", "c"]);
  const doublesComment = comments && typeof comment === "object" && comment.operator === COMMENT && isVis("c");
  const typed = [
    ...NORMAL_ROWS,
    ...(formats ? [{ label: ":w", does: "format the text and save it", group: "Commands" }] : []),
  ];
  const rows = [
    ...boundRows(keymap, layer, { comments, without: formats ? null : formatId }),
    ...(kind === "insert" ? [] : objectRows(keymap, kind)),
    ...(kind === "normal" ? typed.filter(({ label }) => /^\d/.test(label) || isVis(label[0])) : []),
    ...(kind === "normal" && doublesComment
      ? [{ label: "gcc", does: "comment or uncomment the line", group: "Change" }]
      : []),
    ...(kind === "normal" && recording ? [{ label: "q", does: "stop recording", group: "Repeat" }] : []),
  ].filter((row) => !(recording && kind === "normal" && row.label === "q …"));
  const all = [...rows, ...extraRows(extra)];
  const builtIn = GROUPS.map((name) => (name === "Text objects" ? objectHeading(kind) : name));
  const theirs = all.map(({ group }) => group).filter((group) => !builtIn.includes(group));
  return gather(all, [...theirs, ...builtIn]);
}

/** The keys a completion popup answers in Plain mode. */
const PLAIN_COMPLETION_ROWS = [
  { label: "↑", does: "choose a suggestion", group: "Suggestions" },
  { label: "↓", does: "choose a suggestion", group: "Suggestions" },
  { label: "Tab", does: "accept the suggestion", group: "Suggestions" },
  { label: "Enter", does: "accept the suggestion", group: "Suggestions" },
  { label: "Esc", does: "close suggestions", group: "Suggestions" },
];

/**
 * The rows for Plain mode, gathered under their headings.
 * @param {object} from
 * @param {boolean} from.completions whether a completion popup is attached
 * @param {readonly any[]} from.extra
 * @returns {{ name: string, rows: { labels: string[], does: string }[] }[]}
 */
export function plainGroups({ completions, extra }) {
  const entries = plainHelp();
  const rows = entries.map(({ key, does, group }) => ({ label: inputKeyLabel(key), does, group }));
  if (entries.some((entry) => entry.extends)) {
    rows.push({ label: "Shift", does: "with any of these: select", group: "Move" });
  }
  const all = [
    ...rows,
    ...(completions ? PLAIN_COMPLETION_ROWS : []),
    ...extraRows(extra),
  ];
  const theirs = all.map(({ group }) => group).filter((group) => !GROUPS.includes(group));
  return gather(all, [...theirs, ...GROUPS]);
}

/** A host's rows for keys that the editor doesn't hold. */
export const extraRows = (extra) => extra.map(({ keys: spec, does, group }) => ({ label: keyLabel(spec), does, group }));

/** Rows under their headings in `order`; keys that do the same share a row. */
export function gather(rows, order) {
  /** @type {Map<string, Map<string, string[]>>} */
  const groups = new Map(order.map((name) => [name, new Map()]));
  for (const { label, does, group } of rows) {
    const found = groups.get(group) ?? new Map();
    groups.set(group, found);
    found.set(does, [...(found.get(does) ?? []), label]);
  }
  return [...groups]
    .filter(([, found]) => found.size > 0)
    .map(([name, found]) => ({ name, rows: [...found].map(([does, labels]) => ({ labels, does })) }));
}

/** The keys that `keymap` finds after `path`, for `VimEditor#keysAfter`. */
export function continuations(keymap, layer, path, comments) {
  if (path.length === 0) return [];
  return helped(keymap, layer, comments)
    .filter(({ path: whole }) => whole.length > path.length && path.every((key, i) => key === whole[i]))
    .map(({ path: whole, does, group }) => ({ keys: render(whole.slice(path.length)), does, group }));
}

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
    const close = this.#add(head, "button", "vici-keys-close", "Close");
    close.type = "button";
    close.addEventListener("click", () => this.#dialog.close());
    this.#body = this.#add(this.#dialog, "div", "vici-keys-body");
    // Focused first, so the browser's own scrolling keys work on it.
    this.#body.tabIndex = 0;
    this.#body.autofocus = true;
    this.#dialog.addEventListener("keydown", (event) => this.#onKeyDown(event));
    // The dialog has no padding, so only its backdrop is itself the target. The
    // press counts too: selecting text can end with a release out there.
    let pressed = null;
    this.#dialog.addEventListener("pointerdown", (event) => { pressed = event.target; });
    this.#dialog.addEventListener("click", (event) => {
      if (event.target === this.#dialog && pressed === this.#dialog) this.#dialog.close();
    });
    parent.append(this.#dialog);
  }

  get open() {
    return this.#dialog.open;
  }

  close() {
    this.#dialog.close();
  }

  /** @param {string} title @param {ReturnType<typeof gather>} groups */
  show(title, groups) {
    this.#title.textContent = title;
    this.#dialog.ariaLabel = title;
    this.#body.replaceChildren();
    for (const { name, rows } of groups) {
      const section = this.#add(this.#body, "section", "vici-keys-group");
      this.#add(section, "h3", "", name);
      const list = this.#add(section, "dl", "");
      for (const { labels, does } of rows) {
        const row = this.#add(list, "div", "");
        const term = this.#add(row, "dt", "");
        for (const label of labels) {
          // Not seen, but read out and copied.
          if (term.firstChild !== null) term.append(" ");
          this.#add(term, "kbd", "", label);
        }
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
    // The page behind must not answer keys while the list is open.
    event.stopPropagation();
    if (event.key === "Shift" || event.altKey || event.metaKey) return;
    const afterG = this.#g;
    this.#g = false;
    const line = 40;
    const half = Math.round(this.#body.clientHeight / 2);
    const scroll = event.ctrlKey ? { d: half, u: -half }[event.key] : { j: line, k: -line }[event.key];
    if (scroll !== undefined) this.#body.scrollTop += scroll;
    else if (event.ctrlKey && event.key === "[") this.#dialog.close();
    else if (event.ctrlKey) return;
    else if (event.key === "q" || (event.key === "?" && afterG)) this.#dialog.close();
    else if (event.key === "g") this.#g = true;
    else return;
    event.preventDefault();
  }
}
