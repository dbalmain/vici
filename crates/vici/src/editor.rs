//! The editor hosts hold: a [`Surface`] and the [`Input`] interpreter that
//! drives it.
//!
//! [`Editor`] with no parameter is vi, and keeps vi's API: [`Editor::mode`],
//! [`Editor::selection`], the registers and key notation. The host operations
//! — [`Editor::apply_edits`], [`Editor::set_text`], [`Editor::jump_to`] — are
//! the same for every interpreter: the surface prepares and applies them, and
//! the interpreter is told at the points where its state has to follow.

use std::ops::Range;

use crate::buffer::Buffer;
use crate::command::{Mode, Scroll};
use crate::document::Document;
use crate::edit::{Edit, EditError, Point, TextEdit};
use crate::ex::Substituted;
use crate::host::{Indent, IndentError, LineCommentError, Viewport};
use crate::input::{HostEdit, HostView, Input, Status};
use crate::input_key::InputKey;
use crate::key::{Key, ParseError, keys};
use crate::keymap::Keymap;
use crate::motion;
use crate::plain::{Plain, PlainOp};
use crate::surface::{ApplyOptions, Surface};
use crate::vi::{Register, Vi};

/// Something the host must act on.
///
/// Everything else — cursor position, mode, selection — is queryable, so it is not
/// duplicated here. These are the things the core cannot do itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    /// Feed to tree-sitter, an LSP, a linter. One per keystroke while typing.
    Edit(Edit),
    ModeChanged(Mode),
    /// The core does not own the viewport.
    Scroll(Scroll),
    /// `:`. The host opens its prompt holding `text`, which is `'<,'>` when
    /// `:` was typed over a visual selection. Offer the line to
    /// [`Editor::substitute`] before the host's own commands.
    CommandPrompt {
        text: &'static str,
    },
    /// A search went nowhere: nothing matches, there is nothing to look for, or
    /// the pattern is not one. The message is for the user.
    /// [`Self::Bell`] follows it.
    SearchFailed(String),
    /// The keys of a [`crate::Binding::Host`] were typed. `count` is the number
    /// typed before them, if one was. A macro reports its commands together, once
    /// all its keys have run.
    Host {
        id: String,
        count: Option<usize>,
    },
    /// Input was not a valid sequence.
    Bell,
    RecordingStarted(char),
    RecordingStopped(char),
}

/// An editing surface driven by an input interpreter, vi by default.
#[derive(Debug)]
pub struct Editor<I = Vi> {
    surface: Surface,
    input: I,
}

impl<I: Input + Clone> Clone for Editor<I> {
    /// A copy of the whole session: text, history, caret and the
    /// interpreter as it stands, mid-insert or mid-command. An undo group
    /// open in one carries on in the other, and from then on the two are
    /// independent. This is the one way to duplicate a live interpreter:
    /// [`Self::with_input`] keeps only its configuration.
    fn clone(&self) -> Self {
        Self {
            surface: self.surface.duplicate(),
            input: self.input.clone(),
        }
    }
}

impl Default for Editor {
    fn default() -> Self {
        Self::from_text("")
    }
}

impl Editor {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn from_text(text: &str) -> Self {
        Self::with(text, Keymap::vim())
    }

    #[must_use]
    pub fn with(text: &str, keymap: Keymap) -> Self {
        Self::with_input(text, Vi::new(keymap))
    }

    #[must_use]
    pub fn mode(&self) -> Mode {
        self.input.mode()
    }

    /// The offset remembered under a named or automatic mark name.
    #[must_use]
    pub fn mark(&self, name: char) -> Option<usize> {
        self.input.mark(name)
    }

    /// The visual selection as a byte range, inclusive of the character under the
    /// cursor — which is what makes `vd` delete what you can see.
    #[must_use]
    pub fn selection(&self) -> Option<Range<usize>> {
        self.input.selection(&self.surface)
    }

    /// Keys of a partially-typed command, for a `showcmd` indicator.
    #[must_use]
    pub fn pending_keys(&self) -> &[Key] {
        self.input.pending_keys()
    }

    /// The keys of a half-typed binding: see [`Vi::pending_path`].
    #[must_use]
    pub fn pending_path(&self) -> &[Key] {
        self.input.pending_path()
    }

    #[must_use]
    pub fn register(&self) -> &Register {
        self.input.register()
    }

    #[must_use]
    pub fn keymap(&self) -> &Keymap {
        self.input.keymap()
    }

    pub fn keymap_mut(&mut self) -> &mut Keymap {
        self.input.keymap_mut()
    }

    /// Have keys mean what `keymap` says: see [`Vi::set_keymap`].
    pub fn set_keymap(&mut self, keymap: Keymap) -> bool {
        self.input.set_keymap(keymap)
    }

    /// The register being recorded into, if any.
    #[must_use]
    pub fn recording(&self) -> Option<char> {
        self.input.recording()
    }

    /// Keys `.` would replay.
    #[must_use]
    pub fn last_change(&self) -> &[Key] {
        self.input.last_change()
    }

    /// The open insert session's undo group. A host edit that splits it
    /// starts a new one.
    #[must_use]
    pub fn undo_group_id(&self) -> Option<u64> {
        self.input.undo_group_id()
    }

    /// While an insert group is open, copies of the edits this insert
    /// session has made so far and still applies, in application order:
    /// undo inside the session takes edits out, and redo puts them back.
    /// This can include the command that entered insert, such as the
    /// deletion from `cw`. A group
    /// open around several sessions undoes them together, but only the
    /// current session's edits are returned.
    pub fn insert_group_edits(&self) -> impl Iterator<Item = Edit> + '_ {
        self.input.insert_group_edits(&self.surface)
    }

    /// Feed one key in vi's spelling.
    pub fn handle_key(&mut self, key: Key) -> Vec<Effect> {
        self.input.handle_key(&mut self.surface, key)
    }

    /// Run an ex line, without its `:`, if it is a substitute command:
    /// `[range]s/pattern/replacement/[flags]`. `None` means it is some other
    /// command, for the host to try.
    ///
    /// The range is `%`, or one or two of a row number, `.`, `$`, `'<` and
    /// `'>`; with none it is the caret's row. The first match on each row is
    /// replaced, or every one with the flag `g`; `i` and `I` ignore case and
    /// heed it. An empty pattern is the last search, and any other becomes it.
    /// The delimiter may be `#` as well as `/`.
    ///
    /// The whole change is one undo step. The caret goes to the last row
    /// changed, and where it was goes on the jump list. `.` and macros never
    /// see it. An error, which is a message for the user, changes no text; a
    /// pattern that matched nothing still becomes the last search.
    pub fn substitute(&mut self, line: &str) -> Option<Result<Substituted, String>> {
        self.input.substitute(&mut self.surface, line)
    }

    /// Make the bytes from `start` to `end` the visual selection, with the caret
    /// at `end`: put `end` first for one that runs backwards. Both are clamped,
    /// and with nothing between them only the caret moves.
    ///
    /// Keys half typed are dropped and an insert session ends, whatever the
    /// keymap binds, and a macro being recorded sees none of it. The position
    /// left behind goes on the jump list, and `.` repeats an operator on this
    /// selection as it does after `gv`.
    ///
    /// Returns the change of mode, if there was one.
    pub fn select(&mut self, start: usize, end: usize) -> Vec<Effect> {
        self.input.select(&mut self.surface, start, end)
    }

    /// Feed several keys.
    pub fn handle_keys(&mut self, sequence: &[Key]) -> Vec<Effect> {
        sequence
            .iter()
            .flat_map(|key| self.handle_key(*key))
            .collect()
    }

    /// Feed a key sequence written in vi notation.
    ///
    /// # Errors
    /// If `spec` is not valid key notation.
    pub fn type_keys(&mut self, spec: &str) -> Result<Vec<Effect>, ParseError> {
        Ok(self.handle_keys(&keys(spec)?))
    }
}

impl Editor<Plain> {
    /// An editor over `text`, driven by [`Plain`].
    #[must_use]
    pub fn plain(text: &str) -> Self {
        Self::with_input(text, Plain::new())
    }

    /// The active selection as a non-empty half-open byte range, or `None` when
    /// collapsed.
    #[must_use]
    pub fn selection(&self) -> Option<Range<usize>> {
        Plain::selection(&self.surface)
    }

    /// The fixed end of the selection, or `None` when collapsed.
    #[must_use]
    pub fn anchor(&self) -> Option<usize> {
        Plain::anchor(&self.surface)
    }

    /// Run one primitive operation of [`Plain`].
    pub fn perform(&mut self, op: PlainOp) -> Vec<Effect> {
        self.input.perform(&mut self.surface, op)
    }

    /// Whether Plain claims this key.
    #[must_use]
    pub fn claims_key(&self, key: InputKey) -> bool {
        Plain::claims_key(&self.surface, key)
    }

    /// The open Plain group for which a host can arm an idle timeout.
    #[must_use]
    pub fn undo_group_id(&self) -> Option<u64> {
        self.input.open_group_on(&self.surface)
    }

    /// Close the group if it is still the one the host armed.
    pub fn break_idle_group(&mut self, id: u64) {
        self.input.break_idle_group(&mut self.surface, id);
    }
}

impl<I: Input> Editor<I> {
    /// An editor over `text`, driven by `input`.
    ///
    /// Installing is a fresh start: the editor calls [`Input::attach`], and
    /// the built-in interpreters keep only their configuration there (see
    /// [`Vi`]'s and [`Plain`]'s). An editor cloned as a whole is the way to
    /// carry a live session, text and history with it.
    #[must_use]
    pub fn with_input(text: &str, mut input: I) -> Self {
        let mut surface = Surface::from_text(text);
        input.attach(&mut HostView::new(&mut surface));
        Self { surface, input }
    }

    /// Configure indentation before returning this editor.
    ///
    /// # Errors
    ///
    /// [`IndentError`] if a width is over [`crate::MAX_INDENT_WIDTH`].
    pub fn with_indent(mut self, indent: Indent) -> Result<Self, IndentError> {
        self.surface.set_indent(indent)?;
        Ok(self)
    }

    /// Configure viewport facts before returning this editor.
    #[must_use]
    pub fn with_viewport(mut self, viewport: Viewport) -> Self {
        self.surface.set_viewport(viewport);
        self
    }

    // -- queries ---------------------------------------------------------

    /// The interpreter. Configure it before attaching it with
    /// [`Self::with_input`]. For an attached vi keymap, use
    /// [`Editor::keymap_mut`].
    ///
    /// ```compile_fail
    /// use vici::{Editor, Plain};
    /// let mut editor = Editor::plain("");
    /// *editor.input_mut() = Plain::new();
    /// ```
    #[must_use]
    pub fn input(&self) -> &I {
        &self.input
    }

    /// The surface the interpreter drives.
    #[must_use]
    pub fn surface(&self) -> &Surface {
        &self.surface
    }

    /// What the interpreter reports about itself, for a host's indicator.
    #[must_use]
    pub fn status(&self) -> Status {
        self.input.status()
    }

    /// The host-supplied indentation policy used by shift operators.
    #[must_use]
    pub const fn indent(&self) -> Indent {
        self.surface.indent()
    }

    /// Replace the host-supplied indentation policy used by shift operators.
    ///
    /// # Errors
    ///
    /// [`IndentError`], changing nothing, if a width is over
    /// [`crate::MAX_INDENT_WIDTH`].
    pub fn set_indent(&mut self, indent: Indent) -> Result<(), IndentError> {
        self.surface.set_indent(indent)
    }

    /// What the host says starts a line comment, or `None`.
    #[must_use]
    pub fn line_comment(&self) -> Option<&str> {
        self.surface.line_comment()
    }

    /// Say what starts a line comment (`#`, `//`), for `gc`. Without one, `gc`
    /// rings the bell.
    ///
    /// # Errors
    ///
    /// [`LineCommentError`], changing nothing, if the marker is empty or holds
    /// ASCII whitespace.
    pub fn set_line_comment(&mut self, marker: Option<&str>) -> Result<(), LineCommentError> {
        self.surface.set_line_comment(marker)
    }

    /// The viewport facts most recently supplied by the host.
    #[must_use]
    pub const fn viewport(&self) -> Viewport {
        self.surface.viewport()
    }

    /// Replace the viewport facts most recently supplied by the host.
    pub fn set_viewport(&mut self, viewport: Viewport) {
        self.surface.set_viewport(viewport);
    }

    #[must_use]
    pub fn buffer(&self) -> &Buffer {
        self.surface.buffer()
    }

    #[must_use]
    pub fn document(&self) -> &Document {
        self.surface.document()
    }

    /// Cursor position as a byte offset.
    #[must_use]
    pub fn cursor(&self) -> usize {
        self.surface.cursor()
    }

    #[must_use]
    pub fn cursor_point(&self) -> Point {
        self.buffer().byte_to_point(self.surface.cursor())
    }

    /// Remembered jump positions, oldest first.
    #[must_use]
    pub fn jumps(&self) -> &[usize] {
        self.surface.jumps()
    }

    // -- input -----------------------------------------------------------

    /// Feed one key as the host reported it, Shift and all.
    pub fn handle_input(&mut self, key: InputKey) -> Vec<Effect> {
        self.input.handle_input(&mut self.surface, key)
    }

    // -- host operations -------------------------------------------------

    /// Move to a host-supplied location, remembering the position left behind.
    ///
    /// The destination is clamped to the buffer and pulled back to a grapheme
    /// boundary, so byte-oriented hosts cannot leave the caret mid-character.
    pub fn jump_to(&mut self, offset: usize) {
        // The interpreter's policy first, as in JS, where a custom `bound` may
        // throw: no jump is remembered for a move that never happened.
        let bound = self.input.bound();
        let eof_cr = self.input.eof_includes_cr();
        self.surface.push_jump();
        let before = self.surface.cursor();
        self.surface.place_with(offset, bound, eof_cr);
        let after = self.surface.cursor();
        if bound == motion::Bound::PastEnd && self.surface.anchor == Some(after) {
            self.surface.anchor = None;
        }
        self.input
            .on_jump(&mut HostView::new(&mut self.surface), before, after);
    }

    /// Replace the whole buffer, resetting cursor and history-independent state.
    ///
    /// This is an undo step of its own. An open insert session ends here: what
    /// it typed is the step before, and `.` still repeats the change before it.
    pub fn set_text(&mut self, text: &str) -> Edit {
        self.input
            .before_reset(&mut HostView::new(&mut self.surface));
        let edit = self.surface.reset(text);
        self.input
            .after_reset(&mut HostView::new(&mut self.surface));
        edit
    }

    /// Apply edits made outside the editor — a formatter's, a language
    /// server's — as one undo step of their own.
    ///
    /// Offsets are byte offsets into the buffer as it stands now. The edits must
    /// not overlap; they may touch, and several may start at the same offset if
    /// all but the last are insertions (LSP's rule), in which case they land in
    /// list order.
    ///
    /// Each edit is first trimmed to the bytes it actually changes, so an edit
    /// that rewrites a whole row or the whole buffer with mostly the same text
    /// touches only what differs, and one that changes nothing is dropped. A
    /// batch that changes nothing returns no effects and leaves no undo step.
    /// To turn a formatter's whole-text answer into edits, see
    /// [`crate::edits_between`].
    ///
    /// The caret stays on the character it was on: an insertion exactly at it
    /// pushes it along, and a replacement that covers it pulls it to the
    /// replacement's start. A visual anchor follows the same rule. Marks and the
    /// jump list are carried through by [`Edit::shift`], as for any edit. The
    /// remembered column for `j`/`k` survives unless the caret's row or column
    /// changed. `.` and macros never see the edits.
    ///
    /// During an insert session the edits still get their own undo step, so the
    /// typing before and after them undo separately, unless
    /// [`ApplyOptions::join_insert`] asks for them to belong to the session.
    /// Edits with their own step also end a pending insert count (the `3` of
    /// `3ix`), whose copies could no longer undo along with the typing.
    ///
    /// Returns one [`Effect::Edit`] per changed edit, applied last to first, so
    /// each is in the coordinates of the buffer it was applied to.
    ///
    /// # Errors
    /// If a range ends before it starts, reaches past the buffer, splits a
    /// character, or overlaps another, or [`ApplyOptions::cursor_after`] names
    /// no edit. Nothing is changed.
    pub fn apply_edits(
        &mut self,
        edits: &[TextEdit],
        options: ApplyOptions,
    ) -> Result<Vec<Effect>, EditError> {
        let batch = self.surface.prepare(edits, options)?;
        self.input
            .before_host_edit(&mut HostView::new(&mut self.surface), &batch);
        let bound = self.input.bound();
        let eof_cr = self.input.eof_includes_cr();
        let start = self.surface.cursor();
        let (applied, carried) = if batch.changes_text() {
            let before = motion::grapheme_col_with(self.buffer(), start, eof_cr);
            let group = self.surface.begin_group_at(start, None);
            let (applied, carried) = self.surface.apply_batch(&batch, start);
            match batch.placed() {
                Some(at) => self.surface.place_with(at, bound, eof_cr),
                None => self.surface.carry_with(carried, before, bound, eof_cr),
            }
            self.surface.clamp_anchor(bound, eof_cr);
            self.surface
                .end_group_at(group, self.surface.cursor(), None);
            (applied, carried)
        } else {
            if let Some(at) = batch.placed() {
                self.surface.place_with(at, bound, eof_cr);
                self.surface.clamp_anchor(bound, eof_cr);
            }
            (Vec::new(), start)
        };
        self.input.after_host_edit(
            &mut HostView::new(&mut self.surface),
            &HostEdit {
                edits: &applied,
                placed: batch.placed().is_some(),
                carried,
            },
        );
        Ok(applied.into_iter().map(Effect::Edit).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{HostCommand, render};

    /// The `regex` crate's own syntax and Unicode classes, which the JS engine
    /// does not share; the shared fixtures keep to what both read alike.
    #[test]
    fn patterns_are_the_regex_crates() {
        for (text, line, want) in [
            ("scat cat", r"s/\<cat/x/", "scat x"),
            ("1a", "s/[[:alpha:]]/x/", "1x"),
            ("ab", "s/(?P<first>a)/${first}1/", "a1b"),
            ("é1", r"s/\w/x/", "x1"),
        ] {
            let mut editor = Editor::from_text(text);
            let done = editor.substitute(line).expect("a substitution");
            assert_eq!(done.map(|done| done.count), Ok(1), "{line}");
            assert_eq!(editor.buffer().to_string(), want, "{line}");
        }
        let error = Editor::from_text("a").substitute("s/(?=a)/x/");
        let message = error.expect("a substitution").expect_err("no lookahead");
        assert!(message.starts_with("invalid pattern: "), "{message}");
        assert_eq!(message.lines().count(), 1, "{message}");
    }

    #[test]
    fn a_substitution_needs_an_idle_normal_mode() {
        for script in ["i", "v", "d", "2"] {
            let mut editor = Editor::from_text("aaa");
            editor.type_keys(script).expect("valid test keys");
            let refused = Err("a substitution runs in normal mode".to_owned());
            assert_eq!(editor.substitute("s/a/b/"), Some(refused), "{script}");
            assert_eq!(editor.substitute("w"), None);
            assert_eq!(editor.buffer().to_string(), "aaa");
        }
    }
    use crate::command::{Command, Motion, TextObject, VisualKind};
    use crate::key::{KeyCode, Mods};
    use crate::keymap::{Binding, Layer};

    /// The shared fixtures say what a refusal looks like; this says where it
    /// starts, and that the limit is one for the keystroke.
    #[test]
    fn a_keystroke_may_repeat_sixteen_mebibytes() {
        let row = format!("{}\n", "x".repeat((1 << 20) - 1));
        for (script, copies) in [
            ("yy16p", 16),
            ("yy17p", 0),
            // A replay's copies come out of one limit, along with its keys.
            ("yyqa4pqu3@a", 12),
            ("yyqa4pqu5@a", 12),
            // Doubling the buffer each time: 2 + 4 + 8 rows, then no more.
            ("qaggyGGpq40@a", 15),
        ] {
            let mut editor = Editor::from_text(&row);
            editor.type_keys(script).expect("valid test keys");
            let rows = editor.buffer().len_bytes() / row.len();
            assert_eq!(rows - 1, copies, "{script}");
        }
    }

    /// The extra copies of an insert are never a direct put: the first of them
    /// counts too. A completion is how an insert session gets this large.
    #[test]
    fn the_one_extra_copy_of_a_count_of_two_is_limited() {
        let rows = format!("{}\n", "x".repeat((1 << 20) - 1)).repeat(16);
        let over = format!("{rows}y");
        let under = &rows[1..];
        for (script, pasted, copies) in [
            ("2i", rows.as_str(), 2),
            ("2i", &over, 1),
            ("2a", &over, 1),
            // The copy of an opened row has its newline as well.
            ("2o", under, 2),
            ("2o", &rows, 1),
        ] {
            let mut editor = Editor::new();
            editor.type_keys(script).expect("valid");
            let opened = editor.buffer().len_bytes();
            let at = editor.cursor();
            editor
                .apply_edits(
                    &[TextEdit::new(at..at, pasted)],
                    ApplyOptions::default().join_insert(),
                )
                .expect("a valid edit");
            let effects = editor.type_keys("<Esc>").expect("valid");
            let size = pasted.len();
            assert_eq!(
                editor.buffer().len_bytes(),
                (size + opened) * copies,
                "{script} {size}"
            );
            assert_eq!(
                effects.contains(&Effect::Bell),
                copies == 1,
                "{script} {size}"
            );
        }
        // One put typed directly is no repetition, whatever its size.
        let mut editor = Editor::from_text(&over);
        editor.type_keys("yGP").expect("valid");
        assert_eq!(editor.buffer().len_bytes(), 2 * over.len() + 1);
    }

    /// A host builds keys from what the platform reports, and some report SHIFT
    /// with a character.
    #[test]
    fn ctrl_shift_bracket_leaves_insert_mode() {
        for mods in [Mods::CTRL, Mods::CTRL | Mods::SHIFT] {
            let mut editor = Editor::from_text("login");
            editor.type_keys("2i#").expect("valid");
            editor.handle_key(Key::new(KeyCode::Char('['), mods));
            assert_eq!(editor.buffer().to_string(), "##login", "{mods:?}");
            assert_eq!(editor.mode(), Mode::Normal, "{mods:?}");
        }
    }

    /// Shifting counts what every row gets, so many rows reach the limit with no
    /// count on the width. A refusal leaves everything where it was. Rendered as
    /// tabs, the megabyte a row gets is one byte here.
    /// Astra round 7, #4: a viewport of `usize::MAX` rows overflowed a page
    /// motion. Every number a host hands in is fed at its widest here, and
    /// every motion that reads it runs.
    #[test]
    fn the_widest_host_numbers_never_panic() {
        const MAX: usize = usize::MAX;
        let text = "a\n\tb\nc\nd\ne";
        let viewports = [(0, MAX), (MAX, MAX), (MAX, 1), (1, MAX - 1), (MAX, 2)];
        for (top_row, height) in viewports {
            let viewport = Viewport { top_row, height };
            let mut editor = Editor::from_text(text);
            editor.set_viewport(viewport);
            assert!(
                editor
                    .set_indent(Indent {
                        shift_width: MAX,
                        tab_width: MAX,
                        use_tabs: true,
                    })
                    .is_err()
            );
            editor.jump_to(MAX);
            for script in [
                "4G<C-f>",
                "gg<C-f>",
                "G<C-b>",
                "<C-d>",
                "<C-u>",
                "H",
                "M",
                "L",
                "3H",
                "3L",
                "999999999H",
                "999999999L",
                "999999999j",
                "999999999k",
                "999999999$",
                "999999999G",
                "999999999|",
                "zt",
                "zz",
                "zb",
                "V<C-f>>",
                "<lt><lt>",
            ] {
                editor.type_keys(script).expect("valid");
                editor.type_keys("<Esc>").expect("valid");
            }

            let mut plain = Editor::plain(text);
            plain.set_viewport(viewport);
            plain.jump_to(MAX);
            for op in [
                PlainOp::PageDown { extend: false },
                PlainOp::PageUp { extend: true },
                PlainOp::Select {
                    anchor: MAX,
                    cursor: MAX,
                },
                PlainOp::Select {
                    anchor: 0,
                    cursor: MAX,
                },
                PlainOp::Indent,
                PlainOp::Dedent,
                PlainOp::PageDown { extend: true },
            ] {
                plain.perform(op);
            }
        }
        let mut editor = Editor::from_text(text);
        editor.surface.history_mut().set_limit(Some(MAX));
        editor.type_keys("xu<C-r>").expect("valid");
    }

    /// Astra round 7, #3: Plain rendered a dedent at the widest tab stop
    /// unweighed, a gigabyte for a few hundred tabs, which JavaScript cannot
    /// hold. It now refuses past vi's limit, leaving no group open.
    #[test]
    fn a_plain_shift_is_limited_by_what_its_tabs_expand_to() {
        for (tabs, shifted) in [(15, true), (17, false)] {
            let text = format!("{}x", "\t".repeat(tabs));
            let mut editor = Editor::plain(&text);
            editor
                .set_indent(Indent {
                    shift_width: 1,
                    tab_width: 1 << 20,
                    use_tabs: false,
                })
                .expect("the widest tab allowed");
            let effects = editor.perform(PlainOp::Dedent);
            assert_eq!(editor.buffer().to_string() != text, shifted, "{tabs}");
            assert_eq!(effects.is_empty(), !shifted, "{tabs}");
            assert_eq!(editor.undo_group_id(), None, "{tabs}");
            let depth = editor.surface().document().history().undo_depth();
            assert_eq!(depth, usize::from(shifted), "{tabs}");
        }
        // A right shift of many rows weighs the same way.
        let mut editor = Editor::plain(&"x\n".repeat(17));
        editor
            .set_indent(Indent {
                shift_width: 1 << 20,
                tab_width: 8,
                use_tabs: false,
            })
            .expect("the widest shift allowed");
        editor.perform(PlainOp::SelectAll);
        assert_eq!(editor.perform(PlainOp::Indent), []);
        assert_eq!(editor.undo_group_id(), None);
        assert_eq!(editor.surface().document().history().undo_depth(), 0);
    }

    /// Astra round 6, #3: a tab width of `usize::MAX` made `<<` on a tab ask
    /// for a string of `usize::MAX - 1` spaces, and the capacity overflow
    /// unwound out of the command. Such a width is refused when set.
    #[test]
    fn an_indent_wider_than_the_widest_is_refused_and_changes_nothing() {
        let mut editor = Editor::from_text("\tx");
        for (shift_width, tab_width) in [(1, usize::MAX), (usize::MAX, 8), ((1 << 20) + 1, 8)] {
            let indent = Indent {
                shift_width,
                tab_width,
                use_tabs: false,
            };
            assert_eq!(editor.set_indent(indent), Err(IndentError { indent }));
            assert_eq!(editor.indent(), Indent::default());
        }
        editor.type_keys("<lt><lt>").expect("valid");
        assert_eq!(editor.buffer().to_string(), "    x");
    }

    #[test]
    fn a_new_keymap_drops_a_half_typed_binding_it_does_not_hold() {
        let mut bound = Keymap::vim();
        bound.bind_spec(
            Layer::Normal,
            "<Space>f",
            Binding::Host(HostCommand {
                id: "format".into(),
                does: "format".into(),
                group: "Code".into(),
            }),
        );
        for (script, dropped, pending) in [
            ("", false, ""),
            ("2<Space>", true, ""),
            ("2g", false, "2g"),
            ("d", false, "d"),
            ("f", false, "f"),
        ] {
            let mut editor = Editor::with("one two", bound.clone());
            editor.type_keys(script).expect("valid");
            assert_eq!(editor.set_keymap(Keymap::vim()), dropped, "{script}");
            assert_eq!(render(editor.pending_keys()), pending, "{script}");
        }
        for (script, dropped) in [("dg", true), ("2d", false), ("di", false)] {
            let mut editor = Editor::from_text("one two");
            editor.type_keys(script).expect("valid");
            assert_eq!(editor.set_keymap(Keymap::default()), dropped, "{script}");
        }
    }

    #[test]
    fn a_line_comment_marker_that_is_empty_or_holds_space_is_refused() {
        let mut editor = Editor::from_text("one");
        editor.set_line_comment(Some("#")).expect("a marker");
        for marker in ["", " ", "# ", "/ /", "#\n"] {
            let error = editor.set_line_comment(Some(marker)).expect_err(marker);
            assert_eq!(error.marker, marker);
            assert_eq!(editor.line_comment(), Some("#"), "{marker:?}");
        }
        let mut copy = editor.clone();
        editor.set_line_comment(None).expect("no marker");
        assert_eq!(editor.line_comment(), None);
        copy.type_keys("gcc").expect("valid");
        assert_eq!(copy.buffer().to_string(), "# one", "a clone keeps its own");
    }

    #[test]
    fn commenting_is_limited_by_what_it_writes_and_uncommenting_is_not() {
        let marker = "#".repeat(6 << 20);
        let mut editor = Editor::from_text("a\nb\nc");
        editor.set_line_comment(Some(&marker)).expect("a marker");
        let effects = editor.type_keys("VGgc").expect("valid");
        assert!(effects.contains(&Effect::Bell));
        assert_eq!(editor.buffer().to_string(), "a\nb\nc");
        assert_eq!(editor.mode(), Mode::Visual(VisualKind::Line));

        let commented = ["a", "b", "c"]
            .map(|row| format!("{marker} {row}"))
            .join("\n");
        let mut editor = Editor::from_text(&commented);
        editor.set_line_comment(Some(&marker)).expect("a marker");
        editor.type_keys("gcG").expect("valid");
        assert_eq!(editor.buffer().to_string(), "a\nb\nc");
    }

    /// Re-rendering a row's indentation expands its tabs, so a left shift can
    /// grow a row by a tab width per tab. That growth is weighed against the
    /// keystroke's allowance before anything is rendered.
    #[test]
    fn a_left_shift_is_limited_by_what_its_tabs_expand_to() {
        for (tabs, shifted) in [(15, true), (17, false)] {
            let text = format!("{}x", "\t".repeat(tabs));
            let mut editor = Editor::from_text(&text);
            editor
                .set_indent(Indent {
                    shift_width: 1,
                    tab_width: 1 << 20,
                    use_tabs: false,
                })
                .expect("the widest tab allowed");
            let effects = editor.type_keys("<lt><lt>").expect("valid");
            assert_eq!(editor.buffer().to_string() != text, shifted, "{tabs}");
            assert_eq!(effects.contains(&Effect::Bell), !shifted, "{tabs}");
        }
    }

    /// Astra round 6, #3: a command that unwound left its begin open, so the
    /// next command's edits joined that group and nothing could be undone.
    #[test]
    fn a_command_that_panics_still_ends_its_own_group() {
        let mut editor = Editor::from_text("abc");
        crate::vi::PANIC_AFTER_EDIT.set(1);
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            editor.type_keys("x").expect("valid")
        }));
        assert!(caught.is_err());
        assert_eq!(editor.buffer().to_string(), "bc");
        editor.type_keys("x").expect("valid");
        assert_eq!(editor.surface().document().history().undo_depth(), 2);
        // A command entering insert still hands its begin to the session.
        editor.type_keys("cwy<Esc>").expect("valid");
        assert_eq!(editor.buffer().to_string(), "y");
        editor.type_keys("u").expect("valid");
        assert_eq!(editor.buffer().to_string(), "c");
        editor.type_keys("uu").expect("valid");
        assert_eq!(editor.buffer().to_string(), "abc");
    }

    /// Astra round 7, #2: a replayed key that unwound left vi one replay
    /// level deep, so `q` no longer stopped a recording and keys went
    /// unrecorded; a visual `.` also lost the change it repeats.
    #[test]
    fn a_replay_that_panics_comes_back_out_of_replay() {
        let mut editor = Editor::from_text("abcdef");
        editor.type_keys("qaxq").expect("valid");
        crate::vi::PANIC_AFTER_EDIT.set(1);
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            editor.type_keys("@a").expect("valid")
        }));
        assert!(caught.is_err());
        let effects = editor.type_keys("qbq").expect("valid");
        assert!(
            effects.contains(&Effect::RecordingStopped('b')),
            "{effects:?}"
        );

        let mut editor = Editor::from_text("abcdef");
        editor.type_keys("vlx").expect("valid");
        let change = editor.last_change().to_vec();
        crate::vi::PANIC_AFTER_EDIT.set(1);
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            editor.type_keys(".").expect("valid")
        }));
        assert!(caught.is_err());
        assert_eq!(editor.last_change(), change);
    }

    /// Astra final review, least verified: a counted `.` of a reselected
    /// visual change that unwinds after its first application must leave `.`
    /// the same edit and shape, so the next `.` shifts two rows again. A shift
    /// edits one row at a time, last row first: the third and fourth edits are
    /// the second application's. Zero is the control, which never unwinds.
    #[test]
    fn a_shaped_repeat_that_panics_keeps_its_edit_and_shape() {
        for panic_on in [0, 3, 4] {
            let mut editor = Editor::from_text("a\nb\nc\nd\ne\nf\ng\nh");
            editor
                .set_indent(Indent {
                    shift_width: 2,
                    tab_width: 8,
                    use_tabs: false,
                })
                .expect("valid");
            editor.type_keys("Vj<Esc>gv>2j").expect("valid");
            let change = editor.last_change().to_vec();
            crate::vi::PANIC_AFTER_EDIT.set(panic_on);
            let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                editor.type_keys("2.").expect("valid")
            }));
            crate::vi::PANIC_AFTER_EDIT.set(0);
            assert_eq!(caught.is_err(), panic_on > 0, "{panic_on}");
            let text = editor.buffer().to_string();
            assert!(
                text.lines()
                    .skip(2)
                    .take(2)
                    .all(|row| row.starts_with("  ")),
                "{panic_on}: the first application landed: {text:?}"
            );
            assert_eq!(editor.last_change(), change, "{panic_on}");
            // An unwind leaves vi where it stopped, inside the reselection.
            let expected = if panic_on > 0 {
                Mode::Visual(VisualKind::Line)
            } else {
                Mode::Normal
            };
            assert_eq!(editor.mode(), expected, "{panic_on}");
            editor.type_keys("<Esc>7G.").expect("valid");
            assert!(
                editor.buffer().to_string().ends_with("\ne\nf\n  g\n  h"),
                "{panic_on}: {:?}",
                editor.buffer().to_string()
            );
        }
    }

    #[test]
    fn a_shift_is_limited_by_what_all_its_rows_get() {
        for (script, shifted) in [
            ("16>>", true),
            ("l17>>", false),
            ("l>16G", true),
            ("l>G", false),
            ("Vj8>", true),
            ("lVj9>", false),
        ] {
            let mut editor = Editor::from_text(&format!("{}ab", "ab\n".repeat(16)));
            editor
                .set_indent(Indent {
                    shift_width: 1 << 20,
                    tab_width: 1 << 20,
                    use_tabs: true,
                })
                .expect("the widest indent allowed");
            editor.type_keys("ix<Esc>").expect("valid");
            let before = editor.buffer().to_string();
            let effects = editor.type_keys(script).expect("valid");
            assert_eq!(editor.buffer().to_string() != before, shifted, "{script}");
            assert_eq!(effects.contains(&Effect::Bell), !shifted, "{script}");
            if shifted {
                continue;
            }
            assert_eq!(
                editor.last_change(),
                keys("ix<Esc>").expect("valid"),
                "{script}"
            );
            assert_eq!(editor.cursor_point().col, 1, "{script}");
            assert_eq!(editor.mode().is_visual(), script.contains('V'), "{script}");
        }
    }

    #[test]
    fn a_macro_that_plays_itself_twice_stops() {
        // Two plays inside each play: 2^64 of them at the deepest nesting.
        let mut editor = Editor::from_text("ab\n");
        editor.type_keys("qaox<Esc>@a@aq@a").expect("valid");
        // Seven keys a play, in an allowance of 131,072.
        assert_eq!(editor.buffer().len_rows(), 18_728);
        assert_eq!(editor.mode(), Mode::Normal);
    }

    #[test]
    fn a_rebound_key_changes_behaviour_end_to_end() {
        let mut keymap = Keymap::vim();
        keymap
            .bind_spec(Layer::Normal, "j", Binding::Motion(Motion::Up))
            .bind_spec(Layer::Normal, "k", Binding::Motion(Motion::Down));
        let mut editor = Editor::with("one\ntwo\nthree", keymap);
        editor.type_keys("k").expect("valid test keys");
        assert_eq!(editor.cursor_point(), Point::new(1, 0));
        editor.type_keys("gg").expect("valid test keys");
        editor.type_keys("dk").expect("valid test keys");
        assert_eq!(editor.buffer().to_string(), "three");
    }

    #[test]
    fn a_host_jump_ends_an_insert_count() {
        let mut editor = Editor::from_text("one two");
        editor.type_keys("3ix").expect("valid keys");
        editor.jump_to(5);
        editor.type_keys("y<Esc>").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "xone ytwo");

        // A jump to before the session's text: what is typed there is what
        // `<C-u>` takes.
        let mut back = Editor::from_text("one two");
        back.type_keys("wix").expect("valid keys");
        back.jump_to(1);
        back.type_keys("ab<C-u><Esc>").expect("valid keys");
        assert_eq!(back.buffer().to_string(), "one xtwo");

        // Jumping to where the caret already is moves nothing.
        let mut still = Editor::from_text("abc");
        still.type_keys("3ix").expect("valid keys");
        still.jump_to(1);
        still.type_keys("<Esc>").expect("valid keys");
        assert_eq!(still.buffer().to_string(), "xxxabc");
    }

    /// The JS package has the same table.
    #[test]
    fn a_host_selects_from_any_mode() {
        for (before, start, end, want, caret, visual) in [
            ("", 4, 8, Some(4..8), 6, true),
            ("i", 4, 8, Some(4..8), 6, true),
            ("R", 4, 8, Some(4..8), 6, true),
            ("V", 4, 8, Some(4..8), 6, true),
            ("vj", 4, 8, Some(4..8), 6, true),
            ("2d", 4, 8, Some(4..8), 6, true),
            ("/on", 4, 8, Some(4..8), 6, true),
            // Backwards, past the end, and with nothing in between.
            ("", 8, 4, Some(4..8), 4, true),
            ("", 9, 99, Some(9..14), 13, true),
            ("", 14, 20, None, 13, false),
            ("i", 4, 4, None, 4, false),
            ("v", 4, 4, None, 4, false),
        ] {
            let mut editor = Editor::from_text("one twé three");
            editor.type_keys(before).expect("valid keys");
            let mode = editor.mode();
            let effects = editor.select(start, end);
            let now = editor.mode();
            assert_eq!(editor.selection(), want, "{before} {start} {end}");
            assert_eq!(editor.cursor(), caret, "{before} {start} {end}");
            assert_eq!(now.is_visual(), visual, "{before} {start} {end}");
            let reported = (now != mode).then_some(Effect::ModeChanged(now));
            assert_eq!(effects, Vec::from_iter(reported), "{before} {start} {end}");
            assert!(editor.pending_keys().is_empty());
        }
        // An empty range inside a character, a grapheme or a CRLF selects nothing.
        for (text, at, caret) in [
            ("é", 1, 0),
            ("e\u{301}", 1, 0),
            ("a\r\nb", 2, 0),
            ("a\r", 5, 0),
        ] {
            let mut editor = Editor::from_text(text);
            assert!(editor.select(at, at).is_empty(), "{text:?}");
            assert_eq!(editor.mode(), Mode::Normal, "{text:?}");
            assert_eq!(editor.cursor(), caret, "{text:?}");
        }
        // The end of a row's text is no character, so it selects nothing outside
        // the range.
        for (text, start, end, want) in [
            ("ab\ncd", 2, 3, None),
            ("ab\ncd", 3, 2, None),
            ("ab\ncd", 2, 4, Some(3..4)),
            ("ab\ncd", 4, 2, Some(3..4)),
            ("ab\ncd", 0, 3, Some(0..2)),
            ("ab\ncd", 1, 4, Some(1..4)),
            ("ab\n", 2, 3, None),
            ("ab\r\ncd", 3, 4, None),
            ("ab\r\ncd", 2, 5, Some(4..5)),
            ("ab\r\ncd", 0, 3, Some(0..2)),
            ("a\n\nb", 2, 3, None),
            ("a\n\nb", 1, 3, None),
            ("a\n\nb", 1, 4, Some(2..4)),
            ("a\n\nb", 0, 3, Some(0..2)),
            ("a\n\n\nb", 1, 4, None),
            ("a\n\n\nb", 4, 1, None),
            ("a\n\n\nb", 2, 4, None),
            ("a\n\n\nb", 1, 5, Some(2..5)),
            ("a\n\n\nb", 5, 1, Some(2..5)),
            ("a\n\n\nb", 0, 4, Some(0..3)),
            ("a\n\n\n", 1, 4, None),
            ("a\r\n\r\n\r\nb", 1, 7, None),
            ("ab\r\n\r\ncd", 5, 7, Some(6..7)),
            ("ab\r\n\r\ncd", 7, 5, Some(6..7)),
            ("ab\r\n\r\ncd", 3, 5, None),
        ] {
            let mut rows = Editor::from_text(text);
            rows.select(start, end);
            assert_eq!(
                rows.mode().is_visual(),
                want.is_some(),
                "{text:?} {start} {end}"
            );
            assert_eq!(rows.selection(), want, "{text:?} {start} {end}");
        }
        let mut empty = Editor::from_text("");
        assert!(empty.select(0, 5).is_empty());
        assert_eq!(empty.mode(), Mode::Normal);
    }

    /// The JS package has the same table.
    #[test]
    fn a_text_object_can_have_delimiters_outside_ascii() {
        for (keys, want) in [
            ("dig", "a «» 😀c😀"),
            ("dag", "a  😀c😀"),
            ("dsg", "a b 😀c😀"),
            ("csg)", "a (b) 😀c😀"),
            ("$diq", "a «b» 😀😀"),
            ("$dsq", "a «b» c"),
        ] {
            let mut map = Keymap::vim();
            let (open, close) = ('«', '»');
            map.bind_object(Key::char('g'), TextObject::Delimited { open, close })
                .bind_object(Key::char('q'), TextObject::Quoted('😀'));
            let mut editor = Editor::with("a «b» 😀c😀", map);
            editor.type_keys(&format!("fb{keys}")).expect("valid keys");
            assert_eq!(editor.buffer().to_string(), want, "{keys}");
        }
    }

    #[test]
    fn a_host_selection_leaves_keys_macros_and_dot_alone() {
        let mut editor = Editor::from_text("one two three");
        editor.type_keys("qq3ix").expect("valid keys");
        editor.select(1, 4);
        // The count's copies were not made, but `.` still makes them.
        assert_eq!(editor.buffer().to_string(), "xone two three");
        editor.type_keys("dq").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "x two three");
        editor.type_keys("w.").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "x  three");
        editor.type_keys("uu").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "xone two three");
        editor.type_keys("u").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "one two three");

        let mut typed = Editor::from_text("a");
        typed.type_keys("3ix").expect("valid keys");
        typed.select(0, 0);
        typed.type_keys("$.").expect("valid keys");
        assert_eq!(typed.buffer().to_string(), "xxxxa");
        assert_eq!(typed.mode(), Mode::Normal);
    }

    #[test]
    fn dot_repeats_an_edit_made_on_a_selection_no_keys_shaped() {
        for shaped in ["", "<Esc>gv"] {
            let mut editor = Editor::from_text("one two three");
            editor.select(0, 3);
            editor.type_keys(shaped).expect("valid keys");
            editor.type_keys("d").expect("valid keys");
            editor.select(1, 4);
            assert_eq!(editor.type_keys(".").expect("valid keys").len(), 2);
            assert_eq!(editor.buffer().to_string(), "  three", "{shaped}");
        }
        let mut jumped = Editor::from_text("one two three");
        jumped.select(4, 7);
        jumped.type_keys("<Esc><C-o>").expect("valid keys");
        assert_eq!(jumped.cursor(), 0);
    }

    #[test]
    fn vi_reports_new_insert_undo_groups_to_the_host() {
        let mut editor = Editor::from_text("");
        assert_eq!(editor.undo_group_id(), None);
        editor.type_keys("iab").expect("valid keys");
        let typing = editor.undo_group_id().expect("insert group");
        editor
            .apply_edits(
                &[TextEdit::new(2..2, "c")],
                ApplyOptions::default().join_insert(),
            )
            .expect("valid edit");
        assert_eq!(editor.undo_group_id(), Some(typing));
        assert_eq!(editor.insert_group_edits().count(), 3);
        editor
            .apply_edits(&[TextEdit::new(2..3, "d")], ApplyOptions::default())
            .expect("valid edit");
        let reopened = editor.undo_group_id().expect("reopened insert group");
        assert_ne!(reopened, typing);
        assert_eq!(editor.insert_group_edits().count(), 0);
        editor.type_keys("e<Esc>").expect("valid keys");
        assert_eq!(editor.undo_group_id(), None);
    }

    #[test]
    fn set_text_ends_an_open_insert_session() {
        // (keys before, keys after, text then, what `.` repeats)
        for (before, after, text, change) in [
            ("i", "ix<Esc>u", "new", "ix<Esc>"),
            ("iab", "u", "abone a b c", ""),
            ("iab", "uu", "one a b c", ""),
            ("iab", "xu", "new", "x"),
            ("iab", "x.", "w", "x"),
            ("Rab", "xu", "new", "x"),
            ("cwab", "xu", "new", "x"),
            // The count and the unfinished change go with the session.
            ("x3iab", "<Esc>", "new", "x"),
            ("x3iab", "iy<Esc>", "ynew", "iy<Esc>"),
        ] {
            let mut editor = Editor::from_text("one a b c");
            editor.type_keys(before).expect("valid keys");
            editor.set_text("new");
            assert_eq!(editor.mode(), Mode::Normal);
            assert_eq!(editor.mark('^'), None);
            editor.type_keys(after).expect("valid keys");
            assert_eq!(editor.buffer().to_string(), text, "{before} {after}");
            assert_eq!(
                editor.last_change(),
                keys(change).expect("valid keys"),
                "{before} {after}"
            );
        }
    }

    #[test]
    fn host_jumps_clamp_and_the_list_is_capped() {
        let mut editor = Editor::from_text("a🇦🇺");
        for _ in 0..=crate::surface::MAX_JUMPS {
            editor.jump_to(usize::MAX);
        }
        assert_eq!(editor.cursor(), 1);
        assert_eq!(editor.jumps().len(), crate::surface::MAX_JUMPS);
        assert!(editor.jumps().iter().all(|&jump| jump == 1));
        editor.set_text("new");
        assert_eq!(editor.jumps(), []);
        assert_eq!(editor.mark('a'), None);
    }

    #[test]
    fn every_refusal_names_its_variant_and_changes_nothing() {
        // The fixtures pin the messages; this pins the variants a host matches.
        // Each batch starts with a valid edit, so applying as it checks would
        // leave "Cart" behind.
        let valid = || TextEdit::new(0..1, "C");
        // Built from bounds, since a literal `6..4` is a lint error.
        let (six, four) = (6, 4);
        let reversed = six..four;
        let cases = [
            (
                vec![valid(), TextEdit::new(reversed.clone(), "x")],
                ApplyOptions::default(),
                EditError::Reversed { edit: reversed },
            ),
            (
                vec![valid(), TextEdit::new(13..13, "!")],
                ApplyOptions::default(),
                EditError::PastEnd {
                    edit: 13..13,
                    len: 12,
                },
            ),
            // Only the end is inside `é`: a check of the start alone passes it.
            (
                vec![valid(), TextEdit::new(5..11, "e")],
                ApplyOptions::default(),
                EditError::SplitsChar {
                    edit: 5..11,
                    at: 11,
                },
            ),
            (
                vec![valid(), TextEdit::new(5..9, "x"), TextEdit::new(2..6, "y")],
                ApplyOptions::default(),
                EditError::Overlap {
                    first: 2..6,
                    second: 5..9,
                },
            ),
            (
                vec![valid()],
                ApplyOptions::default().cursor_after(1),
                EditError::NoSuchEdit { index: 1, count: 1 },
            ),
        ];
        for (edits, options, error) in cases {
            let mut editor = Editor::from_text("cart totalé");
            assert_eq!(editor.apply_edits(&edits, options), Err(error));
            assert_eq!(editor.buffer().to_string(), "cart totalé");
            assert_eq!(editor.document().history().undo_depth(), 0);
        }
    }

    /// A host's own undo group, open around an interpreter's (depth 2),
    /// then the innermost level closed through the surface (2 → 1). That
    /// ends the interpreter's begin, not the host's, so the interpreter's
    /// next break must leave the host's bracket alone: the host's later edit
    /// and its typing undo together. Only the crate reaches an editor's
    /// surface mutably; JS hosts reach it through `editor.surface`.
    #[test]
    fn closing_the_inner_level_ends_plains_begin_not_the_hosts() {
        let mut editor = Editor::plain("");
        editor.surface.begin_group(0);
        editor.perform(PlainOp::InsertText("a".into()));
        editor.surface.end_group(1);
        editor.perform(PlainOp::BreakGroup);
        editor.surface.replace(1..1, "H");
        editor.surface.end_group(2);
        editor.perform(PlainOp::Undo);
        assert_eq!(editor.buffer().to_string(), "");
    }

    #[test]
    fn closing_the_inner_level_ends_vis_insert_begin_not_the_hosts() {
        let mut editor = Editor::new();
        editor.surface.begin_group(0);
        editor.type_keys("ia").expect("valid keys");
        editor.surface.end_group(1);
        // vi's session goes on in a group of its own, inside the host's.
        editor.type_keys("b<Esc>").expect("valid keys");
        editor.surface.replace(2..2, "H");
        editor.surface.end_group(1);
        editor.type_keys("u").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "");
    }

    /// A host group open across two insert sessions holds both, but
    /// completion asks only for the current session's edits: replaying
    /// `<BS>` over the first session's typing would make `.` delete text
    /// its keys never typed.
    #[test]
    fn insert_group_edits_are_the_current_sessions_inside_a_host_group() {
        let mut editor = Editor::from_text("x");
        editor.surface.begin_group(0);
        editor.type_keys("ia<Esc>").expect("valid keys");
        editor
            .apply_edits(&[TextEdit::new(0..0, "H")], ApplyOptions::default())
            .expect("valid edit");
        editor.type_keys("clb").expect("valid keys");
        // `cl` on `a` deletes it, then `b` is typed.
        assert_eq!(editor.buffer().to_string(), "Hbx");
        let edits: Vec<_> = editor.insert_group_edits().collect();
        assert_eq!(edits.len(), 2, "{edits:?}");
        assert_eq!((edits[0].start_byte, edits[0].old_end_byte), (1, 2));
        assert_eq!((edits[1].start_byte, edits[1].new_end_byte), (1, 2));
        editor.type_keys("<Esc>").expect("valid keys");
        assert_eq!(editor.insert_group_edits().count(), 0);
        editor.surface.end_group(1);
        editor.type_keys("u").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "x");
    }

    fn spans(editor: &Editor<Vi>) -> Vec<(usize, usize, usize)> {
        editor
            .insert_group_edits()
            .map(|edit| (edit.start_byte, edit.old_end_byte, edit.new_end_byte))
            .collect()
    }

    /// Undo inside an insert session commits its typing as a step; redo
    /// puts that typing back, and it is the session's again. Completion
    /// replays the session's edits as keys, so edits missing here are
    /// typing `.` never repeats.
    #[test]
    fn insert_group_edits_include_typing_restored_by_redo() {
        let mut keymap = Keymap::vim();
        keymap
            .bind_spec(Layer::Insert, "<C-z>", Binding::Command(Command::Undo))
            .bind_spec(Layer::Insert, "<C-y>", Binding::Command(Command::Redo));
        let mut editor = Editor::with("a\nb", keymap);
        editor.type_keys("A s<C-z>").expect("valid keys");
        assert_eq!(spans(&editor), []);
        editor.type_keys("<C-y><Right>t").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "a st\nb");
        assert_eq!(spans(&editor), [(1, 1, 2), (2, 2, 3), (3, 3, 4)]);
    }

    /// Undo commits the open group, so a begin that came after some of its
    /// changes must start again from the new step's end, not index past
    /// what is left open.
    #[test]
    fn undo_restarts_a_later_begins_share_of_the_open_group() {
        let mut editor = Editor::from_text("x");
        editor.surface.begin_group(0);
        editor.type_keys("ia<Esc>ib").expect("valid keys");
        editor.surface.undo();
        assert_eq!(editor.buffer().to_string(), "x");
        assert_eq!(spans(&editor), []);
        editor.type_keys("c").expect("valid keys");
        // Host undo leaves the caret where it was, after the undone `b`.
        assert_eq!(editor.buffer().to_string(), "xc");
        assert_eq!(spans(&editor), [(1, 1, 2)]);
    }

    /// Kimi review 2: undo inside an open group commits its changes as a
    /// step, and a zero limit evicts that step at once. Its changes are still
    /// applied, so they stay every begin's, and every begin's share of the
    /// open group restarts, including a begin made after earlier changes.
    #[test]
    fn a_zero_limit_keeps_the_open_groups_shares_across_undo() {
        let mut editor = Editor::from_text("");
        editor.surface.history_mut().set_limit(Some(0));
        editor.type_keys("ia").expect("valid keys");
        assert!(editor.surface.undo().is_empty());
        assert_eq!(editor.buffer().to_string(), "a");
        assert_eq!(spans(&editor), [(0, 0, 1)]);

        let mut editor = Editor::from_text("x");
        editor.surface.history_mut().set_limit(Some(0));
        editor.surface.begin_group(0);
        editor.type_keys("ia<Esc>ib").expect("valid keys");
        assert!(editor.surface.undo().is_empty());
        assert_eq!(editor.buffer().to_string(), "bax");
        assert_eq!(spans(&editor), [(0, 0, 1)]);
        editor.type_keys("c").expect("valid keys");
        assert_eq!(editor.buffer().to_string(), "bcax");
        assert_eq!(spans(&editor), [(0, 0, 1), (1, 1, 2)]);
    }

    /// A limit of one evicts a shared step that is still applied when the
    /// next one commits. The evicted step can no longer be undone, so its
    /// changes stay the session's; only the surviving step walks.
    #[test]
    fn a_limit_evicting_an_applied_shared_step_keeps_its_changes() {
        let mut editor = Editor::from_text("x");
        editor.surface.history_mut().set_limit(Some(1));
        editor.surface.begin_group(0);
        editor.type_keys("ia<Esc>ib").expect("valid keys");
        editor.surface.undo();
        assert_eq!(editor.buffer().to_string(), "x");
        editor.surface.redo();
        assert_eq!(editor.buffer().to_string(), "bax");
        assert_eq!(spans(&editor), [(0, 0, 1)]);
        editor.type_keys("c").expect("valid keys");
        let typed = spans(&editor);
        assert_eq!(typed.len(), 2, "{typed:?}");
        editor.surface.undo();
        assert_eq!(editor.buffer().to_string(), "bax");
        assert_eq!(spans(&editor), [(0, 0, 1)]);
        assert!(editor.surface.undo().is_empty());
        assert_eq!(spans(&editor), [(0, 0, 1)]);
        editor.surface.redo();
        assert_eq!(spans(&editor), typed);
    }

    /// A group closed behind an interpreter, with nothing of the host's
    /// around it, is no longer the interpreter's: later typing starts a new
    /// one instead of recording ungrouped single-character steps.
    #[test]
    fn a_group_closed_behind_an_interpreter_is_forgotten() {
        let mut plain = Editor::plain("");
        plain.perform(PlainOp::InsertText("a".into()));
        plain.surface.end_group(1);
        for ch in ["b", "c"] {
            plain.perform(PlainOp::InsertText(ch.into()));
        }
        plain.perform(PlainOp::Undo);
        assert_eq!(plain.buffer().to_string(), "a");

        let mut vi = Editor::new();
        vi.type_keys("ia").expect("valid keys");
        vi.surface.end_group(1);
        vi.type_keys("bc<Esc>u").expect("valid keys");
        assert_eq!(vi.buffer().to_string(), "a");
        assert_eq!(vi.document().history().undo_depth(), 1);
    }

    #[test]
    fn options_build_from_the_default() {
        let options = ApplyOptions::default().join_insert().cursor_after(2);
        assert!(options.join_insert);
        assert_eq!(options.cursor_after, Some(2));
    }
}
