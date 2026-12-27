/**
 * What one keystroke may repeat, in bytes of text. Past it, the command that
 * would repeat more does nothing and rings the bell.
 *
 * A count, or a macro that plays itself, can ask for more text than a string can
 * hold. Refusing beats making as many copies as fit, because nobody asked for
 * that number either. The size is what fits in well under a gigabyte here when
 * the text is all line breaks, and Rust must agree on it.
 */
export const MAX_REPEATED: number;
/**
 * The editor's door into a Vi, package-private: the `Input` it drives, and
 * vi's own queries and keys on the editor's surface. Nothing else reaches
 * them, so a Vi is driven only by the editor it is installed in, as in Rust,
 * where they are crate-private.
 * @type {(vi: Vi) => import('./input.js').Input}
 */
export let viDriver: (vi: Vi) => import("./input.js").Input;
/** @type {(vi: Vi, surface: Surface, key: Key) => Effect[]} */
export let viHandleKey: (vi: Vi, surface: Surface, key: Key) => Effect[];
/**
 * The visual selection on `surface`. A read: it changes nothing, not even an
 * insert group a host closed, which the next key replaces.
 * @type {(vi: Vi, surface: Surface) => [number, number] | null}
 */
export let viSelection: (vi: Vi, surface: Surface) => [number, number] | null;
/** @type {(vi: Vi, surface: Surface, line: string) => import('./editor.js').Substituted | { error: string } | null} */
export let viSubstitute: (vi: Vi, surface: Surface, line: string) => import("./editor.js").Substituted | {
    error: string;
} | null;
/** @type {(vi: Vi, surface: Surface, start: number, end: number) => Effect[]} */
export let viSelect: (vi: Vi, surface: Surface, start: number, end: number) => Effect[];
/** @type {(vi: Vi, surface: Surface) => number | null} */
export let viUndoGroupId: (vi: Vi, surface: Surface) => number | null;
/** @type {(vi: Vi, surface: Surface) => readonly import('./document.js').ReadonlyEdit[]} */
export let viInsertGroupEdits: (vi: Vi, surface: Surface) => readonly import("./document.js").ReadonlyEdit[];
/**
 * vi's state, and what keys mean to it. Install it in an editor with
 * `new Editor(text, keymap)` or `Editor.withInput(text, new Vi(keymap))`,
 * and drive it through the editor.
 */
export class Vi {
    /** @param {import('./keymap.js').Keymap} [keymap] */
    constructor(keymap?: import("./keymap.js").Keymap);
    /** vi's mode; it changes only through keys and the editor's host operations. @returns {number} */
    get mode(): number;
    /**
     * The insert session, non-null exactly while in insert or replace mode.
     * A frozen copy: like `mode`, it changes only through keys.
     * @returns {Readonly<InsertSession> | null}
     */
    get session(): Readonly<InsertSession> | null;
    /**
     * The offset remembered under a named or automatic mark.
     * @param {string} name
     * @returns {number | null}
     */
    mark(name: string): number | null;
    /** What keys mean. Bind in it to change them, or see `setKeymap`. @returns {Keymap} */
    get keymap(): Keymap;
    /**
     * Have keys mean what `keymap` says. A half-typed binding it does not hold
     * is dropped, with its count and operator: it would swallow the next key.
     * @param {Keymap} keymap
     * @returns {boolean} whether one was dropped
     */
    setKeymap(keymap: Keymap): boolean;
    /** The unnamed register. @returns {Register} */
    get register(): Register;
    /** The macro being recorded, as it stands. @returns {{ register: string, script: Key[] } | null} */
    get recording(): {
        register: string;
        script: Key[];
    } | null;
    /** The keys `.` would replay. @returns {Key[]} */
    get lastChange(): Key[];
    /** Keys of a partially-typed command, for a `showcmd` indicator. @returns {Key[]} */
    pendingKeys(): Key[];
    /** The keys of a half-typed binding, without its count. @returns {Key[]} */
    pendingPath(): Key[];
    /** The `/` or `?` line being typed, or null. @returns {string | null} */
    pendingSearch(): string | null;
    /** What a host shows of vi's state: the mode's name. @returns {{ name: string }} */
    status(): {
        name: string;
    };
    /** Where a host may place the caret: past a row's end only while typing. @returns {number} */
    bound(): number;
    #private;
}
export type Surface = import("./surface.js").Surface;
export type HostView = import("./surface.js").HostView;
export type Key = import("./keys.js").Key;
export type Edit = import("./buffer.js").Edit;
export type Point = import("./buffer.js").Point;
export type VisualMarks = {
    anchor: Point;
    cursor: Point;
    linewise: boolean;
};
export type VisualShape = {
    kind: number;
    rows: number;
    cols: number;
};
export type Span = import("./motion.js").Span;
/**
 * What `.` repeats.
 *
 * - `keys`: those of the command, after those that shaped the selection it ran on.
 * - `edit`: where the command begins in `keys`. Zero without a selection.
 * - `shape`: the selection's shape, when `gv` or a host made it and no keys did.
 */
export type Change = {
    keys: Key[];
    edit: number;
    shape: VisualShape | null;
};
export type Effect = import("./editor.js").Effect;
export type CommentToggle = {
    ranges: [number, number][];
    text: string;
};
export type TextEdit = import("./surface.js").TextEdit;
/**
 * What an insert or replace session has to remember until it ends.
 *
 * - `start`: where its text starts, carried through every edit. The text from
 *   there to the cursor is what `<C-u>` deletes and what a count repeats.
 * - `copies`: how many copies of the text `<Esc>` leaves behind: the count of
 *   `3i`, or 1 once the caret has moved somewhere the session did not type to.
 * - `rows`: `o` and `O` put each copy on a row of its own.
 * - `column`: the column `<Up>` and `<Down>` aim for instead of the caret's. In
 *   vi a counted insert leaves the remembered column where it was before the
 *   command, until the caret first moves; then it is the one reached. `null` without a count.
 */
export type InsertSession = {
    start: number;
    copies: number;
    rows: boolean;
    column: number | null;
};
import { Keymap } from './keymap.js';
import { Register } from './buffer.js';
