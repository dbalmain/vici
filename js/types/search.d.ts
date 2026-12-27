/**
 * Compile `pattern`. `ignoreCase` of `null` is smartcase: case is ignored
 * unless the pattern holds an uppercase letter that no backslash precedes.
 * @param {string} pattern
 * @param {boolean | null} [ignoreCase]
 * @returns {RegExp}
 */
export function compile(pattern: string, ignoreCase?: boolean | null): RegExp;
/**
 * A pattern for `text` itself, and where `whole` only as a whole word.
 * @param {string} text
 * @param {boolean} whole
 * @returns {string}
 */
export function literal(text: string, whole: boolean): string;
/**
 * Find the counted match in `direction`, wrapping at either end.
 * @param {TextBuffer} buf
 * @param {number} from
 * @param {string} pattern
 * @param {boolean} backward
 * @param {number} repeat
 * @param {number} bound
 * @returns {number | null}
 */
export function search(buf: TextBuffer, from: number, pattern: string, backward: boolean, repeat: number, bound: number): number | null;
/** @typedef {import('./buffer.js').TextBuffer} TextBuffer */
/** A pattern that is not one. The message is for the user. */
export class PatternError extends Error {
}
export type TextBuffer = import("./buffer.js").TextBuffer;
