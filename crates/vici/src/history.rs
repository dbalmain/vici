//! A linear undo stack over a stream of self-inverting changes.
//!
//! Nothing here knows what a rope is, and [`crate::Buffer`] knows nothing about
//! any of it. The only currency is [`Change`], which carries the text it
//! displaced and is therefore self-inverting.

use crate::buffer::Buffer;
use crate::edit::{Change, Point};

/// Changes that reverse a step, and the caret to put back with them.
///
/// Text and caret travel together because restoring one without the other is
/// jarring: undoing an `o` should put you back where you pressed it, not at the
/// end of the row the newline was appended to. A change recorded outside a
/// group has no caret, so [`cursor`](Step::cursor) is `None` and the caller
/// falls back to whatever it can infer from the changes.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Step {
    pub changes: Vec<Change>,
    /// Byte offset to restore the caret to, when the change was grouped.
    pub cursor: Option<usize>,
}

impl Step {
    /// True when there was nothing to undo or redo.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.changes.is_empty()
    }
}

/// Directed selection captured alongside an undo checkpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Selection {
    pub anchor: usize,
    pub cursor: usize,
}

/// vi's directed visual marks in row/byte-column coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct VisualMarks {
    pub anchor: Point,
    pub cursor: Point,
    pub linewise: bool,
}

/// Internal undo/redo result carrying the selection checkpoint and visual
/// marks alongside [`Step`]'s public fields.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct HistoryStep {
    pub changes: Vec<Change>,
    pub cursor: Option<usize>,
    pub selection: Option<Selection>,
    pub visual: Option<VisualMarks>,
}

impl HistoryStep {
    #[must_use]
    pub(crate) fn is_empty(&self) -> bool {
        self.changes.is_empty()
    }

    #[must_use]
    pub(crate) fn into_step(self) -> Step {
        Step {
            changes: self.changes,
            cursor: self.cursor,
        }
    }
}

/// One undo step: the changes it applied, bracketed by the caret and optional
/// directed selection on either side, and vi's visual marks.
#[derive(Debug, Clone)]
struct Group {
    changes: Vec<Change>,
    /// Caret before the changes, restored by `undo`.
    before_cursor: Option<usize>,
    /// Caret after the changes, restored by `redo`.
    after_cursor: Option<usize>,
    /// Directed selection before the changes, restored by `undo`.
    before_selection: Option<Selection>,
    /// Directed selection after the changes, restored by `redo`.
    after_selection: Option<Selection>,
    /// Saved at the first change, then exchanged with the live marks on undo/redo.
    visual: Option<VisualMarks>,
}

impl Group {
    fn swap_visual(&mut self, current: Option<VisualMarks>) -> Option<VisualMarks> {
        let saved = self.visual?;
        // A host reset clears vi's live marks. There is then nothing to
        // exchange for the saved area; keep it for the next history walk.
        self.visual = current.or(Some(saved));
        Some(saved)
    }
}

/// A linear undo stack with grouping.
///
/// `u` walks back through groups, `C-r` walks forward, and a new change
/// truncates the redo tail.
///
#[derive(Debug, Clone, Default)]
pub struct LinearHistory {
    /// `groups[..cursor]` are applied to the buffer; `groups[cursor..]` are the
    /// redo tail.
    groups: Vec<Group>,
    cursor: usize,
    open: Vec<Change>,
    /// Caret at the moment the outermost open group began.
    open_cursor: Option<usize>,
    open_selection: Option<Selection>,
    open_visual: Option<VisualMarks>,
    /// Marks offered by vi for the next replacement, including host edits.
    next_visual: Option<VisualMarks>,
    depth: usize,
    limit: Option<usize>,
}

impl LinearHistory {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Keep at most `limit` undo steps, discarding the oldest immediately.
    ///
    /// `None` keeps every step.
    pub fn set_limit(&mut self, limit: Option<usize>) {
        self.limit = limit;
        self.trim();
    }

    /// Number of steps `undo` can take.
    #[must_use]
    pub fn undo_depth(&self) -> usize {
        self.cursor
    }

    /// Number of steps `redo` can take.
    #[must_use]
    pub fn redo_depth(&self) -> usize {
        self.groups.len() - self.cursor
    }

    pub(crate) fn open_changes(&self) -> &[Change] {
        &self.open
    }

    /// Observe a change about to be applied to `buf`.
    ///
    /// The buffer is the change's pre-image. [`crate::Document`] maintains this
    /// ordering and applies changes returned by [`Self::undo`] and [`Self::redo`]
    /// without recording them again.
    pub fn record(&mut self, change: &Change, _buf: &Buffer) {
        let visual = self.next_visual.take();
        if change.is_noop() {
            return;
        }
        if self.depth == 0 {
            // Ungrouped, so there is no caret or selection to bracket it with.
            self.push_group(Group {
                changes: vec![change.clone()],
                before_cursor: None,
                after_cursor: None,
                before_selection: None,
                after_selection: None,
                visual,
            });
        } else {
            if self.open.is_empty() {
                self.open_visual = visual;
            }
            self.groups.truncate(self.cursor);
            self.open.push(change.clone());
        }
    }

    pub(crate) fn note_visual(&mut self, visual: Option<VisualMarks>) {
        self.next_visual = visual;
    }

    /// Open a group. Changes through the matching [`Self::end_group`] undo as
    /// one step.
    ///
    /// An insert-mode session is one group. This is coarser than the
    /// [`crate::Edit`] stream a host feeds to tree-sitter, which wants one edit
    /// per keystroke.
    ///
    /// `cursor` is the caret position the group starts from, restored by undo.
    /// Only the outermost group's value is kept, since nesting lets an inner
    /// bracket be a no-op.
    pub fn begin_group(&mut self, cursor: Option<usize>) {
        self.begin_group_selection(cursor, None);
    }

    /// Open a group with an optional caret and an optional directed selection.
    ///
    /// As with the caret, only the outermost group's selection is used.
    pub(crate) fn begin_group_selection(
        &mut self,
        cursor: Option<usize>,
        selection: Option<Selection>,
    ) {
        if self.depth == 0 {
            self.open_cursor = cursor;
            self.open_selection = selection;
        }
        self.depth += 1;
    }

    /// Close the innermost open group. Calls nest.
    ///
    /// `cursor` is the caret position the group ends at, restored by redo.
    pub fn end_group(&mut self, cursor: Option<usize>) {
        self.end_group_selection(cursor, None);
    }

    /// Close the innermost open group with an optional redo caret and directed
    /// selection.
    pub(crate) fn end_group_selection(
        &mut self,
        cursor: Option<usize>,
        selection: Option<Selection>,
    ) {
        self.depth = self.depth.saturating_sub(1);
        if self.depth == 0 {
            self.finish_open(cursor, selection);
        }
    }

    fn finish_open(&mut self, cursor: Option<usize>, selection: Option<Selection>) {
        let before_cursor = self.open_cursor.take();
        let before_selection = self.open_selection.take();
        if !self.open.is_empty() {
            let changes = core::mem::take(&mut self.open);
            let visual = self.open_visual.take();
            self.push_group(Group {
                changes,
                before_cursor,
                after_cursor: cursor,
                before_selection,
                after_selection: selection,
                visual,
            });
        }
    }

    /// Commit the changes an open group holds so far as a step of their own.
    ///
    /// Undo walks committed steps, so it must not run with
    /// uncommitted changes in the buffer: undo would revert the step before
    /// them and leave them in place. A macro that runs `u` is the case: its
    /// command's group is open around everything the macro does. The group
    /// stays open; what it collects from here on is a later step, which
    /// starts from no recorded caret.
    fn commit_open(&mut self) {
        if !self.open.is_empty() {
            self.finish_open(None, None);
        }
    }

    /// Changes that undo the most recent step, or an empty step when exhausted.
    pub fn undo(&mut self) -> Step {
        self.undo_step(None).into_step()
    }

    /// Changes that reapply the most recently undone step, or an empty step
    /// when exhausted.
    pub fn redo(&mut self) -> Step {
        self.redo_step(None).into_step()
    }

    /// Like [`Self::undo`], with selection and visual marks for internal callers.
    pub(crate) fn undo_step(&mut self, visual: Option<VisualMarks>) -> HistoryStep {
        self.commit_open();
        if self.cursor == 0 {
            return HistoryStep::default();
        }
        self.open_selection = None;
        self.cursor -= 1;
        let group = &mut self.groups[self.cursor];
        HistoryStep {
            // Reverse order: a group applied c1, c2, c3 is undone by inv(c3),
            // inv(c2), inv(c1).
            changes: group.changes.iter().rev().map(Change::inverted).collect(),
            cursor: group.before_cursor,
            selection: group.before_selection,
            visual: group.swap_visual(visual),
        }
    }

    /// Like [`Self::redo`], with selection and visual marks for internal callers.
    pub(crate) fn redo_step(&mut self, visual: Option<VisualMarks>) -> HistoryStep {
        // No commit_open here: recording a change discards the redo tail, so
        // while an open group holds changes there is nothing to redo, and an
        // exhausted redo must not split the group.
        if self.cursor >= self.groups.len() {
            return HistoryStep::default();
        }
        self.open_selection = None;
        let group = &mut self.groups[self.cursor];
        let step = HistoryStep {
            changes: group.changes.clone(),
            cursor: group.after_cursor,
            selection: group.after_selection,
            visual: group.swap_visual(visual),
        };
        self.cursor += 1;
        step
    }

    fn push_group(&mut self, group: Group) {
        self.groups.truncate(self.cursor);
        self.groups.push(group);
        self.cursor = self.groups.len();
        self.trim();
    }

    fn trim(&mut self) {
        if let Some(limit) = self.limit
            && self.groups.len() > limit
        {
            let excess = self.groups.len() - limit;
            self.groups.drain(..excess);
            self.cursor = self.cursor.saturating_sub(excess);
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::document::Document;

    #[test]
    fn nested_groups_are_one_undo_step() {
        let mut document = Document::from_text("");
        document.grouped(|document| {
            document.grouped(|document| {
                document.insert(0, "a");
            });
            document.insert(1, "b");
        });
        assert_eq!(document.history().undo_depth(), 1);
        document.undo();
        assert_eq!(document.to_string(), "");
    }

    #[test]
    fn a_new_change_truncates_the_redo_tail() {
        let mut document = Document::from_text("a");
        document.insert(1, "b");
        document.undo();
        assert_eq!(document.history().redo_depth(), 1);
        document.insert(1, "c");
        assert_eq!(document.history().redo_depth(), 0);
        assert_eq!(document.to_string(), "ac");
    }

    #[test]
    fn set_limit_discards_the_oldest_steps() {
        let mut document = Document::from_text("");
        document.history_mut().set_limit(Some(2));
        for (at, text) in [(0, "a"), (1, "b"), (2, "c")] {
            document.insert(at, text);
        }
        assert_eq!(document.history().undo_depth(), 2);
        document.undo();
        document.undo();
        assert_eq!(document.to_string(), "a");
        assert!(document.undo().is_empty());
    }

    #[test]
    fn groups_record_directed_selection_before_and_after() {
        let mut document = Document::from_text("hello world");
        document.history_mut().begin_group_selection(
            Some(6),
            Some(super::Selection {
                anchor: 11,
                cursor: 6,
            }),
        );
        document.replace(6..11, "there");
        document.history_mut().end_group_selection(Some(11), None);

        let undone = document.undo_step(None);
        assert_eq!(
            (
                undone.cursor,
                undone.selection.map(|s| (s.anchor, s.cursor))
            ),
            (Some(6), Some((11, 6)))
        );
        let redone = document.redo_step(None);
        assert_eq!((redone.cursor, redone.selection), (Some(11), None));
    }

    #[test]
    fn visual_marks_are_recorded_on_the_first_actual_change() {
        use super::{Point, VisualMarks};

        let mut document = Document::from_text("abcdefgh");
        let marks = VisualMarks {
            anchor: Point::new(0, 1),
            cursor: Point::new(0, 2),
            linewise: false,
        };
        document.history_mut().begin_group(None);
        document.history_mut().note_visual(Some(marks));
        document.replace(0..1, "a"); // No-op: it does not start the step.
        document.delete(7..8); // First actual change had no visual marks.
        document.history_mut().begin_group(Some(0));
        document.history_mut().note_visual(Some(marks));
        document.delete(0..2);
        document.history_mut().end_group(Some(0));
        document.history_mut().end_group(None);

        let undone = document.undo_step(Some(marks));
        assert_eq!(document.to_string(), "abcdefgh");
        assert_eq!((undone.cursor, undone.visual), (None, None));
    }
}
