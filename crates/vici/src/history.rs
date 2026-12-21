//! A linear undo stack over a stream of self-inverting changes.
//!
//! Nothing here knows what a rope is, and [`crate::Buffer`] knows nothing about
//! any of it. The only currency is [`Change`], which carries the text it
//! displaced and is therefore self-inverting.

use core::any::Any;
use core::fmt;
use core::panic::{RefUnwindSafe, UnwindSafe};
use core::sync::atomic::{AtomicU64, Ordering};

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
}

/// State an interpreter keeps with an undo step, opaque to the history.
///
/// The history owns its timing and lifetime: it saves the checkpoint offered
/// for a step's first change, drops it with the step on truncation or limit
/// eviction, and hands its slot to the interpreter on every walk. What a walk
/// does with it is the interpreter's rule.
///
/// Its contents carry every auto trait a document has, so holding one never
/// pins a [`crate::Document`] or [`crate::Editor`] to a thread or makes it
/// unwind-unsafe; `tests/auto_traits.rs` holds that from outside the crate.
pub(crate) struct Checkpoint(Box<dyn Saved>);

impl Checkpoint {
    pub(crate) fn new<T: Payload>(value: T) -> Self {
        Self(Box::new(value))
    }

    /// The saved value, when it is a `T`.
    pub(crate) fn get<T: Any>(&self) -> Option<&T> {
        // Through the box: `Box<dyn Saved>` must not answer for its contents.
        (*self.0).as_any().downcast_ref()
    }
}

impl Clone for Checkpoint {
    fn clone(&self) -> Self {
        Self((*self.0).clone_box())
    }
}

impl fmt::Debug for Checkpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        (*self.0).fmt(f)
    }
}

/// What a [`Checkpoint`] may hold.
pub(crate) trait Payload:
    Any + fmt::Debug + Clone + Send + Sync + UnwindSafe + RefUnwindSafe
{
}

impl<T: Any + fmt::Debug + Clone + Send + Sync + UnwindSafe + RefUnwindSafe> Payload for T {}

/// Object-safe `Clone` and downcasting for [`Checkpoint`]'s contents. The
/// auto-trait supertraits are what keep `dyn Saved` itself `Send`, `Sync` and
/// unwind-safe.
trait Saved: Any + fmt::Debug + Send + Sync + UnwindSafe + RefUnwindSafe {
    fn clone_box(&self) -> Box<dyn Saved>;
    fn as_any(&self) -> &dyn Any;
}

impl<T: Payload> Saved for T {
    fn clone_box(&self) -> Box<dyn Saved> {
        Box::new(self.clone())
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

/// Internal undo/redo result carrying the selection checkpoint alongside
/// [`Step`]'s public fields.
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

/// One undo step: the changes it applied, bracketed by the caret and optional
/// directed selection on either side, and the interpreter's checkpoint.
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
    /// Offered for the step's first change; each walk hands it to the caller.
    checkpoint: Option<Checkpoint>,
}

/// A number no history or open group has had before in this process.
fn fresh_serial() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// Which history an interpreter belongs to; see [`LinearHistory::id`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct HistoryId(u64);

/// One outermost open group, as issued by [`LinearHistory::open_token`].
///
/// Groups nest and collapse into the outermost, so the outermost is what an
/// interpreter's group really is: vi's insert group outlives the command
/// group it opened inside. The token is unique in the process, and a cloned
/// history holds the same one, so the copy of an editor keeps extending it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct GroupToken(u64);

/// A linear undo stack with grouping.
///
/// `u` walks back through groups, `C-r` walks forward, and a new change
/// truncates the redo tail.
///
/// Each history has an identity, and a clone is a new history: an
/// interpreter's open group and per-document state belong to one of them.
#[derive(Debug)]
pub struct LinearHistory {
    id: HistoryId,
    /// The outermost open group, while `depth > 0`.
    token: Option<GroupToken>,
    /// `groups[..cursor]` are applied to the buffer; `groups[cursor..]` are the
    /// redo tail.
    groups: Vec<Group>,
    cursor: usize,
    open: Vec<Change>,
    /// Caret at the moment the outermost open group began.
    open_cursor: Option<usize>,
    open_selection: Option<Selection>,
    open_checkpoint: Option<Checkpoint>,
    /// Offered by the interpreter for the next change, including host edits.
    next_checkpoint: Option<Checkpoint>,
    depth: usize,
    limit: Option<usize>,
}

impl Default for LinearHistory {
    fn default() -> Self {
        Self {
            id: HistoryId(fresh_serial()),
            token: None,
            groups: Vec::new(),
            cursor: 0,
            open: Vec::new(),
            open_cursor: None,
            open_selection: None,
            open_checkpoint: None,
            next_checkpoint: None,
            depth: 0,
            limit: None,
        }
    }
}

impl Clone for LinearHistory {
    /// A copy with the same steps and open group, under a new identity.
    fn clone(&self) -> Self {
        Self {
            id: HistoryId(fresh_serial()),
            token: self.token,
            groups: self.groups.clone(),
            cursor: self.cursor,
            open: self.open.clone(),
            open_cursor: self.open_cursor,
            open_selection: self.open_selection,
            open_checkpoint: self.open_checkpoint.clone(),
            next_checkpoint: self.next_checkpoint.clone(),
            depth: self.depth,
            limit: self.limit,
        }
    }
}

impl LinearHistory {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// This history's identity, which no other history shares.
    pub(crate) fn id(&self) -> HistoryId {
        self.id
    }

    /// The outermost open group, or `None` at depth zero.
    pub(crate) fn open_token(&self) -> Option<GroupToken> {
        self.token
    }

    /// Whether `token`'s group is still the one open here. False once it has
    /// closed, by whoever closed it, and in any other history.
    pub(crate) fn holds(&self, token: GroupToken) -> bool {
        self.token == Some(token)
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
        let checkpoint = self.next_checkpoint.take();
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
                checkpoint,
            });
        } else {
            if self.open.is_empty() {
                self.open_checkpoint = checkpoint;
            }
            self.groups.truncate(self.cursor);
            self.open.push(change.clone());
        }
    }

    /// Offer a checkpoint for the next change. It is kept only if that change
    /// starts a step; any later change, even a no-op, discards the offer.
    ///
    /// The offer is built only when the next change could start a step: inside
    /// a group that already holds changes it would be discarded, so `offer` is
    /// not called and nothing is allocated.
    pub(crate) fn note_checkpoint(&mut self, offer: impl FnOnce() -> Option<Checkpoint>) {
        self.next_checkpoint = if self.depth > 0 && !self.open.is_empty() {
            None
        } else {
            offer()
        };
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
            self.token = Some(GroupToken(fresh_serial()));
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
        if self.depth == 0 {
            self.token = None;
        }
        let before_cursor = self.open_cursor.take();
        let before_selection = self.open_selection.take();
        if !self.open.is_empty() {
            let changes = core::mem::take(&mut self.open);
            let checkpoint = self.open_checkpoint.take();
            self.push_group(Group {
                changes,
                before_cursor,
                after_cursor: cursor,
                before_selection,
                after_selection: selection,
                checkpoint,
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
        self.undo_step(|_| {}).into_step()
    }

    /// Changes that reapply the most recently undone step, or an empty step
    /// when exhausted.
    pub fn redo(&mut self) -> Step {
        self.redo_step(|_| {}).into_step()
    }

    /// Like [`Self::undo`], with the selection for internal callers. `walk`
    /// gets the step's checkpoint slot, before the step's changes are
    /// applied, and only when there is a step to walk.
    pub(crate) fn undo_step(&mut self, walk: impl FnOnce(&mut Option<Checkpoint>)) -> HistoryStep {
        self.commit_open();
        if self.cursor == 0 {
            return HistoryStep::default();
        }
        self.open_selection = None;
        self.cursor -= 1;
        let group = &mut self.groups[self.cursor];
        walk(&mut group.checkpoint);
        HistoryStep {
            // Reverse order: a group applied c1, c2, c3 is undone by inv(c3),
            // inv(c2), inv(c1).
            changes: group.changes.iter().rev().map(Change::inverted).collect(),
            cursor: group.before_cursor,
            selection: group.before_selection,
        }
    }

    /// Like [`Self::redo`], with the selection for internal callers. `walk`
    /// is as for [`Self::undo_step`].
    pub(crate) fn redo_step(&mut self, walk: impl FnOnce(&mut Option<Checkpoint>)) -> HistoryStep {
        // No commit_open here: recording a change discards the redo tail, so
        // while an open group holds changes there is nothing to redo, and an
        // exhausted redo must not split the group.
        if self.cursor >= self.groups.len() {
            return HistoryStep::default();
        }
        self.open_selection = None;
        let group = &mut self.groups[self.cursor];
        walk(&mut group.checkpoint);
        let step = HistoryStep {
            changes: group.changes.clone(),
            cursor: group.after_cursor,
            selection: group.after_selection,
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

        let undone = document.undo_step(|_| {});
        assert_eq!(
            (
                undone.cursor,
                undone.selection.map(|s| (s.anchor, s.cursor))
            ),
            (Some(6), Some((11, 6)))
        );
        let redone = document.redo_step(|_| {});
        assert_eq!((redone.cursor, redone.selection), (Some(11), None));
    }

    #[test]
    fn checkpoints_are_recorded_on_the_first_actual_change() {
        use super::Checkpoint;

        let mut document = Document::from_text("abcdefgh");
        let offer = || Some(Checkpoint::new(7_u32));
        document.history_mut().begin_group(None);
        document.history_mut().note_checkpoint(offer);
        document.replace(0..1, "a"); // No-op: it does not start the step.
        document.delete(7..8); // First actual change had no checkpoint.
        document.history_mut().begin_group(Some(0));
        document.history_mut().note_checkpoint(offer);
        document.delete(0..2);
        document.history_mut().end_group(Some(0));
        document.history_mut().end_group(None);

        let mut saved = Some(None);
        let undone = document.undo_step(|slot| saved = Some(slot.clone()));
        assert_eq!(document.to_string(), "abcdefgh");
        assert_eq!(undone.cursor, None);
        assert!(matches!(saved, Some(None)));
    }

    #[test]
    fn walks_hand_over_the_slot_and_keep_what_the_caller_leaves() {
        use super::Checkpoint;

        let mut document = Document::from_text("");
        document
            .history_mut()
            .note_checkpoint(|| Some(Checkpoint::new(1_u32)));
        document.insert(0, "a");
        let read =
            |slot: &mut Option<Checkpoint>| slot.as_ref().and_then(|c| c.get::<u32>().copied());

        let mut seen = None;
        document.undo_step(|slot| {
            seen = read(slot);
            *slot = Some(Checkpoint::new(2_u32));
        });
        assert_eq!(seen, Some(1));
        document.redo_step(|slot| seen = read(slot));
        assert_eq!(seen, Some(2));
        // The public walk leaves the slot alone.
        document.undo();
        document.redo_step(|slot| seen = read(slot));
        assert_eq!(seen, Some(2));
        // Another type is not mistaken for the saved one.
        document.undo_step(|slot| {
            seen = slot
                .as_ref()
                .and_then(|c| c.get::<u8>().copied())
                .map(u32::from);
        });
        assert_eq!(seen, None);
    }
}
