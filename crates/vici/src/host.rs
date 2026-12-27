//! Facts and policy the host supplies.
//!
//! Two things the core cannot work out for itself, because both are properties
//! of a display it deliberately does not own. They arrive as plain parameters —
//! passing one in is not the same as handing the editor a viewport.
//!
//! This module sits below [`crate::motion`] and [`crate::Editor`] so that a
//! screen-relative motion can read a [`Viewport`] without the motion layer
//! depending on the editor above it.

/// Indentation policy supplied by the host.
///
/// This is the one display-width parameter the core needs: removing a shift from
/// a tab-indented row requires knowing how far a tab advances. The default
/// deliberately differs from vim's `sw=8 ts=8 noexpandtab` — a library default
/// should suit the hosts that embed it rather than preserve history's default.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Indent {
    /// Columns per shift. vim's `shiftwidth`.
    pub shift_width: usize,
    /// Columns a tab advances to. vim's `tabstop`.
    ///
    /// A host that expands tabs on screen must report the same width it renders
    /// with, or `<<` removes something other than what the user can see.
    ///
    /// Zero is treated as one column, so a host-provided value cannot make an
    /// indentation operation divide by zero.
    pub tab_width: usize,
    /// Render the new indent with tabs where possible. Inverse of vim's
    /// `expandtab`.
    pub use_tabs: bool,
}

/// The widest shift or tab stop an [`Indent`] may ask for, in columns.
///
/// Far beyond any display, and small enough that no indentation a buffer can
/// hold makes a column count overflow. What a shift renders is bounded
/// separately, by vi's per-key allowance.
pub const MAX_INDENT_WIDTH: usize = 1 << 20;

/// An [`Indent`] with a width over [`MAX_INDENT_WIDTH`], refused by
/// [`crate::Editor::set_indent`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndentError {
    /// The policy refused.
    pub indent: Indent,
}

impl core::fmt::Display for IndentError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(
            f,
            "indent widths must be at most {MAX_INDENT_WIDTH} columns, not shift {} and tab {}",
            self.indent.shift_width, self.indent.tab_width
        )
    }
}

impl std::error::Error for IndentError {}

impl Indent {
    /// `self`, unless a width is over [`MAX_INDENT_WIDTH`].
    ///
    /// # Errors
    ///
    /// [`IndentError`] naming `self` when either width is too wide.
    pub const fn checked(self) -> Result<Self, IndentError> {
        if self.shift_width > MAX_INDENT_WIDTH || self.tab_width > MAX_INDENT_WIDTH {
            Err(IndentError { indent: self })
        } else {
            Ok(self)
        }
    }
}

/// Whether `marker` can start a line comment: something, with no ASCII
/// whitespace in it. `gc` writes the space after it.
pub(crate) fn is_line_comment(marker: &str) -> bool {
    !marker.is_empty() && !marker.contains(|c: char| c.is_ascii_whitespace())
}

/// A line-comment marker that is empty or holds whitespace, refused by
/// [`crate::Editor::set_line_comment`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineCommentError {
    /// The marker, as it was given.
    pub marker: String,
}

impl core::fmt::Display for LineCommentError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(
            f,
            "a line-comment marker must be something without whitespace, not {:?}",
            self.marker
        )
    }
}

impl std::error::Error for LineCommentError {}

impl Default for Indent {
    fn default() -> Self {
        Self {
            shift_width: 4,
            tab_width: 8,
            use_tabs: false,
        }
    }
}

/// Viewport facts supplied by the host.
///
/// The host still decides where its window sits; the core only needs `height` to
/// decide where a page move lands, and `top_row` to answer what is at the top of
/// the screen. A host must call [`crate::Editor::set_viewport`] whenever it
/// renders or resizes. Otherwise page moves use stale dimensions and `H`/`M`/`L`
/// answer for the wrong screen — or bell, while `height` remains zero.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Viewport {
    /// First buffer row currently displayed.
    pub top_row: usize,
    /// Rows the window can show. Zero means no host has reported a viewport.
    pub height: usize,
}
