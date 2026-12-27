/**
 * Parse a key sequence in vi notation. A `TypeError` refuses anything but a
 * string; the empty string is the empty sequence.
 * @param {string} spec
 * @returns {Key[]}
 */
export function keys(spec: string): Key[];
/**
 * Parse exactly one key.
 * @param {string} spec
 * @returns {Key}
 */
export function key(spec: string): Key;
/**
 * Render a key sequence back into vi notation.
 * @param {readonly Key[]} sequence
 * @returns {string}
 */
export function render(sequence: readonly Key[]): string;
/**
 * The character this key would insert as text, or `null` for anything modified.
 * @param {Key} k
 * @returns {string | null}
 */
export function keyText(k: Key): string | null;
/**
 * The key that types `ch`, the other way from `keyText`.
 * @param {string} ch
 * @returns {Key}
 */
export function textKey(ch: string): Key;
/**
 * The unmodified ASCII digit this key represents, or `-1`.
 * @param {Key} k
 * @returns {number}
 */
export function keyDigit(k: Key): number;
export class KeyError extends Error {
}
export type Key = string;
