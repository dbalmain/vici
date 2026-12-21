//! The minimal composition of a buffer and a history.
//!
//! This type exists for one reason: the `stage → record → apply` ordering that
//! [`LinearHistory`] depends on is easy to get subtly wrong. Encoding it once
//! removes the hazard.

use core::fmt;
use core::ops::Range;

use crate::buffer::Buffer;
use crate::edit::{Change, Edit};
use crate::history::{Checkpoint, GroupToken, HistoryStep, LinearHistory, Step};

/// A buffer paired with a linear undo history.
///
/// Every mutating method returns the [`Edit`]s that were applied, in order, ready
/// to hand to an incremental consumer:
///
/// ```ignore
/// for edit in doc.insert(offset, "select ") {
///     tree.edit(&edit.into());
/// }
/// let tree = parser.parse(doc.buffer().rope(), Some(&tree));
/// ```
#[derive(Debug, Clone, Default)]
pub struct Document {
    buffer: Buffer,
    history: LinearHistory,
}

impl Document {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn from_text(text: &str) -> Self {
        Self {
            buffer: Buffer::from_text(text),
            history: LinearHistory::new(),
        }
    }

    #[must_use]
    pub fn buffer(&self) -> &Buffer {
        &self.buffer
    }

    #[must_use]
    pub fn history(&self) -> &LinearHistory {
        &self.history
    }

    /// Mutable access, for configuration such as [`LinearHistory::set_limit`].
    pub fn history_mut(&mut self) -> &mut LinearHistory {
        &mut self.history
    }

    /// Replace `range` with `text`, recording it first so the history sees the
    /// pre-image.
    ///
    /// # Panics
    /// If `range` is reversed, out of bounds, or not on `char` boundaries.
    pub fn replace(&mut self, range: Range<usize>, text: &str) -> Edit {
        let change = self.buffer.stage_replace(range, text);
        self.history.record(&change, &self.buffer);
        self.buffer.apply(&change);
        change.edit
    }

    pub fn insert(&mut self, at: usize, text: &str) -> Edit {
        self.replace(at..at, text)
    }

    pub fn delete(&mut self, range: Range<usize>) -> Edit {
        self.replace(range, "")
    }

    /// Group the changes made by `edits` into one undo step.
    ///
    /// A [`Document`] has no caret, so nothing is recorded for `undo` to restore.
    /// Callers that do have one bracket the group themselves — see
    /// [`LinearHistory::begin_group`].
    ///
    /// `edits` gets a [`GroupEdits`], which edits and reads this document
    /// but cannot replace it or reach its history mutably: the group's begin
    /// belongs to this history, and a closure that swapped another document
    /// in would have this call end that one's begin instead.
    ///
    /// The group ends even if `edits` panics, so a caller that catches the
    /// panic is not left recording into a group nobody will close. Every
    /// change is recorded and applied together, so the changes made before
    /// the panic are a consistent step.
    ///
    /// ```compile_fail
    /// let mut a = vici::Document::from_text("a");
    /// let mut b = vici::Document::from_text("b");
    /// a.grouped(|edits| core::mem::swap(edits, &mut b));
    /// ```
    pub fn grouped<T>(&mut self, edits: impl FnOnce(&mut GroupEdits<'_>) -> T) -> T {
        /// Ends its begin when dropped, by token: a group `edits` left open is
        /// its own to close.
        struct Owned<'a> {
            document: &'a mut Document,
            token: GroupToken,
        }
        impl Drop for Owned<'_> {
            fn drop(&mut self) {
                self.document.history.end_owned(self.token, None, None);
            }
        }
        let token = self.history.begin_owned(None, None);
        let owned = Owned {
            document: self,
            token,
        };
        edits(&mut GroupEdits {
            document: &mut *owned.document,
        })
    }

    /// Undo the most recent step and return the changes that were applied.
    pub fn undo(&mut self) -> Step {
        self.undo_step(|_| {}).into_step()
    }

    /// Redo the most recently undone step and return the changes that were applied.
    pub fn redo(&mut self) -> Step {
        self.redo_step(|_| {}).into_step()
    }

    pub(crate) fn undo_step(&mut self, walk: impl FnOnce(&mut Option<Checkpoint>)) -> HistoryStep {
        let step = self.history.undo_step(walk);
        self.apply_all(&step.changes);
        step
    }

    pub(crate) fn redo_step(&mut self, walk: impl FnOnce(&mut Option<Checkpoint>)) -> HistoryStep {
        let step = self.history.redo_step(walk);
        self.apply_all(&step.changes);
        step
    }

    /// Apply changes handed back by the history. Deliberately does not `record`
    /// them — the history has already accounted for them.
    fn apply_all(&mut self, changes: &[Change]) {
        for change in changes {
            self.buffer.apply(change);
        }
    }
}

/// What [`Document::grouped`] lends its closure: the document's edits and
/// reads, without the document itself.
#[derive(Debug)]
pub struct GroupEdits<'a> {
    document: &'a mut Document,
}

impl GroupEdits<'_> {
    #[must_use]
    pub fn buffer(&self) -> &Buffer {
        &self.document.buffer
    }

    #[must_use]
    pub fn history(&self) -> &LinearHistory {
        &self.document.history
    }

    /// See [`Document::replace`].
    pub fn replace(&mut self, range: Range<usize>, text: &str) -> Edit {
        self.document.replace(range, text)
    }

    pub fn insert(&mut self, at: usize, text: &str) -> Edit {
        self.document.replace(at..at, text)
    }

    pub fn delete(&mut self, range: Range<usize>) -> Edit {
        self.document.replace(range, "")
    }

    /// A group nested in this one, which collapses into it; see
    /// [`Document::grouped`].
    pub fn grouped<T>(&mut self, edits: impl FnOnce(&mut GroupEdits<'_>) -> T) -> T {
        self.document.grouped(edits)
    }
}

impl fmt::Display for Document {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.buffer.fmt(f)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_the_preimage_before_applying_a_change() {
        let mut document = Document::from_text("abc");
        document.replace(0..1, "X");
        assert_eq!(document.to_string(), "Xbc");
        document.undo();
        assert_eq!(document.to_string(), "abc");
        document.redo();
        assert_eq!(document.to_string(), "Xbc");
    }

    /// Astra round 5, #3: a caught panic inside `grouped` left its begin
    /// open, so later edits joined the group and undid with it.
    #[test]
    fn a_panic_caught_out_of_grouped_still_ends_its_group() {
        let mut document = Document::from_text("abc");
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            document.grouped(|edits| {
                edits.replace(0..1, "X");
                panic!("edits failed");
            })
        }));
        assert!(caught.is_err());
        document.replace(1..2, "Y");
        assert_eq!(document.history().undo_depth(), 2);
        document.undo();
        assert_eq!(document.to_string(), "Xbc");
        document.undo();
        assert_eq!(document.to_string(), "abc");
    }

    /// Astra round 6, #4: given the document itself, a closure could swap in
    /// another whose group was open, and the guard ended that one's begin.
    /// Lent only [`GroupEdits`], it can nest another document's group but
    /// each guard ends its own begin.
    #[test]
    fn a_closure_working_on_another_document_leaves_its_group_alone() {
        let mut a = Document::from_text("a");
        let mut b = Document::from_text("b");
        b.history_mut().begin_group(None);
        b.insert(1, "B");
        a.grouped(|edits| {
            edits.insert(1, "A");
            b.grouped(|other| other.insert(2, "b"));
        });
        assert_eq!(a.history().undo_depth(), 1);
        assert_eq!(b.history().undo_depth(), 0, "b's own group is still open");
        b.history_mut().end_group(None);
        assert_eq!(b.history().undo_depth(), 1);
        b.undo();
        assert_eq!(b.to_string(), "b");
    }
}
