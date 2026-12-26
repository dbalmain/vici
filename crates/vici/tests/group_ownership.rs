//! An interpreter is driven by the editor it is installed in, and installing
//! it is a fresh start.
//!
//! Each case reaches the interpreter only through the public API. A built-in
//! interpreter cannot be driven on a surface of the caller's own: there is no
//! public way to make one (see [`vici::Surface`]), and its key handling and
//! group operations are the editor's. What is left is copying an
//! interpreter into a new editor, which keeps its configuration and nothing
//! it knew about the old document, and cloning a whole editor, which keeps
//! everything.

use vici::{
    Bound, Effect, GroupToken, HostView, Input, InputKey, KeyCode, Mods, Status, Surface, Vi,
};
use vici::{Editor, Mode, Plain, PlainOp};

fn typed(editor: &mut Editor<Plain>, text: &str) {
    for ch in text.chars() {
        editor.perform(PlainOp::InsertText(ch.to_string()));
    }
}

fn undone(editor: &mut Editor<Plain>) -> String {
    editor.perform(PlainOp::Undo);
    editor.buffer().to_string()
}

/// An editor built around a copy of an interpreter with a group open
/// elsewhere starts with no group: its typing undoes as one step, as in a
/// fresh editor.
#[test]
fn a_copied_interpreter_carries_no_group_into_a_new_editor() {
    let mut a = Editor::plain("");
    typed(&mut a, "a");
    let mut b = Editor::with_input("", a.input().clone());
    assert_eq!(b.undo_group_id(), None);
    typed(&mut b, "bc");
    assert_eq!(undone(&mut b), "");
    assert_eq!(b.document().history().undo_depth(), 0);
    // The original still owns its own group.
    typed(&mut a, "x");
    assert_eq!(undone(&mut a), "");
}

/// Cloning a whole editor copies the history the group lives in, so the
/// clone carries on extending it, and the two then diverge independently.
#[test]
fn a_cloned_editor_keeps_extending_its_copied_group() {
    let mut a = Editor::plain("");
    typed(&mut a, "a");
    let mut c = a.clone();
    typed(&mut c, "b");
    typed(&mut a, "x");
    assert_eq!(undone(&mut c), "");
    assert_eq!(undone(&mut a), "");
    assert_eq!(c.document().history().redo_depth(), 1);
}

/// Astra's round-4 P1: a copy of vi taken mid-insert, with a count and a
/// session start at byte 6, installed over an empty text. Escape used to
/// copy the counted insertion from byte 6 and panic. Installed, vi is in
/// Normal mode with no session, so Escape does nothing.
#[test]
fn a_copied_vi_mid_insert_starts_in_normal_mode() {
    let mut a = Editor::from_text("012345");
    a.type_keys("3Ax").unwrap();
    let mut b = Editor::with_input("", a.input().clone());
    assert_eq!(b.mode(), Mode::Normal);
    assert_eq!(b.undo_group_id(), None);
    assert_eq!(b.insert_group_edits().count(), 0);
    b.type_keys("<Esc>").unwrap();
    assert_eq!(b.buffer().to_string(), "");
    assert_eq!(b.document().history().undo_depth(), 0);
    // The original's session is its own and finishes normally.
    a.type_keys("<Esc>").unwrap();
    assert_eq!(a.buffer().to_string(), "012345xxx");
}

/// The whole-editor clone of the same session keeps the count, the session
/// and the group, because it keeps the text they describe.
#[test]
fn a_cloned_vi_mid_insert_finishes_its_session() {
    let mut a = Editor::from_text("012345");
    a.type_keys("3Ax").unwrap();
    let mut c = a.clone();
    c.type_keys("y<Esc>").unwrap();
    assert_eq!(c.buffer().to_string(), "012345xyxyxy");
    c.type_keys("u").unwrap();
    assert_eq!(c.buffer().to_string(), "012345");
}

/// Installing keeps configuration and text (the keymap, the register, the
/// macros, the last find, the patterns searched for) and drops what describes the old document: marks,
/// the remembered visual selection, the mode and any pending keys.
#[test]
fn installing_vi_keeps_configuration_and_drops_positions() {
    let mut a = Editor::from_text("one two three");
    a.type_keys("qqxqwmayiwfe0/three<CR>/one<CR>0vl<Esc>v2")
        .unwrap();
    assert!(a.mode().is_visual());
    assert_eq!(a.mark('a'), Some(3));
    let mut b = Editor::with_input("abcdefgh one", a.input().clone());
    assert_eq!(b.mode(), Mode::Normal);
    assert_eq!(b.pending_keys(), []);
    assert_eq!(b.mark('a'), None);
    // No remembered selection to reselect.
    b.type_keys("gv").unwrap();
    assert_eq!(b.mode(), Mode::Normal);
    // `;` repeats the find for `e`; the register still holds `two`.
    b.type_keys(";p").unwrap();
    assert_eq!(b.buffer().to_string(), "abcdetwofgh one");
    // The macro `x` survives.
    b.type_keys("0@q").unwrap();
    assert_eq!(b.buffer().to_string(), "bcdetwofgh one");
    b.type_keys("/<Up><CR>").unwrap();
    assert_eq!(b.cursor(), 11);
}

/// Wraps vi, and holds a group of its own from F1 to F2 around whatever vi
/// does in between: a third-party interpreter built from the public API.
#[derive(Debug, Default)]
struct Bracketing {
    vi: Vi,
    mine: Option<GroupToken>,
}

impl Input for Bracketing {
    fn handle_input(&mut self, surface: &mut Surface, key: InputKey) -> Vec<Effect> {
        match key.code {
            KeyCode::F(1) => self.mine = Some(surface.begin_group(surface.cursor())),
            KeyCode::F(2) => {
                if let Some(mine) = self.mine.take() {
                    assert!(surface.holds_group(mine));
                    surface.end_owned_group(mine, surface.cursor());
                    assert!(!surface.holds_group(mine));
                }
            }
            _ => return self.vi.handle_input(surface, key),
        }
        Vec::new()
    }

    fn status(&self) -> Status {
        self.vi.status()
    }

    fn bound(&self) -> Bound {
        self.vi.bound()
    }

    fn attach(&mut self, view: &mut HostView<'_>) {
        self.mine = None;
        self.vi.attach(view);
    }
}

fn press(editor: &mut Editor<Bracketing>, keys: &str) {
    for ch in keys.chars() {
        let code = match ch {
            '1' | '2' => KeyCode::F(ch as u8 - b'0'),
            '.' => KeyCode::Esc,
            _ => KeyCode::Char(ch),
        };
        editor.handle_input(InputKey::new(code, Mods::NONE));
    }
}

/// A custom interpreter's group, open around vi's insert session (depth 2),
/// then the custom one's own level ended (2 → 1). Its token ends its begin,
/// not vi's, which ends the group at `<Esc>`: the session is one step and
/// the next is another. Ending the innermost level instead closed vi's
/// begin, so the custom begin was never ended and both sessions undid as
/// one.
#[test]
fn a_custom_interpreter_ends_its_own_begin_not_vis() {
    let mut editor = Editor::with_input("", Bracketing::default());
    // F1, `ia`, F2, `b<Esc>`.
    press(&mut editor, "1ia2b.");
    assert_eq!(editor.buffer().to_string(), "ab");
    assert_eq!(editor.document().history().undo_depth(), 1);
    press(&mut editor, "ic.");
    assert_eq!(editor.document().history().undo_depth(), 2);
    press(&mut editor, "u");
    assert_eq!(editor.buffer().to_string(), "ab");
}
