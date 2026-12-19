//! A second interpreter behind the [`Input`] seam, built from the public API
//! alone: printable keys type, Ctrl+Z undoes and Ctrl+Y redoes. It proves the
//! editor's host operations and the surface's history work for an input that
//! is not vi, and that undo and redo through the surface report the same edits
//! a host would have to mirror.

use vici::{ApplyOptions, Bound};
use vici::{Edit, Editor, Effect, Input, Key, KeyCode, Mods, Status, Surface, TextEdit};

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
    fn handle_key(&mut self, surface: &mut Surface, key: Key) -> Vec<Effect> {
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

    let typed = edits(&editor.handle_key(Key::code(KeyCode::Char('x'))));
    assert_eq!(
        (editor.buffer().to_string(), editor.cursor()),
        ("abx".into(), 3)
    );
    let history = editor.surface().document().history();
    assert_eq!((history.undo_depth(), history.redo_depth()), (2, 0));

    let ctrl = |ch| Key::new(KeyCode::Char(ch), Mods::CTRL);
    let undone = edits(&editor.handle_key(ctrl('z')));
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

    let redone = edits(&editor.handle_key(ctrl('y')));
    assert_eq!(
        (editor.buffer().to_string(), editor.cursor()),
        ("abx".into(), 3)
    );
    assert_eq!(redone, typed, "redo reports the edit typing did");

    editor.handle_key(ctrl('z'));
    editor.handle_key(ctrl('z'));
    assert_eq!(
        editor.buffer().to_string(),
        "a",
        "the host edit undoes as its own step"
    );
    let history = editor.surface().document().history();
    assert_eq!((history.undo_depth(), history.redo_depth()), (0, 2));
}
