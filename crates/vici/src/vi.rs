//! vi, as an input interpreter: `(state, Key) -> (state, Vec<Effect>)`.
//!
//! [`Vi`] owns vi's state: the mode, the pending parser, the register, marks,
//! macros and what `.` replays. It drives a [`Surface`], which owns the
//! document, the caret, the selection's anchor and the jump list.
//!
//! # Why the reducer shape earns its keep
//!
//! Because a keystroke is the unit of input and [`Resolution`] hands back the keys
//! it consumed, three features collapse into one mechanism:
//!
//! - **dot-repeat** stores the keys of the last change and re-feeds them,
//! - **macros** store the keys between `q{reg}` and `q` and re-feed them,
//! - **tests** are keystroke scripts, which is why every test reads like
//!   something you would actually type.
//!
//! Replaying keys rather than re-executing commands is what makes `.` correct for
//! `ciwfoo<Esc>` without any special handling of the typed text.

use std::collections::BTreeMap;
use std::ops::Range;

use crate::buffer::Buffer;
use crate::command::{Command, InsertAt, Mode, Motion, Operator, Scroll, Target, VisualKind};
use crate::edit::{Edit, Point, TextEdit};
use crate::editor::Effect;
use crate::ex::{self, Address, Substitute, Substituted, Template};
use crate::history::{Checkpoint, GroupToken, HistoryStep};
use crate::input::{HostEdit, HostView, Input, Status};
use crate::input_key::InputKey;
use crate::key::{Key, KeyCode, Mods};
use crate::keymap::{Keymap, Layer, Walk};
use crate::motion::{self, Bound, Find, STICKY_END, Span};
use crate::pending::{Pending, Resolution};
use crate::search;
use crate::surface::{ApplyOptions, EditBatch, RowIndent, Surface, row_shift};

/// How deep `.` and `@` may nest before the editor refuses, so a macro that plays
/// itself terminates instead of overflowing the stack.
const MAX_REPLAY_DEPTH: usize = 64;

#[cfg(test)]
thread_local! {
    /// Fault injection for tests: the `n`th edit from now panics once applied,
    /// standing in for any bug that unwinds out of a command. Zero is off.
    pub(crate) static PANIC_AFTER_EDIT: core::cell::Cell<usize> = const { core::cell::Cell::new(0) };
}
/// What one keystroke may repeat, in bytes of text. Past it, the command that
/// would repeat more does nothing and rings the bell.
///
/// A count, or a macro that plays itself, can ask for more text than there is
/// memory. Refusing beats making as many copies as fit, because nobody asked for
/// that number either. The size is what the JavaScript side can hold in well
/// under a gigabyte when the text is all line breaks, and both sides must agree.
pub(crate) const MAX_REPEATED: usize = 16 << 20;
/// What replaying one key costs of [`MAX_REPEATED`]. An undo entry and an effect
/// take far more room than the character they insert.
const REPLAYED_KEY_COST: usize = 128;
/// Automatic marks occupy the slots after the lowercase user marks.
const AUTO_MARKS: [char; 5] = ['<', '>', '[', ']', '^'];
const MARK_COUNT: usize = 26 + AUTO_MARKS.len();

/// The unnamed register.
///
/// `linewise` decides whether `p` pastes onto a new row or inline — the same text
/// behaves differently depending on how it was yanked.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Register {
    pub text: String,
    pub linewise: bool,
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

/// Visual selection geometry recorded when a change ran on a selection built
/// with `gv`, so `.` repeats the same shape rather than re-reading the mutated
/// `last_visual`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct VisualShape {
    kind: VisualKind,
    rows: usize,
    cols: usize,
}

/// How the current visual selection was built: from explicit keys (replayed as
/// keys by `.`), through `gv`, or synthesized by a shaped dot replay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VisualOrigin {
    Keys,
    Reselected,
    Repeated,
}

/// What `.` repeats.
#[derive(Debug, Clone, Default)]
struct Change {
    /// The keys of the command, after those that shaped the selection it ran on.
    keys: Vec<Key>,
    /// Where the command begins in [`Self::keys`]. Zero without a selection.
    edit: usize,
    /// The selection's shape, when `gv` or a host made it and no keys did.
    shape: Option<VisualShape>,
}

#[derive(Clone, Copy)]
enum VisualEdit {
    Other,
    SplitLine,
    JoinLines,
}

/// vi's directed visual marks in row/byte-column coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct VisualMarks {
    anchor: Point,
    cursor: Point,
    linewise: bool,
}

/// The marks to save with the undo step the next change starts.
fn visual_checkpoint(visual: Option<VisualMarks>) -> Option<Checkpoint> {
    visual.map(Checkpoint::new)
}

/// Vim's rule for the area `gv` reselects after an undo or redo: the step
/// hands back the area saved with it and keeps the live one in its place, so
/// walking it again exchanges them back. A step that saved no area leaves the
/// live marks alone. A host reset clears the live marks; with nothing to
/// exchange, the step keeps its saved area for the next walk.
fn exchange_visual(
    slot: &mut Option<Checkpoint>,
    live: Option<VisualMarks>,
) -> Option<VisualMarks> {
    let saved = *slot.as_ref()?.get::<VisualMarks>()?;
    if let Some(live) = live {
        *slot = visual_checkpoint(Some(live));
    }
    Some(saved)
}

/// vi's state, and the interpreter that drives a [`Surface`] with it.
///
/// Driven through an [`crate::Editor`] only: [`crate::Editor::with`] and
/// [`crate::Editor::with_input`] install one, keeping its configuration and
/// none of its state about another document; see [`Input::attach`].
#[derive(Debug, Clone)]
pub struct Vi {
    keymap: Keymap,
    pending: Pending,
    mode: Mode,
    register: Register,
    /// Named and automatic positions, shifted with jumps through every edit.
    marks: [Option<usize>; MARK_COUNT],
    /// The previous visual selection (directed endpoints and kind), for `gv`.
    last_visual: Option<VisualMarks>,
    last_find: Option<Find>,
    last_search: Option<(String, bool)>,
    /// The last buffer-changing command, for `.`.
    last_change: Change,
    /// The change an open insert session is still adding keys to.
    change: Option<Change>,
    /// Keys that have shaped the current visual selection, for `.` to replay.
    visual_keys: Vec<Key>,
    /// Whether the current visual selection was entered or swapped via `gv`.
    visual_origin: VisualOrigin,
    recording: Option<(char, Vec<Key>)>,
    macros: BTreeMap<char, Vec<Key>>,
    replay_depth: usize,
    /// The command being run asked for more than [`MAX_REPEATED`] and did
    /// nothing, so `.` must not remember it either.
    refused: bool,
    /// What is left of [`MAX_REPEATED`] for the keystroke being handled.
    allowance: usize,
    /// The insert session's undo group: the id reported to hosts, and vi's
    /// begin of it, checked before every use.
    insert_group: Option<(u64, GroupToken)>,
    next_group_id: u64,
    /// `Some` exactly while in insert or replace mode.
    session: Option<InsertSession>,
    /// A host edit split the insert session's undo group, which reopens once
    /// the edit is applied.
    host_split: bool,
}

impl Default for Vi {
    fn default() -> Self {
        Self::new(Keymap::vim())
    }
}

impl Vi {
    #[must_use]
    pub fn new(keymap: Keymap) -> Self {
        Self {
            keymap,
            pending: Pending::new(),
            mode: Mode::Normal,
            register: Register::default(),
            marks: [None; MARK_COUNT],
            last_visual: None,
            last_find: None,
            last_search: None,
            last_change: Change::default(),
            change: None,
            visual_keys: Vec::new(),
            visual_origin: VisualOrigin::Keys,
            recording: None,
            macros: BTreeMap::new(),
            replay_depth: 0,
            refused: false,
            allowance: MAX_REPEATED,
            insert_group: None,
            next_group_id: 0,
            session: None,
            host_split: false,
        }
    }

    /// Feed one key in vi's spelling. Hosts that read keys losslessly go
    /// through [`Input::handle_input`] to retain supported modifiers.
    pub(crate) fn handle_key(&mut self, surface: &mut Surface, key: Key) -> Vec<Effect> {
        Cx::new(self, surface).handle_key(key)
    }

    // -- queries ---------------------------------------------------------

    #[must_use]
    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// The open insert undo group. A host edit that splits it starts a new one.
    #[must_use]
    pub(crate) fn undo_group_id(&self) -> Option<u64> {
        self.insert_group.map(|(id, _)| id)
    }

    /// While an insert group is open, return copies of the edits made since
    /// its begin that are still applied, in application order: this
    /// session's, from the command that entered Insert (such as the deletion
    /// from `cw`) on, including typing that undo took back and redo restored.
    /// A host group open around several sessions holds them all; only the
    /// current one's are returned.
    pub(crate) fn insert_group_edits<'a>(
        &self,
        surface: &'a Surface,
    ) -> impl Iterator<Item = Edit> + 'a {
        let history = surface.document().history();
        self.insert_group
            .into_iter()
            .flat_map(move |(_, token)| history.edits_since(token))
    }

    /// The offset remembered under a named or automatic mark name.
    #[must_use]
    pub fn mark(&self, name: char) -> Option<usize> {
        self.marks[mark_index(name)?]
    }

    /// The visual selection on `surface` as a byte range, inclusive of the
    /// character under the cursor — which is what makes `vd` delete what you
    /// can see.
    #[must_use]
    pub(crate) fn selection(&self, surface: &Surface) -> Option<Range<usize>> {
        let Mode::Visual(kind) = self.mode else {
            return None;
        };
        let anchor = surface.anchor?;
        Some(visual_range(surface, anchor, surface.cursor, kind))
    }

    /// Keys of a partially-typed command, for a `showcmd` indicator.
    #[must_use]
    pub fn pending_keys(&self) -> &[Key] {
        self.pending.keys()
    }

    /// The keys of a half-typed binding, without its count: `g` once `2g` is
    /// typed. Empty when the next key is something else, such as an operator's
    /// target, the character `f` looks for, or part of a search.
    #[must_use]
    pub fn pending_path(&self) -> &[Key] {
        self.pending.path()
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

    /// Have keys mean what `keymap` says. A half-typed binding it does not
    /// hold is dropped, with its count and operator: it would swallow the next
    /// key. Returns whether one was.
    pub fn set_keymap(&mut self, keymap: Keymap) -> bool {
        self.keymap = keymap;
        let binding = self.pending.binding();
        let layer = match self.pending.operator() {
            Some(_) => Layer::Operator,
            None => Layer::of(self.mode),
        };
        let dropped =
            !binding.is_empty() && !matches!(self.keymap.walk(layer, binding), Walk::Prefix);
        if dropped {
            self.pending.reset();
        }
        dropped
    }

    /// The register being recorded into, if any.
    #[must_use]
    pub fn recording(&self) -> Option<char> {
        self.recording.as_ref().map(|(register, _)| *register)
    }

    /// Keys `.` would replay.
    #[must_use]
    pub fn last_change(&self) -> &[Key] {
        &self.last_change.keys
    }

    /// [`crate::Editor::substitute`], on the surface it pairs with this vi.
    pub(crate) fn substitute(
        &mut self,
        surface: &mut Surface,
        line: &str,
    ) -> Option<Result<Substituted, String>> {
        let command = ex::parse(line)?;
        Some(command.and_then(|command| Cx::new(self, surface).substitute(&command)))
    }

    /// [`crate::Editor::select`], on the surface it pairs with this vi.
    pub(crate) fn select(
        &mut self,
        surface: &mut Surface,
        start: usize,
        end: usize,
    ) -> Vec<Effect> {
        let before = self.mode;
        Cx::new(self, surface).select(start, end);
        if self.mode == before {
            Vec::new()
        } else {
            vec![Effect::ModeChanged(self.mode)]
        }
    }

    /// Where the caret may sit: on a character in normal and visual mode,
    /// past the row's end while inserting.
    fn bound(&self) -> Bound {
        match self.mode {
            Mode::Insert | Mode::Replace => Bound::PastEnd,
            Mode::Normal | Mode::Visual(_) => Bound::OnChar,
        }
    }
}

impl Input for Vi {
    /// Read a reported key using vi's own key normalization.
    fn handle_input(&mut self, surface: &mut Surface, key: InputKey) -> Vec<Effect> {
        if key.mods.contains(Mods::META) {
            return Vec::new();
        }
        self.handle_key(surface, Key::new(key.code, key.mods))
    }

    fn status(&self) -> Status {
        Status::new(match self.mode {
            Mode::Normal => "normal",
            Mode::Insert => "insert",
            Mode::Replace => "replace",
            Mode::Visual(VisualKind::Char) => "visual",
            Mode::Visual(VisualKind::Line) => "visual-line",
        })
    }

    fn bound(&self) -> Bound {
        Vi::bound(self)
    }

    /// Everything vi knows about a document starts over: Normal mode, no
    /// pending keys, insert session, count, marks, remembered selection or
    /// undo group. What it keeps is configuration and text: the keymap, the
    /// register, recorded macros, the last find and search, and the patterns
    /// searched for.
    fn attach(&mut self, _view: &mut HostView<'_>) {
        self.pending.reset();
        *self = Vi {
            pending: core::mem::take(&mut self.pending),
            register: core::mem::take(&mut self.register),
            macros: core::mem::take(&mut self.macros),
            last_find: self.last_find.take(),
            last_search: self.last_search.take(),
            next_group_id: self.next_group_id,
            ..Vi::new(core::mem::take(&mut self.keymap))
        };
    }

    /// A batch that changes text gets its own undo step, so the typing before
    /// and after it undo separately, unless it asks to join the insert
    /// session. Splitting also ends a pending insert count (the `3` of
    /// `3ix`), whose copies could no longer undo along with the typing. A
    /// batch that changes nothing leaves the group open, so one undo still
    /// removes the typing on both sides of it.
    fn before_host_edit(&mut self, view: &mut HostView<'_>, batch: &EditBatch<'_>) {
        let mut cx = Cx::hooked(self, view);
        cx.vi.host_split =
            batch.changes_text() && cx.vi.insert_group.is_some() && !batch.join_insert();
        if batch.changes_text() {
            if cx.vi.host_split {
                cx.drop_copies();
                cx.close_insert_group();
            }
            cx.surface
                .note_checkpoint(|| visual_checkpoint(cx.vi.last_visual));
        }
    }

    /// Carry vi's positions through the edits, remember their extent as the
    /// last change's marks, and keep the session's text ending at the caret.
    /// Anywhere but `carried`, where the edits alone would have left the
    /// caret, the session's text may hold text nobody typed, so a count must
    /// not copy it. `.` and macros never see the edits.
    fn after_host_edit(&mut self, view: &mut HostView<'_>, edit: &HostEdit<'_>) {
        let mut cx = Cx::hooked(self, view);
        for applied in edit.edits {
            cx.shift_positions(applied);
        }
        cx.remember_edits(edit.edits);
        // A batch that neither changed text nor placed the caret left it
        // where the keys did, and the session's start with it: the start may
        // lie past the caret (Left over a combining mark), and `<C-u>` must
        // still reach it.
        if !edit.edits.is_empty() || edit.placed {
            cx.note_caret();
        }
        if edit.placed && cx.surface.cursor != edit.carried {
            cx.drop_copies();
        }
        if core::mem::take(&mut cx.vi.host_split) {
            cx.open_insert_group();
        }
    }

    /// An open insert session ends here: what it typed is the step before,
    /// and `.` still repeats the change before it. An active visual selection
    /// is captured as undo metadata for `gv` after undo, while keeping reset's
    /// existing caret and live-mark behavior.
    fn before_reset(&mut self, view: &mut HostView<'_>) {
        let mut cx = Cx::hooked(self, view);
        cx.close_insert_group();
        cx.vi.change = None;
        let visual = cx.active_visual().or(cx.vi.last_visual);
        cx.surface.note_checkpoint(|| visual_checkpoint(visual));
    }

    fn after_reset(&mut self, view: &mut HostView<'_>) {
        // Closed by `before_reset` when the editor calls both; closing here
        // too keeps Normal mode from holding an insert group open.
        Cx::hooked(self, view).close_insert_group();
        self.pending.reset();
        self.mode = Mode::Normal;
        self.marks = [None; MARK_COUNT];
        self.last_visual = None;
        self.visual_origin = VisualOrigin::Keys;
        self.session = None;
    }

    /// As in vi, a jump that moves the caret ends an insert count.
    fn on_jump(&mut self, view: &mut HostView<'_>, before: usize, _after: usize) {
        let mut cx = Cx::hooked(self, view);
        cx.note_caret();
        cx.note_session_move(before);
    }
}

/// vi's state and the surface it drives, borrowed together for one call.
struct Cx<'a> {
    vi: &'a mut Vi,
    surface: &'a mut Surface,
    /// A normal-mode dot is replaying keys, including any that enter Visual.
    dot_replay: bool,
    /// The running command's begin of its undo group, until an insert session
    /// takes it over; see [`Self::run`].
    command: Option<GroupToken>,
}

impl<'a> Cx<'a> {
    /// vi and the surface under one of its hooks; see [`HostView`].
    fn hooked(vi: &'a mut Vi, view: &'a mut HostView<'_>) -> Self {
        Cx::new(vi, view.surface_mut())
    }

    /// vi and `surface`, for one call. An insert group whose begin is no
    /// longer outstanding, because a host ended it, is forgotten; an insert
    /// session still running gets a new one.
    fn new(vi: &'a mut Vi, surface: &'a mut Surface) -> Self {
        let stale = vi
            .insert_group
            .is_some_and(|(_, token)| !surface.holds_group(token));
        let mut cx = Cx {
            vi,
            surface,
            dot_replay: false,
            command: None,
        };
        if stale {
            cx.vi.insert_group = None;
            if cx.vi.session.is_some() {
                cx.open_insert_group();
            }
        }
        cx
    }

    fn buffer(&self) -> &Buffer {
        self.surface.buffer()
    }

    fn cursor_point(&self) -> Point {
        self.buffer().byte_to_point(self.surface.cursor)
    }

    fn selection(&self) -> Option<Range<usize>> {
        self.vi.selection(self.surface)
    }

    /// Feed one key.
    fn handle_key(&mut self, key: Key) -> Vec<Effect> {
        // A bare `q` stops recording, so it must be caught before the parser can
        // treat it as "await a register". Recording is editor state, which is why
        // the parser cannot decide this.
        if self.vi.replay_depth == 0
            && self.vi.mode == Mode::Normal
            && self.vi.pending.is_idle()
            && key == Key::char('q')
            && let Some((register, script)) = self.vi.recording.take()
        {
            self.vi.macros.insert(register, script);
            return vec![Effect::RecordingStopped(register)];
        }

        // Record raw keys, not resolved commands. Replayed keys are excluded, so
        // `@a` inside a recording stores `@a` rather than its expansion.
        if self.vi.replay_depth == 0
            && let Some((_, script)) = &mut self.vi.recording
        {
            script.push(key);
        }
        if let Some(change) = &mut self.vi.change {
            change.keys.push(key);
        }

        if self.vi.replay_depth == 0 {
            self.vi.allowance = MAX_REPEATED;
        }

        match self.vi.pending.feed(key, self.vi.mode, &self.vi.keymap) {
            Resolution::Pending | Resolution::Cancelled { .. } => Vec::new(),
            Resolution::Rejected { .. } => vec![Effect::Bell],
            Resolution::Command {
                command,
                count,
                keys: consumed,
            } => {
                let was_visual = self.vi.mode.is_visual();
                let visual_shape =
                    if was_visual && self.vi.visual_origin == VisualOrigin::Reselected {
                        self.visual_shape()
                    } else {
                        None
                    };
                self.vi.refused = false;
                let effects = self.run(command.clone(), count);
                // What the host does is not the editor's to repeat, so its keys
                // are kept out of what `.` replays.
                if self.vi.refused || matches!(command, Command::Host(_)) {
                    return effects;
                }
                // Everything typed since the selection opened, so that `.` can
                // replay the shape and not just the operator. The operator's own
                // key is not among them: by the time it runs, visual mode is over.
                if self.vi.mode.is_visual() {
                    if !was_visual {
                        self.vi.visual_keys.clear();
                    }
                    self.vi.visual_keys.extend_from_slice(&consumed);
                }
                self.note_change(&command, &consumed, visual_shape);
                effects
            }
        }
    }

    // -- execution -------------------------------------------------------

    fn bound(&self) -> Bound {
        self.vi.bound()
    }

    fn set_mode(&mut self, mode: Mode, effects: &mut Vec<Effect>) {
        if self.vi.mode != mode {
            self.vi.mode = mode;
            self.surface.cursor = motion::clamp(self.buffer(), self.surface.cursor, self.bound());
            effects.push(Effect::ModeChanged(mode));
        }
    }

    /// Whether `times` copies of `size` bytes fit in what is left of
    /// [`MAX_REPEATED`], which they then use up. Everything that multiplies text
    /// or replays keys has to ask here before it does either.
    fn may_repeat(&mut self, size: usize, times: usize) -> bool {
        match self.vi.allowance.checked_sub(size.saturating_mul(times)) {
            Some(left) => {
                self.vi.allowance = left;
                true
            }
            None => false,
        }
    }

    /// Turn down a command that asked for too much, before it changed anything.
    fn refuse(&mut self, effects: &mut Vec<Effect>) {
        self.vi.refused = true;
        effects.push(Effect::Bell);
    }

    /// [`Self::may_repeat`] for a command whose count of one is no repetition: a
    /// `p` typed directly puts back what was yanked, however large. Inside a
    /// replay even one counts, or a macro could double a register without end.
    fn may_run(&mut self, size: usize, times: usize) -> bool {
        (times <= 1 && self.vi.replay_depth == 0) || self.may_repeat(size, times)
    }

    fn edit(&mut self, range: Range<usize>, text: &str, effects: &mut Vec<Effect>) {
        self.edit_with_visual(range, text, effects, VisualEdit::Other);
        #[cfg(test)]
        {
            let left = PANIC_AFTER_EDIT.get();
            PANIC_AFTER_EDIT.set(left.saturating_sub(1));
            assert!(left != 1, "injected after an edit");
        }
    }

    fn edit_with_visual(
        &mut self,
        range: Range<usize>,
        text: &str,
        effects: &mut Vec<Effect>,
        visual_edit: VisualEdit,
    ) {
        if range.is_empty() && text.is_empty() {
            return;
        }
        self.surface
            .note_checkpoint(|| visual_checkpoint(self.vi.last_visual));
        let edit = self.surface.replace(range, text);
        self.shift_positions_for(&edit, visual_edit);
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
        self.vi.register = Register { text, linewise };
        self.set_mark('[', range.start);
        self.set_mark(']', self.previous_grapheme(range.end));
    }

    /// Every command runs inside an undo group, bracketed by the caret on either
    /// side so undo and redo can put it back where the user was.
    ///
    /// Groups nest, so this is safe while an insert session's group is already
    /// open: the inner begin/end pair changes nothing and the session still
    /// collapses to one step. A command that enters insert hands its begin to
    /// the session, which ends it when the session closes, so the caret
    /// recorded is the one from before the command ran, which is what makes
    /// undoing an `o` land where you pressed it. An empty group is never
    /// pushed, so non-editing commands cost nothing.
    ///
    /// A macro runs commands inside this one, each with a begin of its own.
    ///
    /// The begin ends, and the outer command's is restored, even if the
    /// command panics, so a host that catches the panic is not left recording
    /// into a group nobody will close. A begin already handed to an insert
    /// session stays the session's either way.
    fn run(&mut self, command: Command, count: Option<usize>) -> Vec<Effect> {
        /// Puts the outer command's begin back when dropped, ending this
        /// command's own if no session took it.
        struct Restore<'r, 'a> {
            cx: &'r mut Cx<'a>,
            outer: Option<GroupToken>,
        }
        impl Drop for Restore<'_, '_> {
            fn drop(&mut self) {
                if let Some(mine) = core::mem::replace(&mut self.cx.command, self.outer.take()) {
                    self.cx
                        .surface
                        .end_group_at(mine, self.cx.surface.cursor, None);
                }
            }
        }
        let begun = self.surface.begin_group_at(self.surface.cursor, None);
        let outer = self.command.replace(begun);
        let restore = Restore { cx: self, outer };
        let effects = restore.cx.dispatch(command, count);
        restore.cx.remember_change(&effects);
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
                let Some((target, count)) = self.settle_search(target, count, &mut effects) else {
                    return effects;
                };
                let vertical = matches!(target, Motion::Up | Motion::Down);
                let column = self
                    .vi
                    .session
                    .and_then(|session| session.column)
                    .filter(|_| vertical);
                let bound = self.bound();
                match motion::resolve(
                    self.buffer(),
                    self.surface.cursor,
                    target.clone(),
                    count,
                    column.unwrap_or(self.surface.sticky),
                    self.vi.last_find,
                    self.vi
                        .last_search
                        .as_ref()
                        .map(|(pattern, backward)| (pattern.as_str(), *backward)),
                    self.surface.viewport,
                    bound,
                ) {
                    Some(landed) => {
                        let before = self.surface.cursor;
                        let row = |byte| self.buffer().byte_to_point(byte).row;
                        // With no row to go to the caret stays, even if it is
                        // not at the column aimed for.
                        let landed = if vertical && row(landed) == row(before) {
                            before
                        } else {
                            landed
                        };
                        if landed != before && pushes_jump(&target) {
                            self.surface.push_jump();
                        }
                        self.surface.cursor = landed;
                        self.note_session_move(before);
                        self.remember_find(&target);
                        if column.is_some() {
                            // Where that column led is the one to keep.
                            self.surface.sticky =
                                motion::grapheme_col(self.buffer(), self.surface.cursor);
                        } else {
                            self.update_sticky(&target);
                        }
                    }
                    None => self.motion_failed(&target, &mut effects),
                }
            }

            Command::Operate { operator, target } => {
                self.remember_target_find(&target);
                let (target, times) = match target {
                    Target::Motion(motion) => {
                        match self.settle_search(motion, count, &mut effects) {
                            Some((motion, times)) => (Target::Motion(motion), times),
                            None => return effects,
                        }
                    }
                    target => (target, count),
                };
                match self.span_of(operator, target.clone(), times) {
                    Some(span) => {
                        let amount = if self.vi.mode.is_visual() {
                            count.unwrap_or(1)
                        } else {
                            1
                        };
                        self.operate(operator, span, amount, &mut effects);
                    }
                    None => match &target {
                        Target::Motion(motion) => self.motion_failed(motion, &mut effects),
                        _ => effects.push(Effect::Bell),
                    },
                }
            }

            Command::SelectObject { scope, object } => {
                match motion::object_span(self.buffer(), self.surface.cursor, scope, object, repeat)
                {
                    Some(span) => {
                        let range = match span {
                            Span::Chars(range) => range,
                            Span::Lines(rows) => {
                                self.buffer().row_range(*rows.start()).start
                                    ..self.buffer().row_range(*rows.end()).end
                            }
                        };
                        self.surface.anchor = Some(range.start);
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
                if self.vi.mode == Mode::Visual(kind) {
                    self.leave_visual(true, &mut effects);
                } else {
                    if !self.vi.mode.is_visual() {
                        self.vi.visual_origin = VisualOrigin::Keys;
                    }
                    self.surface.anchor = Some(self.surface.cursor);
                    self.set_mode(Mode::Visual(kind), &mut effects);
                }
            }

            Command::ReselectVisual => {
                let Some(prev) = self.vi.last_visual else {
                    effects.push(Effect::Bell);
                    return effects;
                };
                if self.vi.mode.is_visual() {
                    self.remember_visual_selection();
                }
                let (anchor, cursor, kind) = self.visual_offsets(prev);
                self.vi.visual_origin = VisualOrigin::Reselected;
                self.surface.anchor = Some(anchor);
                self.surface.cursor = cursor;
                self.surface.sticky = motion::grapheme_col(self.buffer(), cursor);
                self.set_mode(Mode::Visual(kind), &mut effects);
            }

            Command::EnterNormal => self.leave_mode(true, &mut effects),

            // The interrupt stops the copies being made, not the count from
            // being part of the change: `.` and a macro still make them all.
            Command::AbortInsert => self.leave_mode(self.vi.replay_depth > 0, &mut effects),

            Command::DeleteChar { before } => {
                let range = if before {
                    let start = self.step(self.surface.cursor, Motion::Left, repeat, Bound::OnChar);
                    start..self.surface.cursor
                } else {
                    let end = self.step(self.surface.cursor, Motion::Right, repeat, Bound::PastEnd);
                    self.surface.cursor..end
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
                let end = self.step(self.surface.cursor, Motion::Right, repeat, Bound::PastEnd);
                if end == self.surface.cursor {
                    effects.push(Effect::Bell);
                } else if !self.may_repeat(ch.len_utf8(), repeat) {
                    self.refuse(&mut effects);
                } else {
                    let replacement: String = core::iter::repeat_n(ch, repeat).collect();
                    self.edit(self.surface.cursor..end, &replacement, &mut effects);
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
                let end = self.step(self.surface.cursor, Motion::Right, repeat, Bound::PastEnd);
                if end == self.surface.cursor {
                    effects.push(Effect::Bell);
                } else {
                    let swapped: String = self
                        .buffer()
                        .text_in(self.surface.cursor..end)
                        .chars()
                        .map(swap_case)
                        .collect();
                    self.edit(self.surface.cursor..end, &swapped, &mut effects);
                    self.place_cursor(end);
                }
            }

            Command::JoinRows => self.join_rows(repeat.max(2), &mut effects),

            Command::JoinSelection => self.join_selection(&mut effects),

            Command::Put { before } => self.put(before, repeat, &mut effects),

            Command::Undo => {
                let live = self.vi.last_visual;
                let mut saved = None;
                let step = self
                    .surface
                    .undo_step(|slot| saved = exchange_visual(slot, live));
                self.revert(&step, saved, &mut effects);
            }

            Command::Redo => {
                let live = self.vi.last_visual;
                let mut saved = None;
                let step = self
                    .surface
                    .redo_step(|slot| saved = exchange_visual(slot, live));
                self.revert(&step, saved, &mut effects);
            }

            Command::Repeat => {
                let Change {
                    keys: script,
                    edit: at,
                    shape,
                } = self.vi.last_change.clone();
                if self.vi.mode.is_visual() {
                    // In visual mode `.` repeats the *edit* against the selection
                    // in hand, so the keys that shaped the old one are dropped:
                    // `viwS)` then `viw.` surrounds the second word too. Reading
                    // through `get` rather than `script[at..]` keeps this sound
                    // without depending on the invariant that a recorded change
                    // always ends with the operator that closed it.
                    match script.get(at..) {
                        // A change with no selection behind it has no edit to
                        // lift out of it, and replaying the whole of `dw` here
                        // would leave a stray motion after the operator.
                        // One made on a selection that no keys shaped, as after
                        // `gv`, is all edit.
                        Some(edit) if !edit.is_empty() && (at > 0 || shape.is_some()) => {
                            // The selection is spent by the first application, so
                            // a count could only repeat the tail in normal mode
                            // afterwards — not what asking for it means.
                            effects.extend(self.replay(edit, 1, false));
                        }
                        _ => effects.push(Effect::Bell),
                    }
                } else if script.is_empty() {
                    effects.push(Effect::Bell);
                } else if let Some(shape) = shape {
                    match script.get(at..) {
                        Some(edit) if !edit.is_empty() => {
                            effects.extend(self.replay_shaped(shape, edit, repeat));
                        }
                        _ => effects.push(Effect::Bell),
                    }
                } else {
                    effects.extend(self.replay(&script, repeat, true));
                }
            }

            Command::RecordMacro(register) => {
                self.vi.recording = Some((register, Vec::new()));
                effects.push(Effect::RecordingStarted(register));
            }

            Command::PlayMacro(register) => match self.vi.macros.get(&register).cloned() {
                Some(script) => effects.extend(self.replay(&script, repeat, false)),
                None => effects.push(Effect::Bell),
            },

            Command::SetMark(name) => match mark_index(name) {
                Some(index) => self.vi.marks[index] = Some(self.surface.cursor),
                None => effects.push(Effect::Bell),
            },

            Command::JumpBack => self.jump_back(&mut effects),

            Command::JumpForward => self.jump_forward(&mut effects),

            Command::Scroll(scroll) => {
                if self.surface.viewport.height != 0 {
                    let (motion, rows) = match scroll {
                        Scroll::HalfPageDown => {
                            (Motion::Down, (self.surface.viewport.height / 2).max(1))
                        }
                        Scroll::HalfPageUp => {
                            (Motion::Up, (self.surface.viewport.height / 2).max(1))
                        }
                        // vi preserves two rows of overlap between full pages.
                        Scroll::PageDown => (
                            Motion::Down,
                            self.surface.viewport.height.saturating_sub(2).max(1),
                        ),
                        Scroll::PageUp => (
                            Motion::Up,
                            self.surface.viewport.height.saturating_sub(2).max(1),
                        ),
                        // These only ask the host to position its window; they do
                        // not move the caret.
                        Scroll::Center | Scroll::Top | Scroll::Bottom => {
                            effects.push(Effect::Scroll(scroll));
                            return effects;
                        }
                    };
                    let landed = self.step(self.surface.cursor, motion, rows, self.bound());
                    if landed != self.surface.cursor {
                        self.surface.push_jump();
                        self.surface.cursor = landed;
                    }
                }
                effects.push(Effect::Scroll(scroll));
            }
            Command::CommandPrompt => {
                let text = if self.vi.mode.is_visual() {
                    self.leave_visual(true, &mut effects);
                    "'<,'>"
                } else {
                    ""
                };
                effects.push(Effect::CommandPrompt { text });
            }

            Command::Host(id) => effects.push(Effect::Host { id, count }),

            Command::InsertText(ch) => {
                let text = ch.to_string();
                if self.vi.mode == Mode::Replace {
                    let end = self.step(self.surface.cursor, Motion::Right, 1, Bound::PastEnd);
                    self.edit(self.surface.cursor..end, &text, &mut effects);
                } else {
                    self.edit(
                        self.surface.cursor..self.surface.cursor,
                        &text,
                        &mut effects,
                    );
                }
                self.surface.cursor += text.len();
                self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor);
            }

            Command::InsertNewline => {
                self.edit_with_visual(
                    self.surface.cursor..self.surface.cursor,
                    "\n",
                    &mut effects,
                    VisualEdit::SplitLine,
                );
                self.surface.cursor += 1;
                self.surface.sticky = 0;
            }

            Command::DeleteBack => {
                let start = self.prev_position();
                if start == self.surface.cursor {
                    effects.push(Effect::Bell);
                } else {
                    self.edit(start..self.surface.cursor, "", &mut effects);
                    self.surface.cursor = start;
                    self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor);
                }
            }

            Command::DeleteWordBack => {
                let start = motion::resolve(
                    self.buffer(),
                    self.surface.cursor,
                    Motion::WordBackward { big: false },
                    None,
                    self.surface.sticky,
                    None,
                    None,
                    self.surface.viewport,
                    Bound::PastEnd,
                )
                .unwrap_or(self.surface.cursor);
                if start >= self.surface.cursor {
                    effects.push(Effect::Bell);
                } else {
                    self.edit(start..self.surface.cursor, "", &mut effects);
                    self.surface.cursor = start;
                    self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor);
                }
            }

            Command::DeleteLineBack => {
                let point = self.cursor_point();
                let start = if point.col == 0 {
                    self.prev_position()
                } else {
                    let row_start = self.buffer().row_range(point.row).start;
                    match self.vi.session {
                        Some(InsertSession { start, .. })
                            if start >= row_start && start < self.surface.cursor =>
                        {
                            start
                        }
                        // Nothing entered on this row, so all of it goes.
                        _ => row_start,
                    }
                };
                if start == self.surface.cursor {
                    effects.push(Effect::Bell);
                } else {
                    self.edit(start..self.surface.cursor, "", &mut effects);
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
            self.surface.sticky,
            self.vi.last_find,
            self.vi
                .last_search
                .as_ref()
                .map(|(pattern, backward)| (pattern.as_str(), *backward)),
            self.surface.viewport,
            bound,
        )
        .unwrap_or(at)
    }

    /// One position back, crossing a row boundary if need be — which plain `h`
    /// deliberately will not do.
    fn prev_position(&self) -> usize {
        let point = self.cursor_point();
        if point.col > 0 {
            return self.step(self.surface.cursor, Motion::Left, 1, Bound::PastEnd);
        }
        if point.row == 0 {
            return self.surface.cursor;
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
            let left = self.step(byte, Motion::Left, 1, Bound::PastEnd);
            // An edit can end inside a grapheme, as `s/e/a/` before a combining
            // mark does. That grapheme is then the last one changed.
            let right = self.step(left, Motion::Right, 1, Bound::PastEnd);
            if right < byte { right } else { left }
        }
    }

    fn set_mark(&mut self, name: char, offset: usize) {
        if let Some(index) = mark_index(name) {
            self.vi.marks[index] = Some(offset);
        }
    }

    /// Remember the outer extent of every edit emitted by one command.
    fn remember_change(&mut self, effects: &[Effect]) {
        let edits: Vec<Edit> = effects
            .iter()
            .filter_map(|effect| match effect {
                Effect::Edit(edit) => Some(*edit),
                _ => None,
            })
            .collect();
        self.remember_edits(&edits);
    }

    /// [`Self::remember_change`] for edits in the order applied.
    fn remember_edits(&mut self, edits: &[Edit]) {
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

    fn active_visual(&self) -> Option<VisualMarks> {
        let Mode::Visual(kind) = self.vi.mode else {
            return None;
        };
        let buf = self.buffer();
        Some(VisualMarks {
            anchor: buf.byte_to_point(self.surface.anchor?),
            cursor: buf.byte_to_point(self.surface.cursor),
            linewise: kind == VisualKind::Line,
        })
    }

    fn visual_offsets(&self, visual: VisualMarks) -> (usize, usize, VisualKind) {
        let buf = self.buffer();
        let at = |point| motion::clamp(buf, buf.point_to_byte(point), Bound::OnChar);
        let kind = if visual.linewise {
            VisualKind::Line
        } else {
            VisualKind::Char
        };
        (at(visual.anchor), at(visual.cursor), kind)
    }

    /// Capture visual marks before leaving Visual mode or changing its text.
    fn remember_visual_selection(&mut self) {
        if let Some(visual) = self.active_visual() {
            // Dot supplies its own selection geometry. It does not replace
            // the area Vim remembers for gv and history.
            if !self.dot_replay && self.vi.visual_origin != VisualOrigin::Repeated {
                self.vi.last_visual = Some(visual);
            }
            self.set_visual_marks(visual);
        }
    }

    fn set_visual_marks(&mut self, visual: VisualMarks) {
        let (anchor, cursor, kind) = self.visual_offsets(visual);
        let (lo, hi) = (anchor.min(cursor), anchor.max(cursor));
        let (start, end) = match kind {
            VisualKind::Char => (lo, hi),
            VisualKind::Line => {
                let buf = self.buffer();
                let first = buf.byte_to_point(lo).row;
                let last = buf.byte_to_point(hi).row;
                let start = buf.row_range(first).start;
                let last_row = buf.row_range(last);
                let end = self.previous_grapheme(last_row.end).max(last_row.start);
                (start, end)
            }
        };
        self.set_mark('<', start);
        self.set_mark('>', end);
    }

    /// The operator semantics `;` or `,` inherits from the remembered find.
    ///
    /// Any other motion is already concrete and passes through. Without this,
    /// [`Motion::is_inclusive`] has no direction to answer from and falls back to
    /// exclusive, which silently costs `d;` a character.
    fn motion_semantics(&self, motion: &Motion) -> (bool, bool) {
        match (motion, self.vi.last_find) {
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
                    *self.surface.jumps().last()?
                } else {
                    self.vi.mark(name)?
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
            self.vi.last_find = Some(*find);
        }
    }

    fn remember_target_find(&mut self, target: &Target) {
        if let Target::Motion(motion) = target {
            self.remember_find(motion);
        }
    }

    /// Settle what a search looks for, and the count it runs with, before
    /// anything runs: an empty pattern is the last one, `*` looks for the word
    /// at the cursor, and what is looked for becomes the last search, even when
    /// nothing matches it. Any other motion passes through. `None`, with the
    /// command refused so `.` does not keep it, when there is nothing to look
    /// for or the pattern is not valid.
    fn settle_search(
        &mut self,
        motion: Motion,
        mut count: Option<usize>,
        effects: &mut Vec<Effect>,
    ) -> Option<(Motion, Option<usize>)> {
        let settled = match motion {
            Motion::Search { pattern, backward } if pattern.is_empty() => self
                .vi
                .last_search
                .as_ref()
                .map(|(last, _)| (last.clone(), backward))
                .ok_or_else(|| "no previous search".to_owned()),
            Motion::Search { pattern, backward } => {
                self.vi.pending.remember_search(&pattern);
                search::compile(&pattern, None).map(|_| (pattern, backward))
            }
            Motion::SearchWord { backward, whole } => {
                let from = self.surface.cursor;
                match motion::word_to_search(self.buffer(), from) {
                    Some(word) => {
                        // Looking from inside or before the word would find
                        // that word first.
                        if (backward && word.start < from) || (!backward && word.start > from) {
                            count = Some(count.unwrap_or(1).saturating_add(1));
                        }
                        let pattern = search::literal(&self.buffer().text_in(word), whole);
                        self.vi.pending.remember_search(&pattern);
                        Ok((pattern, backward))
                    }
                    None => Err("no word at the cursor".to_owned()),
                }
            }
            other => return Some((other, count)),
        };
        match settled {
            Ok((pattern, backward)) => {
                self.vi.last_search = Some((pattern.clone(), backward));
                Some((Motion::Search { pattern, backward }, count))
            }
            Err(message) => {
                effects.push(Effect::SearchFailed(message));
                self.refuse(effects);
                None
            }
        }
    }

    /// Say why a search went nowhere. Any other motion only rings the bell.
    fn motion_failed(&self, motion: &Motion, effects: &mut Vec<Effect>) {
        if matches!(motion, Motion::Search { .. } | Motion::RepeatSearch { .. }) {
            effects.push(Effect::SearchFailed(match &self.vi.last_search {
                Some((pattern, _)) => format!("no match: {pattern}"),
                None => "no previous search".to_owned(),
            }));
        }
        effects.push(Effect::Bell);
    }

    // -- `:s` ------------------------------------------------------------

    fn substitute(&mut self, command: &Substitute) -> Result<Substituted, String> {
        if self.vi.mode != Mode::Normal || !self.vi.pending.is_idle() {
            return Err("a substitution runs in normal mode".to_owned());
        }
        let first = self.address_row(command.first)?;
        let last = self.address_row(command.last)?;
        if last < first {
            return Err("the range is backwards".to_owned());
        }
        let (pattern, backward) = match &self.vi.last_search {
            Some((pattern, backward)) if command.pattern.is_empty() => (pattern.clone(), *backward),
            None if command.pattern.is_empty() => return Err("no previous search".to_owned()),
            last => (
                command.pattern.clone(),
                last.as_ref().is_some_and(|(_, backward)| *backward),
            ),
        };
        self.vi.pending.remember_search(&pattern);
        let regex = search::compile(&pattern, command.ignore_case)?;
        let template = Template::parse(&command.replacement, &regex)?;
        self.vi.last_search = Some((pattern.clone(), backward));

        let (mut edits, mut count, mut rows) = (Vec::new(), 0, 0);
        for row in first..=last {
            let range = self.buffer().row_content_range(row);
            let text = self.buffer().text_in(range.clone());
            let before = edits.len();
            let (mut replaced, mut copied) = (String::new(), 0);
            let limit = if command.every { usize::MAX } else { 1 };
            for found in regex.captures_iter(&text).take(limit) {
                let whole = found.get_match();
                let new = template.expand(&found);
                replaced.push_str(&text[copied..whole.start()]);
                replaced.push_str(&new);
                copied = whole.end();
                edits.push(TextEdit::new(
                    range.start + whole.start()..range.start + whole.end(),
                    new,
                ));
            }
            count += edits.len() - before;
            rows += usize::from(edits.len() > before);
            replaced.push_str(&text[copied..]);
            // Edits can cancel out: `aaaa` with `aaa` and `a` both made `aa`.
            if replaced == text {
                edits.truncate(before);
            }
        }
        if count == 0 {
            return Err(format!("no match: {pattern}"));
        }
        let batch = self
            .surface
            .prepare(&edits, ApplyOptions::default())
            .map_err(|error| error.to_string())?;
        let effects = self.apply_substitution(&batch);
        Ok(Substituted {
            effects,
            count,
            rows,
        })
    }

    /// Apply `batch` as one undo step that leaves the caret on the last row
    /// changed. The caret is placed before the step closes, so redo returns
    /// there too.
    fn apply_substitution(&mut self, batch: &EditBatch<'_>) -> Vec<Effect> {
        if !batch.changes_text() {
            return Vec::new();
        }
        let caret = self.surface.cursor;
        let group = self.surface.begin_group_at(caret, None);
        self.surface
            .note_checkpoint(|| visual_checkpoint(self.vi.last_visual));
        // Before the edits, which then carry it like any other jump.
        self.surface.push_jump();
        let (applied, _) = self.surface.apply_batch(batch, caret);
        for edit in &applied {
            self.shift_positions(edit);
        }
        self.remember_edits(&applied);
        // Applied last to first, so the first is the lowest in the text.
        let mut end = applied[0].new_end_byte;
        for edit in &applied[1..] {
            end = edit.shift(end);
        }
        let row = self.buffer().byte_to_point(end).row;
        self.place_cursor(motion::first_non_blank(self.buffer(), row));
        self.surface.end_group_at(group, self.surface.cursor, None);
        applied.into_iter().map(Effect::Edit).collect()
    }

    fn address_row(&self, address: Address) -> Result<usize, String> {
        let last = self.buffer().len_rows() - 1;
        // The remembered selection, not the marks: its rows move with their
        // text when a row is opened above it, and a dot repeat keeps it.
        let visual = || {
            let visual = self.vi.last_visual.ok_or("nothing has been selected")?;
            let (one, two) = (visual.anchor.row.min(last), visual.cursor.row.min(last));
            Ok::<_, String>((one.min(two), one.max(two)))
        };
        match address {
            Address::Row(row) => row
                .and_then(|row| row.checked_sub(1))
                .filter(|&row| row <= last)
                .ok_or_else(|| "the range is outside the text".to_owned()),
            Address::Current => Ok(self.cursor_point().row),
            Address::Last => Ok(last),
            Address::VisualFirst => Ok(visual()?.0),
            Address::VisualLast => Ok(visual()?.1),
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
        self.surface.place(byte, self.bound());
        self.note_caret();
    }

    /// `Editor::select`, on the surface it pairs with this vi.
    fn select(&mut self, start: usize, end: usize) {
        self.end_for_host();
        self.surface.push_jump();
        let len = self.buffer().len_bytes();
        let (low, high) = (start.min(end).min(len), start.max(end).min(len));
        let from = self.first_character(low);
        let last = self.previous_grapheme(high).max(from);
        // Compared with `low` too, which `from` can be before: an empty range
        // inside a character selects nothing.
        if low < high && self.has_character(from, high) {
            let (anchor, caret) = if start <= end {
                (from, last)
            } else {
                (last, from)
            };
            self.vi.mode = Mode::Visual(VisualKind::Char);
            self.surface
                .place_selection(Some(anchor), caret, Bound::OnChar, false);
            // No keys made it, so `.` repeats its shape, as after `gv`.
            self.vi.visual_origin = VisualOrigin::Reselected;
            self.vi.visual_keys.clear();
        } else {
            self.place_cursor(low);
        }
    }

    /// The first character a range from `byte` takes in, or the empty row it is
    /// on. The end of a row's text isn't one, so from there it is the next
    /// row's.
    fn first_character(&self, byte: usize) -> usize {
        let buffer = self.buffer();
        let at = motion::clamp(buffer, byte, Bound::PastEnd);
        let point = buffer.byte_to_point(at);
        if (point.col == 0 && at == byte) || !self.ends_row(at) {
            at
        } else if point.row + 1 < buffer.len_rows() {
            buffer.row_range(point.row + 1).start
        } else {
            buffer.len_bytes()
        }
    }

    /// Whether anything but the ends of rows is between `from` and `to`.
    fn has_character(&self, from: usize, to: usize) -> bool {
        let buffer = self.buffer();
        let mut at = from;
        while at < to && self.ends_row(at) {
            let next = buffer.byte_to_point(at).row + 1;
            if next == buffer.len_rows() {
                return false;
            }
            at = buffer.row_range(next).start;
        }
        at < to
    }

    /// Whether the text of `byte`'s row ends there.
    fn ends_row(&self, byte: usize) -> bool {
        let row = self.buffer().byte_to_point(byte).row;
        byte == self.buffer().row_content_range(row).end
    }

    /// Go to normal mode for a host, dropping keys half typed. An insert
    /// session ends as with `<Esc>`, but makes no more copies of a count: the
    /// host's offsets are into the text as it is.
    fn end_for_host(&mut self) {
        self.vi.pending.reset();
        self.leave_mode(false, &mut Vec::new());
        if let Some(change) = &mut self.vi.change {
            change.keys.push(Key::new(KeyCode::Esc, Mods::NONE));
        }
        self.note_change(&Command::EnterNormal, &[], None);
    }

    /// The caret was placed: `start..cursor` must stay a range.
    fn note_caret(&mut self) {
        if let Some(session) = &mut self.vi.session {
            session.start = session.start.min(self.surface.cursor);
        }
    }

    fn update_sticky(&mut self, motion: &Motion) {
        match motion {
            // Vertical movement consumes the sticky column without changing it.
            Motion::Up | Motion::Down => {}
            // `$` sticks to row ends, so subsequent `j` stays at the end.
            Motion::LastColumn => self.surface.sticky = STICKY_END,
            _ => self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor),
        }
    }

    fn jump_back(&mut self, effects: &mut Vec<Effect>) {
        match self.surface.jump_back() {
            Some(offset) => self.place_cursor(offset),
            None => effects.push(Effect::Bell),
        }
    }

    /// Return towards the present, ringing at the newest position as
    /// [`Self::jump_back`] does at the oldest.
    fn jump_forward(&mut self, effects: &mut Vec<Effect>) {
        match self.surface.jump_forward() {
            Some(offset) => self.place_cursor(offset),
            None => effects.push(Effect::Bell),
        }
    }

    /// Shift the positions vi keeps through an applied edit. The surface has
    /// already carried its own: the jump list, and the anchor, which some
    /// commands (`X`, `p`, `r`) edit and stay in visual mode around.
    fn shift_positions(&mut self, edit: &Edit) {
        self.shift_positions_for(edit, VisualEdit::Other);
    }

    fn shift_positions_for(&mut self, edit: &Edit, visual_edit: VisualEdit) {
        for mark in self.vi.marks.iter_mut().flatten() {
            *mark = edit.shift(*mark);
        }
        if let Some(visual) = &mut self.vi.last_visual {
            shift_visual_point(&mut visual.anchor, edit, visual_edit);
            shift_visual_point(&mut visual.cursor, edit, visual_edit);
        }
        if let Some(session) = &mut self.vi.session {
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
    fn revert(
        &mut self,
        step: &HistoryStep,
        saved: Option<VisualMarks>,
        effects: &mut Vec<Effect>,
    ) {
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
        if let Some(visual) = saved.or(self.vi.last_visual) {
            self.vi.last_visual = Some(visual);
            self.set_visual_marks(visual);
        }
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
                    self.surface.cursor,
                    motion,
                    count,
                    self.surface.sticky,
                    self.vi.last_find,
                    self.vi
                        .last_search
                        .as_ref()
                        .map(|(pattern, backward)| (pattern.as_str(), *backward)),
                    self.surface.viewport,
                    bound,
                )?;
                if linewise {
                    let first = buf.byte_to_point(self.surface.cursor.min(landed)).row;
                    let last = buf.byte_to_point(self.surface.cursor.max(landed)).row;
                    Span::Lines(first..=last)
                } else {
                    let (start, mut end) = (
                        self.surface.cursor.min(landed),
                        self.surface.cursor.max(landed),
                    );
                    if inclusive {
                        end = motion::resolve(
                            buf,
                            end,
                            Motion::Right,
                            None,
                            0,
                            None,
                            None,
                            self.surface.viewport,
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
                motion::object_span(buf, self.surface.cursor, scope, object, count.unwrap_or(1))?
            }
            Target::Selection => match self.vi.mode {
                Mode::Visual(VisualKind::Char) => Span::Chars(self.selection()?),
                Mode::Visual(VisualKind::Line) => {
                    let anchor = self.surface.anchor?;
                    let first = buf.byte_to_point(anchor.min(self.surface.cursor)).row;
                    let last = buf.byte_to_point(anchor.max(self.surface.cursor)).row;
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
        let comment = match &span {
            Span::Lines(rows) if operator == Operator::Comment => self.comment_toggle(rows.clone()),
            _ => None,
        };
        let allowed = match (&comment, &span) {
            (Some(toggle), _) => self.may_repeat(toggle.text.len(), toggle.ranges.len()),
            (None, Span::Lines(rows)) => self.may_shift(rows.clone(), operator, amount),
            (None, Span::Chars(_)) => true,
        };
        if !allowed {
            self.refuse(effects);
            return;
        }
        let was_visual = self.vi.mode.is_visual();
        if was_visual {
            self.remember_visual_selection();
        }
        let span_is_empty = match &span {
            Span::Chars(range) => range.is_empty(),
            Span::Lines(_) => self.buffer().len_bytes() == 0,
        };
        let does_nothing = match operator {
            Operator::Change | Operator::ShiftRight | Operator::ShiftLeft => false,
            Operator::Comment => comment.is_none(),
            _ => span_is_empty,
        };
        if does_nothing {
            effects.push(Effect::Bell);
            // Still drop the selection: a no-op operator must not strand the
            // editor in visual mode, or the next keystroke is interpreted against
            // a selection the user thinks they have dismissed.
            if self.vi.mode.is_visual() {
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
                self.shift_rows(*rows.start(), *rows.end(), operator, amount, effects);
                self.land_on_row(*rows.start());
            }
            Operator::Comment => {
                let Span::Lines(rows) = span else {
                    unreachable!("comment spans are widened to rows by span_of")
                };
                // Bottom to top, so that no edit moves a range still to come.
                if let Some(CommentToggle { ranges, text }) = comment {
                    for range in ranges.into_iter().rev() {
                        self.edit(range, &text, effects);
                    }
                }
                self.land_on_row(*rows.start());
            }
            Operator::Lower | Operator::Upper | Operator::SwapCase => {
                let range = span.content_range(self.buffer());
                let start = span.home(self.buffer());
                let linewise = span.is_linewise();
                let text = self.buffer().text_in(range.clone());
                let recased = recase(&text, operator);
                self.edit(range, &recased, effects);
                self.surface.cursor = motion::clamp(self.buffer(), start, self.bound());
                if linewise {
                    self.surface.cursor =
                        self.step(self.surface.cursor, Motion::FirstNonBlank, 1, Bound::OnChar);
                }
            }
            Operator::Yank => {
                let home = span.home(self.buffer());
                self.surface.cursor = motion::clamp(self.buffer(), home, self.bound());
            }
            Operator::Delete => {
                let range = span.delete_range(self.buffer());
                let start = span.home(self.buffer());
                let linewise = span.is_linewise();
                self.edit(range, "", effects);
                self.surface.cursor = motion::clamp(self.buffer(), start, self.bound());
                if linewise {
                    self.surface.cursor =
                        self.step(self.surface.cursor, Motion::FirstNonBlank, 1, Bound::OnChar);
                }
            }
            Operator::Change => {
                // Linewise change empties the rows but keeps one, so insert begins
                // on a blank row rather than joining the next one up. That is
                // exactly the content range: it stops short of the terminator.
                let range = span.content_range(self.buffer());
                let start = range.start;
                self.edit(range, "", effects);
                self.surface.cursor = start;
                self.surface.anchor = None;
                self.vi.visual_origin = VisualOrigin::Keys;
                self.open_insert_group();
                self.set_mode(Mode::Insert, effects);
                self.open_session(1, false, None);
            }
        }

        if was_visual && self.vi.mode.is_visual() {
            self.leave_visual(false, effects);
        }
        self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor);
    }

    /// Put the caret on `row`'s first character after any indentation.
    fn land_on_row(&mut self, row: usize) {
        let start = self.buffer().row_content_range(row).start;
        self.surface.cursor = self.step(start, Motion::FirstNonBlank, 1, Bound::OnChar);
    }

    /// How `gc` changes `rows`: uncomment them when every row with text in it
    /// is commented, and otherwise comment each at the least indentation among
    /// them, so the markers line up. Blank rows count for nothing and are left
    /// alone. `None` when no row has text, or the host has given no marker.
    fn comment_toggle(&self, rows: core::ops::RangeInclusive<usize>) -> Option<CommentToggle> {
        let marker = self.surface.line_comment()?;
        // Each row's start, its indentation's length, and, when it is
        // commented, the length of its marker and the space after that.
        let mut found: Vec<(usize, usize, Option<usize>)> = Vec::new();
        for row in rows {
            let content = self.buffer().row_content_range(row);
            let text = self.buffer().text_in(content.clone());
            let body = text.trim_start_matches([' ', '\t']);
            if body.is_empty() {
                continue;
            }
            let commented = body
                .strip_prefix(marker)
                .map(|rest| marker.len() + usize::from(rest.starts_with(' ')));
            found.push((content.start, text.len() - body.len(), commented));
        }
        let least = found.iter().map(|&(_, indent, _)| indent).min()?;
        let uncommented = found
            .iter()
            .map(|&(start, indent, commented)| {
                commented.map(|length| start + indent..start + indent + length)
            })
            .collect::<Option<Vec<_>>>();
        Some(match uncommented {
            Some(ranges) => CommentToggle {
                ranges,
                text: String::new(),
            },
            None => CommentToggle {
                ranges: found
                    .iter()
                    .map(|&(start, ..)| start + least..start + least)
                    .collect(),
                text: format!("{marker} "),
            },
        })
    }

    /// Whether the allowance covers shifting `rows`, which it then pays for.
    /// Any other operator is free.
    fn may_shift(
        &mut self,
        rows: core::ops::RangeInclusive<usize>,
        operator: Operator,
        amount: usize,
    ) -> bool {
        if !matches!(operator, Operator::ShiftRight | Operator::ShiftLeft) {
            return true;
        }
        if operator == Operator::ShiftRight {
            // What every row would get; a row that is empty gets nothing.
            let width = self
                .surface
                .indent
                .shift_width
                .saturating_mul(rows.clone().count());
            if !self.may_repeat(width, amount) {
                return false;
            }
        }
        let growth = self.shift_growth(rows, operator, amount);
        self.may_repeat(growth, 1)
    }

    /// What shifting `rows` renders beyond the indentation they hold and the
    /// columns a right shift was already charged for. Re-rendering expands
    /// tabs, so even a left shift can grow a row by up to a tab width per
    /// tab, and that is counted before anything is rendered.
    fn shift_growth(
        &self,
        rows: core::ops::RangeInclusive<usize>,
        operator: Operator,
        amount: usize,
    ) -> usize {
        let indent = self.surface.indent;
        let right = operator == Operator::ShiftRight;
        let charged = if right {
            indent.shift_width.saturating_mul(amount)
        } else {
            0
        };
        rows.filter_map(|row| RowIndent::shifted(self.buffer(), row, indent, right, amount))
            .map(|shifted| {
                shifted
                    .rendered_len(indent)
                    .saturating_sub(shifted.range.len().saturating_add(charged))
            })
            .fold(0, usize::saturating_add)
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
        let right = match operator {
            Operator::ShiftRight => true,
            Operator::ShiftLeft => false,
            _ => unreachable!("shift_rows only receives shift operators"),
        };
        let indent = self.surface.indent;
        for row in (first..=last).rev() {
            if let Some((range, rendered)) = row_shift(self.buffer(), row, indent, right, amount) {
                self.edit(range, &rendered, effects);
            }
        }
    }

    fn leave_visual(&mut self, remember_selection: bool, effects: &mut Vec<Effect>) {
        if remember_selection {
            self.remember_visual_selection();
        }
        self.vi.visual_origin = VisualOrigin::Keys;
        self.surface.anchor = None;
        self.set_mode(Mode::Normal, effects);
    }

    // -- insert ----------------------------------------------------------

    fn enter_insert(&mut self, at: InsertAt, repeat: usize, effects: &mut Vec<Effect>) {
        let column = (repeat > 1).then_some(self.surface.sticky);
        self.open_insert_group();
        match at {
            InsertAt::Cursor => {}
            InsertAt::After => {
                self.surface.cursor =
                    self.step(self.surface.cursor, Motion::Right, 1, Bound::PastEnd);
            }
            InsertAt::FirstNonBlank => {
                self.surface.cursor =
                    self.step(self.surface.cursor, Motion::FirstNonBlank, 1, Bound::OnChar);
            }
            InsertAt::EndOfRow => {
                self.surface.cursor = self.buffer().row_content_range(self.cursor_point().row).end;
            }
            InsertAt::RowBelow => {
                let end = self.buffer().row_content_range(self.cursor_point().row).end;
                self.edit(end..end, "\n", effects);
                self.surface.cursor = end + 1;
            }
            InsertAt::RowAbove => {
                let start = self.buffer().row_range(self.cursor_point().row).start;
                self.edit(start..start, "\n", effects);
                self.surface.cursor = start;
            }
        }
        self.set_mode(Mode::Insert, effects);
        self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor);
        self.open_session(
            repeat,
            matches!(at, InsertAt::RowBelow | InsertAt::RowAbove),
            column,
        );
    }

    /// Return to normal mode, making a counted insert's other copies first if
    /// `copy` says so.
    fn leave_mode(&mut self, copy: bool, effects: &mut Vec<Effect>) {
        let leaving_insert = matches!(self.vi.mode, Mode::Insert | Mode::Replace);
        if let Some(session) = self.vi.session.take()
            && copy
            && session.copies > 1
        {
            let mut text = self.buffer().text_in(session.start..self.surface.cursor);
            if session.rows {
                text.insert(0, '\n');
            }
            let copies = session.copies - 1;
            if self.may_repeat(text.len(), copies) {
                // One edit, inside the session's undo group.
                let text = text.repeat(copies);
                self.edit(self.surface.cursor..self.surface.cursor, &text, effects);
                self.surface.cursor += text.len();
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
            self.surface.cursor = self.step(self.surface.cursor, Motion::Left, 1, Bound::PastEnd);
            self.set_mark('^', self.surface.cursor);
        }
        if self.vi.mode.is_visual() {
            self.leave_visual(true, effects);
        } else {
            self.surface.anchor = None;
            self.set_mode(Mode::Normal, effects);
        }
        if leaving_insert {
            // The cursor moved, so the column `j`/`k` aim for has to follow
            // it. Insert advances the sticky column with every character
            // typed; leaving it stale here lands the next `j` one column to
            // the right of where the cursor visibly is.
            self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor);
        }
    }

    /// Start a session at the caret, whose text ends up there `copies` times.
    fn open_session(&mut self, copies: usize, rows: bool, column: Option<usize>) {
        self.vi.session = Some(InsertSession {
            start: self.surface.cursor,
            copies,
            rows,
            column,
        });
    }

    /// The count no longer applies, nor does what it did to the column.
    fn drop_copies(&mut self) {
        if let Some(session) = &mut self.vi.session {
            session.copies = 1;
            session.column = None;
        }
    }

    /// The caret moved from `before` without typing. As in vi that ends the
    /// count. The session starts again from here if nothing lay between its
    /// start and the caret, or if the caret left the row; otherwise what was
    /// typed still counts as entered.
    fn note_session_move(&mut self, before: usize) {
        let Some(InsertSession { start, .. }) = self.vi.session else {
            return;
        };
        if self.surface.cursor == before {
            return;
        }
        self.drop_copies();
        let row = |byte| self.buffer().byte_to_point(byte).row;
        if start == before || row(self.surface.cursor) != row(start) {
            self.open_session(1, false, None);
        }
    }

    /// Open the undo group that spans a whole insert session.
    ///
    /// This is the coarser of the two granularities: the [`Edit`] stream still
    /// reports one edit per keystroke so highlighting keeps up, but the user gets
    /// one `u`.
    ///
    /// Inside a command, the session takes over the command's begin — see
    /// `run`. Outside one (a host edit splitting the session) it begins its
    /// own.
    fn open_insert_group(&mut self) {
        if self.vi.insert_group.is_none() {
            let token = match self.command.take() {
                Some(command) => command,
                None => self.surface.begin_group_at(self.surface.cursor, None),
            };
            self.vi.next_group_id += 1;
            self.vi.insert_group = Some((self.vi.next_group_id, token));
        }
    }

    fn close_insert_group(&mut self) {
        if let Some((_, token)) = self.vi.insert_group.take() {
            self.surface.end_group_at(token, self.surface.cursor, None);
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
        let home = if self.vi.mode == Mode::Visual(VisualKind::Line) {
            let anchor = self.surface.anchor.unwrap_or(self.surface.cursor);
            let buf = self.buffer();
            let first = buf.byte_to_point(anchor.min(self.surface.cursor)).row;
            let last = buf.byte_to_point(anchor.max(self.surface.cursor)).row;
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
        let object = self.vi.keymap.object(Key::char(target))?;
        let (open_width, close_width) = match object {
            crate::TextObject::Delimited { open, close } => (open.len_utf8(), close.len_utf8()),
            crate::TextObject::Quoted(quote) => (quote.len_utf8(), quote.len_utf8()),
            crate::TextObject::Word { .. } | crate::TextObject::Paragraph => return None,
        };
        let (open, close) = motion::delimiters(self.buffer(), self.surface.cursor, object)?;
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
            self.edit_with_visual(
                end..next.start + leading,
                separator,
                effects,
                VisualEdit::JoinLines,
            );
            self.surface.cursor = end;
        }
        self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor);
    }

    /// Visual `J`: every selected row is joined onto the first, and the
    /// selection is spent.
    ///
    /// A selection that never leaves one row still joins it with the row below,
    /// so `VJ` means what `J` means. The count is deliberately ignored: the
    /// selection already says how many rows this is about.
    fn join_selection(&mut self, effects: &mut Vec<Effect>) {
        let Some(anchor) = self.surface.anchor else {
            effects.push(Effect::Bell);
            return;
        };
        let buf = self.buffer();
        let first = buf.byte_to_point(anchor.min(self.surface.cursor)).row;
        let last = buf.byte_to_point(anchor.max(self.surface.cursor)).row;
        self.remember_visual_selection();
        // Join from the top of the selection downwards: `join_rows` works from
        // wherever the caret sits, and in visual mode that is either end.
        self.surface.cursor = self.buffer().row_range(first).start;
        self.join_rows((last - first + 1).max(2), effects);
        self.leave_visual(false, effects);
    }

    fn put(&mut self, before: bool, repeat: usize, effects: &mut Vec<Effect>) {
        let size = self.vi.register.text.len();
        if size == 0 {
            effects.push(Effect::Bell);
            return;
        }
        if !self.may_run(size, repeat) {
            self.refuse(effects);
            return;
        }
        let text = self.vi.register.text.repeat(repeat);
        if self.vi.register.linewise {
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
            self.surface.cursor = self.step(home, Motion::FirstNonBlank, 1, Bound::OnChar);
        } else {
            let at = if before {
                self.surface.cursor
            } else {
                self.step(self.surface.cursor, Motion::Right, 1, Bound::PastEnd)
            };
            self.edit(at..at, &text, effects);
            self.surface.cursor = motion::clamp(self.buffer(), at + text.len() - 1, Bound::OnChar);
        }
        self.surface.sticky = motion::grapheme_col(self.buffer(), self.surface.cursor);
    }

    // -- replay ----------------------------------------------------------

    /// Replay `script` `times` times; `dot` marks a normal-mode `.`.
    fn replay(&mut self, script: &[Key], times: usize, dot: bool) -> Vec<Effect> {
        let mut effects = Vec::new();
        let cost = script.len().saturating_mul(REPLAYED_KEY_COST);
        if self.vi.replay_depth >= MAX_REPLAY_DEPTH || !self.may_run(cost, times) {
            self.refuse(&mut effects);
            return effects;
        }
        self.replaying(dot, false, |cx| {
            for _ in 0..times {
                for key in script {
                    effects.extend(cx.handle_key(*key));
                }
            }
        });
        // A replayed command's refusal is its own, not that of the replay.
        self.vi.refused = false;
        effects
    }

    /// Run `body` one replay level deeper, as a `.` if `dot`, and with the
    /// change `.` repeats kept if `keep_change`. All of it comes back even if
    /// `body` panics, or vi would stay in replay: recording nothing, never
    /// renewing the allowance, and letting `q` through to the parser.
    fn replaying(&mut self, dot: bool, keep_change: bool, body: impl FnOnce(&mut Self)) {
        /// The outer replay's state, put back when dropped.
        struct Outer<'r, 'a> {
            cx: &'r mut Cx<'a>,
            dot: bool,
            change: Option<Change>,
        }
        impl Drop for Outer<'_, '_> {
            fn drop(&mut self) {
                let vi = &mut *self.cx.vi;
                vi.replay_depth -= 1;
                self.cx.dot_replay = self.dot;
                if let Some(change) = self.change.take() {
                    vi.last_change = change;
                }
            }
        }
        let change = keep_change.then(|| self.vi.last_change.clone());
        let outer_dot = self.dot_replay;
        self.dot_replay |= dot;
        let outer = Outer {
            cx: self,
            dot: outer_dot,
            change,
        };
        outer.cx.vi.replay_depth += 1;
        body(outer.cx);
    }

    fn visual_shape(&self) -> Option<VisualShape> {
        let Mode::Visual(kind) = self.vi.mode else {
            return None;
        };
        let anchor = self.surface.anchor?;
        let buf = self.buffer();
        let start = anchor.min(self.surface.cursor);
        let end = anchor.max(self.surface.cursor);
        let start_row = buf.byte_to_point(start).row;
        let end_row = buf.byte_to_point(end).row;
        let rows = end_row - start_row;
        let cols = match kind {
            VisualKind::Line => 0,
            VisualKind::Char if rows == 0 => {
                motion::grapheme_col(buf, end) - motion::grapheme_col(buf, start)
            }
            VisualKind::Char => motion::grapheme_col(buf, end),
        };
        Some(VisualShape { kind, rows, cols })
    }

    fn apply_visual_shape(&mut self, shape: VisualShape, effects: &mut Vec<Effect>) {
        let buf = self.buffer();
        let start = self.surface.cursor;
        let row = buf.byte_to_point(start).row;
        let target = match shape.kind {
            VisualKind::Line => {
                let target_row = row.saturating_add(shape.rows).min(buf.len_rows() - 1);
                motion::byte_at_col(buf, target_row, 0, Bound::OnChar)
            }
            VisualKind::Char if shape.rows == 0 => {
                let col = motion::grapheme_col(buf, start).saturating_add(shape.cols);
                motion::byte_at_col(buf, row, col, Bound::OnChar)
            }
            VisualKind::Char => {
                let target_row = row.saturating_add(shape.rows).min(buf.len_rows() - 1);
                motion::byte_at_col(buf, target_row, shape.cols, Bound::OnChar)
            }
        };
        self.vi.visual_origin = VisualOrigin::Repeated;
        self.surface.anchor = Some(start);
        self.surface.cursor = target;
        self.surface.sticky = motion::grapheme_col(self.buffer(), target);
        self.set_mode(Mode::Visual(shape.kind), effects);
    }

    fn replay_shaped(&mut self, shape: VisualShape, edit: &[Key], times: usize) -> Vec<Effect> {
        let mut effects = Vec::new();
        let cost = (edit.len() + 1).saturating_mul(REPLAYED_KEY_COST);
        if self.vi.replay_depth >= MAX_REPLAY_DEPTH || !self.may_run(cost, times) {
            self.refuse(&mut effects);
            return effects;
        }
        self.replaying(false, true, |cx| {
            for _ in 0..times {
                cx.apply_visual_shape(shape, &mut effects);
                for key in edit {
                    effects.extend(cx.handle_key(*key));
                }
            }
        });
        // A replayed command's refusal is its own, not that of the replay.
        self.vi.refused = false;
        effects
    }

    /// Track what `.` should replay.
    ///
    /// Commands that enter insert mode open a *session*: keys accumulate until the
    /// mode ends, so `.` after `ciwfoo<Esc>` replays the typed text too. One-shot
    /// changes record immediately.
    fn note_change(
        &mut self,
        command: &Command,
        consumed: &[Key],
        visual_shape: Option<VisualShape>,
    ) {
        // A visual operator is only half of what happened: replaying a bare `>`
        // would leave an operator pending for whatever gets typed next. The keys
        // that opened and shaped the selection go in front of it, so `Vj>` repeats
        // as `Vj>` — the same two rows, from wherever the caret now is.
        let is_visual_op = matches!(
            command,
            Command::Operate {
                target: Target::Selection,
                ..
            } | Command::SurroundSelection(_)
                | Command::JoinSelection
        );
        let mut change = Change::default();
        if is_visual_op {
            change.keys = core::mem::take(&mut self.vi.visual_keys);
            change.edit = change.keys.len();
            change.shape = visual_shape;
        }
        change.keys.extend_from_slice(consumed);

        match command {
            Command::EnterInsert(_)
            | Command::EnterReplace
            | Command::Operate {
                operator: Operator::Change,
                ..
            } => {
                self.vi.change = Some(change);
            }
            Command::EnterNormal | Command::AbortInsert => {
                if let Some(change) = self.vi.change.take() {
                    self.vi.last_change = change;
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
                    | Operator::ShiftLeft
                    | Operator::Comment,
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
                if self.vi.change.is_none() =>
            {
                self.vi.last_change = change;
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

// Live gv endpoints normally keep their columns. Joining relocates the
// tail row's columns as well. Insert-mode Enter keeps an endpoint in its
// source row, even at column zero, where the byte edit looks like `O`.
fn shift_visual_point(point: &mut Point, edit: &Edit, visual_edit: VisualEdit) {
    let start = edit.start_point;
    let old_end = edit.old_end_point;
    let new_end = edit.new_end_point;
    if point.row < start.row || old_end.row == new_end.row {
        return;
    }
    if matches!(visual_edit, VisualEdit::SplitLine) && point.row == start.row {
        return;
    }
    if matches!(visual_edit, VisualEdit::JoinLines) && point.row == old_end.row {
        point.col = (point.col + new_end.col)
            .saturating_sub(old_end.col)
            .max(start.col);
    }
    if point.row >= old_end.row && (point.row > start.row || start.col == 0) {
        point.row = point.row - old_end.row + new_end.row;
    } else if point.row > start.row {
        point.row = start.row;
    }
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

/// What `gc` does to a run of rows: the same text put over each range.
struct CommentToggle {
    /// One per row with text in it, top to bottom.
    ranges: Vec<Range<usize>>,
    text: String,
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
        | Operator::ShiftLeft
        | Operator::Comment => unreachable!("recase only receives case operators"),
    }
}

fn visual_range(surface: &Surface, anchor: usize, cursor: usize, kind: VisualKind) -> Range<usize> {
    let buf = surface.buffer();
    match kind {
        VisualKind::Char => {
            let (start, end) = (anchor.min(cursor), anchor.max(cursor));
            start
                ..motion::resolve(
                    buf,
                    end,
                    Motion::Right,
                    None,
                    0,
                    None,
                    None,
                    surface.viewport,
                    Bound::PastEnd,
                )
                .unwrap_or(end)
        }
        VisualKind::Line => {
            let first = buf.byte_to_point(anchor.min(cursor)).row;
            let last = buf.byte_to_point(anchor.max(cursor)).row;
            motion::row_span(buf, first, last)
        }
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
