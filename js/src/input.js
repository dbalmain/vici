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
/** @typedef {import('./surface.js').HostView} HostView */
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
 *   buffer it was applied to. Empty when the batch changed nothing. Frozen
 *   copies: the history and the host's effects keep their own.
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
 * - `eofIncludesCr?()`: whether a trailing lone `\r` at EOF counts as ordinary
 *   content on the last row (`false` by default, keeping vi's row-content
 *   rule; `Plain` returns `true`).
 * - `beforeHostEdit(view, batch)`: a host batch is validated and trimmed,
 *   and nothing has changed yet. The batch is frozen.
 * - `afterHostEdit(view, edit)`: the batch is applied, inside its group if it
 *   changed anything, and the caret placed or carried. Positions the
 *   interpreter keeps have not been carried through `edit.edits` yet.
 * - `beforeReset(view)`: the host is about to replace the whole text.
 * - `afterReset(view)`: the text is replaced and the surface has forgotten
 *   its positions.
 * - `onJump(view, before, after)`: the host moved the caret, leaving
 *   `before` in the jump list.
 * - `attach?(view)`: the interpreter is being installed in a new editor,
 *   whose surface the view shows. Installing is one-way: the editor refuses
 *   an interpreter another editor has installed. State an interpreter keeps
 *   about a document (offsets, an open undo group, a mode) describes the
 *   document it was used on, so the built-ins drop it here and keep only
 *   their configuration. `Plain` and `Vi` implement this interface only for
 *   the editor that installs them: their hooks and key handling are not
 *   public, and an editor is the only way to drive them.
 *
 * Hooks get a `HostView`, not the surface: they read it and may open or close
 * undo groups, and change nothing else, so a hook cannot invalidate the batch
 * being applied.
 *
 * The undo-step rule: the editor applies a batch that changes text inside an
 * undo group of its own, so the batch is an undo step of its own only if no
 * group of the interpreter's is open around it. One left open (vi's insert
 * session, when the batch asks to join it) takes the batch in, and it undoes
 * with whatever else that group holds. An interpreter that keeps a group open
 * across keys closes it in `beforeHostEdit` if the batch is to be a step of
 * its own, and may reopen it in `afterHostEdit`; likewise in `beforeReset`.
 *
 * @typedef {{
 *   handleInput(surface: Surface, key: InputKey): Effect[],
 *   status(): Status,
 *   bound(): number,
 *   eofIncludesCr?(): boolean,
 *   beforeHostEdit?(view: HostView, batch: Readonly<EditBatch>): void,
 *   afterHostEdit?(view: HostView, edit: Readonly<HostEdit>): void,
 *   beforeReset?(view: HostView): void,
 *   afterReset?(view: HostView): void,
 *   onJump?(view: HostView, before: number, after: number): void,
 *   attach?(view: HostView): void,
 * }} Input
 */

export {};
