//! The non-modal input interpreter (`Plain`): VS Code-style editing primitives.
//!
//! # Selection model
//!
//! Plain always rests with [`Bound::PastEnd`] and keeps a directed selection on
//! [`Surface`]: `cursor` is the active end and `anchor` is the fixed end (`None`
//! when collapsed; Plain never leaves `anchor == Some(cursor)`).
//!
//! - Typing, Enter and deletion replace/remove the active selection and
//!   collapse it.
//! - Indenting a selection and dedenting preserve the directed selection,
//!   shifting both endpoints through the row edits.
//! - Undo restores the pre-edit directed selection; redo restores the post-edit
//!   caret or directed selection.

use std::ops::Range;

use crate::buffer::Buffer;
use crate::command::Scroll;
use crate::editor::Effect;
use crate::history::{GroupToken, Step};
use crate::host::Indent;
use crate::input::{HostEdit, HostView, Input, Status};
use crate::input_key::InputKey;
use crate::key::{KeyCode, Mods};
use crate::motion::{self, Bound, Class, STICKY_END};
use crate::surface::{EditBatch, RowIndent, Surface};
use crate::vi::MAX_REPEATED;

/// One primitive operation of [`Plain`].
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum PlainOp {
    MoveLeft {
        extend: bool,
    },
    MoveRight {
        extend: bool,
    },
    MoveUp {
        extend: bool,
    },
    MoveDown {
        extend: bool,
    },
    MoveWordLeft {
        extend: bool,
    },
    MoveWordRight {
        extend: bool,
    },
    MoveRowStart {
        extend: bool,
    },
    MoveRowEnd {
        extend: bool,
    },
    MoveDocStart {
        extend: bool,
    },
    MoveDocEnd {
        extend: bool,
    },
    PageUp {
        extend: bool,
    },
    PageDown {
        extend: bool,
    },
    SelectAll,
    /// Place the anchor and the caret at host byte offsets, as a pointer does.
    Select {
        anchor: usize,
        cursor: usize,
    },
    InsertText(String),
    /// Insert committed clipboard or IME text as one undo step.
    CommitText(String),
    /// Remove the selection as one undo step after the host copies it.
    Cut,
    InsertNewline,
    DeleteBack,
    DeleteForward,
    DeleteWordBack,
    DeleteWordForward,
    Indent,
    Dedent,
    BreakGroup,
    Undo,
    Redo,
}

/// Post-edit caret and selection saved when a Plain edit finishes, so later
/// navigation before the group closes cannot overwrite the redo checkpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PostEdit {
    cursor: usize,
    anchor: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EditKind {
    Typing,
    Backspace,
    Delete,
    WordBackspace,
    WordDelete,
    Atomic,
}

#[derive(Debug, Clone)]
struct OpenGroup {
    kind: EditKind,
    id: u64,
    /// Plain's begin of the group, checked before every use: once a host has
    /// ended it, the group is no longer Plain's.
    token: GroupToken,
    after: PostEdit,
}

/// Non-modal editing interpreter.
///
/// Driven through an [`crate::Editor`] only: build one with
/// [`crate::Editor::plain`] or [`crate::Editor::with_input`], which keeps
/// none of a used Plain's state about another document.
#[derive(Debug, Clone, Default)]
pub struct Plain {
    open_group: Option<OpenGroup>,
    /// The group Plain opens around a host batch or reset, from the hook
    /// before it to the hook after.
    bracket: Option<GroupToken>,
    next_group_id: u64,
}

impl Plain {
    #[must_use]
    pub const fn new() -> Self {
        Self {
            open_group: None,
            bracket: None,
            next_group_id: 0,
        }
    }

    /// Whether this key has a Plain binding in the current selection state.
    #[must_use]
    pub(crate) fn claims_key(surface: &Surface, key: InputKey) -> bool {
        binding(key, Self::selection(surface).is_some()).is_some()
    }

    /// The active selection as a non-empty half-open byte range, or `None` when
    /// collapsed.
    #[must_use]
    pub(crate) fn selection(surface: &Surface) -> Option<Range<usize>> {
        let anchor = Self::anchor(surface)?;
        Some(anchor.min(surface.cursor)..anchor.max(surface.cursor))
    }

    /// The selection's fixed end, or `None` when collapsed.
    #[must_use]
    pub(crate) fn anchor(surface: &Surface) -> Option<usize> {
        surface.anchor.filter(|&anchor| anchor != surface.cursor)
    }

    /// Run one primitive operation on `surface`.
    pub(crate) fn perform(&mut self, surface: &mut Surface, op: PlainOp) -> Vec<Effect> {
        match op {
            PlainOp::MoveLeft { extend } => {
                self.move_left(surface, extend);
                Vec::new()
            }
            PlainOp::MoveRight { extend } => {
                self.move_right(surface, extend);
                Vec::new()
            }
            PlainOp::MoveUp { extend } => {
                self.move_up(surface, extend);
                Vec::new()
            }
            PlainOp::MoveDown { extend } => {
                self.move_down(surface, extend);
                Vec::new()
            }
            PlainOp::MoveWordLeft { extend } => {
                self.move_word_left(surface, extend);
                Vec::new()
            }
            PlainOp::MoveWordRight { extend } => {
                self.move_word_right(surface, extend);
                Vec::new()
            }
            PlainOp::MoveRowStart { extend } => {
                self.move_row_start(surface, extend);
                Vec::new()
            }
            PlainOp::MoveRowEnd { extend } => {
                self.move_row_end(surface, extend);
                Vec::new()
            }
            PlainOp::MoveDocStart { extend } => {
                self.move_doc_start(surface, extend);
                Vec::new()
            }
            PlainOp::MoveDocEnd { extend } => {
                self.move_doc_end(surface, extend);
                Vec::new()
            }
            PlainOp::PageUp { extend } => self.page_up(surface, extend),
            PlainOp::PageDown { extend } => self.page_down(surface, extend),
            PlainOp::SelectAll => {
                self.select_all(surface);
                Vec::new()
            }
            PlainOp::Select { anchor, cursor } => {
                self.select(surface, anchor, cursor);
                Vec::new()
            }
            PlainOp::InsertText(text) => self.insert_text(surface, &text),
            PlainOp::CommitText(text) => self.commit_text(surface, &text),
            PlainOp::Cut => self.cut(surface),
            PlainOp::InsertNewline => self.insert_newline(surface),
            PlainOp::DeleteBack => self.delete_back(surface),
            PlainOp::DeleteForward => self.delete_forward(surface),
            PlainOp::DeleteWordBack => self.delete_word_back(surface),
            PlainOp::DeleteWordForward => self.delete_word_forward(surface),
            PlainOp::Indent => self.indent(surface),
            PlainOp::Dedent => self.dedent(surface),
            PlainOp::BreakGroup => {
                self.break_group(surface);
                Vec::new()
            }
            PlainOp::Undo => self.undo(surface),
            PlainOp::Redo => self.redo(surface),
        }
    }

    // -- movement --------------------------------------------------------

    /// Move one grapheme left, crossing row ends (LF and CRLF). Without
    /// `extend`, an active selection collapses to its start without stepping.
    pub(crate) fn move_left(&mut self, surface: &mut Surface, extend: bool) {
        if !extend && let Some(selection) = Self::selection(surface) {
            self.move_to(surface, selection.start, false, None);
            return;
        }
        let target = grapheme_left_across(surface.buffer(), surface.cursor);
        self.move_to(surface, target, extend, None);
    }

    /// Move one grapheme right, crossing row ends (LF and CRLF). Without
    /// `extend`, an active selection collapses to its end without stepping.
    pub(crate) fn move_right(&mut self, surface: &mut Surface, extend: bool) {
        if !extend && let Some(selection) = Self::selection(surface) {
            self.move_to(surface, selection.end, false, None);
            return;
        }
        let target = grapheme_right_across(surface.buffer(), surface.cursor);
        self.move_to(surface, target, extend, None);
    }

    /// Move one row up, preserving the preferred column. On row 0, moves to
    /// byte 0.
    pub(crate) fn move_up(&mut self, surface: &mut Surface, extend: bool) {
        self.move_vertical(surface, true, 1, extend);
    }

    /// Move one row down, preserving the preferred column. On the last row,
    /// moves to its content end.
    pub(crate) fn move_down(&mut self, surface: &mut Surface, extend: bool) {
        self.move_vertical(surface, false, 1, extend);
    }

    /// Move left by one word (VS Code policy: runs of word chars, runs of
    /// punctuation, whitespace skipped; crosses row ends one break at a time).
    pub(crate) fn move_word_left(&mut self, surface: &mut Surface, extend: bool) {
        let target = word_left(surface.buffer(), surface.cursor);
        self.move_to(surface, target, extend, None);
    }

    /// Move right by one word (VS Code policy: runs of word chars, runs of
    /// punctuation, whitespace skipped; crosses row ends one break at a time).
    pub(crate) fn move_word_right(&mut self, surface: &mut Surface, extend: bool) {
        let target = word_right(surface.buffer(), surface.cursor);
        self.move_to(surface, target, extend, None);
    }

    /// Move to column 0 of the current row.
    pub(crate) fn move_row_start(&mut self, surface: &mut Surface, extend: bool) {
        let row = surface.buffer().byte_to_point(surface.cursor).row;
        let target = surface.buffer().row_range(row).start;
        self.move_to(surface, target, extend, None);
    }

    /// Move to the end of the current row (before LF/CRLF, or EOF on the last
    /// row) and set the row-end vertical goal.
    pub(crate) fn move_row_end(&mut self, surface: &mut Surface, extend: bool) {
        let row = surface.buffer().byte_to_point(surface.cursor).row;
        let target = plain_row_end(surface.buffer(), row);
        self.move_to(surface, target, extend, Some(STICKY_END));
    }

    /// Move to the start of the document.
    pub(crate) fn move_doc_start(&mut self, surface: &mut Surface, extend: bool) {
        self.move_to(surface, 0, extend, None);
    }

    /// Move to the end of the document (`len_bytes`).
    pub(crate) fn move_doc_end(&mut self, surface: &mut Surface, extend: bool) {
        let target = surface.buffer().len_bytes();
        self.move_to(surface, target, extend, None);
    }

    /// Move up by one viewport page (two rows of overlap, matching vi) and
    /// request a host scroll. Without a reported viewport height, leaves the
    /// caret alone.
    pub(crate) fn page_up(&mut self, surface: &mut Surface, extend: bool) -> Vec<Effect> {
        if surface.viewport.height != 0 {
            let rows = surface.viewport.height.saturating_sub(2).max(1);
            self.move_vertical(surface, true, rows, extend);
        }
        vec![Effect::Scroll(Scroll::PageUp)]
    }

    /// Move down by one viewport page (two rows of overlap, matching vi) and
    /// request a host scroll. Without a reported viewport height, leaves the
    /// caret alone.
    pub(crate) fn page_down(&mut self, surface: &mut Surface, extend: bool) -> Vec<Effect> {
        if surface.viewport.height != 0 {
            let rows = surface.viewport.height.saturating_sub(2).max(1);
            self.move_vertical(surface, false, rows, extend);
        }
        vec![Effect::Scroll(Scroll::PageDown)]
    }

    /// Select the entire buffer (`anchor = 0`, `cursor = len_bytes`), or
    /// collapse if empty.
    pub(crate) fn select_all(&mut self, surface: &mut Surface) {
        let end = surface.buffer().len_bytes();
        let before = (surface.cursor, surface.anchor);
        place_plain(surface, end);
        surface.anchor = (end > 0).then_some(0);
        if before != (surface.cursor, surface.anchor) {
            self.break_group(surface);
        }
    }

    /// Set the directed selection from host byte offsets, such as a pointer's
    /// press and its current position. Each end is clamped to the buffer and
    /// moved back to a grapheme boundary, so it never splits a character or a
    /// CRLF. Equal ends collapse to a caret.
    pub(crate) fn select(&mut self, surface: &mut Surface, anchor: usize, cursor: usize) {
        let before = (surface.cursor, surface.anchor);
        surface.place_selection(Some(anchor), cursor, Bound::PastEnd, true);
        if before != (surface.cursor, surface.anchor) {
            self.break_group(surface);
        }
    }

    fn move_vertical(&mut self, surface: &mut Surface, up: bool, amount: usize, extend: bool) {
        let buf = surface.buffer();
        let (base, sticky) = if !extend && let Some(selection) = Self::selection(surface) {
            let base = if up { selection.start } else { selection.end };
            (base, plain_grapheme_col(buf, base))
        } else {
            (surface.cursor, surface.sticky)
        };
        let row = buf.byte_to_point(base).row;
        let last_row = buf.len_rows() - 1;
        let (target, sticky_override) = if up {
            if row == 0 {
                (0, None)
            } else {
                let target_row = row.saturating_sub(amount);
                (plain_byte_at_col(buf, target_row, sticky), Some(sticky))
            }
        } else if row == last_row {
            (plain_row_end(buf, last_row), None)
        } else {
            let target_row = row.saturating_add(amount).min(last_row);
            (plain_byte_at_col(buf, target_row, sticky), Some(sticky))
        };
        self.move_to(surface, target, extend, sticky_override);
    }

    fn move_to(
        &mut self,
        surface: &mut Surface,
        target: usize,
        extend: bool,
        sticky: Option<usize>,
    ) {
        let before = (surface.cursor, surface.anchor);
        if extend {
            if surface.anchor.is_none() || surface.anchor == Some(surface.cursor) {
                surface.anchor = Some(surface.cursor);
            }
            surface.cursor = target;
            if surface.anchor == Some(surface.cursor) {
                surface.anchor = None;
            }
        } else {
            surface.anchor = None;
            surface.cursor = target;
        }
        surface.sticky = sticky.unwrap_or_else(|| plain_grapheme_col(surface.buffer(), target));
        if before != (surface.cursor, surface.anchor) {
            self.break_group(surface);
        }
    }

    // -- edits -----------------------------------------------------------

    /// Insert `text`, replacing any active selection and collapsing it.
    pub(crate) fn insert_text(&mut self, surface: &mut Surface, text: &str) -> Vec<Effect> {
        self.insert(surface, text, EditKind::Typing)
    }

    /// Apply a clipboard or IME commit as a single, isolated step.
    pub(crate) fn commit_text(&mut self, surface: &mut Surface, text: &str) -> Vec<Effect> {
        self.break_group(surface);
        self.insert(surface, text, EditKind::Atomic)
    }

    fn insert(&mut self, surface: &mut Surface, text: &str, kind: EditKind) -> Vec<Effect> {
        if text.is_empty() {
            return Vec::new();
        }
        let range = Self::selection(surface).unwrap_or(surface.cursor..surface.cursor);
        self.replace_and_collapse(surface, range, text, kind)
    }

    /// Insert a newline copying the row's leading spaces/tabs up to the
    /// insertion point, replacing any active selection and collapsing it.
    /// Continuation (syntax-aware indent, list markers, etc.) belongs to the
    /// host.
    pub(crate) fn insert_newline(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = Self::selection(surface).unwrap_or(surface.cursor..surface.cursor);
        let indent = leading_whitespace(surface.buffer(), range.start);
        let mut inserted = String::with_capacity(1 + indent.len());
        inserted.push('\n');
        inserted.push_str(&indent);
        self.replace_and_collapse(surface, range, &inserted, EditKind::Atomic)
    }

    /// Delete the active selection, or one grapheme backward (crossing LF/CRLF
    /// atomically). Collapses any selection.
    pub(crate) fn delete_back(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = if let Some(selection) = Self::selection(surface) {
            selection
        } else {
            let start = grapheme_left_across(surface.buffer(), surface.cursor);
            if start == surface.cursor {
                return Vec::new();
            }
            start..surface.cursor
        };
        self.replace_and_collapse(surface, range, "", EditKind::Backspace)
    }

    /// Delete the active selection, or one grapheme forward (crossing LF/CRLF
    /// atomically). Collapses any selection.
    pub(crate) fn delete_forward(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = if let Some(selection) = Self::selection(surface) {
            selection
        } else {
            let end = grapheme_right_across(surface.buffer(), surface.cursor);
            if end == surface.cursor {
                return Vec::new();
            }
            surface.cursor..end
        };
        self.replace_and_collapse(surface, range, "", EditKind::Delete)
    }

    /// Delete the active selection, or one word backward (VS Code policy).
    /// Collapses any selection.
    pub(crate) fn delete_word_back(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = if let Some(selection) = Self::selection(surface) {
            selection
        } else {
            let start = word_left(surface.buffer(), surface.cursor);
            if start == surface.cursor {
                return Vec::new();
            }
            start..surface.cursor
        };
        self.replace_and_collapse(surface, range, "", EditKind::WordBackspace)
    }

    /// Delete the active selection, or one word forward (VS Code policy).
    /// Collapses any selection.
    pub(crate) fn delete_word_forward(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = if let Some(selection) = Self::selection(surface) {
            selection
        } else {
            let end = word_right(surface.buffer(), surface.cursor);
            if end == surface.cursor {
                return Vec::new();
            }
            surface.cursor..end
        };
        self.replace_and_collapse(surface, range, "", EditKind::WordDelete)
    }

    /// Cut the selection after the host has put its text on the clipboard.
    pub(crate) fn cut(&mut self, surface: &mut Surface) -> Vec<Effect> {
        self.break_group(surface);
        match Self::selection(surface) {
            Some(range) => self.replace_and_collapse(surface, range, "", EditKind::Atomic),
            None => Vec::new(),
        }
    }

    /// With a selection: indent every non-empty covered row and preserve the
    /// directed selection. Without a selection: insert one tab or spaces to
    /// the next `shift_width` stop.
    pub(crate) fn indent(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let Some(selection) = Self::selection(surface) else {
            let text = tab_insertion(surface.buffer(), surface.cursor, surface.indent);
            return self.insert(surface, &text, EditKind::Atomic);
        };
        if surface.indent.shift_width == 0 {
            return Vec::new();
        }
        let (first, last) = covered_rows(surface.buffer(), selection);
        self.shift_rows(surface, first, last, true)
    }

    /// Dedent every covered row (or the current row when collapsed) by up to
    /// one indent level, preserving any directed selection.
    pub(crate) fn dedent(&mut self, surface: &mut Surface) -> Vec<Effect> {
        if surface.indent.shift_width == 0 {
            return Vec::new();
        }
        let (first, last) = if let Some(selection) = Self::selection(surface) {
            covered_rows(surface.buffer(), selection)
        } else {
            let row = surface.buffer().byte_to_point(surface.cursor).row;
            (row, row)
        };
        self.shift_rows(surface, first, last, false)
    }

    fn shift_rows(
        &mut self,
        surface: &mut Surface,
        first: usize,
        last: usize,
        right: bool,
    ) -> Vec<Effect> {
        let indent = surface.indent;
        let buf = surface.buffer();
        let shifted: Vec<_> = (first..=last)
            .rev()
            .filter_map(|row| RowIndent::shifted(buf, row, indent, right, 1))
            .collect();
        // Weighed before anything is rendered: a wide tab stop makes even a
        // left shift render each tab as that many spaces. Past vi's limit on
        // what one keystroke may add, the shift does nothing.
        let growth = shifted
            .iter()
            .fold(0_usize, |sum, row| sum.saturating_add(row.growth(indent)));
        if growth > MAX_REPEATED {
            return Vec::new();
        }
        let edits: Vec<_> = shifted
            .into_iter()
            .filter_map(|row| row.edit(buf, indent))
            .collect();
        if edits.is_empty() {
            return Vec::new();
        }
        self.ensure_group(surface, EditKind::Atomic);
        let mut anchor = Self::anchor(surface);
        let mut cursor = surface.cursor;
        let mut effects = Vec::new();
        for (range, rendered) in edits {
            let edit = surface.replace(range, &rendered);
            cursor = edit.shift(cursor);
            anchor = anchor.map(|a| edit.shift(a));
            effects.push(Effect::Edit(edit));
        }
        place_plain(surface, cursor);
        surface.anchor = anchor
            .map(|a| clamp_plain(surface.buffer(), a))
            .filter(|&a| a != surface.cursor);
        self.note_group_end(surface);
        effects
    }

    // -- history ---------------------------------------------------------

    /// Explicitly close any open undo group, recording the saved post-edit
    /// caret and selection as its redo checkpoint.
    pub(crate) fn break_group(&mut self, surface: &mut Surface) {
        self.forget_ended(surface);
        if let Some(group) = self.open_group.take() {
            surface.end_group_at(group.token, group.after.cursor, group.after.anchor);
        }
    }

    /// The open group a host can arm an idle timeout for, as Plain last saw
    /// it.
    fn undo_group_id(&self) -> Option<u64> {
        self.open_group.as_ref().map(|group| group.id)
    }

    /// Close the group if it is still the one the host armed.
    pub(crate) fn break_idle_group(&mut self, surface: &mut Surface, id: u64) {
        if self.undo_group_id() == Some(id) {
            self.break_group(surface);
        }
    }

    /// Close any open group so its post-edit checkpoint is preserved for redo,
    /// then undo one step and restore its pre-edit directed selection.
    pub(crate) fn undo(&mut self, surface: &mut Surface) -> Vec<Effect> {
        self.break_group(surface);
        step_effects(surface.undo_with_selection(Bound::PastEnd, true))
    }

    /// Redo one step and restore its post-edit caret or directed selection.
    pub(crate) fn redo(&mut self, surface: &mut Surface) -> Vec<Effect> {
        self.break_group(surface);
        step_effects(surface.redo_with_selection(Bound::PastEnd, true))
    }

    fn replace_and_collapse(
        &mut self,
        surface: &mut Surface,
        range: Range<usize>,
        text: &str,
        kind: EditKind,
    ) -> Vec<Effect> {
        if range.len() == text.len() && surface.buffer().text_in(range.clone()) == text {
            self.move_to(surface, range.end, false, None);
            return Vec::new();
        }
        self.ensure_group(surface, kind);
        let edit = surface.replace(range, text);
        let buf = surface.buffer();
        let mut caret = edit.new_end_byte;
        let start = clamp_plain(buf, caret);
        if !text.is_empty() && start < caret {
            // Inserting before a combining mark can put the edit end inside
            // the new cluster. Keep typing after the inserted text.
            caret = grapheme_right_across(buf, start);
        }
        surface.anchor = None;
        place_plain(surface, caret);
        self.note_group_end(surface);
        vec![Effect::Edit(edit)]
    }

    fn ensure_group(&mut self, surface: &mut Surface, kind: EditKind) {
        self.forget_ended(surface);
        if self
            .open_group
            .as_ref()
            .is_some_and(|group| group.kind == kind)
        {
            return;
        }
        self.break_group(surface);
        let anchor = Self::anchor(surface);
        let token = surface.begin_group_at(surface.cursor, anchor);
        self.next_group_id += 1;
        self.open_group = Some(OpenGroup {
            kind,
            id: self.next_group_id,
            token,
            after: PostEdit {
                cursor: surface.cursor,
                anchor,
            },
        });
    }

    /// Forget a group whose begin a host has ended: the group, or the level
    /// Plain had in it, is no longer Plain's to close. Every operation that
    /// edits or groups reaches this before changing anything.
    fn forget_ended(&mut self, surface: &Surface) {
        if self
            .open_group
            .as_ref()
            .is_some_and(|group| !surface.holds_group(group.token))
        {
            self.open_group = None;
        }
    }

    /// The open group's id, if Plain's begin of it is still outstanding.
    pub(crate) fn open_group_on(&self, surface: &Surface) -> Option<u64> {
        self.open_group
            .as_ref()
            .filter(|group| surface.holds_group(group.token))
            .map(|group| group.id)
    }

    fn note_group_end(&mut self, surface: &mut Surface) {
        let after = PostEdit {
            cursor: surface.cursor,
            anchor: Self::anchor(surface),
        };
        let group = self
            .open_group
            .as_mut()
            .expect("Plain edit has an open group");
        group.after = after;
        if group.kind == EditKind::Atomic {
            self.break_group(surface);
        }
    }
}

impl Input for Plain {
    fn handle_input(&mut self, surface: &mut Surface, key: InputKey) -> Vec<Effect> {
        match binding(key, Self::selection(surface).is_some()) {
            Some(op) => self.perform(surface, op),
            None => Vec::new(),
        }
    }

    fn status(&self) -> Status {
        Status::new("plain")
    }

    fn bound(&self) -> Bound {
        Bound::PastEnd
    }

    fn eof_includes_cr(&self) -> bool {
        true
    }

    /// Plain's state about a document is its open group and its bracket
    /// around a host change; an editor that installs it starts with neither.
    fn attach(&mut self, _view: &mut HostView<'_>) {
        self.open_group = None;
        self.bracket = None;
    }

    fn before_host_edit(&mut self, view: &mut HostView<'_>, batch: &EditBatch<'_>) {
        let surface = view.surface_mut();
        self.break_group(surface);
        if batch.changes_text() {
            // Enclose the editor's caret-only batch group with Plain's
            // selection checkpoints.
            self.bracket = Some(surface.begin_group_at(surface.cursor, Self::anchor(surface)));
        }
    }

    fn after_host_edit(&mut self, view: &mut HostView<'_>, _edit: &HostEdit<'_>) {
        if let Some(bracket) = self.bracket.take() {
            let surface = view.surface_mut();
            surface.end_group_at(bracket, surface.cursor, Self::anchor(surface));
        }
    }

    fn before_reset(&mut self, view: &mut HostView<'_>) {
        let surface = view.surface_mut();
        self.break_group(surface);
        let anchor = Self::anchor(surface);
        self.bracket = Some(surface.begin_group_at(surface.cursor, anchor));
    }

    fn after_reset(&mut self, view: &mut HostView<'_>) {
        if let Some(bracket) = self.bracket.take() {
            let surface = view.surface_mut();
            surface.end_group_at(bracket, surface.cursor, None);
        }
    }

    fn on_jump(&mut self, view: &mut HostView<'_>, before: usize, after: usize) {
        if before != after {
            self.break_group(view.surface_mut());
        }
    }
}

// ---------------------------------------------------------------------------
// key bindings
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ShiftRule {
    /// Shift must match `key.mods`.
    Exact,
    /// Without Shift moves; with Shift extends the selection.
    Extend,
    /// Shift is ignored (both unshifted and shifted run the action).
    Any,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PlainAction {
    MoveLeft,
    MoveRight,
    MoveUp,
    MoveDown,
    MoveWordLeft,
    MoveWordRight,
    MoveRowStart,
    MoveRowEnd,
    MoveDocStart,
    MoveDocEnd,
    PageUp,
    PageDown,
    SelectAll,
    DeleteBack,
    DeleteForward,
    DeleteWordBack,
    DeleteWordForward,
    Indent,
    Dedent,
    InsertNewline,
    Undo,
    Redo,
}

impl PlainAction {
    const fn to_op(self, extend: bool) -> PlainOp {
        match self {
            Self::MoveLeft => PlainOp::MoveLeft { extend },
            Self::MoveRight => PlainOp::MoveRight { extend },
            Self::MoveUp => PlainOp::MoveUp { extend },
            Self::MoveDown => PlainOp::MoveDown { extend },
            Self::MoveWordLeft => PlainOp::MoveWordLeft { extend },
            Self::MoveWordRight => PlainOp::MoveWordRight { extend },
            Self::MoveRowStart => PlainOp::MoveRowStart { extend },
            Self::MoveRowEnd => PlainOp::MoveRowEnd { extend },
            Self::MoveDocStart => PlainOp::MoveDocStart { extend },
            Self::MoveDocEnd => PlainOp::MoveDocEnd { extend },
            Self::PageUp => PlainOp::PageUp { extend },
            Self::PageDown => PlainOp::PageDown { extend },
            Self::SelectAll => PlainOp::SelectAll,
            Self::DeleteBack => PlainOp::DeleteBack,
            Self::DeleteForward => PlainOp::DeleteForward,
            Self::DeleteWordBack => PlainOp::DeleteWordBack,
            Self::DeleteWordForward => PlainOp::DeleteWordForward,
            Self::Indent => PlainOp::Indent,
            Self::Dedent => PlainOp::Dedent,
            Self::InsertNewline => PlainOp::InsertNewline,
            Self::Undo => PlainOp::Undo,
            Self::Redo => PlainOp::Redo,
        }
    }
}

/// One row of [`Plain`]'s binding table, read by both `binding` and `plain_help`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct PlainBindingSpec {
    pub(crate) key: InputKey,
    shift: ShiftRule,
    selected_only: bool,
    action: PlainAction,
}

impl PlainBindingSpec {
    const fn new(
        code: KeyCode,
        mods: Mods,
        shift: ShiftRule,
        selected_only: bool,
        action: PlainAction,
    ) -> Self {
        Self {
            key: InputKey::new(code, mods),
            shift,
            selected_only,
            action,
        }
    }

    pub(crate) const fn op(self, extend: bool) -> PlainOp {
        self.action.to_op(extend)
    }

    pub(crate) const fn extends(self) -> bool {
        matches!(self.shift, ShiftRule::Extend)
    }
}

/// Plain's key bindings in display order. Both key dispatch and [`crate::plain_help`]
/// read this table so they cannot disagree.
const PLAIN_BINDINGS: &[PlainBindingSpec] = &[
    PlainBindingSpec::new(
        KeyCode::Left,
        Mods::NONE,
        ShiftRule::Extend,
        false,
        PlainAction::MoveLeft,
    ),
    PlainBindingSpec::new(
        KeyCode::Right,
        Mods::NONE,
        ShiftRule::Extend,
        false,
        PlainAction::MoveRight,
    ),
    PlainBindingSpec::new(
        KeyCode::Up,
        Mods::NONE,
        ShiftRule::Extend,
        false,
        PlainAction::MoveUp,
    ),
    PlainBindingSpec::new(
        KeyCode::Down,
        Mods::NONE,
        ShiftRule::Extend,
        false,
        PlainAction::MoveDown,
    ),
    PlainBindingSpec::new(
        KeyCode::Left,
        Mods::CTRL,
        ShiftRule::Extend,
        false,
        PlainAction::MoveWordLeft,
    ),
    PlainBindingSpec::new(
        KeyCode::Right,
        Mods::CTRL,
        ShiftRule::Extend,
        false,
        PlainAction::MoveWordRight,
    ),
    PlainBindingSpec::new(
        KeyCode::Home,
        Mods::NONE,
        ShiftRule::Extend,
        false,
        PlainAction::MoveRowStart,
    ),
    PlainBindingSpec::new(
        KeyCode::End,
        Mods::NONE,
        ShiftRule::Extend,
        false,
        PlainAction::MoveRowEnd,
    ),
    PlainBindingSpec::new(
        KeyCode::Home,
        Mods::CTRL,
        ShiftRule::Extend,
        false,
        PlainAction::MoveDocStart,
    ),
    PlainBindingSpec::new(
        KeyCode::End,
        Mods::CTRL,
        ShiftRule::Extend,
        false,
        PlainAction::MoveDocEnd,
    ),
    PlainBindingSpec::new(
        KeyCode::PageUp,
        Mods::NONE,
        ShiftRule::Extend,
        false,
        PlainAction::PageUp,
    ),
    PlainBindingSpec::new(
        KeyCode::PageDown,
        Mods::NONE,
        ShiftRule::Extend,
        false,
        PlainAction::PageDown,
    ),
    PlainBindingSpec::new(
        KeyCode::Char('a'),
        Mods::CTRL,
        ShiftRule::Exact,
        false,
        PlainAction::SelectAll,
    ),
    PlainBindingSpec::new(
        KeyCode::Char('a'),
        Mods::META,
        ShiftRule::Exact,
        false,
        PlainAction::SelectAll,
    ),
    PlainBindingSpec::new(
        KeyCode::Backspace,
        Mods::NONE,
        ShiftRule::Exact,
        false,
        PlainAction::DeleteBack,
    ),
    PlainBindingSpec::new(
        KeyCode::Delete,
        Mods::NONE,
        ShiftRule::Exact,
        false,
        PlainAction::DeleteForward,
    ),
    PlainBindingSpec::new(
        KeyCode::Backspace,
        Mods::CTRL,
        ShiftRule::Exact,
        false,
        PlainAction::DeleteWordBack,
    ),
    PlainBindingSpec::new(
        KeyCode::Delete,
        Mods::CTRL,
        ShiftRule::Exact,
        false,
        PlainAction::DeleteWordForward,
    ),
    PlainBindingSpec::new(
        KeyCode::Tab,
        Mods::NONE,
        ShiftRule::Exact,
        true,
        PlainAction::Indent,
    ),
    PlainBindingSpec::new(
        KeyCode::Tab,
        Mods::SHIFT,
        ShiftRule::Exact,
        true,
        PlainAction::Dedent,
    ),
    PlainBindingSpec::new(
        KeyCode::Enter,
        Mods::NONE,
        ShiftRule::Any,
        false,
        PlainAction::InsertNewline,
    ),
    PlainBindingSpec::new(
        KeyCode::Char('z'),
        Mods::CTRL,
        ShiftRule::Exact,
        false,
        PlainAction::Undo,
    ),
    PlainBindingSpec::new(
        KeyCode::Char('z'),
        Mods::META,
        ShiftRule::Exact,
        false,
        PlainAction::Undo,
    ),
    PlainBindingSpec::new(
        KeyCode::Char('z'),
        Mods::CTRL.union(Mods::SHIFT),
        ShiftRule::Exact,
        false,
        PlainAction::Redo,
    ),
    PlainBindingSpec::new(
        KeyCode::Char('z'),
        Mods::META.union(Mods::SHIFT),
        ShiftRule::Exact,
        false,
        PlainAction::Redo,
    ),
    PlainBindingSpec::new(
        KeyCode::Char('y'),
        Mods::CTRL,
        ShiftRule::Exact,
        false,
        PlainAction::Redo,
    ),
];

pub(crate) const fn bindings() -> &'static [PlainBindingSpec] {
    PLAIN_BINDINGS
}

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

fn binding(key: InputKey, selected: bool) -> Option<PlainOp> {
    let mods = key.mods;
    if mods.contains(Mods::ALT) || (mods.contains(Mods::CTRL) && mods.contains(Mods::META)) {
        return None;
    }
    if let KeyCode::Char(ch) = key.code
        && !mods.contains(Mods::CTRL)
        && !mods.contains(Mods::META)
    {
        return (!ch.is_control()).then(|| PlainOp::InsertText(ch.to_string()));
    }
    let code = match key.code {
        KeyCode::Char(ch) => KeyCode::Char(ch.to_ascii_lowercase()),
        other => other,
    };
    let extend = mods.contains(Mods::SHIFT);
    let base_mods = mods.without(Mods::SHIFT);
    for spec in PLAIN_BINDINGS {
        if spec.selected_only && !selected {
            continue;
        }
        if spec.key.code != code || spec.key.mods.without(Mods::SHIFT) != base_mods {
            continue;
        }
        let shift_ok = match spec.shift {
            ShiftRule::Exact => spec.key.mods.contains(Mods::SHIFT) == extend,
            ShiftRule::Extend | ShiftRule::Any => true,
        };
        if shift_ok {
            return Some(spec.op(extend));
        }
    }
    None
}

fn plain_row_end(buf: &Buffer, row: usize) -> usize {
    motion::row_end(buf, row, true)
}

fn plain_boundaries(buf: &Buffer, row: usize) -> Vec<usize> {
    motion::boundaries_with(buf, row, true)
}

fn plain_grapheme_col(buf: &Buffer, byte: usize) -> usize {
    motion::grapheme_col_with(buf, byte, true)
}

fn plain_byte_at_col(buf: &Buffer, row: usize, col: usize) -> usize {
    motion::byte_at_col_with(buf, row, col, Bound::PastEnd, true)
}

fn clamp_plain(buf: &Buffer, byte: usize) -> usize {
    motion::clamp_with(buf, byte, Bound::PastEnd, true)
}

fn place_plain(surface: &mut Surface, byte: usize) {
    surface.place_with(byte, Bound::PastEnd, true);
}

fn step_effects(step: Step) -> Vec<Effect> {
    step.changes
        .into_iter()
        .map(|change| Effect::Edit(change.edit))
        .collect()
}

fn grapheme_left_across(buf: &Buffer, byte: usize) -> usize {
    let row = buf.byte_to_point(byte).row;
    let start = buf.row_range(row).start;
    if byte <= start {
        if row == 0 {
            0
        } else {
            plain_row_end(buf, row - 1)
        }
    } else {
        let col = plain_grapheme_col(buf, byte);
        plain_byte_at_col(buf, row, col.saturating_sub(1))
    }
}

fn grapheme_right_across(buf: &Buffer, byte: usize) -> usize {
    let row = buf.byte_to_point(byte).row;
    let end = plain_row_end(buf, row);
    if byte >= end {
        if row + 1 < buf.len_rows() {
            buf.row_range(row + 1).start
        } else {
            end
        }
    } else {
        let col = plain_grapheme_col(buf, byte);
        plain_byte_at_col(buf, row, col + 1)
    }
}

fn grapheme_class(buf: &Buffer, byte: usize) -> Class {
    motion::char_at(buf, byte).map_or(Class::Blank, |ch| motion::class(ch, false))
}

fn word_left(buf: &Buffer, byte: usize) -> usize {
    let row = buf.byte_to_point(byte).row;
    let start = buf.row_range(row).start;
    if byte <= start {
        return if row == 0 {
            0
        } else {
            plain_row_end(buf, row - 1)
        };
    }
    let bounds = plain_boundaries(buf, row);
    let mut col = plain_grapheme_col(buf, byte);
    while col > 0 && grapheme_class(buf, bounds[col - 1]) == Class::Blank {
        col -= 1;
    }
    if col == 0 {
        return bounds[0];
    }
    let run = grapheme_class(buf, bounds[col - 1]);
    while col > 0 && grapheme_class(buf, bounds[col - 1]) == run {
        col -= 1;
    }
    bounds[col]
}

fn word_right(buf: &Buffer, byte: usize) -> usize {
    let row = buf.byte_to_point(byte).row;
    let end = plain_row_end(buf, row);
    if byte >= end {
        return if row + 1 < buf.len_rows() {
            buf.row_range(row + 1).start
        } else {
            end
        };
    }
    let bounds = plain_boundaries(buf, row);
    let last = bounds.len() - 1;
    let mut col = plain_grapheme_col(buf, byte);
    while col < last && grapheme_class(buf, bounds[col]) == Class::Blank {
        col += 1;
    }
    if col == last {
        return bounds[last];
    }
    let run = grapheme_class(buf, bounds[col]);
    while col < last && grapheme_class(buf, bounds[col]) == run {
        col += 1;
    }
    bounds[col]
}

/// Leading spaces and tabs on `at`'s row, stopping at `at` so pressing Enter
/// inside indentation does not duplicate the spaces still to the right.
fn leading_whitespace(buf: &Buffer, at: usize) -> String {
    let row = buf.byte_to_point(at).row;
    let start = buf.row_range(row).start;
    let limit = at.min(plain_row_end(buf, row));
    let prefix = buf.text_in(start..limit);
    let len = prefix
        .bytes()
        .take_while(|byte| matches!(byte, b' ' | b'\t'))
        .count();
    prefix[..len].to_owned()
}

fn covered_rows(buf: &Buffer, selection: Range<usize>) -> (usize, usize) {
    let first = buf.byte_to_point(selection.start).row;
    let end = buf.byte_to_point(selection.end);
    let last = if end.row > first && end.col == 0 {
        end.row - 1
    } else {
        end.row
    };
    (first, last)
}

/// The visual column of `byte` on its row, modulo `shift_width`, which is all
/// `tab_insertion` needs. The column itself can pass `usize` on a 32-bit
/// target (a 4 KiB row of mebibyte tabs), so it is carried modulo a period
/// both widths divide: at most 2^40, as each is at most `MAX_INDENT_WIDTH`.
fn shift_remainder(buf: &Buffer, byte: usize, indent: Indent) -> usize {
    let row = buf.byte_to_point(byte).row;
    let bounds = plain_boundaries(buf, row);
    let tab = indent.tab_width.max(1) as u64;
    let shift = indent.shift_width as u64;
    let period = tab / gcd(tab, shift) * shift;
    let mut col = 0;
    for &at in &bounds[..bounds.len() - 1] {
        if at >= byte {
            break;
        }
        col += if buf.byte(at) == b'\t' {
            tab - col % tab
        } else {
            1
        };
        col %= period;
    }
    usize::try_from(col % shift).expect("less than a shift width")
}

fn gcd(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

fn tab_insertion(buf: &Buffer, byte: usize, indent: Indent) -> String {
    if indent.use_tabs {
        return "\t".to_owned();
    }
    if indent.shift_width == 0 {
        return String::new();
    }
    " ".repeat(indent.shift_width - shift_remainder(buf, byte, indent))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Editor;

    /// Astra final review, #2: the column a Tab is aligned from was a `usize`,
    /// so on a 32-bit target this row reached 2^32 and overflowed. 2^32 is
    /// one past a multiple of three, so two spaces reach the next stop.
    #[test]
    fn a_tab_aligns_from_a_column_past_a_32_bit_usize() {
        let mut editor = Editor::plain(&"\t".repeat(4096));
        editor
            .set_indent(Indent {
                tab_width: 1 << 20,
                shift_width: 3,
                use_tabs: false,
            })
            .expect("the widest tab allowed");
        editor.jump_to(usize::MAX);
        editor.perform(PlainOp::Indent);
        assert!(editor.buffer().to_string().ends_with("\t  "));
        assert_eq!(editor.buffer().len_bytes(), 4098);
    }

    /// The remainder is carried modulo a period, never as the column itself,
    /// so it must agree with the column counted out in full. Tab widths that
    /// share no factor with the shift width are the ones a wrong period
    /// (the shift width alone, say) gets wrong.
    #[test]
    fn the_shift_remainder_is_the_full_columns() {
        for row in [
            "\t",
            "a\tb\t",
            "\t\tab\tc",
            "é\t\u{301}\tx",
            "abcdefg\t\t\t",
        ] {
            let buf = Buffer::from_text(row);
            for tab_width in 0..=7 {
                for shift_width in 1..=7 {
                    let indent = Indent {
                        tab_width,
                        shift_width,
                        use_tabs: false,
                    };
                    let bounds = plain_boundaries(&buf, 0);
                    for &byte in &bounds {
                        let tab = u128::try_from(tab_width.max(1)).expect("small");
                        let mut col = 0u128;
                        for &at in bounds.iter().take_while(|&&at| at < byte) {
                            if at == buf.len_bytes() {
                                break;
                            }
                            col += if buf.byte(at) == b'\t' {
                                tab - col % tab
                            } else {
                                1
                            };
                        }
                        let full = usize::try_from(col % shift_width as u128).expect("small");
                        assert_eq!(
                            shift_remainder(&buf, byte, indent),
                            full,
                            "{row:?} {tab_width} {shift_width} {byte}"
                        );
                    }
                }
            }
        }
    }
}
