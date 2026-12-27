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
export type Binding = import("./keymap.js").Binding;
export type Motion = import("./motion.js").Motion;
export type Help = {
    does: string;
    group: string;
};
