/**
 * vi's character class. A `big` word (`W`, `B`, `E`) collapses word and
 * punctuation into one, so `foo.bar` is one WORD but three words.
 * @param {number} cp code point
 * @param {boolean} big
 * @returns {number}
 */
export function classOf(cp: number, big: boolean): number;
/**
 * @param {number} cp
 * @returns {boolean}
 */
export function isSpace(cp: number): boolean;
/**
 * `str::trim().is_empty()`.
 * @param {string} text
 * @returns {boolean}
 */
export function isBlank(text: string): boolean;
/**
 * Rust's `char::to_uppercase`/`to_lowercase` are one-to-many — `ß` uppercases
 * to `SS` — so the result can be longer than the input. Swapping stays
 * one-to-one, since there is no sensible reverse of that.
 * @param {string} text
 * @param {number} how -1 lower, 1 upper, 0 swap
 * @returns {string}
 */
export function recase(text: string, how: number): string;
/** Whether a pattern's case makes a search case-sensitive. */
export function hasUppercase(text: any): boolean;
/**
 * UTF-16 offsets of every grapheme start in `text`.
 * @param {string} text
 * @returns {number[]}
 */
export function graphemeStarts(text: string): number[];
/** vi's three character classes. `Blank` sorts first so `class || 0` is falsy-safe. */
export const BLANK: 0;
export const WORD: 1;
export const PUNCT: 2;
