//! The editing surface: the document an interpreter edits, and the
//! transactions that change it.
//!
//! An input interpreter (vi today) decides what a key means; the surface owns
//! what every interpreter shares: the document with its history, the undo
//! groups bracketing each change, the preparation of a host's batch of edits
//! (validation, trimming and where `cursor_after` puts the caret), the caret
//! with the column vertical movement aims for, the selection's anchor, the
//! jump list, and the host's viewport and indent facts. Every edit made
//! through the surface carries the positions it owns; an interpreter carries
//! its own through the [`Edit`]s it is handed.

use std::ops::Range;

use crate::buffer::Buffer;
use crate::diff::common_ends;
use crate::document::Document;
use crate::edit::{Change, Edit, EditError, TextEdit};
use crate::history::{Checkpoint, GroupToken, HistoryStep, Selection, Step};
use crate::host::{Indent, IndentError, LineCommentError, Viewport, is_line_comment};
use crate::motion::{self, Bound, STICKY_END};

/// Oldest jump entries are discarded once the list reaches this size.
pub(crate) const MAX_JUMPS: usize = 100;

/// How [`crate::Editor::apply_edits`] treats the caret and an open insert
/// session.
///
/// Build one from [`ApplyOptions::default`]:
///
/// ```
/// use vici::ApplyOptions;
///
/// let options = ApplyOptions::default().join_insert().cursor_after(0);
/// assert_eq!(options.cursor_after, Some(0));
/// ```
///
/// It is `#[non_exhaustive]`, so a new option is not a breaking change, and a
/// struct literal outside the crate does not compile:
///
/// ```compile_fail,E0639
/// let options = vici::ApplyOptions { cursor_after: None, join_insert: false };
/// ```
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[non_exhaustive]
pub struct ApplyOptions {
    /// Put the caret at the end of this edit's text, counting edits in the
    /// order given, instead of carrying it through the edits.
    pub cursor_after: Option<usize>,
    /// While an insert session is open, record the edits in its undo step
    /// rather than their own — what an accepted completion wants. Has no effect
    /// outside one.
    pub join_insert: bool,
}

impl ApplyOptions {
    /// Set [`Self::join_insert`].
    #[must_use]
    pub const fn join_insert(mut self) -> Self {
        self.join_insert = true;
        self
    }

    /// Set [`Self::cursor_after`] to edit `index`.
    #[must_use]
    pub const fn cursor_after(mut self, index: usize) -> Self {
        self.cursor_after = Some(index);
        self
    }
}

/// A host's batch of edits once [`crate::Editor::apply_edits`] has validated it: only
/// the parts that change something, ordered by start, with the caret's
/// requested landing place worked out against the whole batch.
///
/// Hooks can inspect the batch, but cannot apply it on another surface.
///
/// ```compile_fail
/// use vici::{EditBatch, Surface};
/// fn apply_elsewhere(surface: &mut Surface, batch: &EditBatch<'_>) {
///     surface.apply_batch(batch, 0);
/// }
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditBatch<'a> {
    changes: Vec<(Range<usize>, &'a str)>,
    placed: Option<usize>,
    join_insert: bool,
}

impl EditBatch<'_> {
    /// The trimmed edits, ordered by start, ties in the order given. None is
    /// empty, none overlaps another, and each is in the coordinates of the
    /// buffer before any of them is applied.
    #[must_use]
    pub fn changes(&self) -> &[(Range<usize>, &str)] {
        &self.changes
    }

    /// Whether applying the batch changes the text at all.
    #[must_use]
    pub fn changes_text(&self) -> bool {
        !self.changes.is_empty()
    }

    /// Where [`ApplyOptions::cursor_after`] puts the caret once the batch is
    /// applied, before any clamping; `None` when the host did not ask.
    #[must_use]
    pub fn placed(&self) -> Option<usize> {
        self.placed
    }

    /// [`ApplyOptions::join_insert`], as the host asked.
    #[must_use]
    pub fn join_insert(&self) -> bool {
        self.join_insert
    }
}

/// Carry a caret-like position through `edit` so it stays on its character:
/// an insertion exactly at it goes before it, unlike [`Edit::shift`].
pub(crate) fn stay_on_char(edit: &Edit, at: usize) -> usize {
    if edit.start_byte == edit.old_end_byte && edit.start_byte == at {
        edit.new_end_byte
    } else {
        edit.shift(at)
    }
}

/// A row's leading whitespace and the width it shifts to, worked out before
/// anything is rendered, so a caller can weigh what rendering would cost.
pub(crate) struct RowIndent {
    /// The leading whitespace's bytes.
    pub(crate) range: Range<usize>,
    /// The shifted indentation's width, in columns.
    width: usize,
}

impl RowIndent {
    /// `row`'s indentation shifted by `amount` steps right or left under
    /// `indent`, or `None` when the row is empty.
    pub(crate) fn shifted(
        buf: &Buffer,
        row: usize,
        indent: Indent,
        right: bool,
        amount: usize,
    ) -> Option<Self> {
        let content = buf.row_content_range(row);
        if content.is_empty() {
            return None;
        }
        let columns = indent.shift_width.saturating_mul(amount);
        let tab_width = indent.tab_width.max(1);
        let text = buf.text_in(content.clone());
        let indent_len = text
            .bytes()
            .take_while(|byte| matches!(byte, b' ' | b'\t'))
            .count();
        let old = text.as_bytes()[..indent_len]
            .iter()
            .fold(0_usize, |width, byte| match byte {
                b' ' => width.saturating_add(1),
                b'\t' => width.saturating_add(tab_width - width % tab_width),
                _ => width,
            });
        let width = if right {
            old.saturating_add(columns)
        } else {
            old.saturating_sub(columns)
        };
        Some(Self {
            range: content.start..content.start + indent_len,
            width,
        })
    }

    /// The bytes the shifted indentation renders to, without rendering it.
    pub(crate) const fn rendered_len(&self, indent: Indent) -> usize {
        if indent.use_tabs {
            let tab_width = if indent.tab_width == 0 {
                1
            } else {
                indent.tab_width
            };
            self.width / tab_width + self.width % tab_width
        } else {
            self.width
        }
    }

    /// The bytes rendering adds beyond the indentation the row holds.
    pub(crate) fn growth(&self, indent: Indent) -> usize {
        self.rendered_len(indent).saturating_sub(self.range.len())
    }

    /// The replacement, or `None` when rendering changes nothing.
    pub(crate) fn edit(self, buf: &Buffer, indent: Indent) -> Option<(Range<usize>, String)> {
        let rendered = self.render(indent);
        (rendered != buf.text_in(self.range.clone())).then_some((self.range, rendered))
    }

    fn render(&self, indent: Indent) -> String {
        let tab_width = indent.tab_width.max(1);
        if indent.use_tabs {
            format!(
                "{}{}",
                "\t".repeat(self.width / tab_width),
                " ".repeat(self.width % tab_width)
            )
        } else {
            " ".repeat(self.width)
        }
    }
}

/// Compute the leading-whitespace replacement that shifts `row` by `amount`
/// steps right or left under `indent`, or `None` when the row is empty or its
/// rendered indentation would not change. Renders whatever width it is given:
/// a caller bounds that first with [`RowIndent::rendered_len`].
pub(crate) fn row_shift(
    buf: &Buffer,
    row: usize,
    indent: Indent,
    right: bool,
    amount: usize,
) -> Option<(Range<usize>, String)> {
    RowIndent::shifted(buf, row, indent, right, amount)?.edit(buf, indent)
}

/// Where edit `index`'s text ends once the whole batch is applied, given the
/// batch's order by start. Edits before it in that order shift it by their
/// change in length; edits after it cannot reach it.
fn end_after_edits(edits: &[TextEdit], order: &[usize], index: usize) -> usize {
    let mut end = edits[index].range.start + edits[index].text.len();
    for &earlier in order.iter().take_while(|&&earlier| earlier != index) {
        let edit = &edits[earlier];
        end = end + edit.text.len() - edit.range.len();
    }
    end
}

/// The document an interpreter edits, the transactions that change it, and
/// the positions every interpreter shares.
///
/// Only an [`crate::Editor`] makes one, and it lends its own to its
/// interpreter alone: an interpreter's state describes one document, so
/// nothing outside the crate can hand it another. A host reads the editor's
/// through [`crate::Editor::surface`].
///
/// ```compile_fail
/// let surface = vici::Surface::from_text("");
/// ```
///
/// ```compile_fail
/// let editor = vici::Editor::plain("");
/// let surface: vici::Surface = editor.surface().clone();
/// ```
#[derive(Debug)]
pub struct Surface {
    doc: Document,
    pub(crate) indent: Indent,
    /// What starts a line comment, when the host has said.
    line_comment: Option<String>,
    pub(crate) viewport: Viewport,
    /// The caret, as a byte offset.
    pub(crate) cursor: usize,
    /// The column vertical movement aims for, in graphemes. [`STICKY_END`]
    /// means "row end".
    pub(crate) sticky: usize,
    /// The selection's other end, when there is one; the caret is the end
    /// that moves.
    pub(crate) anchor: Option<usize>,
    /// Places left by far moves and host jumps, oldest first.
    jumps: Vec<usize>,
    /// An entry being visited, or `jumps.len()` when the caret is at the present.
    jump_at: usize,
}

impl Surface {
    #[must_use]
    pub(crate) fn from_text(text: &str) -> Self {
        Self {
            doc: Document::from_text(text),
            indent: Indent::default(),
            line_comment: None,
            viewport: Viewport::default(),
            cursor: 0,
            sticky: 0,
            anchor: None,
            jumps: Vec::new(),
            jump_at: 0,
        }
    }

    /// A copy of the document, history and positions, for
    /// [`crate::Editor`]'s `Clone`. Not `Clone` itself, so that a host
    /// cannot make a surface of its own to drive an interpreter on.
    pub(crate) fn duplicate(&self) -> Self {
        Self {
            doc: self.doc.clone(),
            indent: self.indent,
            line_comment: self.line_comment.clone(),
            viewport: self.viewport,
            cursor: self.cursor,
            sticky: self.sticky,
            anchor: self.anchor,
            jumps: self.jumps.clone(),
            jump_at: self.jump_at,
        }
    }

    /// The host-supplied indentation policy.
    #[must_use]
    pub const fn indent(&self) -> Indent {
        self.indent
    }

    /// Replace the host-supplied indentation policy.
    ///
    /// # Errors
    ///
    /// [`IndentError`], changing nothing, if a width is over
    /// [`crate::MAX_INDENT_WIDTH`].
    pub fn set_indent(&mut self, indent: Indent) -> Result<(), IndentError> {
        self.indent = indent.checked()?;
        Ok(())
    }

    /// What the host says starts a line comment, or `None`.
    #[must_use]
    pub fn line_comment(&self) -> Option<&str> {
        self.line_comment.as_deref()
    }

    /// Say what starts a line comment, for `gc`; `None` leaves it nothing to
    /// write.
    ///
    /// # Errors
    ///
    /// [`LineCommentError`], changing nothing, if the marker is empty or holds
    /// ASCII whitespace.
    pub fn set_line_comment(&mut self, marker: Option<&str>) -> Result<(), LineCommentError> {
        if let Some(marker) = marker.filter(|marker| !is_line_comment(marker)) {
            return Err(LineCommentError {
                marker: marker.to_owned(),
            });
        }
        self.line_comment = marker.map(str::to_owned);
        Ok(())
    }

    /// The viewport facts most recently supplied by the host.
    #[must_use]
    pub const fn viewport(&self) -> Viewport {
        self.viewport
    }

    /// Replace the viewport facts most recently supplied by the host.
    pub fn set_viewport(&mut self, viewport: Viewport) {
        self.viewport = viewport;
    }

    /// The caret, as a byte offset.
    #[must_use]
    pub const fn cursor(&self) -> usize {
        self.cursor
    }

    /// The grapheme column vertical movement aims for; [`usize::MAX`] means
    /// the end of whichever row it reaches.
    #[must_use]
    pub const fn preferred_column(&self) -> usize {
        self.sticky
    }

    /// The selection's other end, if a selection is open.
    #[must_use]
    pub const fn anchor(&self) -> Option<usize> {
        self.anchor
    }

    /// Remembered jump positions, oldest first.
    #[must_use]
    pub fn jumps(&self) -> &[usize] {
        &self.jumps
    }

    // -- the caret -------------------------------------------------------

    /// Put the caret at `byte`, clamped by `bound` to the buffer and a
    /// grapheme boundary, and aim vertical movement at its new column.
    pub fn place(&mut self, byte: usize, bound: Bound) {
        self.place_with(byte, bound, false);
    }

    pub(crate) fn place_with(&mut self, byte: usize, bound: Bound, include_eof_cr: bool) {
        self.cursor = motion::clamp_with(self.buffer(), byte, bound, include_eof_cr);
        self.sticky = motion::grapheme_col_with(self.buffer(), self.cursor, include_eof_cr);
    }

    /// Place a directed selection, clamping both endpoints to the buffer and
    /// to grapheme boundaries. With `Bound::PastEnd`, equal endpoints
    /// collapse. Pass `None` for a caret with no selection.
    pub fn place_selection(
        &mut self,
        anchor: Option<usize>,
        caret: usize,
        bound: Bound,
        include_eof_cr: bool,
    ) {
        self.place_with(caret, bound, include_eof_cr);
        self.anchor = anchor;
        self.clamp_anchor(bound, include_eof_cr);
    }

    /// Put the caret where edits carried it. The column vertical movement
    /// aims for is refreshed only if the caret's grapheme column (`before`
    /// was it) changed, and "row end" survives while the caret is still at
    /// its row's end: an edit elsewhere, including a line added or removed
    /// above, must not change where the next vertical move goes. A `byte`
    /// past the buffer clamps, as in [`Self::place`].
    pub fn carry(&mut self, byte: usize, before: usize, bound: Bound) {
        self.carry_with(byte, before, bound, false);
    }

    pub(crate) fn carry_with(
        &mut self,
        byte: usize,
        before: usize,
        bound: Bound,
        include_eof_cr: bool,
    ) {
        let sticky = self.sticky;
        self.place_with(byte, bound, include_eof_cr);
        let row = self.buffer().byte_to_point(self.cursor).row;
        let row_end = motion::clamp_with(
            self.buffer(),
            motion::row_end(self.buffer(), row, include_eof_cr),
            bound,
            include_eof_cr,
        );
        let col = motion::grapheme_col_with(self.buffer(), self.cursor, include_eof_cr);
        if col == before || (sticky == STICKY_END && self.cursor == row_end) {
            self.sticky = sticky;
        }
    }

    /// Normalize the selection anchor against the current buffer so a host
    /// edit that merges graphemes cannot leave it mid-cluster. Under
    /// [`Bound::PastEnd`] (Plain), an anchor equal to the caret collapses.
    pub(crate) fn clamp_anchor(&mut self, bound: Bound, include_eof_cr: bool) {
        self.anchor = self.anchor.and_then(|anchor| {
            let clamped = motion::clamp_with(self.buffer(), anchor, bound, include_eof_cr);
            (bound == Bound::OnChar || clamped != self.cursor).then_some(clamped)
        });
    }

    // -- the jump list ---------------------------------------------------

    /// Remember the caret and discard destinations beyond it.
    pub fn push_jump(&mut self) {
        self.jumps.truncate(self.jump_at);
        self.jumps.push(self.cursor);
        if self.jumps.len() > MAX_JUMPS {
            self.jumps.remove(0);
        }
        self.jump_at = self.jumps.len();
    }

    /// Step back through the jump list and return where to go, or `None` at
    /// the oldest entry. Leaving the present remembers it first, so
    /// [`Self::jump_forward`] can return to it.
    pub fn jump_back(&mut self) -> Option<usize> {
        if self.jumps.is_empty() {
            return None;
        }
        if self.jump_at == self.jumps.len() {
            // Add the present, then skip it to reach the position before the
            // jump that started this traversal.
            self.push_jump();
            self.jump_at = self.jumps.len() - 2;
        } else if self.jump_at == 0 {
            return None;
        } else {
            self.jump_at -= 1;
        }
        Some(self.jumps[self.jump_at])
    }

    /// Step towards the present and return where to go, or `None` at the
    /// newest entry.
    ///
    /// Indexing through `get` rather than `jumps[next]` keeps this sound
    /// without depending on the invariant that `jump_at` is never one short of
    /// the end — which holds today, but is not worth making load-bearing.
    pub fn jump_forward(&mut self) -> Option<usize> {
        let next = self.jump_at + 1;
        let &offset = self.jumps.get(next)?;
        // Landing on the last entry means we are back at the present.
        self.jump_at = if next + 1 == self.jumps.len() {
            self.jumps.len()
        } else {
            next
        };
        Some(offset)
    }

    /// Carry every position the surface owns, other than the caret, through
    /// an applied edit. The anchor stays on its character; jumps shift.
    fn shift_positions(&mut self, edit: &Edit) {
        for jump in &mut self.jumps {
            *jump = edit.shift(*jump);
        }
        self.anchor = self.anchor.map(|anchor| stay_on_char(edit, anchor));
    }

    #[must_use]
    pub fn buffer(&self) -> &Buffer {
        self.doc.buffer()
    }

    #[must_use]
    pub fn document(&self) -> &Document {
        &self.doc
    }

    /// For tests that need the history configured, such as its limit.
    #[cfg(test)]
    pub(crate) fn history_mut(&mut self) -> &mut crate::history::LinearHistory {
        self.doc.history_mut()
    }

    // -- edits -----------------------------------------------------------

    /// Replace `range` with `text`, recorded in the open undo group if there
    /// is one.
    ///
    /// The jump list and the anchor are carried through it; the caret is the
    /// caller's to place.
    ///
    /// # Panics
    /// If `range` is reversed, out of bounds, or not on `char` boundaries, as
    /// [`Document::replace`] does.
    pub fn replace(&mut self, range: Range<usize>, text: &str) -> Edit {
        let edit = self.doc.replace(range, text);
        self.shift_positions(&edit);
        edit
    }

    /// Replace the whole buffer, as an undo step of its own, and forget every
    /// position: the caret goes to the start, with no selection or jumps.
    pub fn reset(&mut self, text: &str) -> Edit {
        let edit = self.doc.replace(0..self.buffer().len_bytes(), text);
        self.cursor = 0;
        self.sticky = 0;
        self.anchor = None;
        self.jumps.clear();
        self.jump_at = 0;
        edit
    }

    /// Validate a host's batch and trim it to what it changes, without
    /// changing anything.
    ///
    /// # Errors
    /// If a range ends before it starts, reaches past the buffer, splits a
    /// character, or overlaps another, or [`ApplyOptions::cursor_after`] names
    /// no edit.
    pub(crate) fn prepare<'a>(
        &self,
        edits: &'a [TextEdit],
        options: ApplyOptions,
    ) -> Result<EditBatch<'a>, EditError> {
        let order = self.check_edits(edits)?;
        let placed = match options.cursor_after {
            Some(index) if index >= edits.len() => {
                return Err(EditError::NoSuchEdit {
                    index,
                    count: edits.len(),
                });
            }
            Some(index) => Some(end_after_edits(edits, &order, index)),
            None => None,
        };
        let changes = order
            .iter()
            .filter_map(|&index| self.trim_edit(&edits[index]))
            .collect();
        Ok(EditBatch {
            changes,
            placed,
            join_insert: options.join_insert,
        })
    }

    /// Apply a prepared batch last to first, so every edit's offsets still
    /// hold when it is applied, and carry `caret` through it so it stays on
    /// its character. Returns the applied edits in the order applied, each in
    /// the coordinates of the buffer it was applied to, and the carried caret.
    pub(crate) fn apply_batch(
        &mut self,
        batch: &EditBatch<'_>,
        caret: usize,
    ) -> (Vec<Edit>, usize) {
        let mut caret = caret;
        let edits = batch
            .changes
            .iter()
            .rev()
            .map(|(range, text)| {
                let edit = self.replace(range.clone(), text);
                caret = stay_on_char(&edit, caret);
                edit
            })
            .collect();
        (edits, caret)
    }

    /// Validate outside edits before any is applied, and return their indices
    /// ordered by start, ties in list order.
    fn check_edits(&self, edits: &[TextEdit]) -> Result<Vec<usize>, EditError> {
        let buf = self.buffer();
        let len = buf.len_bytes();
        for TextEdit { range, .. } in edits {
            if range.end < range.start {
                return Err(EditError::Reversed {
                    edit: range.clone(),
                });
            }
            if range.end > len {
                return Err(EditError::PastEnd {
                    edit: range.clone(),
                    len,
                });
            }
            for at in [range.start, range.end] {
                if at < len && buf.byte(at) & 0xC0 == 0x80 {
                    return Err(EditError::SplitsChar {
                        edit: range.clone(),
                        at,
                    });
                }
            }
        }
        // A stable sort, which is what keeps same-start edits in list order.
        let mut order: Vec<usize> = (0..edits.len()).collect();
        order.sort_by_key(|&index| edits[index].range.start);
        for pair in order.windows(2) {
            let (first, second) = (&edits[pair[0]].range, &edits[pair[1]].range);
            if second.start < first.end {
                return Err(EditError::Overlap {
                    first: first.clone(),
                    second: second.clone(),
                });
            }
        }
        Ok(order)
    }

    /// The part of a validated edit that changes something, or `None` if it
    /// changes nothing. Trimming only moves a start right and an end left, so
    /// trimmed edits stay in order and cannot overlap.
    fn trim_edit<'a>(&self, edit: &'a TextEdit) -> Option<(Range<usize>, &'a str)> {
        let old = self.buffer().text_in(edit.range.clone());
        let text = edit.text.as_str();
        let (prefix, suffix) = common_ends(&old, text);
        let range = edit.range.start + prefix..edit.range.end - suffix;
        let text = &text[prefix..text.len() - suffix];
        (!range.is_empty() || !text.is_empty()).then_some((range, text))
    }

    // -- history ---------------------------------------------------------

    /// Open an undo group, or nest inside the open one, and return this
    /// begin's token. Undo puts the caret and any active selection anchor
    /// back when this is the outermost group.
    ///
    /// A begin that stays open while someone else may begin and end groups
    /// too (an interpreter's group held across keys, or one wrapping another
    /// interpreter) ends with [`Self::end_owned_group`], which ends this
    /// begin and no other.
    ///
    /// `caret` is kept as given; one past the buffer by the time undo
    /// restores it is clamped then, as [`Self::place`] clamps.
    pub fn begin_group(&mut self, caret: usize) -> GroupToken {
        let selection = self.selection_at(caret);
        self.doc.history_mut().begin_owned(Some(caret), selection)
    }

    /// End `token`'s begin, wherever it is among those outstanding; nothing
    /// if it has already ended, whoever ended it. Redo puts the caret and any
    /// active selection anchor at this boundary when this closes the group.
    pub fn end_owned_group(&mut self, token: GroupToken, caret: usize) {
        let selection = self.selection_at(caret);
        self.doc
            .history_mut()
            .end_owned(token, Some(caret), selection);
    }

    /// Whether `token`'s begin is still outstanding: false once it has
    /// ended, whoever ended it.
    #[must_use]
    pub fn holds_group(&self, token: GroupToken) -> bool {
        self.doc.history().holds(token)
    }

    /// Close the innermost undo group: the begin most recently made and not
    /// yet ended, whoever made it. Redo puts the caret and any active
    /// selection anchor at this boundary when closing the outermost one.
    ///
    /// Only a caller that knows its begin is the innermost one, such as a
    /// begin and end within one call, can rely on this ending its own.
    pub fn end_group(&mut self, caret: usize) {
        let selection = self.selection_at(caret);
        self.doc.history_mut().end_innermost(Some(caret), selection);
    }

    /// Open a group with an explicit caret and selection anchor, and return
    /// this begin's token: the caller ends this begin, and no other, with
    /// [`Self::end_group_at`].
    pub(crate) fn begin_group_at(&mut self, caret: usize, anchor: Option<usize>) -> GroupToken {
        let selection = anchor.map(|anchor| Selection {
            anchor,
            cursor: caret,
        });
        self.doc.history_mut().begin_owned(Some(caret), selection)
    }

    /// End `token`'s begin with an explicit caret and selection anchor (used
    /// by Plain to record the post-edit selection captured when the edit
    /// finished rather than any later navigation). Nothing if it has already
    /// ended.
    pub(crate) fn end_group_at(&mut self, token: GroupToken, caret: usize, anchor: Option<usize>) {
        let selection = anchor.map(|anchor| Selection {
            anchor,
            cursor: caret,
        });
        self.doc
            .history_mut()
            .end_owned(token, Some(caret), selection);
    }

    /// Offer the interpreter's checkpoint for the next change's undo step.
    pub(crate) fn note_checkpoint(&mut self, offer: impl FnOnce() -> Option<Checkpoint>) {
        self.doc.history_mut().note_checkpoint(offer);
    }

    fn selection_at(&self, caret: usize) -> Option<Selection> {
        self.anchor.map(|anchor| Selection {
            anchor,
            cursor: caret,
        })
    }

    /// Undo the most recent step, committing what an open group holds first.
    /// The jump list and the anchor are carried through its changes; the caret
    /// is the caller's to place.
    pub fn undo(&mut self) -> Step {
        self.undo_step(|_| {}).into_step()
    }

    /// Redo the most recently undone step, carrying positions as
    /// [`Self::undo`] does.
    pub fn redo(&mut self) -> Step {
        self.redo_step(|_| {}).into_step()
    }

    /// Undo and restore the recorded caret and directed selection. A step
    /// without a checkpoint puts the caret at the last applied change.
    /// Close any typing group first to preserve its redo checkpoint.
    pub fn undo_with_selection(&mut self, bound: Bound, include_eof_cr: bool) -> Step {
        let step = self.undo_step(|_| {});
        self.restore_selection(step, bound, include_eof_cr)
    }

    /// Redo and restore the recorded caret and directed selection.
    pub fn redo_with_selection(&mut self, bound: Bound, include_eof_cr: bool) -> Step {
        let step = self.redo_step(|_| {});
        self.restore_selection(step, bound, include_eof_cr)
    }

    fn restore_selection(&mut self, step: HistoryStep, bound: Bound, include_eof_cr: bool) -> Step {
        if let Some(last) = step.changes.last() {
            let caret = step.cursor.unwrap_or(last.edit.start_byte);
            self.place_selection(
                step.selection.map(|s| s.anchor),
                caret,
                bound,
                include_eof_cr,
            );
        }
        step.into_step()
    }

    pub(crate) fn undo_step(&mut self, walk: impl FnOnce(&mut Option<Checkpoint>)) -> HistoryStep {
        let step = self.doc.undo_step(walk);
        self.carry_through(&step.changes);
        step
    }

    pub(crate) fn redo_step(&mut self, walk: impl FnOnce(&mut Option<Checkpoint>)) -> HistoryStep {
        let step = self.doc.redo_step(walk);
        self.carry_through(&step.changes);
        step
    }

    fn carry_through(&mut self, changes: &[Change]) {
        for change in changes {
            self.shift_positions(&change.edit);
        }
    }
}
