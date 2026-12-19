//! The non-modal input interpreter (`Plain`): VS Code-style editing primitives.
//!
//! Step 5 defines the primitives and their fixture contract before step 6 wires
//! key bindings and Plain's undo-grouping policy on top of them.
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
use crate::history::HistoryStep;
use crate::host::Indent;
use crate::input::{HostView, Input, Status};
use crate::input_key::InputKey;
use crate::motion::{self, Bound, Class, STICKY_END};
use crate::surface::{EditBatch, Surface};

/// One primitive operation of [`Plain`].
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum PlainOp {
    MoveLeft { extend: bool },
    MoveRight { extend: bool },
    MoveUp { extend: bool },
    MoveDown { extend: bool },
    MoveWordLeft { extend: bool },
    MoveWordRight { extend: bool },
    MoveRowStart { extend: bool },
    MoveRowEnd { extend: bool },
    MoveDocStart { extend: bool },
    MoveDocEnd { extend: bool },
    PageUp { extend: bool },
    PageDown { extend: bool },
    SelectAll,
    InsertText(String),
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

/// Non-modal editing interpreter.
#[derive(Debug, Clone, Default)]
pub struct Plain {
    /// Post-edit checkpoint of the open undo group, when Plain holds one open.
    open_group: Option<PostEdit>,
}

impl Plain {
    #[must_use]
    pub const fn new() -> Self {
        Self { open_group: None }
    }

    /// The active selection as a non-empty half-open byte range, or `None` when
    /// collapsed.
    #[must_use]
    pub fn selection(&self, surface: &Surface) -> Option<Range<usize>> {
        let anchor = self.anchor(surface)?;
        Some(anchor.min(surface.cursor)..anchor.max(surface.cursor))
    }

    /// The selection's fixed end, or `None` when collapsed.
    #[must_use]
    pub fn anchor(&self, surface: &Surface) -> Option<usize> {
        surface.anchor.filter(|&anchor| anchor != surface.cursor)
    }

    /// Run one primitive operation on `surface`.
    pub fn perform(&mut self, surface: &mut Surface, op: PlainOp) -> Vec<Effect> {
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
            PlainOp::InsertText(text) => self.insert_text(surface, &text),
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
    pub fn move_left(&mut self, surface: &mut Surface, extend: bool) {
        if !extend && let Some(selection) = self.selection(surface) {
            surface.anchor = None;
            surface.place(selection.start, Bound::PastEnd);
            return;
        }
        let target = grapheme_left_across(surface.buffer(), surface.cursor);
        move_to(surface, target, extend, None);
    }

    /// Move one grapheme right, crossing row ends (LF and CRLF). Without
    /// `extend`, an active selection collapses to its end without stepping.
    pub fn move_right(&mut self, surface: &mut Surface, extend: bool) {
        if !extend && let Some(selection) = self.selection(surface) {
            surface.anchor = None;
            surface.place(selection.end, Bound::PastEnd);
            return;
        }
        let target = grapheme_right_across(surface.buffer(), surface.cursor);
        move_to(surface, target, extend, None);
    }

    /// Move one row up, preserving the preferred column. On row 0, moves to
    /// byte 0.
    pub fn move_up(&mut self, surface: &mut Surface, extend: bool) {
        self.move_vertical(surface, true, 1, extend);
    }

    /// Move one row down, preserving the preferred column. On the last row,
    /// moves to its content end.
    pub fn move_down(&mut self, surface: &mut Surface, extend: bool) {
        self.move_vertical(surface, false, 1, extend);
    }

    /// Move left by one word (VS Code policy: runs of word chars, runs of
    /// punctuation, whitespace skipped; crosses row ends one break at a time).
    pub fn move_word_left(&mut self, surface: &mut Surface, extend: bool) {
        let target = word_left(surface.buffer(), surface.cursor);
        move_to(surface, target, extend, None);
    }

    /// Move right by one word (VS Code policy: runs of word chars, runs of
    /// punctuation, whitespace skipped; crosses row ends one break at a time).
    pub fn move_word_right(&mut self, surface: &mut Surface, extend: bool) {
        let target = word_right(surface.buffer(), surface.cursor);
        move_to(surface, target, extend, None);
    }

    /// Move to column 0 of the current row.
    pub fn move_row_start(&mut self, surface: &mut Surface, extend: bool) {
        let row = surface.buffer().byte_to_point(surface.cursor).row;
        let target = surface.buffer().row_content_range(row).start;
        move_to(surface, target, extend, None);
    }

    /// Move to the content end of the current row (before LF/CRLF) and set the
    /// row-end vertical goal.
    pub fn move_row_end(&mut self, surface: &mut Surface, extend: bool) {
        let row = surface.buffer().byte_to_point(surface.cursor).row;
        let target = surface.buffer().row_content_range(row).end;
        move_to(surface, target, extend, Some(STICKY_END));
    }

    /// Move to the start of the document.
    pub fn move_doc_start(&mut self, surface: &mut Surface, extend: bool) {
        move_to(surface, 0, extend, None);
    }

    /// Move to the end of the document (content end of the last row).
    pub fn move_doc_end(&mut self, surface: &mut Surface, extend: bool) {
        let last = surface.buffer().len_rows() - 1;
        let target = surface.buffer().row_content_range(last).end;
        move_to(surface, target, extend, None);
    }

    /// Move up by one viewport page (two rows of overlap, matching vi) and
    /// request a host scroll. Without a reported viewport height, leaves the
    /// caret alone.
    pub fn page_up(&mut self, surface: &mut Surface, extend: bool) -> Vec<Effect> {
        if surface.viewport.height != 0 {
            let rows = surface.viewport.height.saturating_sub(2).max(1);
            self.move_vertical(surface, true, rows, extend);
        }
        vec![Effect::Scroll(Scroll::PageUp)]
    }

    /// Move down by one viewport page (two rows of overlap, matching vi) and
    /// request a host scroll. Without a reported viewport height, leaves the
    /// caret alone.
    pub fn page_down(&mut self, surface: &mut Surface, extend: bool) -> Vec<Effect> {
        if surface.viewport.height != 0 {
            let rows = surface.viewport.height.saturating_sub(2).max(1);
            self.move_vertical(surface, false, rows, extend);
        }
        vec![Effect::Scroll(Scroll::PageDown)]
    }

    /// Select the entire buffer (`anchor = 0`, `cursor = doc_end`), or collapse
    /// if empty.
    pub fn select_all(&mut self, surface: &mut Surface) {
        let last = surface.buffer().len_rows() - 1;
        let end = surface.buffer().row_content_range(last).end;
        surface.place(end, Bound::PastEnd);
        surface.anchor = (surface.cursor > 0).then_some(0);
    }

    fn move_vertical(&mut self, surface: &mut Surface, up: bool, amount: usize, extend: bool) {
        let buf = surface.buffer();
        let (base, sticky) = if !extend && let Some(selection) = self.selection(surface) {
            let base = if up { selection.start } else { selection.end };
            (base, motion::grapheme_col(buf, base))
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
                (
                    motion::byte_at_col(buf, target_row, sticky, Bound::PastEnd),
                    Some(sticky),
                )
            }
        } else if row == last_row {
            (buf.row_content_range(last_row).end, None)
        } else {
            let target_row = row.saturating_add(amount).min(last_row);
            (
                motion::byte_at_col(buf, target_row, sticky, Bound::PastEnd),
                Some(sticky),
            )
        };
        move_to(surface, target, extend, sticky_override);
    }

    // -- edits -----------------------------------------------------------

    /// Insert `text`, replacing any active selection and collapsing it.
    pub fn insert_text(&mut self, surface: &mut Surface, text: &str) -> Vec<Effect> {
        if text.is_empty() {
            return Vec::new();
        }
        let range = self
            .selection(surface)
            .unwrap_or(surface.cursor..surface.cursor);
        self.replace_and_collapse(surface, range, text)
    }

    /// Insert a newline copying the row's leading spaces/tabs up to the
    /// insertion point, replacing any active selection and collapsing it.
    /// Continuation (syntax-aware indent, list markers, etc.) belongs to the
    /// host.
    pub fn insert_newline(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = self
            .selection(surface)
            .unwrap_or(surface.cursor..surface.cursor);
        let indent = leading_whitespace(surface.buffer(), range.start);
        let mut inserted = String::with_capacity(1 + indent.len());
        inserted.push('\n');
        inserted.push_str(&indent);
        self.replace_and_collapse(surface, range, &inserted)
    }

    /// Delete the active selection, or one grapheme backward (crossing LF/CRLF
    /// atomically). Collapses any selection.
    pub fn delete_back(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = if let Some(selection) = self.selection(surface) {
            selection
        } else {
            let start = grapheme_left_across(surface.buffer(), surface.cursor);
            if start == surface.cursor {
                return Vec::new();
            }
            start..surface.cursor
        };
        self.delete_range(surface, range)
    }

    /// Delete the active selection, or one grapheme forward (crossing LF/CRLF
    /// atomically). Collapses any selection.
    pub fn delete_forward(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = if let Some(selection) = self.selection(surface) {
            selection
        } else {
            let end = grapheme_right_across(surface.buffer(), surface.cursor);
            if end == surface.cursor {
                return Vec::new();
            }
            surface.cursor..end
        };
        self.delete_range(surface, range)
    }

    /// Delete the active selection, or one word backward (VS Code policy).
    /// Collapses any selection.
    pub fn delete_word_back(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = if let Some(selection) = self.selection(surface) {
            selection
        } else {
            let start = word_left(surface.buffer(), surface.cursor);
            if start == surface.cursor {
                return Vec::new();
            }
            start..surface.cursor
        };
        self.delete_range(surface, range)
    }

    /// Delete the active selection, or one word forward (VS Code policy).
    /// Collapses any selection.
    pub fn delete_word_forward(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let range = if let Some(selection) = self.selection(surface) {
            selection
        } else {
            let end = word_right(surface.buffer(), surface.cursor);
            if end == surface.cursor {
                return Vec::new();
            }
            surface.cursor..end
        };
        self.delete_range(surface, range)
    }

    /// With a selection: indent every non-empty covered row and preserve the
    /// directed selection. Without a selection: insert one tab or spaces to
    /// the next `shift_width` stop.
    pub fn indent(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let Some(selection) = self.selection(surface) else {
            let text = tab_insertion(surface.buffer(), surface.cursor, surface.indent);
            return self.insert_text(surface, &text);
        };
        let unit = indent_unit(surface.indent);
        if unit.is_empty() {
            return Vec::new();
        }
        let (first, last) = covered_rows(surface.buffer(), selection);
        let any = (first..=last).any(|row| !surface.buffer().row_content_range(row).is_empty());
        if !any {
            return Vec::new();
        }
        self.ensure_group(surface);
        let mut anchor = surface.anchor.expect("checked by selection");
        let mut cursor = surface.cursor;
        let mut effects = Vec::new();
        for row in (first..=last).rev() {
            let content = surface.buffer().row_content_range(row);
            if content.is_empty() {
                continue;
            }
            let edit = surface.replace(content.start..content.start, &unit);
            anchor = edit.shift(anchor);
            cursor = edit.shift(cursor);
            effects.push(Effect::Edit(edit));
        }
        surface.place(cursor, Bound::PastEnd);
        surface.anchor = (anchor != surface.cursor).then_some(anchor);
        self.note_group_end(surface);
        effects
    }

    /// Dedent every covered row (or the current row when collapsed) by up to
    /// one indent level, preserving any directed selection.
    pub fn dedent(&mut self, surface: &mut Surface) -> Vec<Effect> {
        let (first, last) = if let Some(selection) = self.selection(surface) {
            covered_rows(surface.buffer(), selection)
        } else {
            let row = surface.buffer().byte_to_point(surface.cursor).row;
            (row, row)
        };
        let shift_width = surface.indent.shift_width;
        let any = (first..=last).any(|row| dedent_bytes(surface.buffer(), row, shift_width) > 0);
        if !any {
            return Vec::new();
        }
        self.ensure_group(surface);
        let mut anchor = self.anchor(surface);
        let mut cursor = surface.cursor;
        let mut effects = Vec::new();
        for row in (first..=last).rev() {
            let remove = dedent_bytes(surface.buffer(), row, shift_width);
            if remove == 0 {
                continue;
            }
            let start = surface.buffer().row_content_range(row).start;
            let edit = surface.replace(start..start + remove, "");
            cursor = edit.shift(cursor);
            anchor = anchor.map(|a| edit.shift(a));
            effects.push(Effect::Edit(edit));
        }
        surface.place(cursor, Bound::PastEnd);
        surface.anchor = anchor
            .map(|a| motion::clamp(surface.buffer(), a, Bound::PastEnd))
            .filter(|&a| a != surface.cursor);
        self.note_group_end(surface);
        effects
    }

    // -- history ---------------------------------------------------------

    /// Explicitly close any open undo group, recording the saved post-edit
    /// caret and selection as its redo checkpoint.
    pub fn break_group(&mut self, surface: &mut Surface) {
        if let Some(after) = self.open_group.take() {
            surface.end_group_at(after.cursor, after.anchor);
        }
    }

    /// Close any open group so its post-edit checkpoint is preserved for redo,
    /// then undo one step and restore its pre-edit directed selection.
    pub fn undo(&mut self, surface: &mut Surface) -> Vec<Effect> {
        self.break_group(surface);
        let step = surface.undo_step();
        apply_step(surface, step)
    }

    /// Redo one step and restore its post-edit caret or directed selection.
    /// Does not split an open group when there is nothing to redo.
    pub fn redo(&mut self, surface: &mut Surface) -> Vec<Effect> {
        if surface.document().history().redo_depth() == 0 {
            return Vec::new();
        }
        self.break_group(surface);
        let step = surface.redo_step();
        apply_step(surface, step)
    }

    fn replace_and_collapse(
        &mut self,
        surface: &mut Surface,
        range: Range<usize>,
        text: &str,
    ) -> Vec<Effect> {
        if range.len() == text.len() && surface.buffer().text_in(range.clone()) == text {
            surface.anchor = None;
            surface.place(range.end, Bound::PastEnd);
            return Vec::new();
        }
        self.ensure_group(surface);
        let edit = surface.replace(range, text);
        surface.anchor = None;
        surface.place(edit.new_end_byte, Bound::PastEnd);
        self.note_group_end(surface);
        vec![Effect::Edit(edit)]
    }

    fn ensure_group(&mut self, surface: &mut Surface) {
        if self.open_group.is_none() {
            let anchor = self.anchor(surface);
            surface.begin_group_at(surface.cursor, anchor);
            self.open_group = Some(PostEdit {
                cursor: surface.cursor,
                anchor,
            });
        }
    }

    fn note_group_end(&mut self, surface: &Surface) {
        if self.open_group.is_some() {
            self.open_group = Some(PostEdit {
                cursor: surface.cursor,
                anchor: self.anchor(surface),
            });
        }
    }

    fn delete_range(&mut self, surface: &mut Surface, range: Range<usize>) -> Vec<Effect> {
        self.ensure_group(surface);
        let start = range.start;
        let edit = surface.replace(range, "");
        surface.anchor = None;
        surface.place(start, Bound::PastEnd);
        self.note_group_end(surface);
        vec![Effect::Edit(edit)]
    }
}

impl Input for Plain {
    fn handle_input(&mut self, _surface: &mut Surface, _key: InputKey) -> Vec<Effect> {
        // Key bindings land in step 6.
        Vec::new()
    }

    fn status(&self) -> Status {
        Status::new("plain")
    }

    fn bound(&self) -> Bound {
        Bound::PastEnd
    }

    fn before_host_edit(&mut self, view: &mut HostView<'_>, batch: &EditBatch<'_>) {
        if batch.changes_text() {
            self.break_group(view.surface_mut());
        }
    }

    fn before_reset(&mut self, view: &mut HostView<'_>) {
        let surface = view.surface_mut();
        self.break_group(surface);
        let anchor = self.anchor(surface);
        surface.begin_group_at(surface.cursor, anchor);
    }

    fn after_reset(&mut self, view: &mut HostView<'_>) {
        let surface = view.surface_mut();
        surface.end_group_at(surface.cursor, None);
    }

    fn on_jump(&mut self, view: &mut HostView<'_>, before: usize, after: usize) {
        if before != after {
            self.break_group(view.surface_mut());
        }
    }
}

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

fn move_to(surface: &mut Surface, target: usize, extend: bool, sticky: Option<usize>) {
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
    surface.sticky = sticky.unwrap_or_else(|| motion::grapheme_col(surface.buffer(), target));
}

fn apply_step(surface: &mut Surface, step: HistoryStep) -> Vec<Effect> {
    if step.is_empty() {
        return Vec::new();
    }
    let at = step
        .cursor
        .unwrap_or_else(|| step.changes[step.changes.len() - 1].edit.start_byte);
    surface.place(at, Bound::PastEnd);
    surface.anchor = step
        .selection
        .map(|sel| motion::clamp(surface.buffer(), sel.anchor, Bound::PastEnd))
        .filter(|&a| a != surface.cursor);
    step.changes
        .into_iter()
        .map(|change| Effect::Edit(change.edit))
        .collect()
}

fn grapheme_left_across(buf: &Buffer, byte: usize) -> usize {
    let row = buf.byte_to_point(byte).row;
    let start = buf.row_content_range(row).start;
    if byte <= start {
        if row == 0 {
            0
        } else {
            buf.row_content_range(row - 1).end
        }
    } else {
        let col = motion::grapheme_col(buf, byte);
        motion::byte_at_col(buf, row, col - 1, Bound::PastEnd)
    }
}

fn grapheme_right_across(buf: &Buffer, byte: usize) -> usize {
    let row = buf.byte_to_point(byte).row;
    let end = buf.row_content_range(row).end;
    if byte >= end {
        if row + 1 < buf.len_rows() {
            buf.row_range(row + 1).start
        } else {
            end
        }
    } else {
        let col = motion::grapheme_col(buf, byte);
        motion::byte_at_col(buf, row, col + 1, Bound::PastEnd)
    }
}

fn grapheme_class(buf: &Buffer, byte: usize) -> Class {
    motion::char_at(buf, byte).map_or(Class::Blank, |ch| motion::class(ch, false))
}

fn word_left(buf: &Buffer, byte: usize) -> usize {
    let row = buf.byte_to_point(byte).row;
    let start = buf.row_content_range(row).start;
    if byte <= start {
        return if row == 0 {
            0
        } else {
            buf.row_content_range(row - 1).end
        };
    }
    let bounds = motion::boundaries(buf, row);
    let mut col = motion::grapheme_col(buf, byte);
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
    let end = buf.row_content_range(row).end;
    if byte >= end {
        return if row + 1 < buf.len_rows() {
            buf.row_range(row + 1).start
        } else {
            end
        };
    }
    let bounds = motion::boundaries(buf, row);
    let last = bounds.len() - 1;
    let mut col = motion::grapheme_col(buf, byte);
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
    let content = buf.row_content_range(row);
    let limit = at.min(content.end);
    let prefix = buf.text_in(content.start..limit);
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

fn indent_unit(indent: Indent) -> String {
    if indent.use_tabs {
        "\t".to_owned()
    } else {
        " ".repeat(indent.shift_width)
    }
}

fn visual_col(buf: &Buffer, byte: usize, tab_width: usize) -> usize {
    let row = buf.byte_to_point(byte).row;
    let bounds = motion::boundaries(buf, row);
    let tab_width = tab_width.max(1);
    let mut col = 0;
    for &at in &bounds[..bounds.len() - 1] {
        if at >= byte {
            break;
        }
        if buf.byte(at) == b'\t' {
            col += tab_width - (col % tab_width);
        } else {
            col += 1;
        }
    }
    col
}

fn tab_insertion(buf: &Buffer, byte: usize, indent: Indent) -> String {
    if indent.use_tabs {
        return "\t".to_owned();
    }
    if indent.shift_width == 0 {
        return String::new();
    }
    let col = visual_col(buf, byte, indent.tab_width);
    " ".repeat(indent.shift_width - (col % indent.shift_width))
}

fn dedent_bytes(buf: &Buffer, row: usize, shift_width: usize) -> usize {
    let content = buf.row_content_range(row);
    if content.is_empty() {
        return 0;
    }
    if buf.byte(content.start) == b'\t' {
        return 1;
    }
    let limit = (content.start + shift_width).min(content.end);
    let mut at = content.start;
    while at < limit && buf.byte(at) == b' ' {
        at += 1;
    }
    at - content.start
}
