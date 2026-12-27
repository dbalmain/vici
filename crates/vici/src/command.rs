//! The command vocabulary: what a resolved key sequence means.
//!
//! Everything here is plain data — no closures, no function pointers — so a
//! keymap can be deserialised from config later without redesign.

use crate::motion::Find;

/// Editing mode.
///
/// Operator-pending is deliberately *not* a mode. It is transient parser state
/// ([`crate::Pending`]), which keeps the mode enum small and stops "am I in
/// operator-pending?" from leaking into rendering and keymap lookup.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub enum Mode {
    #[default]
    Normal,
    Insert,
    Replace,
    Visual(VisualKind),
}

impl Mode {
    /// True where the count/operator/motion grammar applies.
    #[must_use]
    pub const fn is_command(self) -> bool {
        matches!(self, Self::Normal | Self::Visual(_))
    }

    #[must_use]
    pub const fn is_visual(self) -> bool {
        matches!(self, Self::Visual(_))
    }
}

/// Visual-mode granularity. Block mode is not implemented.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum VisualKind {
    Char,
    Line,
}

/// A cursor movement.
///
/// Each motion carries its own operator semantics via [`Motion::is_linewise`] and
/// [`Motion::is_inclusive`]. Getting these right is what makes `dw` and `de`
/// differ by one character, and `dj` delete two whole rows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Motion {
    Left,
    Right,
    Down,
    Up,
    /// `0`
    FirstColumn,
    /// `^`
    FirstNonBlank,
    /// `$`
    LastColumn,
    /// `w` / `W`
    WordForward {
        big: bool,
    },
    /// `b` / `B`
    WordBackward {
        big: bool,
    },
    /// `e` / `E`
    WordEnd {
        big: bool,
    },
    /// `{` / `}` — the previous or next blank row.
    Paragraph {
        backward: bool,
    },
    /// `f` / `F` / `t` / `T`
    Find(Find),
    /// `;` / `,`
    RepeatFind {
        reverse: bool,
    },
    /// `/` / `?`
    Search {
        pattern: String,
        backward: bool,
    },
    /// `*` / `#`, and `g*` / `g#` where not `whole`: the word at the cursor, or
    /// the next on its row. It becomes a [`Motion::Search`] when it runs.
    SearchWord {
        backward: bool,
        whole: bool,
    },
    /// `n` / `N`
    RepeatSearch {
        reverse: bool,
    },
    /// `G` — count as an absolute row, else the last row.
    GotoRow,
    /// `gg` — count as an absolute row, else the first row.
    GotoFirstRow,
    /// `%` — the match of the first bracket on the row, or of a quote.
    MatchPair,
    /// `H` — a counted row from the top of the reported screen.
    ScreenTop,
    /// `M` — the middle row of the reported screen.
    ScreenMiddle,
    /// `L` — a counted row from the bottom of the reported screen.
    ScreenBottom,
    /// A named mark, resolved by [`crate::Editor`] before motion resolution.
    Mark {
        name: char,
        /// Exact offset for `` `a ``; false for `'a`'s first non-blank.
        exact: bool,
    },
    /// An absolute destination resolved outside the motion layer.
    ///
    /// This is the seam for a leap-style plugin: it can choose an offset itself
    /// and hand the core a concrete motion. `linewise` selects the destination
    /// row's first non-blank, as `'a` does, rather than the exact offset.
    ToOffset {
        offset: usize,
        linewise: bool,
    },
}

impl Motion {
    /// Whether an operator over this motion acts on whole rows.
    #[must_use]
    pub const fn is_linewise(&self) -> bool {
        match self {
            Self::ToOffset { linewise, .. } => *linewise,
            Self::Mark { exact, .. } => !*exact,
            Self::Down
            | Self::Up
            | Self::GotoRow
            | Self::GotoFirstRow
            | Self::ScreenTop
            | Self::ScreenMiddle
            | Self::ScreenBottom => true,
            _ => false,
        }
    }

    /// Whether the character under the motion's destination is included.
    #[must_use]
    pub const fn is_inclusive(&self) -> bool {
        match self {
            // `%` takes the delimiter it lands on with it, in either direction:
            // `d%` from either end of a pair deletes both and everything between.
            Self::WordEnd { .. } | Self::LastColumn | Self::MatchPair => true,
            // Forward `f` and `t` are both inclusive; `t` simply lands a character
            // earlier. So `dt,` deletes up to but not including the comma, which
            // requires including the character `t` landed on. Backward `F`/`T` are
            // exclusive, leaving the character under the cursor alone.
            Self::Find(Find { backward, .. }) => !*backward,
            _ => false,
        }
    }
}

/// A text object's extent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ObjectScope {
    /// `i` — contents only.
    Inner,
    /// `a` — contents plus delimiters or trailing whitespace.
    Around,
}

/// A structural region, selected by `i`/`a` plus a key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextObject {
    Word {
        big: bool,
    },
    /// A paired delimiter, e.g. `(`/`)` for `ib`.
    Delimited {
        open: char,
        close: char,
    },
    /// A symmetric delimiter, e.g. `"` or `` ` ``.
    Quoted(char),
    Paragraph,
}

/// What an operator acts upon.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Motion(Motion),
    Object {
        scope: ObjectScope,
        object: TextObject,
    },
    /// A doubled operator: `dd`, `cc`, `yy`.
    CurrentRow,
    /// The active visual selection.
    Selection,
}

/// An operator, awaiting a [`Target`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Operator {
    Delete,
    Change,
    Yank,
    /// `>`
    ShiftRight,
    /// `<`
    ShiftLeft,
    /// `gu`
    Lower,
    /// `gU`
    Upper,
    /// `g~`, and `~` over a visual selection.
    SwapCase,
    /// `gc`: comment rows, or uncomment them when every one is commented.
    Comment,
}

impl Operator {
    /// Whether this operator fills the register.
    ///
    /// Case-changing, shift and comment operators do not: `gUW` or `>>` leave whatever
    /// you last yanked alone, so a `p` afterwards still pastes it.
    #[must_use]
    pub const fn yanks(self) -> bool {
        matches!(self, Self::Delete | Self::Change | Self::Yank)
    }

    /// Whether this operator widens every target to complete rows.
    ///
    /// Shifting is linewise even over a characterwise motion or visual
    /// selection: `>w` shifts the row containing the word, not just the word.
    /// So is commenting, as a line comment runs to the end of its row.
    #[must_use]
    pub const fn forces_linewise(self) -> bool {
        matches!(self, Self::ShiftRight | Self::ShiftLeft | Self::Comment)
    }
}

/// Where insert mode begins relative to the cursor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum InsertAt {
    /// `i`
    Cursor,
    /// `a`
    After,
    /// `I`
    FirstNonBlank,
    /// `A`
    EndOfRow,
    /// `o`
    RowBelow,
    /// `O`
    RowAbove,
}

/// Viewport movements. The core does not own the viewport — these resolve to
/// effects the host fulfils.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Scroll {
    HalfPageDown,
    HalfPageUp,
    PageDown,
    PageUp,
    /// `zz`
    Center,
    /// `zt`
    Top,
    /// `zb`
    Bottom,
}

/// A fully resolved command.
///
/// Counts are *not* carried here — see [`crate::Resolution::Command`]. Keeping
/// them separate means the same `Command` value can sit in a keymap unchanged.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum Command {
    Move(Motion),
    Operate {
        operator: Operator,
        target: Target,
    },
    /// Extend the visual selection to a text object.
    SelectObject {
        scope: ObjectScope,
        object: TextObject,
    },

    EnterInsert(InsertAt),
    EnterVisual(VisualKind),
    /// `gv` — reselect the previous visual area.
    ReselectVisual,
    EnterReplace,
    /// `<Esc>` from any mode.
    EnterNormal,
    /// `<C-c>` in insert/replace mode: leave without repeating a counted insert.
    AbortInsert,

    /// `x` / `X`
    DeleteChar {
        before: bool,
    },
    /// `r{char}`
    ReplaceChar(char),
    /// `cs{from}{to}`
    ChangeSurround {
        from: char,
        to: char,
    },
    /// `ds{delim}`
    DeleteSurround(char),
    /// Visual `S{delim}`
    SurroundSelection(char),
    /// `J`
    JoinRows,
    /// Visual `J` — join every selected row onto one.
    JoinSelection,
    /// `p` / `P`
    Put {
        before: bool,
    },
    /// `~`
    SwapCase,

    Undo,
    Redo,
    /// `.`
    Repeat,

    /// `q{register}` — a second `q` stops recording.
    RecordMacro(char),
    /// `@{register}`
    PlayMacro(char),

    /// `m{mark}`
    SetMark(char),

    /// `<C-o>` — go to the older entry in the jump list.
    JumpBack,
    /// `<C-i>`, which is `<Tab>` — go to the newer entry in the jump list.
    JumpForward,

    Scroll(Scroll),

    /// `:` — the host opens a prompt.
    CommandPrompt,

    /// Literal text typed in insert mode.
    InsertText(char),
    /// `<CR>` in insert mode.
    InsertNewline,
    /// `<BS>` / `<C-h>` in insert mode.
    DeleteBack,
    /// `<C-w>` in insert mode.
    DeleteWordBack,
    /// `<C-u>` in insert mode.
    DeleteLineBack,

    /// The host's own, by the id it chose: see [`crate::Binding::Host`].
    Host(String),
}

/// A binding that needs one further key as a literal character argument.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AwaitChar {
    /// `f` / `F` / `t` / `T`
    Find { backward: bool, till: bool },
    /// `r`
    ReplaceChar,
    /// `q`
    RecordMacro,
    /// `@`
    PlayMacro,
    /// `m`
    SetMark,
    /// `` ` `` / `'`
    GotoMark { exact: bool },
    /// `cs` or `ds` — the delimiter being changed or deleted.
    SurroundTarget,
    /// `cs{from}` — the delimiter to change to.
    SurroundTo(char),
    /// Visual `S` — the delimiter to wrap the selection in.
    SurroundSelection,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn motion_operator_metadata() {
        for (motion, linewise, inclusive) in [
            (Motion::Down, true, false),
            (Motion::Right, false, false),
            (
                Motion::Mark {
                    name: 'a',
                    exact: false,
                },
                true,
                false,
            ),
            (
                Motion::ToOffset {
                    offset: 0,
                    linewise: true,
                },
                true,
                false,
            ),
            (Motion::WordEnd { big: false }, false, true),
            (Motion::Paragraph { backward: false }, false, false),
            (
                Motion::Find(Find {
                    target: ',',
                    backward: false,
                    till: false,
                }),
                false,
                true,
            ),
            (
                Motion::Find(Find {
                    target: ',',
                    backward: true,
                    till: true,
                }),
                false,
                false,
            ),
            (
                Motion::Search {
                    pattern: "needle".to_owned(),
                    backward: false,
                },
                false,
                false,
            ),
            (Motion::RepeatSearch { reverse: false }, false, false),
        ] {
            assert_eq!(motion.is_linewise(), linewise, "{motion:?}");
            assert_eq!(motion.is_inclusive(), inclusive, "{motion:?}");
        }
    }

    #[test]
    fn operator_metadata() {
        for (operator, yanks, forces_linewise) in [
            (Operator::Delete, true, false),
            (Operator::Change, true, false),
            (Operator::Yank, true, false),
            (Operator::ShiftRight, false, true),
            (Operator::ShiftLeft, false, true),
            (Operator::Upper, false, false),
            (Operator::Comment, false, true),
        ] {
            assert_eq!(operator.yanks(), yanks, "{operator:?}");
            assert_eq!(operator.forces_linewise(), forces_linewise, "{operator:?}");
        }
    }
}
