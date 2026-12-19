//! A second interpreter behind the [`Input`] seam, built from the public API
//! alone: printable keys type, Ctrl+Z undoes and Ctrl+Y redoes. It proves the
//! editor's host operations and the surface's history work for an input that
//! is not vi, and that undo and redo through the surface report the same edits
//! a host would have to mirror.

use vici::{ApplyOptions, Bound};
use vici::{Binding, Keymap, Layer, Motion, key, vi_key};
use vici::{Edit, Editor, Effect, Input, InputKey, KeyCode, Mods, Status, Surface, TextEdit};
use vici::{EditBatch, HostEdit, HostView};

/// Types characters, each as an undo step of its own.
#[derive(Debug, Default)]
struct Typist;

impl Typist {
    fn step(surface: &mut Surface, step: vici::Step) -> Vec<Effect> {
        if let Some(at) = step.cursor {
            surface.place(at, Bound::PastEnd);
        }
        step.changes
            .into_iter()
            .map(|c| Effect::Edit(c.edit))
            .collect()
    }
}

impl Input for Typist {
    fn handle_input(&mut self, surface: &mut Surface, key: InputKey) -> Vec<Effect> {
        match (key.code, key.mods) {
            (KeyCode::Char('z'), Mods::CTRL) => {
                let step = surface.undo();
                Self::step(surface, step)
            }
            (KeyCode::Char('y'), Mods::CTRL) => {
                let step = surface.redo();
                Self::step(surface, step)
            }
            (KeyCode::Char(ch), Mods::NONE) => {
                let at = surface.cursor();
                let mut text = [0; 4];
                let text = ch.encode_utf8(&mut text);
                surface.begin_group(at);
                let edit = surface.replace(at..at, text);
                surface.place(at + text.len(), Bound::PastEnd);
                surface.end_group(surface.cursor());
                vec![Effect::Edit(edit)]
            }
            _ => vec![Effect::Bell],
        }
    }

    fn status(&self) -> Status {
        Status::new("typing")
    }

    fn bound(&self) -> Bound {
        Bound::PastEnd
    }
}

fn edits(effects: &[Effect]) -> Vec<Edit> {
    effects
        .iter()
        .map(|effect| match effect {
            Effect::Edit(edit) => *edit,
            other => panic!("expected only edits, got {other:?}"),
        })
        .collect()
}

#[test]
fn a_non_vi_input_types_undoes_and_redoes_through_the_surface() {
    let mut editor = Editor::with_input("a", Typist);
    assert_eq!(editor.status().name, "typing");

    // A host edit is a committed step of its own, and leaves the caret where
    // it asked.
    editor
        .apply_edits(
            &[TextEdit::new(1..1, "b")],
            ApplyOptions::default().cursor_after(0),
        )
        .unwrap();
    assert_eq!(
        (editor.buffer().to_string(), editor.cursor()),
        ("ab".into(), 2)
    );

    let typed = edits(&editor.handle_input(InputKey::new(KeyCode::Char('x'), Mods::NONE)));
    assert_eq!(
        (editor.buffer().to_string(), editor.cursor()),
        ("abx".into(), 3)
    );
    let history = editor.surface().document().history();
    assert_eq!((history.undo_depth(), history.redo_depth()), (2, 0));

    let ctrl = |ch| InputKey::new(KeyCode::Char(ch), Mods::CTRL);
    let undone = edits(&editor.handle_input(ctrl('z')));
    assert_eq!(
        (editor.buffer().to_string(), editor.cursor()),
        ("ab".into(), 2)
    );
    assert_eq!(undone.len(), 1);
    assert_eq!(
        (
            undone[0].start_byte,
            undone[0].old_end_byte,
            undone[0].new_end_byte
        ),
        (2, 3, 2),
        "undo reports the inverse of the typed edit"
    );

    let redone = edits(&editor.handle_input(ctrl('y')));
    assert_eq!(
        (editor.buffer().to_string(), editor.cursor()),
        ("abx".into(), 3)
    );
    assert_eq!(redone, typed, "redo reports the edit typing did");

    editor.handle_input(ctrl('z'));
    editor.handle_input(ctrl('z'));
    assert_eq!(
        editor.buffer().to_string(),
        "a",
        "the host edit undoes as its own step"
    );
    let history = editor.surface().document().history();
    assert_eq!((history.undo_depth(), history.redo_depth()), (0, 2));
}

/// The table both runtimes hold `vi_key` and `viKey` to.
const PROJECTIONS: &str = include_str!("fixtures/input-keys.txt");

fn reported(name: &str, mods: &str) -> InputKey {
    let code = match name {
        "Esc" => KeyCode::Esc,
        "Enter" => KeyCode::Enter,
        "Tab" => KeyCode::Tab,
        "Backspace" => KeyCode::Backspace,
        "Delete" => KeyCode::Delete,
        "Insert" => KeyCode::Insert,
        "Left" => KeyCode::Left,
        "Right" => KeyCode::Right,
        "Up" => KeyCode::Up,
        "Down" => KeyCode::Down,
        "Home" => KeyCode::Home,
        "End" => KeyCode::End,
        "PageUp" => KeyCode::PageUp,
        "PageDown" => KeyCode::PageDown,
        f if f.len() > 1 && f.starts_with('F') => KeyCode::F(f[1..].parse().unwrap()),
        ch => {
            let mut chars = ch.chars();
            let (Some(only), None) = (chars.next(), chars.next()) else {
                panic!("not a key name or a character: {name}");
            };
            KeyCode::Char(only)
        }
    };
    let flags = [
        ('C', Mods::CTRL),
        ('A', Mods::ALT),
        ('S', Mods::SHIFT),
        ('M', Mods::META),
    ];
    let mods = flags
        .into_iter()
        .filter(|(letter, _)| mods.contains(*letter))
        .fold(Mods::NONE, |all, (_, flag)| all | flag);
    InputKey::new(code, mods)
}

#[test]
fn vi_reads_each_reported_key_as_the_table_says() {
    let mut rows = 0;
    for line in PROJECTIONS.lines() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        // The spelling column is JavaScript's `viKey`; Rust has no string
        // stage before the core.
        let [name, mods, _spelling, core] = line.split_whitespace().collect::<Vec<_>>()[..] else {
            panic!("a row has four columns: {line}");
        };
        // The core column is written out as the key displays, so it pins the
        // canonical spelling itself, not only what parsing it gives.
        let projected = vi_key(reported(name, mods));
        let shown = projected.map(|key| key.to_string());
        assert_eq!(shown.as_deref(), (core != "-").then_some(core), "{line}");
        if let Some(projected) = projected {
            assert_eq!(key(core), Ok(projected), "the spelling reads back: {line}");
        }
        rows += 1;
    }
    assert!(rows >= 30, "the table has {rows} rows");
}

#[test]
fn vi_reads_a_reported_key_through_its_projection() {
    let mut editor = Editor::from_text("ab");
    editor.handle_input(InputKey::new(KeyCode::End, Mods::SHIFT));
    assert_eq!(editor.cursor(), 1, "Shift+End moves as End does");
    editor.handle_input(InputKey::new(KeyCode::Char('A'), Mods::SHIFT));
    editor.handle_input(InputKey::new(KeyCode::Char('i'), Mods::CTRL));
    assert_eq!(editor.buffer().to_string(), "ab\t", "Ctrl+I types a tab");
    assert!(
        editor
            .handle_input(InputKey::new(KeyCode::F(5), Mods::NONE))
            .is_empty(),
        "a function key does nothing"
    );
}

/// The keys browsers report raw (a space, `<` and a character whose lowercase
/// is two characters) reach the keymap as the keys it binds.
#[test]
fn vi_dispatches_space_ctrl_lt_and_ctrl_dotted_i_as_bound() {
    let mut keymap = Keymap::vim();
    keymap
        .bind_spec(Layer::Normal, "<C-lt>", Binding::Motion(Motion::LastColumn))
        .bind_spec(Layer::Normal, "<C-İ>", Binding::Motion(Motion::FirstColumn));
    let mut editor = Editor::with("abc", keymap);
    editor.handle_input(InputKey::new(KeyCode::Char(' '), Mods::NONE));
    assert_eq!(editor.cursor(), 1, "Space moves right");
    editor.handle_input(InputKey::new(KeyCode::Char('<'), Mods::CTRL));
    assert_eq!(editor.cursor(), 2, "Ctrl+< is <C-lt>");
    editor.handle_input(InputKey::new(KeyCode::Char('İ'), Mods::CTRL | Mods::SHIFT));
    assert_eq!(editor.cursor(), 0, "Ctrl+İ is <C-İ>");
}

/// Types characters into one undo group held open until Esc, as vi's insert
/// session does, and logs what its hooks read. With `split`, its hooks close
/// the group around a host batch and reopen it after.
#[derive(Debug, Default)]
struct Session {
    split: bool,
    open: bool,
    reopen: bool,
    seen: Vec<String>,
}

impl Input for Session {
    fn handle_input(&mut self, surface: &mut Surface, key: InputKey) -> Vec<Effect> {
        match key.code {
            KeyCode::Esc if self.open => {
                surface.end_group(surface.cursor());
                self.open = false;
                Vec::new()
            }
            KeyCode::Char(ch) => {
                let at = surface.cursor();
                if !self.open {
                    surface.begin_group(at);
                    self.open = true;
                }
                let mut text = [0; 4];
                let text = ch.encode_utf8(&mut text);
                let edit = surface.replace(at..at, text);
                surface.place(at + text.len(), Bound::PastEnd);
                vec![Effect::Edit(edit)]
            }
            _ => vec![Effect::Bell],
        }
    }

    fn status(&self) -> Status {
        Status::new("session")
    }

    fn bound(&self) -> Bound {
        Bound::PastEnd
    }

    fn before_host_edit(&mut self, view: &mut HostView<'_>, batch: &EditBatch<'_>) {
        let surface = view.surface();
        self.seen.push(format!(
            "before {:?} at {} changes {}",
            surface.buffer().to_string(),
            surface.cursor(),
            batch.changes_text()
        ));
        if self.split && self.open && batch.changes_text() {
            view.end_group(view.surface().cursor());
            self.open = false;
            self.reopen = true;
        }
    }

    fn after_host_edit(&mut self, view: &mut HostView<'_>, edit: &HostEdit<'_>) {
        let surface = view.surface();
        self.seen.push(format!(
            "after {:?} at {} edits {}",
            surface.buffer().to_string(),
            surface.cursor(),
            edit.edits.len()
        ));
        if core::mem::take(&mut self.reopen) {
            view.begin_group(view.surface().cursor());
            self.open = true;
        }
    }
}

/// The undo-step rule `Input::before_host_edit` documents: a batch is a step
/// of its own only if the interpreter closes the group it holds open, and its
/// hooks read the surface on either side of the batch. A hook cannot change
/// the text or the caret at all: `HostView` hands out only `&Surface` (its
/// `compile_fail` doctest pins that).
#[test]
fn a_host_batch_is_its_own_undo_step_only_if_the_hooks_close_the_open_group() {
    for (split, depth) in [(true, 3), (false, 1)] {
        let mut editor = Editor::with_input(
            "",
            Session {
                split,
                ..Session::default()
            },
        );
        editor.handle_input(InputKey::new(KeyCode::Char('x'), Mods::NONE));
        let effects = editor
            .apply_edits(&[TextEdit::new(0..0, "H")], ApplyOptions::default())
            .unwrap();
        assert_eq!(edits(&effects).len(), 1);
        editor.handle_input(InputKey::new(KeyCode::Char('y'), Mods::NONE));
        editor.handle_input(InputKey::new(KeyCode::Esc, Mods::NONE));
        assert_eq!(editor.buffer().to_string(), "Hxy");
        let history = editor.surface().document().history();
        assert_eq!(history.undo_depth(), depth, "split {split}");
        assert_eq!(
            editor.input().seen,
            [
                "before \"x\" at 1 changes true",
                "after \"Hx\" at 2 edits 1",
            ],
            "split {split}"
        );
    }
}

#[test]
fn step_keeps_its_two_field_public_shape() {
    let mut surface = Surface::from_text("abc");
    surface.begin_group(0);
    surface.replace(0..1, "X");
    surface.end_group(1);

    let vici::Step { changes, cursor } = surface.undo();
    assert_eq!(changes.len(), 1);
    assert_eq!(cursor, Some(0));

    let rebuilt = vici::Step {
        changes: Vec::new(),
        cursor: None,
    };
    assert!(rebuilt.is_empty());
}
