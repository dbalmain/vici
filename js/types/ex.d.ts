/**
 * Read `line`, which is what follows the `:`. Null when it is not a substitute
 * command, so the host can try its own.
 * @param {string} line
 * @returns {Substitute | null}
 */
export function parseSubstitute(line: string): Substitute | null;
/**
 * Read a replacement, checking the groups it names against the pattern, and
 * return what builds the text for a match.
 *
 * `$1` and `\1` are groups, `$0` the whole match, `${12}` and `${name}` the
 * ones that need braces. An unbraced number is one digit, so `$1x` is group 1
 * and an `x`. `$$` is a dollar, and so is a `$` before anything else. `\n` and
 * `\r` start a row, `\t` is a tab, and a backslash before punctuation or a
 * space is that character.
 * @param {string} text
 * @param {RegExp} regex
 * @returns {(match: RegExpMatchArray) => string}
 */
export function template(text: string, regex: RegExp): (match: RegExpMatchArray) => string;
/** Why a `:s` cannot run. The message is for the user. */
export class ExError extends Error {
}
/**
 * A row named in a range: a one-based number as typed, or `.`, `$`, `'<`, `'>`.
 */
export type Address = number | "." | "$" | "'<" | "'>";
export type Substitute = {
    first: Address;
    last: Address;
    pattern: string;
    replacement: string;
    every: boolean;
    ignoreCase: boolean | null;
};
