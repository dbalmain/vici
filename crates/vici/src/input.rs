//! The seam between an editor and the interpreter that gives keys meaning.
//!
//! An [`Input`] turns keys into edits and caret moves on a [`Surface`]. vi is
//! one ([`crate::Vi`]); a non-modal interpreter is another. The editor owns the
//! host operations — applying outside edits, replacing the text, jumping — and
//! tells the interpreter at the points where its own state has to follow, so
//! the shared mutation sequence lives once, in the editor, and each
//! interpreter only says what it does around it.

use crate::edit::Edit;
use crate::editor::Effect;
use crate::input_key::InputKey;
use crate::motion::Bound;
use crate::surface::{EditBatch, Surface};

/// What an interpreter reports about itself, for a host's indicator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct Status {
    /// A short name for the interpreter's state, such as vi's mode: `normal`,
    /// `insert`, `replace`, `visual` or `visual-line`.
    pub name: &'static str,
}

impl Status {
    #[must_use]
    pub const fn new(name: &'static str) -> Self {
        Self { name }
    }
}

/// A host's batch of edits once applied, as [`Input::after_host_edit`] sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct HostEdit<'a> {
    /// The edits in the order applied, each in the coordinates of the buffer
    /// it was applied to. Empty when the batch changed nothing.
    pub edits: &'a [Edit],
    /// Whether the host asked for the caret to be placed, with
    /// [`crate::ApplyOptions::cursor_after`].
    pub placed: bool,
    /// Where the edits alone carried the caret, before any placement or
    /// clamping. The caret itself is [`Surface::cursor`].
    pub carried: usize,
}

/// An input interpreter: what keys mean, and what its state does when a host
/// changes the surface underneath it.
///
/// Every hook but [`Self::handle_input`], [`Self::status`] and [`Self::bound`]
/// does nothing by default.
pub trait Input {
    /// Feed one key, as the host reported it.
    fn handle_input(&mut self, surface: &mut Surface, key: InputKey) -> Vec<Effect>;

    /// What a host shows of the interpreter's state.
    fn status(&self) -> Status;

    /// Where the caret may sit when a host places it: on a character, or
    /// also past a row's last one.
    fn bound(&self) -> Bound;

    /// A host batch has been validated and trimmed, and nothing has changed
    /// yet. An interpreter that keeps an undo group open across keys closes
    /// it here if the batch is to be a step of its own.
    fn before_host_edit(&mut self, surface: &mut Surface, batch: &EditBatch<'_>) {
        let _ = (surface, batch);
    }

    /// The batch is applied as its own undo step, if it changed anything, and
    /// the caret placed or carried. Positions the interpreter keeps have not
    /// been carried through `edit.edits` yet.
    fn after_host_edit(&mut self, surface: &mut Surface, edit: &HostEdit<'_>) {
        let _ = (surface, edit);
    }

    /// The host is about to replace the whole text; the caret is still where
    /// it was.
    fn before_reset(&mut self, surface: &mut Surface) {
        let _ = surface;
    }

    /// The text is replaced, as an undo step of its own, and the surface has
    /// forgotten its positions: the caret is at the start, with no selection
    /// or jumps.
    fn after_reset(&mut self, surface: &mut Surface) {
        let _ = surface;
    }

    /// The host moved the caret from `before` to `after`, both clamped,
    /// leaving `before` in the jump list.
    fn on_jump(&mut self, surface: &mut Surface, before: usize, after: usize) {
        let _ = (surface, before, after);
    }
}
