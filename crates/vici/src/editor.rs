//! The reducer: `(state, Key) -> (state, Vec<Effect>)`.
//!
//! This is the only stateful type in the crate. It owns the cursor, the mode, the
//! pending parser, register and jump list, and it drives [`Document`] and
//! [`motion`].
//!
//! # Why the reducer shape earns its keep
//!
//! Because a keystroke is the unit of input and [`Resolution`] hands back the keys
//! it consumed, three features collapse into one mechanism:
//!
//! - **dot-repeat** stores the keys of the last change and re-feeds them,
//! - **macros** store the keys between `q{reg}` and `q` and re-feed them,
//! - **tests** are keystroke scripts, which is why every test below reads like
//!   something you would actually type.
//!
//! Replaying keys rather than re-executing commands is what makes `.` correct for
//! `ciwfoo<Esc>` without any special handling of the typed text.

use std::collections::BTreeMap;
use std::ops::Range;

use crate::buffer::Buffer;
use crate::command::{Command, InsertAt, Mode, Motion, Operator, Scroll, Target, VisualKind};
use crate::diff::common_ends;
use crate::document::Document;
use crate::edit::{Edit, EditError, Point, TextEdit};
use crate::history::Step;
use crate::host::{Indent, Viewport};
use crate::key::{Key, ParseError, keys};
use crate::keymap::Keymap;
use crate::motion::{self, Bound, Find, STICKY_END, Span};
use crate::pending::{Pending, Resolution};

/// How deep `.` and `@` may nest before the editor refuses, so a macro that plays
/// itself terminates instead of overflowing the stack.
const MAX_REPLAY_DEPTH: usize = 64;
/// What one keystroke may repeat, in bytes of text. Past it, the command that
/// would repeat more does nothing and rings the bell.
///
/// A count, or a macro that plays itself, can ask for more text than there is
/// memory. Refusing beats making as many copies as fit, because nobody asked for
/// that number either. The size is what the JavaScript side can hold in well
/// under a gigabyte when the text is all line breaks, and both sides must agree.
const MAX_REPEATED: usize = 16 << 20;
/// What replaying one key costs of [`MAX_REPEATED`]. An undo entry and an effect
/// take far more room than the character they insert.
const REPLAYED_KEY_COST: usize = 128;
/// Oldest jump entries are discarded once the list reaches this size.
const MAX_JUMPS: usize = 100;
/// Automatic marks occupy the slots after the lowercase user marks.
const AUTO_MARKS: [char; 5] = ['<', '>', '[', ']', '^'];
const MARK_COUNT: usize = 26 + AUTO_MARKS.len();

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

/// The unnamed register.
///
/// `linewise` decides whether `p` pastes onto a new row or inline — the same text
/// behaves differently depending on how it was yanked.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Register {
    pub text: String,
    pub linewise: bool,
}

/// How [`Editor::apply_edits`] treats the caret and an open insert session.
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

/// Carry a caret-like position through `edit` so it stays on its character:
/// an insertion exactly at it goes before it, unlike [`Edit::shift`].
fn stay_on_char(edit: &Edit, at: usize) -> usize {
    if edit.start_byte == edit.old_end_byte && edit.start_byte == at {
        edit.new_end_byte
    } else {
        edit.shift(at)
    }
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

/// What an insert or replace session has to remember until it ends.
#[derive(Debug, Clone, Copy)]
struct InsertSession {
    /// Where its text starts, carried through every edit. `start..cursor` is
    /// what `<C-u>` deletes and what a count repeats.
    start: usize,
    /// How many copies of the text `<Esc>` leaves behind: the count of `3i`,
    /// or 1 once the caret has moved somewhere the session did not type to.
    copies: usize,
    /// `o` and `O` put each copy on a row of its own.
    rows: bool,
    /// The column `<Up>` and `<Down>` aim for instead of the caret's. In vi a
    /// counted insert leaves the remembered column where it was before the
    /// command, until the caret first moves; then it is the one reached. `None` without a count.
    column: Option<usize>,
}

/// A vi-like editor over a [`Document`].
#[derive(Debug, Clone)]
pub struct Editor {
    doc: Document,
    keymap: Keymap,
    indent: Indent,
    viewport: Viewport,
    pending: Pending,
    mode: Mode,
    cursor: usize,
    /// Remembered column for `j`/`k`. [`STICKY_END`] means "row end".
    sticky: usize,
    /// Visual-mode anchor; the other end of the selection.
    anchor: Option<usize>,
    register: Register,
    /// Places left by far motions and host-side jumps.
    jumps: Vec<usize>,
    /// An entry being visited, or `jumps.len()` when the caret is at the present.
    jump_at: usize,
    /// Named and automatic positions, shifted with jumps through every edit.
    marks: [Option<usize>; MARK_COUNT],
    last_find: Option<Find>,
    last_search: Option<(String, bool)>,
    /// Keys of the last buffer-changing command, for `.`.
    last_change: Vec<Key>,
    /// Where the edit begins in [`Self::last_change`], past the keys that shaped
    /// the selection it ran on. Zero when the change had no selection.
    last_change_edit: usize,
    /// Keys accumulated while an insert session is open.
    change_keys: Option<Vec<Key>>,
    /// [`Self::last_change_edit`] for the session [`Self::change_keys`] is
    /// collecting, since a visual `c` opens one and the seam has to outlive it.
    change_edit: usize,
    /// Keys that have shaped the current visual selection, for `.` to replay.
    visual_keys: Vec<Key>,
    recording: Option<(char, Vec<Key>)>,
    macros: BTreeMap<char, Vec<Key>>,
    replay_depth: usize,
    /// The command being run asked for more than [`MAX_REPEATED`] and did
    /// nothing, so `.` must not remember it either.
    refused: bool,
    /// What is left of [`MAX_REPEATED`] for the keystroke being handled.
    allowance: usize,
    /// True while an insert session's undo group is open.
    insert_group: bool,
    /// `Some` exactly while in insert or replace mode.
    session: Option<InsertSession>,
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
        Self {
            doc: Document::from_text(text),
            keymap,
            indent: Indent::default(),
            viewport: Viewport::default(),
            pending: Pending::new(),
            mode: Mode::Normal,
            cursor: 0,
            sticky: 0,
            anchor: None,
            register: Register::default(),
            jumps: Vec::new(),
            jump_at: 0,
            marks: [None; MARK_COUNT],
            last_find: None,
            last_search: None,
            last_change: Vec::new(),
            last_change_edit: 0,
            change_keys: None,
            change_edit: 0,
            visual_keys: Vec::new(),
            recording: None,
            macros: BTreeMap::new(),
            replay_depth: 0,
            refused: false,
            allowance: MAX_REPEATED,
            insert_group: false,
            session: None,
        }
    }

    // -- queries ---------------------------------------------------------

    /// Configure indentation before returning this editor.
    #[must_use]
    pub fn with_indent(mut self, indent: Indent) -> Self {
        self.indent = indent;
        self
    }

    /// The host-supplied indentation policy used by shift operators.
    #[must_use]
    pub const fn indent(&self) -> Indent {
        self.indent
    }

    /// Replace the host-supplied indentation policy used by shift operators.
    pub fn set_indent(&mut self, indent: Indent) {
        self.indent = indent;
    }

    /// Configure viewport facts before returning this editor.
    #[must_use]
    pub fn with_viewport(mut self, viewport: Viewport) -> Self {
        self.viewport = viewport;
        self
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

    #[must_use]
    pub fn buffer(&self) -> &Buffer {
        self.doc.buffer()
    }

    #[must_use]
    pub fn document(&self) -> &Document {
        &self.doc
    }

    #[must_use]
    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// Cursor position as a byte offset.
    #[must_use]
    pub fn cursor(&self) -> usize {
        self.cursor
    }

    /// Remembered jump positions, oldest first.
    #[must_use]
    pub fn jumps(&self) -> &[usize] {
        &self.jumps
    }

    /// The offset remembered under a named or automatic mark name.
    #[must_use]
    pub fn mark(&self, name: char) -> Option<usize> {
        self.marks[mark_index(name)?]
    }

    /// Move to a host-supplied location, remembering the position left behind.
    ///
    /// The destination is clamped to the buffer and pulled back to a grapheme
    /// boundary, so byte-oriented hosts cannot leave the caret mid-character.
    pub fn jump_to(&mut self, offset: usize) {
        self.push_jump();
        let before = self.cursor;
        self.place_cursor(offset);
        self.note_session_move(before);
    }

    #[must_use]
    pub fn cursor_point(&self) -> Point {
        self.buffer().byte_to_point(self.cursor)
    }

    /// The visual selection as a byte range, inclusive of the character under the
    /// cursor — which is what makes `vd` delete what you can see.
    #[must_use]
    pub fn selection(&self) -> Option<Range<usize>> {
        let anchor = self.anchor?;
        let buf = self.buffer();
        match self.mode {
            Mode::Visual(VisualKind::Char) => {
                let (start, end) = (anchor.min(self.cursor), anchor.max(self.cursor));
                Some(
                    start
                        ..motion::resolve(
                            buf,
                            end,
                            Motion::Right,
                            None,
                            0,
                            None,
                            None,
                            self.viewport,
                            Bound::PastEnd,
                        )
                        .unwrap_or(end),
                )
            }
            Mode::Visual(VisualKind::Line) => {
                let first = buf.byte_to_point(anchor.min(self.cursor)).row;
                let last = buf.byte_to_point(anchor.max(self.cursor)).row;
                Some(motion::row_span(buf, first, last))
            }
            _ => None,
        }
    }

    /// Keys of a partially-typed command, for a `showcmd` indicator.
    #[must_use]
    pub fn pending_keys(&self) -> &[Key] {
        self.pending.keys()
    }

    #[must_use]
    pub fn register(&self) -> &Register {
        &self.register
    }

    #[must_use]
    pub fn keymap(&self) -> &Keymap {
        &self.keymap
    }

    pub fn keymap_mut(&mut self) -> &mut Keymap {
        &mut self.keymap
    }

    /// The register being recorded into, if any.
    #[must_use]
    pub fn recording(&self) -> Option<char> {
        self.recording.as_ref().map(|(register, _)| *register)
    }

    /// Keys `.` would replay.
    #[must_use]
    pub fn last_change(&self) -> &[Key] {
        &self.last_change
    }

    // -- input -----------------------------------------------------------

    /// Feed one key.
    pub fn handle_key(&mut self, key: Key) -> Vec<Effect> {
        // A bare `q` stops recording, so it must be caught before the parser can
        // treat it as "await a register". Recording is editor state, which is why
        // the parser cannot decide this.
        if self.replay_depth == 0
            && self.mode == Mode::Normal
            && self.pending.is_idle()
            && key == Key::char('q')
            && let Some((register, script)) = self.recording.take()
        {
            self.macros.insert(register, script);
            return vec![Effect::RecordingStopped(register)];
        }

        // Record raw keys, not resolved commands. Replayed keys are excluded, so
        // `@a` inside a recording stores `@a` rather than its expansion.
        if self.replay_depth == 0
            && let Some((_, script)) = &mut self.recording
        {
            script.push(key);
        }
        if let Some(script) = &mut self.change_keys {
            script.push(key);
        }

        if self.replay_depth == 0 {
            self.allowance = MAX_REPEATED;
        }

        match self.pending.feed(key, self.mode, &self.keymap) {
            Resolution::Pending | Resolution::Cancelled { .. } => Vec::new(),
            Resolution::Rejected { .. } => vec![Effect::Bell],
            Resolution::Command {
                command,
                count,
                keys: consumed,
            } => {
                let was_visual = self.mode.is_visual();
                self.refused = false;
                let effects = self.run(command.clone(), count);
                if self.refused {
                    return effects;
                }
                // Everything typed since the selection opened, so that `.` can
                // replay the shape and not just the operator. The operator's own
                // key is not among them: by the time it runs, visual mode is over.
                if self.mode.is_visual() {
                    if !was_visual {
                        self.visual_keys.clear();
                    }
                    self.visual_keys.extend_from_slice(&consumed);
                }
                self.note_change(&command, &consumed);
                effects
            }
        }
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

    /// Replace the whole buffer, resetting cursor and history-independent state.
    ///
    /// This is an undo step of its own. An open insert session ends here: what
    /// it typed is the step before, and `.` still repeats the change before it.
    pub fn set_text(&mut self, text: &str) -> Edit {
        self.close_insert_group();
        self.change_keys = None;
        let edit = self.doc.replace(0..self.buffer().len_bytes(), text);
        self.cursor = 0;
        self.sticky = 0;
        self.anchor = None;
        self.pending.reset();
        self.mode = Mode::Normal;
        self.jumps.clear();
        self.jump_at = 0;
        self.marks = [None; MARK_COUNT];
        self.session = None;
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
        let changes: Vec<_> = order
            .iter()
            .filter_map(|&index| self.trim_edit(&edits[index]))
            .collect();
        let mut effects = Vec::new();
        if changes.is_empty() {
            if let Some(at) = placed {
                self.place_session_cursor(at, self.cursor);
            }
            return Ok(effects);
        }
        let split = self.insert_group && !options.join_insert;
        if split {
            // The count's copies have to undo with the text they copy, and this
            // is about to put that text in a step of its own.
            self.drop_copies();
            self.close_insert_group();
        }
        let before = motion::grapheme_col(self.buffer(), self.cursor);
        self.doc.history_mut().begin_group(Some(self.cursor));
        let mut cursor = self.cursor;
        for (range, text) in changes.iter().rev() {
            self.edit(range.clone(), text, &mut effects);
            let Some(&Effect::Edit(applied)) = effects.last() else {
                continue;
            };
            cursor = stay_on_char(&applied, cursor);
        }
        self.remember_change(&effects);
        if let Some(at) = placed {
            self.place_session_cursor(at, cursor);
        } else {
            self.carry_cursor(cursor, before);
        }
        self.doc.history_mut().end_group(Some(self.cursor));
        if split {
            self.open_insert_group();
        }
        Ok(effects)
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

    /// Put the caret where outside edits carried it. The remembered column for
    /// `j`/`k` is refreshed only if the caret's grapheme column (`before` was
    /// it) changed, and `$` survives while the caret is still at its row's end:
    /// an edit elsewhere, including a line added or removed above, must not
    /// change where the next `j` goes.
    fn carry_cursor(&mut self, byte: usize, before: usize) {
        let sticky = self.sticky;
        self.place_cursor(byte);
        let row = self.buffer().byte_to_point(self.cursor).row;
        let row_end = motion::clamp(
            self.buffer(),
            self.buffer().row_content_range(row).end,
            self.bound(),
        );
        let col = motion::grapheme_col(self.buffer(), self.cursor);
        if col == before || (sticky == STICKY_END && self.cursor == row_end) {
            self.sticky = sticky;
        }
    }

    // -- execution -------------------------------------------------------

    fn bound(&self) -> Bound {
        match self.mode {
            Mode::Insert | Mode::Replace => Bound::PastEnd,
            Mode::Normal | Mode::Visual(_) => Bound::OnChar,
        }
    }

    fn set_mode(&mut self, mode: Mode, effects: &mut Vec<Effect>) {
        if self.mode != mode {
            self.mode = mode;
            self.cursor = motion::clamp(self.buffer(), self.cursor, self.bound());
            effects.push(Effect::ModeChanged(mode));
        }
    }

    /// Whether `times` copies of `size` bytes fit in what is left of
    /// [`MAX_REPEATED`], which they then use up. Everything that multiplies text
    /// or replays keys has to ask here before it does either.
    fn may_repeat(&mut self, size: usize, times: usize) -> bool {
        match self.allowance.checked_sub(size.saturating_mul(times)) {
            Some(left) => {
                self.allowance = left;
                true
            }
            None => false,
        }
    }

    /// Turn down a command that asked for too much, before it changed anything.
    fn refuse(&mut self, effects: &mut Vec<Effect>) {
        self.refused = true;
        effects.push(Effect::Bell);
    }

    /// [`Self::may_repeat`] for a command whose count of one is no repetition: a
    /// `p` typed directly puts back what was yanked, however large. Inside a
    /// replay even one counts, or a macro could double a register without end.
    fn may_run(&mut self, size: usize, times: usize) -> bool {
        (times <= 1 && self.replay_depth == 0) || self.may_repeat(size, times)
    }

    fn edit(&mut self, range: Range<usize>, text: &str, effects: &mut Vec<Effect>) {
        if range.is_empty() && text.is_empty() {
            return;
        }
        let edit = self.doc.replace(range, text);
        self.shift_positions(&edit);
        effects.push(Effect::Edit(edit));
    }

    fn yank(&mut self, span: &Span) {
        let buf = self.buffer();
        let (range, text, linewise) = match span {
            Span::Chars(range) => (range.clone(), buf.text_in(range.clone()), false),
            Span::Lines(rows) => {
                let first = *rows.start();
                let last = *rows.end();
                let range = buf.row_range(first).start..buf.row_range(last).end;
                let mut text = buf.text_in(range.clone());
                if !text.ends_with('\n') {
                    text.push('\n');
                }
                (range, text, true)
            }
        };
        self.register = Register { text, linewise };
        self.set_mark('[', range.start);
        self.set_mark(']', self.previous_grapheme(range.end));
    }

    /// Every command runs inside an undo group, bracketed by the caret on either
    /// side so undo and redo can put it back where the user was.
    ///
    /// Groups nest, so this is safe while an insert session's group is already
    /// open: the inner begin/end pair changes nothing and the session still
    /// collapses to one step — and the caret recorded is the one from before the
    /// session opened, which is what makes undoing an `o` land where you pressed
    /// it. An empty group is never pushed, so non-editing commands cost nothing.
    fn run(&mut self, command: Command, count: Option<usize>) -> Vec<Effect> {
        let before = self.cursor;
        self.doc.history_mut().begin_group(Some(before));
        let effects = self.dispatch(command, count);
        self.remember_change(&effects);
        let after = self.cursor;
        self.doc.history_mut().end_group(Some(after));
        effects
    }

    #[allow(clippy::too_many_lines)]
    fn dispatch(&mut self, command: Command, count: Option<usize>) -> Vec<Effect> {
        let mut effects = Vec::new();
        let repeat = count.unwrap_or(1);

        match command {
            Command::Move(target) => {
                let Some(target) = self.resolve_mark(target) else {
                    effects.push(Effect::Bell);
                    return effects;
                };
                // A submitted pattern becomes the last search even when it has
                // no match; `n` then repeats that same failed search, as vi does.
                self.remember_search(&target);
                let vertical = matches!(target, Motion::Up | Motion::Down);
                let column = self
                    .session
                    .and_then(|session| session.column)
                    .filter(|_| vertical);
                let bound = self.bound();
                match motion::resolve(
                    self.buffer(),
                    self.cursor,
                    target.clone(),
                    count,
                    column.unwrap_or(self.sticky),
                    self.last_find,
                    self.last_search
                        .as_ref()
                        .map(|(pattern, backward)| (pattern.as_str(), *backward)),
                    self.viewport,
                    bound,
                ) {
                    Some(landed) => {
                        let before = self.cursor;
                        let row = |byte| self.buffer().byte_to_point(byte).row;
                        // With no row to go to the caret stays, even if it is
                        // not at the column aimed for.
                        let landed = if vertical && row(landed) == row(before) {
                            before
                        } else {
                            landed
                        };
                        if landed != before && pushes_jump(&target) {
                            self.push_jump();
                        }
                        self.cursor = landed;
                        self.note_session_move(before);
                        self.remember_find(&target);
                        if column.is_some() {
                            // Where that column led is the one to keep.
                            self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
                        } else {
                            self.update_sticky(&target);
                        }
                    }
                    None => effects.push(Effect::Bell),
                }
            }

            Command::Operate { operator, target } => {
                self.remember_target_find(&target);
                self.remember_target_search(&target);
                match self.span_of(operator, target, count) {
                    Some(span) => {
                        let amount = if self.mode.is_visual() {
                            count.unwrap_or(1)
                        } else {
                            1
                        };
                        self.operate(operator, span, amount, &mut effects);
                    }
                    None => effects.push(Effect::Bell),
                }
            }

            Command::SelectObject { scope, object } => {
                match motion::object_span(self.buffer(), self.cursor, scope, object, repeat) {
                    Some(span) => {
                        let range = match span {
                            Span::Chars(range) => range,
                            Span::Lines(rows) => {
                                self.buffer().row_range(*rows.start()).start
                                    ..self.buffer().row_range(*rows.end()).end
                            }
                        };
                        self.anchor = Some(range.start);
                        let end = motion::clamp(
                            self.buffer(),
                            range.end.saturating_sub(1),
                            Bound::OnChar,
                        );
                        self.place_cursor(end);
                    }
                    None => effects.push(Effect::Bell),
                }
            }

            Command::EnterInsert(at) => self.enter_insert(at, repeat, &mut effects),

            Command::EnterReplace => {
                self.open_insert_group();
                self.set_mode(Mode::Replace, &mut effects);
                self.open_session(1, false, None);
            }

            Command::EnterVisual(kind) => {
                if self.mode == Mode::Visual(kind) {
                    self.leave_visual(true, &mut effects);
                } else {
                    self.anchor = Some(self.cursor);
                    self.set_mode(Mode::Visual(kind), &mut effects);
                }
            }

            Command::EnterNormal => self.leave_mode(true, &mut effects),

            // The interrupt stops the copies being made, not the count from
            // being part of the change: `.` and a macro still make them all.
            Command::AbortInsert => self.leave_mode(self.replay_depth > 0, &mut effects),

            Command::DeleteChar { before } => {
                let range = if before {
                    let start = self.step(self.cursor, Motion::Left, repeat, Bound::OnChar);
                    start..self.cursor
                } else {
                    let end = self.step(self.cursor, Motion::Right, repeat, Bound::PastEnd);
                    self.cursor..end
                };
                if range.is_empty() {
                    effects.push(Effect::Bell);
                } else {
                    self.yank(&Span::Chars(range.clone()));
                    let start = range.start;
                    self.edit(range, "", &mut effects);
                    self.place_cursor(start);
                }
            }

            Command::ReplaceChar(ch) => {
                let end = self.step(self.cursor, Motion::Right, repeat, Bound::PastEnd);
                if end == self.cursor {
                    effects.push(Effect::Bell);
                } else if !self.may_repeat(ch.len_utf8(), repeat) {
                    self.refuse(&mut effects);
                } else {
                    let replacement: String = core::iter::repeat_n(ch, repeat).collect();
                    self.edit(self.cursor..end, &replacement, &mut effects);
                }
            }

            Command::ChangeSurround { from, to } => {
                self.change_surround(from, to, &mut effects);
            }

            Command::DeleteSurround(target) => {
                self.delete_surround(target, &mut effects);
            }

            Command::SurroundSelection(delimiter) => {
                self.surround_selection(delimiter, &mut effects);
            }

            Command::SwapCase => {
                let end = self.step(self.cursor, Motion::Right, repeat, Bound::PastEnd);
                if end == self.cursor {
                    effects.push(Effect::Bell);
                } else {
                    let swapped: String = self
                        .buffer()
                        .text_in(self.cursor..end)
                        .chars()
                        .map(swap_case)
                        .collect();
                    self.edit(self.cursor..end, &swapped, &mut effects);
                    self.place_cursor(end);
                }
            }

            Command::JoinRows => self.join_rows(repeat.max(2), &mut effects),

            Command::JoinSelection => self.join_selection(&mut effects),

            Command::Put { before } => self.put(before, repeat, &mut effects),

            Command::Undo => {
                let step = self.doc.undo();
                self.revert(&step, &mut effects);
            }

            Command::Redo => {
                let step = self.doc.redo();
                self.revert(&step, &mut effects);
            }

            Command::Repeat => {
                let script = self.last_change.clone();
                if self.mode.is_visual() {
                    // In visual mode `.` repeats the *edit* against the selection
                    // in hand, so the keys that shaped the old one are dropped:
                    // `viwS)` then `viw.` surrounds the second word too. Reading
                    // through `get` rather than `script[at..]` keeps this sound
                    // without depending on the invariant that a recorded change
                    // always ends with the operator that closed it.
                    match script.get(self.last_change_edit..) {
                        // A change with no selection behind it has no edit to
                        // lift out of it, and replaying the whole of `dw` here
                        // would leave a stray motion after the operator.
                        Some(edit) if self.last_change_edit > 0 => {
                            // The selection is spent by the first application, so
                            // a count could only repeat the tail in normal mode
                            // afterwards — not what asking for it means.
                            effects.extend(self.replay(edit, 1));
                        }
                        _ => effects.push(Effect::Bell),
                    }
                } else if script.is_empty() {
                    effects.push(Effect::Bell);
                } else {
                    effects.extend(self.replay(&script, repeat));
                }
            }

            Command::RecordMacro(register) => {
                self.recording = Some((register, Vec::new()));
                effects.push(Effect::RecordingStarted(register));
            }

            Command::PlayMacro(register) => match self.macros.get(&register).cloned() {
                Some(script) => effects.extend(self.replay(&script, repeat)),
                None => effects.push(Effect::Bell),
            },

            Command::SetMark(name) => match mark_index(name) {
                Some(index) => self.marks[index] = Some(self.cursor),
                None => effects.push(Effect::Bell),
            },

            Command::JumpBack => self.jump_back(&mut effects),

            Command::JumpForward => self.jump_forward(&mut effects),

            Command::Scroll(scroll) => {
                if self.viewport.height != 0 {
                    let (motion, rows) = match scroll {
                        Scroll::HalfPageDown => (Motion::Down, (self.viewport.height / 2).max(1)),
                        Scroll::HalfPageUp => (Motion::Up, (self.viewport.height / 2).max(1)),
                        // vi preserves two rows of overlap between full pages.
                        Scroll::PageDown => {
                            (Motion::Down, self.viewport.height.saturating_sub(2).max(1))
                        }
                        Scroll::PageUp => {
                            (Motion::Up, self.viewport.height.saturating_sub(2).max(1))
                        }
                        // These only ask the host to position its window; they do
                        // not move the caret.
                        Scroll::Center | Scroll::Top | Scroll::Bottom => {
                            effects.push(Effect::Scroll(scroll));
                            return effects;
                        }
                    };
                    let landed = self.step(self.cursor, motion, rows, self.bound());
                    if landed != self.cursor {
                        self.push_jump();
                        self.cursor = landed;
                    }
                }
                effects.push(Effect::Scroll(scroll));
            }
            Command::CommandPrompt => effects.push(Effect::CommandPrompt),

            Command::InsertText(ch) => {
                let text = ch.to_string();
                if self.mode == Mode::Replace {
                    let end = self.step(self.cursor, Motion::Right, 1, Bound::PastEnd);
                    self.edit(self.cursor..end, &text, &mut effects);
                } else {
                    self.edit(self.cursor..self.cursor, &text, &mut effects);
                }
                self.cursor += text.len();
                self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
            }

            Command::InsertNewline => {
                self.edit(self.cursor..self.cursor, "\n", &mut effects);
                self.cursor += 1;
                self.sticky = 0;
            }

            Command::DeleteBack => {
                let start = self.prev_position();
                if start == self.cursor {
                    effects.push(Effect::Bell);
                } else {
                    self.edit(start..self.cursor, "", &mut effects);
                    self.cursor = start;
                    self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
                }
            }

            Command::DeleteWordBack => {
                let start = motion::resolve(
                    self.buffer(),
                    self.cursor,
                    Motion::WordBackward { big: false },
                    None,
                    self.sticky,
                    None,
                    None,
                    self.viewport,
                    Bound::PastEnd,
                )
                .unwrap_or(self.cursor);
                if start >= self.cursor {
                    effects.push(Effect::Bell);
                } else {
                    self.edit(start..self.cursor, "", &mut effects);
                    self.cursor = start;
                    self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
                }
            }

            Command::DeleteLineBack => {
                let point = self.cursor_point();
                let start = if point.col == 0 {
                    self.prev_position()
                } else {
                    let row_start = self.buffer().row_range(point.row).start;
                    match self.session {
                        Some(InsertSession { start, .. })
                            if start >= row_start && start < self.cursor =>
                        {
                            start
                        }
                        // Nothing entered on this row, so all of it goes.
                        _ => row_start,
                    }
                };
                if start == self.cursor {
                    effects.push(Effect::Bell);
                } else {
                    self.edit(start..self.cursor, "", &mut effects);
                    self.place_cursor(start);
                }
            }
        }

        effects
    }

    // -- helpers ---------------------------------------------------------

    /// Apply `motion` `times` from `at`, under `bound`.
    fn step(&self, at: usize, motion: Motion, times: usize, bound: Bound) -> usize {
        motion::resolve(
            self.buffer(),
            at,
            motion,
            Some(times),
            self.sticky,
            self.last_find,
            self.last_search
                .as_ref()
                .map(|(pattern, backward)| (pattern.as_str(), *backward)),
            self.viewport,
            bound,
        )
        .unwrap_or(at)
    }

    /// One position back, crossing a row boundary if need be — which plain `h`
    /// deliberately will not do.
    fn prev_position(&self) -> usize {
        let point = self.cursor_point();
        if point.col > 0 {
            return self.step(self.cursor, Motion::Left, 1, Bound::PastEnd);
        }
        if point.row == 0 {
            return self.cursor;
        }
        self.buffer().row_content_range(point.row - 1).end
    }

    /// The grapheme immediately before an exclusive selection or edit endpoint.
    ///
    /// `h` deliberately stops at a row boundary, but a linewise selection's end
    /// can be the start of the following row after its trailing newline.
    fn previous_grapheme(&self, byte: usize) -> usize {
        let byte = byte.min(self.buffer().len_bytes());
        let point = self.buffer().byte_to_point(byte);
        if byte > 0 && point.col == 0 {
            // The row above ends at its content end, not at `byte - 1`: a `\r\n`
            // terminator is two bytes and one grapheme, so stepping back a single
            // byte would land between them.
            self.buffer().row_content_range(point.row - 1).end
        } else {
            self.step(byte, Motion::Left, 1, Bound::PastEnd)
        }
    }

    fn set_mark(&mut self, name: char, offset: usize) {
        if let Some(index) = mark_index(name) {
            self.marks[index] = Some(offset);
        }
    }

    /// Remember the outer extent of every edit emitted by one command.
    fn remember_change(&mut self, effects: &[Effect]) {
        let edits: Vec<_> = effects
            .iter()
            .filter_map(|effect| match effect {
                Effect::Edit(edit) => Some(edit),
                _ => None,
            })
            .collect();
        if edits.is_empty() {
            return;
        }
        // `shift_rows` edits from bottom to top. Each edit's coordinates are in
        // the buffer as it stood when that one happened, so carry the extent so
        // far through each later edit before widening it. `shift` never
        // reorders two offsets, so carrying only the extent's ends is exact,
        // and linear. The start needs no carrying: `shift` leaves an offset
        // before an edit alone and moves one past it to no less than its start.
        let (mut start, mut end) = (edits[0].start_byte, edits[0].new_end_byte);
        for edit in &edits[1..] {
            start = start.min(edit.start_byte);
            end = edit.shift(end).max(edit.new_end_byte);
        }
        self.set_mark('[', start);
        self.set_mark(']', self.previous_grapheme(end));
    }

    /// Capture visual marks before an operator changes the selection's buffer.
    fn remember_visual_selection(&mut self) {
        let Some(selection) = self.selection() else {
            return;
        };
        self.set_mark('<', selection.start);
        self.set_mark('>', self.previous_grapheme(selection.end));
    }

    /// The operator semantics `;` or `,` inherits from the remembered find.
    ///
    /// Any other motion is already concrete and passes through. Without this,
    /// [`Motion::is_inclusive`] has no direction to answer from and falls back to
    /// exclusive, which silently costs `d;` a character.
    fn motion_semantics(&self, motion: &Motion) -> (bool, bool) {
        match (motion, self.last_find) {
            (Motion::RepeatFind { reverse }, Some(find)) => {
                let effective = Motion::Find(Find {
                    backward: find.backward != *reverse,
                    ..find
                });
                (effective.is_linewise(), effective.is_inclusive())
            }
            _ => (motion.is_linewise(), motion.is_inclusive()),
        }
    }

    /// Turn an editor-owned mark into the pure resolver's concrete vocabulary.
    fn resolve_mark(&self, motion: Motion) -> Option<Motion> {
        match motion {
            Motion::Mark { name, exact } => {
                // `''` and ``` `` ``` return to where the latest jump started,
                // which is the newest ring entry. Going there pushes the position
                // being left in turn, so repeating the key toggles between the
                // two rather than walking further back as `<C-o>` does.
                let offset = if matches!(name, '\'' | '`') {
                    *self.jumps.last()?
                } else {
                    self.mark(name)?
                };
                Some(Motion::ToOffset {
                    offset,
                    linewise: !exact,
                })
            }
            motion => Some(motion),
        }
    }

    fn remember_find(&mut self, motion: &Motion) {
        if let Motion::Find(find) = motion {
            self.last_find = Some(*find);
        }
    }

    fn remember_target_find(&mut self, target: &Target) {
        if let Target::Motion(motion) = target {
            self.remember_find(motion);
        }
    }

    fn remember_search(&mut self, motion: &Motion) {
        if let Motion::Search { pattern, backward } = motion {
            self.last_search = Some((pattern.clone(), *backward));
        }
    }

    fn remember_target_search(&mut self, target: &Target) {
        if let Target::Motion(motion) = target {
            self.remember_search(motion);
        }
    }

    /// Reposition the cursor and refresh the remembered column with it.
    ///
    /// Anything that moves the cursor *other than a motion* has to come through
    /// here. Leaving `sticky` behind makes the next `j`/`k` aim at where the cursor
    /// used to be, which shows up as the cursor drifting sideways a keystroke later.
    ///
    /// Motions are the deliberate exception: [`Self::update_sticky`] preserves
    /// `$`'s stickiness, which an unconditional refresh would destroy.
    ///
    /// `byte` is clamped to whatever the current mode allows, so a caller that has
    /// just deleted the text it was aiming at need not work out where the end of the
    /// row went.
    fn place_cursor(&mut self, byte: usize) {
        self.cursor = motion::clamp(self.buffer(), byte, self.bound());
        self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
        if let Some(session) = &mut self.session {
            // `start..cursor` is always a range.
            session.start = session.start.min(self.cursor);
        }
    }

    fn update_sticky(&mut self, motion: &Motion) {
        match motion {
            // Vertical movement consumes the sticky column without changing it.
            Motion::Up | Motion::Down => {}
            // `$` sticks to row ends, so subsequent `j` stays at the end.
            Motion::LastColumn => self.sticky = STICKY_END,
            _ => self.sticky = motion::grapheme_col(self.buffer(), self.cursor),
        }
    }

    /// Remember the current position and discard destinations beyond it.
    fn push_jump(&mut self) {
        self.jumps.truncate(self.jump_at);
        self.jumps.push(self.cursor);
        if self.jumps.len() > MAX_JUMPS {
            self.jumps.remove(0);
        }
        self.jump_at = self.jumps.len();
    }

    fn jump_back(&mut self, effects: &mut Vec<Effect>) {
        if self.jumps.is_empty() {
            effects.push(Effect::Bell);
            return;
        }
        if self.jump_at == self.jumps.len() {
            // Add the present so `<C-i>` can return here, then skip it to reach
            // the position before the jump that started this traversal.
            self.push_jump();
            self.jump_at = self.jumps.len() - 2;
        } else if self.jump_at == 0 {
            effects.push(Effect::Bell);
            return;
        } else {
            self.jump_at -= 1;
        }
        self.place_cursor(self.jumps[self.jump_at]);
    }

    /// Return towards the present, ringing at the newest position as
    /// [`Self::jump_back`] does at the oldest.
    ///
    /// Indexing through `get` rather than `jumps[next]` keeps this sound
    /// without depending on the invariant that `jump_at` is never one short of
    /// the end — which holds today, but is not worth making load-bearing.
    fn jump_forward(&mut self, effects: &mut Vec<Effect>) {
        let next = self.jump_at + 1;
        let Some(&offset) = self.jumps.get(next) else {
            effects.push(Effect::Bell);
            return;
        };
        self.place_cursor(offset);
        // Landing on the last entry means we are back at the present.
        self.jump_at = if next + 1 == self.jumps.len() {
            self.jumps.len()
        } else {
            next
        };
    }

    /// Shift every editor-owned remembered position through an applied edit.
    fn shift_positions(&mut self, edit: &Edit) {
        for jump in &mut self.jumps {
            *jump = edit.shift(*jump);
        }
        for mark in self.marks.iter_mut().flatten() {
            *mark = edit.shift(*mark);
        }
        // Some commands (`X`, `p`, `r`) edit and stay in visual mode.
        self.anchor = self.anchor.map(|anchor| stay_on_char(edit, anchor));
        if let Some(session) = &mut self.session {
            // `<BS>`, say, went back past where the session started: what is
            // left is no longer only what was typed.
            if edit.start_byte < session.start && edit.old_end_byte >= session.start {
                session.copies = 1;
            }
            session.start = edit.shift(session.start);
        }
    }

    /// Apply the outcome of an undo or redo.
    ///
    /// The caret goes back to where the history says it was. Failing that — a
    /// change recorded outside a group — fall back to the last edit's site,
    /// which is at least where the text moved.
    fn revert(&mut self, step: &Step, effects: &mut Vec<Effect>) {
        if step.is_empty() {
            effects.push(Effect::Bell);
            return;
        }
        for change in &step.changes {
            self.shift_positions(&change.edit);
            effects.push(Effect::Edit(change.edit));
        }
        let at = step
            .cursor
            .unwrap_or_else(|| step.changes[step.changes.len() - 1].edit.start_byte);
        self.place_cursor(at);
    }

    // -- operators -------------------------------------------------------

    /// Resolve an operator's target to a span.
    fn span_of(&self, operator: Operator, target: Target, count: Option<usize>) -> Option<Span> {
        let buf = self.buffer();
        let span = match target {
            Target::Motion(motion) => {
                let motion = self.resolve_mark(motion)?;
                // vi's one famous irregularity: `cw` behaves like `ce`, so that
                // changing a word does not swallow the space after it.
                let motion = if operator == Operator::Change
                    && matches!(motion, Motion::WordForward { .. })
                {
                    match motion {
                        Motion::WordForward { big } => Motion::WordEnd { big },
                        other => other,
                    }
                } else {
                    motion
                };

                // Resolution keeps the `RepeatFind` form, because that is what tells
                // `motion::resolve` to skip the target a `t` is already parked on.
                // Operator semantics have to come from the concrete find it stands
                // for, or `d;` after `f,` stops one character short.
                let (linewise, inclusive) = self.motion_semantics(&motion);
                // An exclusive motion's landing place is the span's *end boundary*,
                // not somewhere the cursor has to be able to sit, so it may be one
                // past the last character — otherwise `dw` on the last word of the
                // file leaves its final character behind. An inclusive motion does
                // land on a character, and extends over it below.
                let bound = if inclusive {
                    Bound::OnChar
                } else {
                    Bound::PastEnd
                };
                let landed = motion::resolve(
                    buf,
                    self.cursor,
                    motion,
                    count,
                    self.sticky,
                    self.last_find,
                    self.last_search
                        .as_ref()
                        .map(|(pattern, backward)| (pattern.as_str(), *backward)),
                    self.viewport,
                    bound,
                )?;
                if linewise {
                    let first = buf.byte_to_point(self.cursor.min(landed)).row;
                    let last = buf.byte_to_point(self.cursor.max(landed)).row;
                    Span::Lines(first..=last)
                } else {
                    let (start, mut end) = (self.cursor.min(landed), self.cursor.max(landed));
                    if inclusive {
                        end = motion::resolve(
                            buf,
                            end,
                            Motion::Right,
                            None,
                            0,
                            None,
                            None,
                            self.viewport,
                            Bound::PastEnd,
                        )
                        .unwrap_or(end);
                    }
                    Span::Chars(start..end)
                }
            }
            Target::CurrentRow => {
                let first = self.cursor_point().row;
                let last = first
                    .saturating_add(count.unwrap_or(1).saturating_sub(1))
                    .min(buf.len_rows() - 1);
                Span::Lines(first..=last)
            }
            Target::Object { scope, object } => {
                motion::object_span(buf, self.cursor, scope, object, count.unwrap_or(1))?
            }
            Target::Selection => match self.mode {
                Mode::Visual(VisualKind::Char) => Span::Chars(self.selection()?),
                Mode::Visual(VisualKind::Line) => {
                    let anchor = self.anchor?;
                    let first = buf.byte_to_point(anchor.min(self.cursor)).row;
                    let last = buf.byte_to_point(anchor.max(self.cursor)).row;
                    Span::Lines(first..=last)
                }
                _ => return None,
            },
        };
        if operator.forces_linewise() {
            match span {
                Span::Chars(range) => {
                    let first = buf.byte_to_point(range.start).row;
                    let last = buf
                        .byte_to_point(range.end.saturating_sub(1).max(range.start))
                        .row;
                    Some(Span::Lines(first..=last))
                }
                Span::Lines(_) => Some(span),
            }
        } else {
            Some(span)
        }
    }

    fn operate(
        &mut self,
        operator: Operator,
        span: Span,
        amount: usize,
        effects: &mut Vec<Effect>,
    ) {
        if let (Operator::ShiftRight, Span::Lines(rows)) = (operator, &span) {
            // What every row would get; a row that is empty gets nothing.
            let width = self.indent.shift_width.saturating_mul(rows.clone().count());
            if !self.may_repeat(width, amount) {
                self.refuse(effects);
                return;
            }
        }
        let was_visual = self.mode.is_visual();
        if was_visual {
            self.remember_visual_selection();
        }
        let span_is_empty = match &span {
            Span::Chars(range) => range.is_empty(),
            Span::Lines(_) => self.buffer().len_bytes() == 0,
        };
        if span_is_empty && operator != Operator::Change && !operator.forces_linewise() {
            effects.push(Effect::Bell);
            // Still drop the selection: a no-op operator must not strand the
            // editor in visual mode, or the next keystroke is interpreted against
            // a selection the user thinks they have dismissed.
            if self.mode.is_visual() {
                self.leave_visual(false, effects);
            }
            return;
        }
        if operator.yanks() {
            self.yank(&span);
        }
        match operator {
            Operator::ShiftRight | Operator::ShiftLeft => {
                let Span::Lines(rows) = span else {
                    unreachable!("shift spans are widened to rows by span_of")
                };
                let first = *rows.start();
                let last = *rows.end();
                self.shift_rows(first, last, operator, amount, effects);
                self.cursor = self.buffer().row_content_range(first).start;
                self.cursor = self.step(self.cursor, Motion::FirstNonBlank, 1, Bound::OnChar);
            }
            Operator::Lower | Operator::Upper | Operator::SwapCase => {
                let range = span.content_range(self.buffer());
                let start = span.home(self.buffer());
                let linewise = span.is_linewise();
                let text = self.buffer().text_in(range.clone());
                let recased = recase(&text, operator);
                self.edit(range, &recased, effects);
                self.cursor = motion::clamp(self.buffer(), start, self.bound());
                if linewise {
                    self.cursor = self.step(self.cursor, Motion::FirstNonBlank, 1, Bound::OnChar);
                }
            }
            Operator::Yank => {
                let home = span.home(self.buffer());
                self.cursor = motion::clamp(self.buffer(), home, self.bound());
            }
            Operator::Delete => {
                let range = span.delete_range(self.buffer());
                let start = span.home(self.buffer());
                let linewise = span.is_linewise();
                self.edit(range, "", effects);
                self.cursor = motion::clamp(self.buffer(), start, self.bound());
                if linewise {
                    self.cursor = self.step(self.cursor, Motion::FirstNonBlank, 1, Bound::OnChar);
                }
            }
            Operator::Change => {
                // Linewise change empties the rows but keeps one, so insert begins
                // on a blank row rather than joining the next one up. That is
                // exactly the content range: it stops short of the terminator.
                let range = span.content_range(self.buffer());
                let start = range.start;
                self.edit(range, "", effects);
                self.cursor = start;
                self.open_insert_group();
                self.set_mode(Mode::Insert, effects);
                self.open_session(1, false, None);
            }
        }

        if was_visual && self.mode.is_visual() {
            self.leave_visual(false, effects);
        }
        self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
    }

    /// Shift rows from bottom to top so replacing one indent cannot invalidate an
    /// offset still needed by an earlier row. Empty rows stay untouched, while a
    /// whitespace-only row is deliberately still an indent worth changing.
    fn shift_rows(
        &mut self,
        first: usize,
        last: usize,
        operator: Operator,
        amount: usize,
        effects: &mut Vec<Effect>,
    ) {
        let columns = self.indent.shift_width.saturating_mul(amount);
        let tab_width = self.indent.tab_width.max(1);
        for row in (first..=last).rev() {
            let content = self.buffer().row_content_range(row);
            if content.is_empty() {
                continue;
            }
            let text = self.buffer().text_in(content.clone());
            let indent_len = text
                .bytes()
                .take_while(|byte| matches!(byte, b' ' | b'\t'))
                .count();
            let old =
                text.as_bytes()[..indent_len]
                    .iter()
                    .fold(0_usize, |width, byte| match byte {
                        b' ' => width + 1,
                        b'\t' => width + (tab_width - width % tab_width),
                        _ => width,
                    });
            let new = match operator {
                Operator::ShiftRight => old.saturating_add(columns),
                Operator::ShiftLeft => old.saturating_sub(columns),
                _ => unreachable!("shift_rows only receives shift operators"),
            };
            let rendered = if self.indent.use_tabs {
                format!(
                    "{}{}",
                    "\t".repeat(new / tab_width),
                    " ".repeat(new % tab_width)
                )
            } else {
                " ".repeat(new)
            };
            if rendered != text[..indent_len] {
                self.edit(
                    content.start..content.start + indent_len,
                    &rendered,
                    effects,
                );
            }
        }
    }

    fn leave_visual(&mut self, remember_selection: bool, effects: &mut Vec<Effect>) {
        if remember_selection {
            self.remember_visual_selection();
        }
        self.anchor = None;
        self.set_mode(Mode::Normal, effects);
    }

    // -- insert ----------------------------------------------------------

    fn enter_insert(&mut self, at: InsertAt, repeat: usize, effects: &mut Vec<Effect>) {
        let column = (repeat > 1).then_some(self.sticky);
        self.open_insert_group();
        match at {
            InsertAt::Cursor => {}
            InsertAt::After => {
                self.cursor = self.step(self.cursor, Motion::Right, 1, Bound::PastEnd);
            }
            InsertAt::FirstNonBlank => {
                self.cursor = self.step(self.cursor, Motion::FirstNonBlank, 1, Bound::OnChar);
            }
            InsertAt::EndOfRow => {
                self.cursor = self.buffer().row_content_range(self.cursor_point().row).end;
            }
            InsertAt::RowBelow => {
                let end = self.buffer().row_content_range(self.cursor_point().row).end;
                self.edit(end..end, "\n", effects);
                self.cursor = end + 1;
            }
            InsertAt::RowAbove => {
                let start = self.buffer().row_range(self.cursor_point().row).start;
                self.edit(start..start, "\n", effects);
                self.cursor = start;
            }
        }
        self.set_mode(Mode::Insert, effects);
        self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
        self.open_session(
            repeat,
            matches!(at, InsertAt::RowBelow | InsertAt::RowAbove),
            column,
        );
    }

    /// Return to normal mode, making a counted insert's other copies first if
    /// `copy` says so.
    fn leave_mode(&mut self, copy: bool, effects: &mut Vec<Effect>) {
        let leaving_insert = matches!(self.mode, Mode::Insert | Mode::Replace);
        if let Some(session) = self.session.take()
            && copy
            && session.copies > 1
        {
            let mut text = self.buffer().text_in(session.start..self.cursor);
            if session.rows {
                text.insert(0, '\n');
            }
            let copies = session.copies - 1;
            if self.may_repeat(text.len(), copies) {
                // One edit, inside the session's undo group.
                let text = text.repeat(copies);
                self.edit(self.cursor..self.cursor, &text, effects);
                self.cursor += text.len();
            } else {
                effects.push(Effect::Bell);
            }
        }
        self.close_insert_group();
        if leaving_insert {
            // vi's insert cursor sits *between* characters, so leaving puts
            // it on the character to the left. This has to happen before
            // the mode switch: `set_mode` clamps to `OnChar`, and doing
            // both would move the cursor twice.
            self.cursor = self.step(self.cursor, Motion::Left, 1, Bound::PastEnd);
            self.set_mark('^', self.cursor);
        }
        if self.mode.is_visual() {
            self.leave_visual(true, effects);
        } else {
            self.anchor = None;
            self.set_mode(Mode::Normal, effects);
        }
        if leaving_insert {
            // The cursor moved, so the column `j`/`k` aim for has to follow
            // it. Insert advances the sticky column with every character
            // typed; leaving it stale here lands the next `j` one column to
            // the right of where the cursor visibly is.
            self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
        }
    }

    /// Start a session at the caret, whose text ends up there `copies` times.
    fn open_session(&mut self, copies: usize, rows: bool, column: Option<usize>) {
        self.session = Some(InsertSession {
            start: self.cursor,
            copies,
            rows,
            column,
        });
    }

    /// The count no longer applies, nor does what it did to the column.
    fn drop_copies(&mut self) {
        if let Some(session) = &mut self.session {
            session.copies = 1;
            session.column = None;
        }
    }

    /// The caret moved from `before` without typing. As in vi that ends the
    /// count. The session starts again from here if nothing lay between its
    /// start and the caret, or if the caret left the row; otherwise what was
    /// typed still counts as entered.
    fn note_session_move(&mut self, before: usize) {
        let Some(InsertSession { start, .. }) = self.session else {
            return;
        };
        if self.cursor == before {
            return;
        }
        self.drop_copies();
        let row = |byte| self.buffer().byte_to_point(byte).row;
        if start == before || row(self.cursor) != row(start) {
            self.open_session(1, false, None);
        }
    }

    /// Put the caret where the host asked. Anywhere but `carried`, where the
    /// edits alone would have left it, `start..cursor` may hold text nobody
    /// typed, so a count must not copy it.
    fn place_session_cursor(&mut self, at: usize, carried: usize) {
        self.place_cursor(at);
        if self.cursor != carried {
            self.drop_copies();
        }
    }

    /// Open the undo group that spans a whole insert session.
    ///
    /// This is the coarser of the two granularities: the [`Edit`] stream still
    /// reports one edit per keystroke so highlighting keeps up, but the user gets
    /// one `u`.
    fn open_insert_group(&mut self) {
        if !self.insert_group {
            // Nested inside the current command's group, so the caret passed here
            // is never the one recorded — see `run`.
            let at = self.cursor;
            self.doc.history_mut().begin_group(Some(at));
            self.insert_group = true;
        }
    }

    fn close_insert_group(&mut self) {
        if self.insert_group {
            let at = self.cursor;
            self.doc.history_mut().end_group(Some(at));
            self.insert_group = false;
        }
    }

    // -- edits that need more than a span --------------------------------

    fn change_surround(&mut self, from: char, to: char, effects: &mut Vec<Effect>) {
        let Some((new_open, new_close, new_padding)) = surround_pair(to) else {
            effects.push(Effect::Bell);
            return;
        };
        let Some((open, close, open_width, close_width)) = self.surround_offsets(from) else {
            effects.push(Effect::Bell);
            return;
        };
        let old_padding = self.surround_has_padding(open, close, open_width);
        let close_start = if old_padding { close - 1 } else { close };
        let close_text = if new_padding {
            format!(" {new_close}")
        } else {
            new_close.to_string()
        };
        // Offsets belong to the original buffer. Editing the later delimiter
        // first keeps the opening edit from shifting the closing one.
        self.edit(close_start..close + close_width, &close_text, effects);

        let open_end = open + open_width + usize::from(old_padding);
        let open_text = if new_padding {
            format!("{new_open} ")
        } else {
            new_open.to_string()
        };
        self.edit(open..open_end, &open_text, effects);
        self.place_cursor(open);
    }

    fn delete_surround(&mut self, target: char, effects: &mut Vec<Effect>) {
        let Some((open, close, open_width, close_width)) = self.surround_offsets(target) else {
            effects.push(Effect::Bell);
            return;
        };
        // Open and close target spellings deliberately behave alike. Padding is
        // a property of the existing pair, not of the key used to name it.
        let padding = self.surround_has_padding(open, close, open_width);
        let close_start = if padding { close - 1 } else { close };
        self.edit(close_start..close + close_width, "", effects);
        let open_end = open + open_width + usize::from(padding);
        self.edit(open..open_end, "", effects);
        self.place_cursor(open);
    }

    fn surround_selection(&mut self, delimiter: char, effects: &mut Vec<Effect>) {
        let Some((open, close, padding)) = surround_pair(delimiter) else {
            effects.push(Effect::Bell);
            return;
        };
        let Some(selection) = self.selection() else {
            effects.push(Effect::Bell);
            return;
        };
        self.remember_visual_selection();
        // A linewise selection puts its delimiters on rows of their own, as
        // surround.vim does. Wrapping the raw span instead would leave the
        // closing delimiter prefixed to the row *after* the selection, since a
        // linewise span carries the trailing newline. Padding is meaningless
        // once each delimiter owns a row, so `S(` and `S)` agree here.
        let home = if self.mode == Mode::Visual(VisualKind::Line) {
            let anchor = self.anchor.unwrap_or(self.cursor);
            let buf = self.buffer();
            let first = buf.byte_to_point(anchor.min(self.cursor)).row;
            let last = buf.byte_to_point(anchor.max(self.cursor)).row;
            let start = buf.row_range(first).start;
            let end = buf.row_content_range(last).end;
            self.edit(end..end, &format!("\n{close}"), effects);
            self.edit(start..start, &format!("{open}\n"), effects);
            start
        } else {
            let close_text = if padding {
                format!(" {close}")
            } else {
                close.to_string()
            };
            self.edit(selection.end..selection.end, &close_text, effects);
            let open_text = if padding {
                format!("{open} ")
            } else {
                open.to_string()
            };
            self.edit(selection.start..selection.start, &open_text, effects);
            selection.start
        };
        self.leave_visual(false, effects);
        self.place_cursor(home);
    }

    fn surround_offsets(&self, target: char) -> Option<(usize, usize, usize, usize)> {
        let object = self.keymap.object(Key::char(target))?;
        let (open_width, close_width) = match object {
            crate::TextObject::Delimited { open, close } => (open.len_utf8(), close.len_utf8()),
            crate::TextObject::Quoted(quote) => (quote.len_utf8(), quote.len_utf8()),
            crate::TextObject::Word { .. } | crate::TextObject::Paragraph => return None,
        };
        let (open, close) = motion::delimiters(self.buffer(), self.cursor, object)?;
        Some((open, close, open_width, close_width))
    }

    fn surround_has_padding(&self, open: usize, close: usize, open_width: usize) -> bool {
        let inner_start = open + open_width;
        // Remove one space from each edge only when both exist. Requiring two
        // distinct bytes avoids treating the sole payload of `( )` twice.
        inner_start < close.saturating_sub(1)
            && self.buffer().byte(inner_start) == b' '
            && self.buffer().byte(close - 1) == b' '
    }

    fn join_rows(&mut self, rows: usize, effects: &mut Vec<Effect>) {
        for _ in 1..rows.max(2) {
            let row = self.cursor_point().row;
            if row + 1 >= self.buffer().len_rows() {
                effects.push(Effect::Bell);
                return;
            }
            let end = self.buffer().row_content_range(row).end;
            let next = self.buffer().row_range(row + 1);
            let next_text = self.buffer().text_in(next.clone());
            let trimmed = next_text.trim_start();
            let leading = next_text.len() - trimmed.len();
            // A single space replaces the newline and the next row's indent.
            let separator = if trimmed.is_empty() || end == self.buffer().row_range(row).start {
                ""
            } else {
                " "
            };
            self.edit(end..next.start + leading, separator, effects);
            self.cursor = end;
        }
        self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
    }

    /// Visual `J`: every selected row is joined onto the first, and the
    /// selection is spent.
    ///
    /// A selection that never leaves one row still joins it with the row below,
    /// so `VJ` means what `J` means. The count is deliberately ignored: the
    /// selection already says how many rows this is about.
    fn join_selection(&mut self, effects: &mut Vec<Effect>) {
        let Some(anchor) = self.anchor else {
            effects.push(Effect::Bell);
            return;
        };
        let buf = self.buffer();
        let first = buf.byte_to_point(anchor.min(self.cursor)).row;
        let last = buf.byte_to_point(anchor.max(self.cursor)).row;
        self.remember_visual_selection();
        // Join from the top of the selection downwards: `join_rows` works from
        // wherever the caret sits, and in visual mode that is either end.
        self.cursor = self.buffer().row_range(first).start;
        self.join_rows((last - first + 1).max(2), effects);
        self.leave_visual(false, effects);
    }

    fn put(&mut self, before: bool, repeat: usize, effects: &mut Vec<Effect>) {
        let size = self.register.text.len();
        if size == 0 {
            effects.push(Effect::Bell);
            return;
        }
        if !self.may_run(size, repeat) {
            self.refuse(effects);
            return;
        }
        let text = self.register.text.repeat(repeat);
        if self.register.linewise {
            let row = self.cursor_point().row;
            let rows = self.buffer().row_range(row);
            // Ensure the pasted block is newline-terminated so rows stay whole.
            let text = if text.ends_with('\n') {
                text
            } else {
                format!("{text}\n")
            };
            // A file that does not end in a newline has no row break to paste
            // after, so putting below its final row has to supply one — and give
            // up its own trailing newline in exchange, so the file ends as it
            // began.
            let last_byte = self.buffer().len_bytes();
            let break_first = !before
                && rows.end == last_byte
                && last_byte > 0
                && self.buffer().byte(last_byte - 1) != b'\n';
            let (at, text) = if before {
                (rows.start, text)
            } else if break_first {
                (
                    rows.end,
                    format!("\n{}", text.strip_suffix('\n').unwrap_or(&text)),
                )
            } else {
                (rows.end, text)
            };
            self.edit(at..at, &text, effects);
            // The pasted rows start after the break this had to open.
            let home = if break_first { at + 1 } else { at };
            self.cursor = self.step(home, Motion::FirstNonBlank, 1, Bound::OnChar);
        } else {
            let at = if before {
                self.cursor
            } else {
                self.step(self.cursor, Motion::Right, 1, Bound::PastEnd)
            };
            self.edit(at..at, &text, effects);
            self.cursor = motion::clamp(self.buffer(), at + text.len() - 1, Bound::OnChar);
        }
        self.sticky = motion::grapheme_col(self.buffer(), self.cursor);
    }

    // -- replay ----------------------------------------------------------

    fn replay(&mut self, script: &[Key], times: usize) -> Vec<Effect> {
        let mut effects = Vec::new();
        let cost = script.len().saturating_mul(REPLAYED_KEY_COST);
        if self.replay_depth >= MAX_REPLAY_DEPTH || !self.may_run(cost, times) {
            self.refuse(&mut effects);
            return effects;
        }
        self.replay_depth += 1;
        for _ in 0..times {
            for key in script {
                effects.extend(self.handle_key(*key));
            }
        }
        self.replay_depth -= 1;
        // A replayed command's refusal is its own, not that of the replay.
        self.refused = false;
        effects
    }

    /// Track what `.` should replay.
    ///
    /// Commands that enter insert mode open a *session*: keys accumulate until the
    /// mode ends, so `.` after `ciwfoo<Esc>` replays the typed text too. One-shot
    /// changes record immediately.
    fn note_change(&mut self, command: &Command, consumed: &[Key]) {
        // A visual operator is only half of what happened: replaying a bare `>`
        // would leave an operator pending for whatever gets typed next. The keys
        // that opened and shaped the selection go in front of it, so `Vj>` repeats
        // as `Vj>` — the same two rows, from wherever the caret now is.
        let mut script = match command {
            Command::Operate {
                target: Target::Selection,
                ..
            }
            | Command::SurroundSelection(_)
            | Command::JoinSelection => core::mem::take(&mut self.visual_keys),
            _ => Vec::new(),
        };
        // Where the operator starts, so visual `.` can replay that half alone.
        let edit = script.len();
        script.extend_from_slice(consumed);

        match command {
            Command::EnterInsert(_)
            | Command::EnterReplace
            | Command::Operate {
                operator: Operator::Change,
                ..
            } => {
                self.change_keys = Some(script);
                self.change_edit = edit;
            }
            Command::EnterNormal | Command::AbortInsert => {
                if let Some(script) = self.change_keys.take() {
                    self.last_change = script;
                    self.last_change_edit = self.change_edit;
                }
            }
            // One-shot changes record immediately — but only outside a session,
            // whose keys are already accumulating.
            Command::Operate {
                operator:
                    Operator::Delete
                    | Operator::Lower
                    | Operator::Upper
                    | Operator::SwapCase
                    | Operator::ShiftRight
                    | Operator::ShiftLeft,
                ..
            }
            | Command::DeleteChar { .. }
            | Command::ReplaceChar(_)
            | Command::ChangeSurround { .. }
            | Command::DeleteSurround(_)
            | Command::SurroundSelection(_)
            | Command::JoinRows
            | Command::JoinSelection
            | Command::Put { .. }
            | Command::SwapCase
                if self.change_keys.is_none() =>
            {
                self.last_change = script;
                self.last_change_edit = edit;
            }
            _ => {}
        }
    }
}

/// The delimiters and padding convention selected by a surround key.
const fn surround_pair(delimiter: char) -> Option<(char, char, bool)> {
    match delimiter {
        '(' => Some(('(', ')', true)),
        '[' => Some(('[', ']', true)),
        '{' => Some(('{', '}', true)),
        '<' => Some(('<', '>', true)),
        ')' => Some(('(', ')', false)),
        ']' => Some(('[', ']', false)),
        '}' => Some(('{', '}', false)),
        '>' => Some(('<', '>', false)),
        quote @ ('"' | '\'' | '`') => Some((quote, quote, false)),
        _ => None,
    }
}

/// Motions that cross enough of the buffer to deserve a return point.
const fn pushes_jump(motion: &Motion) -> bool {
    matches!(
        motion,
        Motion::GotoRow
            | Motion::GotoFirstRow
            | Motion::Paragraph { .. }
            | Motion::MatchPair
            | Motion::ScreenTop
            | Motion::ScreenMiddle
            | Motion::ScreenBottom
            | Motion::ToOffset { .. }
            | Motion::Search { .. }
            | Motion::RepeatSearch { .. }
    )
}

const fn mark_index(name: char) -> Option<usize> {
    if name.is_ascii_lowercase() {
        Some((name as u8 - b'a') as usize)
    } else {
        match name {
            '<' => Some(26),
            '>' => Some(27),
            '[' => Some(28),
            ']' => Some(29),
            '^' => Some(30),
            _ => None,
        }
    }
}

/// Apply a case-changing operator to a stretch of text.
///
/// Lowering and raising go through `char::to_lowercase`/`to_uppercase`, which are
/// one-to-many — `ß` uppercases to `SS` — so the result can be longer than the
/// input. Swapping stays one-to-one, since there is no sensible reverse of that.
fn recase(text: &str, operator: Operator) -> String {
    match operator {
        Operator::Lower => text.chars().flat_map(char::to_lowercase).collect(),
        Operator::Upper => text.chars().flat_map(char::to_uppercase).collect(),
        Operator::SwapCase => text.chars().map(swap_case).collect(),
        Operator::Delete
        | Operator::Change
        | Operator::Yank
        | Operator::ShiftRight
        | Operator::ShiftLeft => unreachable!("recase only receives case operators"),
    }
}

fn swap_case(ch: char) -> char {
    if ch.is_uppercase() {
        ch.to_lowercase().next().unwrap_or(ch)
    } else if ch.is_lowercase() {
        ch.to_uppercase().next().unwrap_or(ch)
    } else {
        ch
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
        for _ in 0..=MAX_JUMPS {
            editor.jump_to(usize::MAX);
        }
        assert_eq!(editor.cursor(), 1);
        assert_eq!(editor.jumps().len(), MAX_JUMPS);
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
