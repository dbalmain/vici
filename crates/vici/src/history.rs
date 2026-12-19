//! A linear undo stack over a stream of self-inverting changes.
//!
//! Nothing here knows what a rope is, and [`crate::Buffer`] knows nothing about
//! any of it. The only currency is [`Change`], which carries the text it
//! displaced and is therefore self-inverting.

use crate::buffer::Buffer;
use crate::edit::Change;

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
    pub linewise: bool,
}

/// Internal undo/redo result carrying the selection checkpoint alongside
/// [`Step`]'s public fields, so [`Step`] keeps its two-field shape.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct HistoryStep {
    pub changes: Vec<Change>,
    pub cursor: Option<usize>,
    pub selection: Option<Selection>,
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

/// Caret and optional directed selection captured at one side of an undo group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Checkpoint {
    cursor: usize,
    selection: Option<Selection>,
}

/// One undo step: the changes it applied, bracketed by the selection on either side.
#[derive(Debug, Clone)]
struct Group {
    changes: Vec<Change>,
    /// Selection before the changes, restored by `undo`.
    before: Option<Checkpoint>,
    /// Selection after them, restored by `redo`.
    after: Option<Checkpoint>,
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
    depth: usize,
    open: Vec<Change>,
    /// Selection at the moment the outermost open group began.
    open_from: Option<Checkpoint>,
    /// Selection of an active nested group (e.g. a visual operator running
    /// inside a macro's outer group), promoted into `open_from.selection` when
    /// the group records its first change.
    nested_selection: Option<(usize, Selection)>,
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

    /// Observe a change about to be applied to `buf`.
    ///
    /// The buffer is the change's pre-image. [`crate::Document`] maintains this
    /// ordering and applies changes returned by [`Self::undo`] and [`Self::redo`]
    /// without recording them again.
    pub fn record(&mut self, change: &Change, _buf: &Buffer) {
        if change.is_noop() {
            return;
        }
        if self.depth > 0 {
            if self.open.is_empty()
                && let Some((_, selection)) = self.nested_selection
                && let Some(open_from) = &mut self.open_from
            {
                open_from.selection = Some(selection);
            }
            self.groups.truncate(self.cursor);
            self.open.push(change.clone());
        } else {
            // Ungrouped, so there is no caret to bracket it with.
            self.push_group(Group {
                changes: vec![change.clone()],
                before: None,
                after: None,
            });
        }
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
        self.begin_group_selection(cursor, None, false);
    }

    /// Open a group with a directed selection checkpoint.
    ///
    /// When `cursor` is `None`, `anchor` and `linewise` are ignored.
    pub(crate) fn begin_group_selection(
        &mut self,
        cursor: Option<usize>,
        anchor: Option<usize>,
        linewise: bool,
    ) {
        let selection = cursor.zip(anchor).map(|(cursor, anchor)| Selection {
            anchor,
            cursor,
            linewise,
        });
        if self.depth == 0 {
            self.open_from = cursor.map(|cursor| Checkpoint { cursor, selection });
            self.nested_selection = None;
        } else if let Some(selection) = selection {
            self.nested_selection = Some((self.depth + 1, selection));
        }
        self.depth += 1;
    }

    /// Close the innermost open group. Calls nest.
    ///
    /// `cursor` is the caret position the group ends at, restored by redo.
    pub fn end_group(&mut self, cursor: Option<usize>) {
        self.end_group_selection(cursor, None, false);
    }

    /// Close the innermost open group with a directed selection checkpoint.
    pub(crate) fn end_group_selection(
        &mut self,
        cursor: Option<usize>,
        anchor: Option<usize>,
        linewise: bool,
    ) {
        self.depth = self.depth.saturating_sub(1);
        if self
            .nested_selection
            .is_some_and(|(saved_depth, _)| saved_depth > self.depth)
        {
            self.nested_selection = None;
        }
        if self.depth > 0 {
            return;
        }
        self.nested_selection = None;
        let before = self.open_from.take();
        if !self.open.is_empty() {
            let changes = core::mem::take(&mut self.open);
            let after = cursor.map(|cursor| Checkpoint {
                cursor,
                selection: anchor.map(|anchor| Selection {
                    anchor,
                    cursor,
                    linewise,
                }),
            });
            self.push_group(Group {
                changes,
                before,
                after,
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
            let changes = core::mem::take(&mut self.open);
            let before = self.open_from.take();
            self.push_group(Group {
                changes,
                before,
                after: None,
            });
        }
    }

    /// Changes that undo the most recent step, or an empty step when exhausted.
    pub fn undo(&mut self) -> Step {
        self.undo_step().into_step()
    }

    /// Changes that reapply the most recently undone step, or an empty step
    /// when exhausted.
    pub fn redo(&mut self) -> Step {
        self.redo_step().into_step()
    }

    /// Like [`Self::undo`], preserving the selection checkpoint for internal callers.
    pub(crate) fn undo_step(&mut self) -> HistoryStep {
        self.commit_open();
        if self.cursor == 0 {
            return HistoryStep::default();
        }
        self.cursor -= 1;
        let group = &self.groups[self.cursor];
        HistoryStep {
            // Reverse order: a group applied c1, c2, c3 is undone by inv(c3),
            // inv(c2), inv(c1).
            changes: group.changes.iter().rev().map(Change::inverted).collect(),
            cursor: group.before.map(|checkpoint| checkpoint.cursor),
            selection: group.before.and_then(|checkpoint| checkpoint.selection),
        }
    }

    /// Like [`Self::redo`], preserving the selection checkpoint for internal callers.
    pub(crate) fn redo_step(&mut self) -> HistoryStep {
        // No commit_open here: recording a change discards the redo tail, so
        // while an open group holds changes there is nothing to redo, and an
        // exhausted redo must not split the group.
        if self.cursor >= self.groups.len() {
            return HistoryStep::default();
        }
        let group = &self.groups[self.cursor];
        let step = HistoryStep {
            changes: group.changes.clone(),
            cursor: group.after.map(|checkpoint| checkpoint.cursor),
            selection: group.after.and_then(|checkpoint| checkpoint.selection),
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
        document
            .history_mut()
            .begin_group_selection(Some(6), Some(11), false);
        document.replace(6..11, "there");
        document
            .history_mut()
            .end_group_selection(Some(11), None, false);

        let undone = document.undo_step();
        assert_eq!(
            (
                undone.cursor,
                undone.selection.map(|s| (s.anchor, s.cursor, s.linewise))
            ),
            (Some(6), Some((11, 6, false)))
        );
        let redone = document.redo_step();
        assert_eq!((redone.cursor, redone.selection), (Some(11), None));
    }
}
