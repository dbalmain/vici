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
use crate::history::GroupToken;
use crate::input_key::InputKey;
use crate::motion::Bound;
use crate::surface::{EditBatch, Surface};

/// The surface as an interpreter's hooks see it: every query, through
/// [`Self::surface`], and undo groups opened or closed on request. Nothing
/// else can change through it — not the text, the caret, or any position — so
/// a hook cannot invalidate the batch the editor is applying, or make an edit
/// that the effects returned to the host leave out.
///
/// ```
/// # use vici::{GroupToken, HostView};
/// fn close_my_group(view: &mut HostView<'_>, mine: GroupToken) {
///     let caret = view.surface().cursor();
///     if view.surface().holds_group(mine) {
///         view.end_owned_group(mine, caret);
///     }
/// }
/// ```
///
/// ```compile_fail
/// # use vici::{Bound, HostView};
/// fn move_the_caret(view: &mut HostView<'_>) {
///     view.surface().place(0, Bound::OnChar); // `surface()` is shared
/// }
/// ```
pub struct HostView<'a> {
    surface: &'a mut Surface,
}

impl<'a> HostView<'a> {
    pub(crate) fn new(surface: &'a mut Surface) -> Self {
        Self { surface }
    }

    /// The surface, to read.
    #[must_use]
    pub fn surface(&self) -> &Surface {
        self.surface
    }

    /// Open an undo group, or nest inside the open one, and return this
    /// begin's token; see [`Surface::begin_group`].
    pub fn begin_group(&mut self, caret: usize) -> GroupToken {
        self.surface.begin_group(caret)
    }

    /// End `token`'s begin and no other; see [`Surface::end_owned_group`].
    pub fn end_owned_group(&mut self, token: GroupToken, caret: usize) {
        self.surface.end_owned_group(token, caret);
    }

    /// Close the innermost undo group; see [`Surface::end_group`].
    pub fn end_group(&mut self, caret: usize) {
        self.surface.end_group(caret);
    }

    /// vi, in this crate, runs its hooks on the helpers its keys use, which
    /// take the whole surface. Its hooks only read and group through them;
    /// the shared fixtures pin what they do.
    pub(crate) fn surface_mut(&mut self) -> &mut Surface {
        self.surface
    }
}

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
/// does nothing by default. Hooks get a [`HostView`]: they read the surface
/// and may open or close undo groups, and change nothing else.
pub trait Input {
    /// Feed one key, as the host reported it.
    fn handle_input(&mut self, surface: &mut Surface, key: InputKey) -> Vec<Effect>;

    /// What a host shows of the interpreter's state.
    fn status(&self) -> Status;

    /// Where the caret may sit when a host places it: on a character, or
    /// also past a row's last one.
    fn bound(&self) -> Bound;

    /// Whether a trailing lone `\r` at EOF counts as ordinary content on the
    /// last row. `false` (the default) keeps vi's row-content rule;
    /// [`crate::Plain`] returns `true` so placement, movement, deletion and
    /// undo share one EOF rule.
    fn eof_includes_cr(&self) -> bool {
        false
    }

    /// A host batch has been validated and trimmed, and nothing has changed
    /// yet.
    ///
    /// The editor applies a batch that changes text inside an undo group of
    /// its own, so the batch is an undo step of its own only if no group of
    /// the interpreter's is open around it: one left open (vi's insert
    /// session, when the batch asks to join it) takes the batch in, and it
    /// undoes with whatever else that group holds. An interpreter that keeps
    /// a group open across keys closes it here if the batch is to be a step
    /// of its own, and may reopen it in [`Self::after_host_edit`].
    fn before_host_edit(&mut self, view: &mut HostView<'_>, batch: &EditBatch<'_>) {
        let _ = (view, batch);
    }

    /// The batch is applied, inside its group if it changed anything, and the
    /// caret placed or carried. Positions the interpreter keeps have not been
    /// carried through `edit.edits` yet.
    fn after_host_edit(&mut self, view: &mut HostView<'_>, edit: &HostEdit<'_>) {
        let _ = (view, edit);
    }

    /// The host is about to replace the whole text; the caret is still where
    /// it was. The replacement is an undo step of its own under the same rule
    /// as a batch, so an interpreter closes any group it holds open here.
    fn before_reset(&mut self, view: &mut HostView<'_>) {
        let _ = view;
    }

    /// The text is replaced and the surface has forgotten its positions: the
    /// caret is at the start, with no selection or jumps.
    fn after_reset(&mut self, view: &mut HostView<'_>) {
        let _ = view;
    }

    /// The interpreter is being installed in a new [`crate::Editor`], whose
    /// surface the view shows: [`crate::Editor::with_input`] and the other
    /// constructors call this before the editor is returned. A clone of a
    /// whole editor does not.
    ///
    /// State an interpreter keeps about a document (offsets, an open undo
    /// group, a mode) describes the document it was used on, so the
    /// built-in interpreters drop it here and keep only their
    /// configuration. An interpreter is driven only by the editor it is
    /// installed in. An interpreter that wraps another must forward this
    /// call, or the inner one keeps the state of whatever it last drove.
    fn attach(&mut self, view: &mut HostView<'_>) {
        let _ = view;
    }

    /// The host moved the caret from `before` to `after`, both clamped,
    /// leaving `before` in the jump list.
    fn on_jump(&mut self, view: &mut HostView<'_>, before: usize, after: usize) {
        let _ = (view, before, after);
    }
}
