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
use crate::host::{Indent, Viewport};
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
    /// `:`
    CommandPrompt,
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
    /// A copy of the document, history included, and of the interpreter,
    /// attached to the copy: an undo group open in one carries on in the
    /// other, and from then on the two are independent.
    fn clone(&self) -> Self {
        let mut surface = self.surface.clone();
        let mut input = self.input.clone();
        input.attach(&mut HostView::new(&mut surface));
        Self { surface, input }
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

    /// Feed one key in vi's spelling.
    pub fn handle_key(&mut self, key: Key) -> Vec<Effect> {
        self.input.handle_key(&mut self.surface, key)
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
        self.input.selection(&self.surface)
    }

    /// Run one primitive operation of [`Plain`].
    pub fn perform(&mut self, op: PlainOp) -> Vec<Effect> {
        self.input.perform(&mut self.surface, op)
    }

    /// Whether Plain claims this key.
    #[must_use]
    pub fn claims_key(&self, key: InputKey) -> bool {
        self.input.claims_key(&self.surface, key)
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
    #[must_use]
    pub fn with_input(text: &str, mut input: I) -> Self {
        let mut surface = Surface::from_text(text);
        input.attach(&mut HostView::new(&mut surface));
        Self { surface, input }
    }

    /// Configure indentation before returning this editor.
    #[must_use]
    pub fn with_indent(mut self, indent: Indent) -> Self {
        self.surface.set_indent(indent);
        self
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
    pub fn set_indent(&mut self, indent: Indent) {
        self.surface.set_indent(indent);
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
        self.surface.push_jump();
        let before = self.surface.cursor();
        let bound = self.input.bound();
        let eof_cr = self.input.eof_includes_cr();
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
            self.surface.begin_group_at(start, None);
            let (applied, carried) = self.surface.apply_batch(&batch, start);
            match batch.placed() {
                Some(at) => self.surface.place_with(at, bound, eof_cr),
                None => self.surface.carry_with(carried, before, bound, eof_cr),
            }
            self.surface.clamp_anchor(bound, eof_cr);
            self.surface.end_group_at(self.surface.cursor(), None);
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
    use crate::command::Motion;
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
            editor.set_indent(Indent {
                shift_width: 1 << 20,
                tab_width: 1 << 20,
                use_tabs: true,
            });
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

    #[test]
    fn vi_reports_new_insert_undo_groups_to_the_host() {
        let mut editor = Editor::from_text("");
        assert_eq!(editor.input().undo_group_id(), None);
        editor.type_keys("iab").expect("valid keys");
        let typing = editor.input().undo_group_id().expect("insert group");
        editor
            .apply_edits(
                &[TextEdit::new(2..2, "c")],
                ApplyOptions::default().join_insert(),
            )
            .expect("valid edit");
        assert_eq!(editor.input().undo_group_id(), Some(typing));
        assert_eq!(
            editor.input().insert_group_edits(editor.surface()).count(),
            3
        );
        editor
            .apply_edits(&[TextEdit::new(2..3, "d")], ApplyOptions::default())
            .expect("valid edit");
        let reopened = editor
            .input()
            .undo_group_id()
            .expect("reopened insert group");
        assert_ne!(reopened, typing);
        assert_eq!(
            editor.input().insert_group_edits(editor.surface()).count(),
            0
        );
        editor.type_keys("e<Esc>").expect("valid keys");
        assert_eq!(editor.input().undo_group_id(), None);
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

    #[test]
    fn options_build_from_the_default() {
        let options = ApplyOptions::default().join_insert().cursor_after(2);
        assert!(options.join_insert);
        assert_eq!(options.cursor_after, Some(2));
    }
}
