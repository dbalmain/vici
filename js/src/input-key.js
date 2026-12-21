// Keys as a host reports them, before any interpreter has read them.
//
// vi's key strings fold what a terminal cannot tell apart: a shifted
// character is its capital, and browser hosts have always dropped Shift from
// arrows. A non-modal interpreter needs what vi throws away (Shift+Left
// selects where Left moves; Ctrl+Shift+Z redoes where Ctrl+Z undoes), so a
// host builds an `InputKey`, which keeps every modifier. The legacy browser
// spelling is `viKey` and its canonical form is `coreKey`. Generic vi input
// uses `reportedViKey` so a terminal can keep the modifiers it reports.

import { key } from './keys.js';

/**
 * A key press exactly as the host reported it. `key` is one character, in
 * the case the host produced, or one of the names in `NAMES`, or `F1` to
 * `F24`. `meta` is the Command, Super or Windows key.
 * @typedef {{ key: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean }} InputKey
 */

/** @typedef {import('./keys.js').Key} Key */

/** Named keys and vi's spelling of each. */
const NAMES = {
  Esc: 'Esc',
  Enter: 'CR',
  Tab: 'Tab',
  Backspace: 'BS',
  Delete: 'Del',
  Insert: 'Insert',
  Left: 'Left',
  Right: 'Right',
  Up: 'Up',
  Down: 'Down',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};

/**
 * Build an `InputKey`; any modifier left out is up.
 * @param {string} key
 * @param {{ ctrl?: boolean, alt?: boolean, shift?: boolean, meta?: boolean }} [mods]
 * @returns {InputKey}
 */
export function inputKey(key, { ctrl = false, alt = false, shift = false, meta = false } = {}) {
  checkedName(key);
  return { key, ctrl, alt, shift, meta };
}

/**
 * The key vi reads for `input`, in the spelling browser hosts have always
 * handed it, or null for a key vi has no name for. This is what browser
 * filters, extension hooks and completion are keyed on. Use `coreKey` for
 * the canonical form of this browser projection.
 *
 * - Ctrl is the only modifier read. Alt and Meta are left out because a
 *   browser reports the character they compose, not the base vi's `<M-x>`
 *   names.
 * - Shift is read only as Shift+Tab without Ctrl. A shifted character's case
 *   already carries it, and vi has no use for a shifted arrow, so Shift+Left
 *   is `<Left>`.
 * - A character under Ctrl is lowercased: Ctrl+Shift+R is `<C-r>`, and
 *   Ctrl+İ is `<C-i̇>`, two code points, as browser hosts have always spelled
 *   it. `coreKey` keeps İ as it is, as Rust does, since the core cannot read
 *   that spelling.
 * - A function key has no vi name and is null.
 *
 * `<C-i>` and `<C-[>` are spelled as such: the core folds them into `<Tab>`
 * and `<Esc>` as it reads them, so a host can tell them apart before that.
 * @param {InputKey} input
 * @returns {string | null}
 */
export function viKey(input) {
  return spell(input, (ch) => ch.toLowerCase());
}

/**
 * The canonical form of the browser projection: `viKey`'s spelling parsed, so a space
 * is `<Space>` (what keymaps bind), `<C-<>` is `<C-lt>`, and `<C-i>` and
 * `<C-[>` fold into `<Tab>` and `<Esc>`, except that a character whose
 * lowercase is longer than one (İ) keeps its case; or null. Rust's `vi_key` returns the
 * same key.
 * @param {InputKey} input
 * @returns {Key | null}
 */
export function coreKey(input) {
  const spelling = spell(input, lowercase);
  if (spelling === null) return null;
  // `<C->>` closes at its first `>`; it is the one spelling the parser
  // cannot read as written.
  return key(spelling === '<C->>' ? '<C-gt>' : spelling);
}

/**
 * Match Rust's `Key::new` for a key reported by a generic host.
 * @param {InputKey} input
 * @returns {Key | null}
 */
export function reportedViKey({ key: name, ctrl, alt, shift, meta }) {
  checkedName(name);
  if (meta) return null;
  const named = Object.hasOwn(NAMES, name)
    ? NAMES[name]
    : /^F(?:0|[1-9][0-9]{0,2})$/.test(name) && Number(name.slice(1)) <= 255 ? name : null;
  if (named === null && [...name].length !== 1) return null;
  if (named === null && !ctrl && !alt && !shift) return key(name === '<' ? '<lt>' : name);
  const base = named ?? (name === '>' ? 'gt' : name === '<' ? 'lt' : name);
  return key(`<${ctrl ? 'C-' : ''}${alt ? 'M-' : ''}${shift ? 'S-' : ''}${base}>`);
}

/**
 * `viKey`'s rules, with `lower` as the lowercasing a character under Ctrl gets.
 * @param {InputKey} input
 * @param {(ch: string) => string} lower
 * @returns {string | null}
 */
function spell(input, lower) {
  // Each field read once: a getter may answer differently per read.
  const { key: name, shift, ctrl } = input;
  checkedName(name);
  const named = Object.hasOwn(NAMES, name) ? NAMES[name] : null;
  if (named === 'Tab' && shift && !ctrl) return '<S-Tab>';
  if (named !== null) return ctrl ? `<C-${named}>` : `<${named}>`;
  if ([...name].length !== 1) return null;
  if (ctrl) return `<C-${lower(name)}>`;
  return name === '<' ? '<lt>' : name;
}

/**
 * Throw a `TypeError` unless a reported key's name is a string.
 * @param {unknown} name
 */
export function checkedName(name) {
  if (typeof name !== 'string') throw new TypeError(`a key's name must be a string, not ${typeof name}`);
}

/**
 * `ch` lowercased where that is one character; the few that lengthen stay.
 * @param {string} ch
 * @returns {string}
 */
function lowercase(ch) {
  const lower = ch.toLowerCase();
  return [...lower].length === 1 ? lower : ch;
}
