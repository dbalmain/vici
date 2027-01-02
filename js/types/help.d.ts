/**
 * What a binding does, and the heading to list it under.
 * @param {Binding} binding
 * @returns {Help}
 */
export function bindingHelp(binding: Binding): Help;
/**
 * What a text object covers, for a list of the keys after `i` and `a`.
 * @param {import('./motion.js').TextObject} object
 * @returns {string}
 */
export function objectDoes(object: import("./motion.js").TextObject): string;
/**
 * `Plain`'s key bindings and what each does, in display order.
 * @returns {PlainKeyHelp[]}
 */
export function plainHelp(): PlainKeyHelp[];
export type Binding = import("./keymap.js").Binding;
export type Motion = import("./motion.js").Motion;
export type InputKey = import("./input-key.js").InputKey;
export type PlainOp = import("./plain.js").PlainOp;
export type Help = {
    does: string;
    group: string;
};
export type PlainKeyHelp = {
    key: InputKey;
    does: string;
    group: string;
    extends: boolean;
};
