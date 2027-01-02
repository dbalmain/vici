/** @typedef {import('./buffer.js').TextBuffer} TextBuffer */
/** @typedef {import('./buffer.js').Edit} Edit */
/** @typedef {import('./editor.js').Effect} Effect */
/** @typedef {import('./surface.js').Surface} Surface */
/** @typedef {import('./surface.js').HostView} HostView */
/** @typedef {import('./surface.js').EditBatch} EditBatch */
/** @typedef {import('./input-key.js').InputKey} InputKey */
/**
 * One primitive operation of `Plain`.
 * @typedef {
 *   | { op: 'moveLeft', extend: boolean }
 *   | { op: 'moveRight', extend: boolean }
 *   | { op: 'moveUp', extend: boolean }
 *   | { op: 'moveDown', extend: boolean }
 *   | { op: 'moveWordLeft', extend: boolean }
 *   | { op: 'moveWordRight', extend: boolean }
 *   | { op: 'moveRowStart', extend: boolean }
 *   | { op: 'moveRowEnd', extend: boolean }
 *   | { op: 'moveDocStart', extend: boolean }
 *   | { op: 'moveDocEnd', extend: boolean }
 *   | { op: 'pageUp', extend: boolean }
 *   | { op: 'pageDown', extend: boolean }
 *   | { op: 'selectAll' }
 *   | { op: 'select', anchor: number, cursor: number }
 *   | { op: 'insertText', text: string }
 *   | { op: 'commitText', text: string }
 *   | { op: 'cut' }
 *   | { op: 'insertNewline' }
 *   | { op: 'deleteBack' }
 *   | { op: 'deleteForward' }
 *   | { op: 'deleteWordBack' }
 *   | { op: 'deleteWordForward' }
 *   | { op: 'indent' }
 *   | { op: 'dedent' }
 *   | { op: 'breakGroup' }
 *   | { op: 'undo' }
 *   | { op: 'redo' }
 * } PlainOp
 */
/** @typedef {'typing' | 'backspace' | 'delete' | 'wordBackspace' | 'wordDelete' | 'atomic'} EditKind */
/**
 * The active selection on `surface` as a non-empty half-open byte range, or
 * `null` when collapsed.
 * @param {Surface} surface
 * @returns {[number, number] | null}
 */
export function plainSelection(surface: Surface): [number, number] | null;
/**
 * The selection's fixed end on `surface`, or `null` when collapsed.
 * @param {Surface} surface
 * @returns {number | null}
 */
export function plainAnchor(surface: Surface): number | null;
/**
 * Whether `key` has a Plain binding in `surface`'s selection state.
 * @param {Surface} surface
 * @param {InputKey} key
 */
export function plainClaimsKey(surface: Surface, key: InputKey): boolean;
/**
 * Package-private access to Plain's binding table for `plainHelp`.
 * @returns {readonly PlainBindingSpec[]}
 */
export function plainBindings(): readonly PlainBindingSpec[];
/**
 * The editor's door into a Plain, package-private: the `Input` it drives,
 * and Plain's own operations on the editor's surface. Nothing else reaches
 * them, so a Plain is driven only by the editor it is installed in, as in
 * Rust, where they are crate-private.
 * @type {(plain: Plain) => import('./input.js').Input}
 */
export let plainDriver: (plain: Plain) => import("./input.js").Input;
/** @type {(plain: Plain, surface: Surface, action: PlainOp) => Effect[]} */
export let performPlain: (plain: Plain, surface: Surface, action: PlainOp) => Effect[];
/** @type {(plain: Plain, surface: Surface) => number | null} */
export let plainUndoGroupId: (plain: Plain, surface: Surface) => number | null;
/**
 * Non-modal editing interpreter. Install it in an editor with
 * `Editor.withInput(text, new Plain())` or `Editor.plain(text)`, and drive
 * it through the editor.
 */
export class Plain {
    /**
     * What a host shows of Plain's state. A subclass may override it to relabel
     * the status `Editor.status()` reports.
     * @returns {import('./input.js').Status}
     */
    status(): import("./input.js").Status;
    /**
     * Where a host may place the caret: always past a row's end. Reports the
     * policy; overriding it changes what this returns, not what the editor uses.
     * @returns {number}
     */
    bound(): number;
    /** Whether a final CR belongs to the last row; reports the policy, as `bound` does. @returns {boolean} */
    eofIncludesCr(): boolean;
    #private;
}
export type TextBuffer = import("./buffer.js").TextBuffer;
export type Edit = import("./buffer.js").Edit;
export type Effect = import("./editor.js").Effect;
export type Surface = import("./surface.js").Surface;
export type HostView = import("./surface.js").HostView;
export type EditBatch = import("./surface.js").EditBatch;
export type InputKey = import("./input-key.js").InputKey;
/**
 * One primitive operation of `Plain`.
 */
export type PlainOp = any | {
    op: "moveLeft";
    extend: boolean;
} | {
    op: "moveRight";
    extend: boolean;
} | {
    op: "moveUp";
    extend: boolean;
} | {
    op: "moveDown";
    extend: boolean;
} | {
    op: "moveWordLeft";
    extend: boolean;
} | {
    op: "moveWordRight";
    extend: boolean;
} | {
    op: "moveRowStart";
    extend: boolean;
} | {
    op: "moveRowEnd";
    extend: boolean;
} | {
    op: "moveDocStart";
    extend: boolean;
} | {
    op: "moveDocEnd";
    extend: boolean;
} | {
    op: "pageUp";
    extend: boolean;
} | {
    op: "pageDown";
    extend: boolean;
} | {
    op: "selectAll";
} | {
    op: "select";
    anchor: number;
    cursor: number;
} | {
    op: "insertText";
    text: string;
} | {
    op: "commitText";
    text: string;
} | {
    op: "cut";
} | {
    op: "insertNewline";
} | {
    op: "deleteBack";
} | {
    op: "deleteForward";
} | {
    op: "deleteWordBack";
} | {
    op: "deleteWordForward";
} | {
    op: "indent";
} | {
    op: "dedent";
} | {
    op: "breakGroup";
} | {
    op: "undo";
} | {
    op: "redo";
};
export type EditKind = "typing" | "backspace" | "delete" | "wordBackspace" | "wordDelete" | "atomic";
export type ShiftRule = "exact" | "extend" | "any";
export type PlainBindingSpec = {
    readonly key: InputKey;
    readonly shift: ShiftRule;
    readonly selectedOnly: boolean;
    readonly op: (extend: boolean) => PlainOp;
};
