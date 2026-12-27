/** Resolutions. */
export const PENDING: 0;
export const COMMAND: 1;
export const REJECTED: 2;
export const CANCELLED: 3;
export class Pending {
    /** @type {Key[]} */
    keys: Key[];
    /** Start of the partial path through the current layer's bindings. */
    pathStart: number;
    /** @type {number | null} */
    countBefore: number | null;
    /** @type {number | null} */
    countAfter: number | null;
    /** @type {number | null} */
    operator: number | null;
    /** @type {boolean | null} `i` or `a`, awaiting an object key. */
    scope: boolean | null;
    /** @type {any} */
    awaiting: any;
    /** @type {SearchInput | null} */
    search: SearchInput | null;
    /**
     * Patterns searched for, oldest first and each once, for `<Up>`. The one
     * field a reset keeps.
     * @type {string[]}
     */
    searches: string[];
    /** Nothing accumulated — the next key starts a fresh command. @returns {boolean} */
    get idle(): boolean;
    /**
     * The keys of a half-typed binding, without its count: `g` once `2g` is
     * typed. Empty when the next key is something else, such as an operator's
     * target, the character `f` looks for, or part of a search.
     * @returns {Key[]}
     */
    get path(): Key[];
    /** `path`, and also what is typed of an operator's motion: `g` in `dg`. @returns {Key[]} */
    get binding(): Key[];
    reset(): void;
    /**
     * Keep `pattern` as the newest that `<Up>` brings back.
     * @param {string} pattern
     */
    rememberSearch(pattern: string): void;
    /**
     * Feed one key. `mode` selects the grammar: command modes get counts and
     * operators, insert and replace get a straight keymap lookup with unbound
     * printable keys falling through to text.
     * @param {Key} key
     * @param {number} mode
     * @param {import('./keymap.js').Keymap} keymap
     * @returns {Resolution}
     */
    feed(key: Key, mode: number, keymap: import("./keymap.js").Keymap): Resolution;
    #private;
}
export type Key = import("./keys.js").Key;
export type Resolution = {
    r: number;
    command?: any;
    count?: number | null;
    keys?: Key[];
};
/**
 * A search being typed. `start` is where its pattern begins in `keys`;
 * `recall`, while `<Up>` walks the patterns, is what was typed first and the
 * index shown.
 */
export type SearchInput = {
    pattern: string;
    backward: boolean;
    start: number;
    recall: {
        typed: string;
        at: number;
    } | null;
};
