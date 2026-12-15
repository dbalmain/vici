//! Change geometry: what moved, where, in both byte and (row, column) space.

use core::fmt;
use core::ops::{Range, RangeInclusive};

/// A position in the buffer.
///
/// `col` is a **byte** offset from the start of `row` — not a character index and
/// not a display column. This matches `tree_sitter::Point`, which is the whole
/// point: `-- café` puts the position after `é` at column 8, not 7.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Point {
    pub row: usize,
    pub col: usize,
}

impl Point {
    #[must_use]
    pub const fn new(row: usize, col: usize) -> Self {
        Self { row, col }
    }
}

/// The geometry of a single change, field-for-field compatible with
/// `tree_sitter::InputEdit`.
///
/// Read it as: *the region `start..old_end` was replaced by the region
/// `start..new_end`.* A pure insertion has `old_end == start`; a pure deletion
/// has `new_end == start`.
///
/// Consumers convert rather than depend — this crate knows nothing about
/// tree-sitter or LSP:
///
/// ```ignore
/// impl From<vici::Edit> for tree_sitter::InputEdit { /* field for field */ }
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Edit {
    pub start_byte: usize,
    pub old_end_byte: usize,
    pub new_end_byte: usize,
    pub start_point: Point,
    pub old_end_point: Point,
    pub new_end_point: Point,
}

impl Edit {
    /// Shift an offset from this edit's pre-image into its post-image.
    ///
    /// - `offset <= start_byte` stays unchanged.
    /// - Otherwise, `offset >= old_end_byte` becomes
    ///   `(offset - old_end_byte) + new_end_byte`; subtracting first cannot
    ///   underflow in this branch.
    /// - Otherwise, the offset was in removed text and collapses to `start_byte`.
    ///
    /// This is the one gravity rule for every remembered position; callers do
    /// not choose an affinity.
    #[must_use]
    pub const fn shift(&self, offset: usize) -> usize {
        if offset <= self.start_byte {
            offset
        } else if offset >= self.old_end_byte {
            (offset - self.old_end_byte) + self.new_end_byte
        } else {
            self.start_byte
        }
    }

    /// The geometry of the change that would put things back.
    ///
    /// The struct is symmetric, so this is just a swap of the two end fields —
    /// no buffer access needed.
    #[must_use]
    pub const fn inverted(&self) -> Self {
        Self {
            start_byte: self.start_byte,
            old_end_byte: self.new_end_byte,
            new_end_byte: self.old_end_byte,
            start_point: self.start_point,
            old_end_point: self.new_end_point,
            new_end_point: self.old_end_point,
        }
    }

    #[must_use]
    pub const fn is_insertion(&self) -> bool {
        self.old_end_byte == self.start_byte
    }

    #[must_use]
    pub const fn is_deletion(&self) -> bool {
        self.new_end_byte == self.start_byte
    }

    /// Rows the change occupied *before* it was applied.
    #[must_use]
    pub fn old_rows(&self) -> RangeInclusive<usize> {
        self.start_point.row..=self.old_end_point.row
    }

    /// Rows the change occupies *after* being applied.
    #[must_use]
    pub fn new_rows(&self) -> RangeInclusive<usize> {
        self.start_point.row..=self.new_end_point.row
    }
}

/// A change, complete enough to apply *or* reverse without consulting a buffer.
///
/// This is the unit every history implementation stores. Because it carries the
/// text it displaced, undo is [`Change::inverted`] — histories never need to
/// snapshot the document, and never need to know what a rope is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub edit: Edit,
    /// Text that occupied `edit.start_byte..edit.old_end_byte` beforehand.
    pub removed: String,
    /// Text that occupies `edit.start_byte..edit.new_end_byte` afterwards.
    pub inserted: String,
}

impl Change {
    /// The change that undoes this one.
    #[must_use]
    pub fn inverted(&self) -> Self {
        Self {
            edit: self.edit.inverted(),
            removed: self.inserted.clone(),
            inserted: self.removed.clone(),
        }
    }

    /// True when applying this change would leave the buffer unchanged.
    #[must_use]
    pub fn is_noop(&self) -> bool {
        self.removed == self.inserted
    }
}

/// A replacement of `range` by `text`, made outside the editor — a formatter's,
/// a language server's. See [`crate::Editor::apply_edits`].
///
/// `range` is in bytes, like every other offset in this crate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextEdit {
    pub range: Range<usize>,
    pub text: String,
}

impl TextEdit {
    #[must_use]
    pub fn new(range: Range<usize>, text: impl Into<String>) -> Self {
        Self {
            range,
            text: text.into(),
        }
    }
}

/// Why [`crate::Editor::apply_edits`] refused a batch. Nothing was changed.
///
/// The JS `EditError` carries the same variant name as its `kind`.
///
/// It is `#[non_exhaustive]`, so a match outside the crate needs a wildcard arm:
///
/// ```compile_fail,E0004
/// use vici::EditError;
///
/// fn name(error: &EditError) -> &'static str {
///     match error {
///         EditError::Reversed { .. } => "Reversed",
///         EditError::PastEnd { .. } => "PastEnd",
///         EditError::SplitsChar { .. } => "SplitsChar",
///         EditError::Overlap { .. } => "Overlap",
///         EditError::NoSuchEdit { .. } => "NoSuchEdit",
///     }
/// }
/// ```
///
/// ```
/// use vici::EditError;
///
/// fn name(error: &EditError) -> &'static str {
///     match error {
///         EditError::Reversed { .. } => "Reversed",
///         EditError::PastEnd { .. } => "PastEnd",
///         EditError::SplitsChar { .. } => "SplitsChar",
///         EditError::Overlap { .. } => "Overlap",
///         EditError::NoSuchEdit { .. } => "NoSuchEdit",
///         _ => "other",
///     }
/// }
/// assert_eq!(name(&EditError::NoSuchEdit { index: 1, count: 1 }), "NoSuchEdit");
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum EditError {
    /// The range ends before it starts.
    Reversed { edit: Range<usize> },
    /// The range reaches past the buffer, which is `len` bytes long.
    PastEnd { edit: Range<usize>, len: usize },
    /// An end of the range falls inside a multi-byte character, at byte `at`.
    SplitsChar { edit: Range<usize>, at: usize },
    /// Two edits cover some of the same text, ordered by start.
    Overlap {
        first: Range<usize>,
        second: Range<usize>,
    },
    /// [`crate::ApplyOptions::cursor_after`] names edit `index`, but the batch
    /// has only `count`.
    NoSuchEdit { index: usize, count: usize },
}

impl fmt::Display for EditError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Reversed { edit } => write!(f, "edit {edit:?} ends before it starts"),
            Self::PastEnd { edit, len } => {
                write!(
                    f,
                    "edit {edit:?} is past the end of the buffer ({len} bytes)"
                )
            }
            Self::SplitsChar { edit, at } => {
                write!(f, "edit {edit:?} splits a character at byte {at}")
            }
            Self::Overlap { first, second } => {
                write!(f, "edits {first:?} and {second:?} overlap")
            }
            Self::NoSuchEdit { index, count } => {
                write!(f, "no edit {index} to put the caret after ({count} edits)")
            }
        }
    }
}

impl core::error::Error for EditError {}
