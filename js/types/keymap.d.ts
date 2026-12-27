/**
 * The default scheme: modes, motions, operators, text objects, counts,
 * dot-repeat, macros, marks, undo, jump navigation, surround and ex prompts.
 * No named registers.
 * @returns {Keymap}
 */
export function vim(): Keymap;
/** Layers. */
export const L_NORMAL: 0;
export const L_OPERATOR: 1;
export const L_VISUAL: 2;
export const L_INSERT: 3;
/** Walk outcomes. */
export const UNBOUND: 0;
export const PREFIX: 1;
export function layerOf(mode: number): number;
export class Keymap {
    /**
     * Bind a key sequence written in vi notation. Overwrites whatever occupied
     * that path, including a whole subtree: binding `g` discards any existing
     * `gg`. A `KeyError` refuses an empty sequence, as Rust's `bind` panics.
     * @param {number} layer
     * @param {string} spec
     * @param {Binding} binding
     * @returns {this}
     */
    bind(layer: number, spec: string, binding: Binding): this;
    /**
     * Walk `path` through `layer`, applying its fallback rules. A host binding
     * is not inherited, nor a prefix that leads only to those: a host that asked
     * for normal mode must not be called in the middle of a selection.
     * @param {number} layer
     * @param {readonly Key[]} path
     * @param {number} [from] first index of `path` to consider
     * @returns {Binding | number} a binding, or `PREFIX` / `UNBOUND`
     */
    walk(layer: number, path: readonly Key[], from?: number): Binding | number;
    /**
     * Every key sequence that `walk` finds a binding for in `layer`, its
     * fallback's included, ordered by how the keys are written. This is what the
     * keymap holds: the operator layer includes commands that an operator refuses
     * as a target.
     * @param {number} layer
     * @returns {{ keys: Key[], binding: Binding }[]}
     */
    entries(layer: number): {
        keys: Key[];
        binding: Binding;
    }[];
    /**
     * The text object a key selects after `i` or `a`.
     * @param {Key} k
     * @returns {import('./motion.js').TextObject | undefined}
     */
    object(k: Key): import("./motion.js").TextObject | undefined;
    /** The keys that select text objects, first bound first, and what each selects. @returns {[Key, import('./motion.js').TextObject][]} */
    objects(): [Key, import("./motion.js").TextObject][];
    /**
     * Have the key written `spec` select `object` after `i` or `a`.
     * @param {string} spec
     * @param {import('./motion.js').TextObject} object
     * @returns {this}
     */
    bindObject(spec: string, object: import("./motion.js").TextObject): this;
    #private;
}
export type Key = import("./keys.js").Key;
export type Binding = {
    b: number;
    [field: string]: any;
};
