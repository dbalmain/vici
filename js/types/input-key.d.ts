/**
 * Build an `InputKey`; any modifier left out is up.
 * @param {string} key
 * @param {{ ctrl?: boolean, alt?: boolean, shift?: boolean, meta?: boolean }} [mods]
 * @returns {InputKey}
 */
export function inputKey(key: string, { ctrl, alt, shift, meta }?: {
    ctrl?: boolean;
    alt?: boolean;
    shift?: boolean;
    meta?: boolean;
}): InputKey;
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
export function viKey(input: InputKey): string | null;
/**
 * The canonical form of the browser projection: `viKey`'s spelling parsed, so a space
 * is `<Space>` (what keymaps bind), `<C-<>` is `<C-lt>`, and `<C-i>` and
 * `<C-[>` fold into `<Tab>` and `<Esc>`, except that a character whose
 * lowercase is longer than one (İ) keeps its case; or null. Rust's `vi_key` returns the
 * same key.
 * @param {InputKey} input
 * @returns {Key | null}
 */
export function coreKey(input: InputKey): Key | null;
/**
 * Match Rust's `Key::new` for a key reported by a generic host.
 * @param {InputKey} input
 * @returns {Key | null}
 */
export function reportedViKey({ key: name, ctrl, alt, shift, meta }: InputKey): Key | null;
/**
 * Throw a `TypeError` unless a reported key's name is a string.
 * @param {unknown} name
 */
export function checkedName(name: unknown): void;
/**
 * A key press exactly as the host reported it. `key` is one character, in
 * the case the host produced, or one of the names in `NAMES`, or `F1` to
 * `F24`. `meta` is the Command, Super or Windows key.
 */
export type InputKey = {
    key: string;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    meta: boolean;
};
export type Key = import("./keys.js").Key;
