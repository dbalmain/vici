// The seam between an editor and the interpreter that gives keys meaning.
//
// An `Input` turns keys into edits and caret moves on a `Surface`. vi is one
// (`Vi`); a non-modal interpreter is another. The editor owns the host
// operations — applying outside edits, replacing the text, jumping — and calls
// the interpreter at the points where its own state has to follow, so the
// shared mutation sequence lives once, in the editor, and each interpreter
// only says what it does around it. The hooks are optional: a missing one does
// nothing.
//
// This module holds only types; Rust's `Input` trait is the same contract.

/** @typedef {import('./surface.js').Surface} Surface */
/** @typedef {import('./surface.js').EditBatch} EditBatch */
/** @typedef {import('./buffer.js').Edit} Edit */
/** @typedef {import('./editor.js').Effect} Effect */
/** @typedef {import('./input-key.js').InputKey} InputKey */

/**
 * What an interpreter reports about itself, for a host's indicator: `name` is
 * a short name for its state, such as vi's mode.
 * @typedef {{ name: string }} Status
 */

/**
 * A host's batch of edits once applied, as `afterHostEdit` sees it.
 *
 * - `edits`: the edits in the order applied, each in the coordinates of the
 *   buffer it was applied to. Empty when the batch changed nothing.
 * - `placed`: whether the host asked for the caret to be placed.
 * - `carried`: where the edits alone carried the caret, before any placement
 *   or clamping. The caret itself is the surface's.
 *
 * @typedef {{ edits: readonly Edit[], placed: boolean, carried: number }} HostEdit
 */

/**
 * An input interpreter.
 *
 * - `handleInput(surface, key)`: feed one key, as the host reported it.
 * - `status()`: what a host shows of its state.
 * - `bound()`: where the caret may sit when a host places it, `ON_CHAR` or
 *   `PAST_END` from `motion.js`.
 * - `beforeHostEdit(surface, batch)`: a host batch is validated and trimmed,
 *   and nothing has changed yet.
 * - `afterHostEdit(surface, edit)`: the batch is applied as its own undo step,
 *   if it changed anything, and the caret placed or carried. Positions the
 *   interpreter keeps have not been carried through `edit.edits` yet.
 * - `beforeReset(surface)`: the host is about to replace the whole text.
 * - `afterReset(surface)`: the text is replaced and the surface has forgotten
 *   its positions.
 * - `onJump(surface, before, after)`: the host moved the caret, leaving
 *   `before` in the jump list.
 *
 * @typedef {{
 *   handleInput(surface: Surface, key: InputKey): Effect[],
 *   status(): Status,
 *   bound(): number,
 *   beforeHostEdit?(surface: Surface, batch: EditBatch): void,
 *   afterHostEdit?(surface: Surface, edit: HostEdit): void,
 *   beforeReset?(surface: Surface): void,
 *   afterReset?(surface: Surface): void,
 *   onJump?(surface: Surface, before: number, after: number): void,
 * }} Input
 */

export {};
