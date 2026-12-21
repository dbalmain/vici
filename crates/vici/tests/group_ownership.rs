//! An interpreter's open undo group belongs to one document's history.
//!
//! Each case reaches the interpreter only through the public API. Before the
//! history issued group tokens, every one of them left some document with an
//! undo group that nobody would close, or merged and split steps wrongly.

use std::panic::{AssertUnwindSafe, catch_unwind};

use vici::{Editor, Plain, PlainOp, Surface, Vi, key};

fn typed(editor: &mut Editor<Plain>, text: &str) {
    for ch in text.chars() {
        editor.perform(PlainOp::InsertText(ch.to_string()));
    }
}

fn undone(editor: &mut Editor<Plain>) -> String {
    editor.perform(PlainOp::Undo);
    editor.buffer().to_string()
}

fn panics<T>(f: impl FnOnce() -> T) -> bool {
    catch_unwind(AssertUnwindSafe(f)).is_err()
}

/// An editor built around a copy of an interpreter with a group open
/// elsewhere starts with no group: its typing undoes as one step, as in a
/// fresh editor.
#[test]
fn a_copied_interpreter_carries_no_group_into_a_new_editor() {
    let mut a = Editor::plain("");
    typed(&mut a, "a");
    let mut b = Editor::with_input("", a.input().clone());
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

fn two_plains() -> (Plain, Surface, Plain, Surface) {
    let (mut pa, mut sa) = (Plain::new(), Surface::from_text(""));
    let (mut pb, mut sb) = (Plain::new(), Surface::from_text(""));
    pa.insert_text(&mut sa, "a");
    pb.insert_text(&mut sb, "b");
    (pa, sa, pb, sb)
}

/// Closing a group on another document's surface is refused, and that
/// document keeps its own group.
#[test]
fn a_plain_refuses_another_documents_surface() {
    let (mut pa, mut sa, mut pb, mut sb) = two_plains();
    assert!(panics(|| pa.break_group(&mut sb)));
    assert!(panics(
        || pa.perform(&mut sb, PlainOp::InsertText("x".into()))
    ));
    pb.insert_text(&mut sb, "c");
    pb.undo(&mut sb);
    assert_eq!(sb.buffer().to_string(), "");
    // A is untouched and still extends its own group.
    pa.insert_text(&mut sa, "z");
    pa.undo(&mut sa);
    assert_eq!(sa.buffer().to_string(), "");
}

/// A standalone interpreter belongs to the first document it edits, even
/// after its group has closed: its later state (vi's marks, its session)
/// describes that document alone.
#[test]
fn an_idle_plain_stays_with_its_first_document() {
    let (mut pa, mut sa, mut pb, mut sb) = two_plains();
    pa.break_group(&mut sa);
    assert!(panics(|| {
        pa.insert_text(&mut sb, "x");
    }));
    pb.insert_text(&mut sb, "c");
    pb.undo(&mut sb);
    assert_eq!(sb.buffer().to_string(), "");
}

/// A group the surface closed behind the interpreter's back is no longer the
/// interpreter's: later typing starts a new one instead of recording
/// ungrouped single-character steps.
#[test]
fn a_group_closed_behind_plain_is_forgotten() {
    let (mut pa, mut sa) = (Plain::new(), Surface::from_text(""));
    pa.insert_text(&mut sa, "a");
    sa.end_group(1);
    pa.insert_text(&mut sa, "b");
    pa.insert_text(&mut sa, "c");
    pa.undo(&mut sa);
    assert_eq!(sa.buffer().to_string(), "a");
}

/// vi refuses to read or close another document's insert group.
#[test]
fn vi_refuses_another_documents_surface() {
    let i = key("i").unwrap();
    let (mut va, mut sa) = (Vi::default(), Surface::from_text(""));
    let (mut vb, mut sb) = (Vi::default(), Surface::from_text(""));
    va.handle_key(&mut sa, i);
    va.handle_key(&mut sa, key("a").unwrap());
    vb.handle_key(&mut sb, i);
    vb.handle_key(&mut sb, key("b").unwrap());
    assert!(panics(|| {
        let _ = va.insert_group_edits(&sb).count();
    }));
    assert!(panics(|| {
        va.handle_key(&mut sb, key("<Esc>").unwrap());
    }));
    vb.handle_key(&mut sb, key("c").unwrap());
    vb.handle_key(&mut sb, key("<Esc>").unwrap());
    vb.handle_key(&mut sb, key("u").unwrap());
    assert_eq!(sb.buffer().to_string(), "");
}

/// A copy of vi mid-insert starts its own insert group in the new editor,
/// so the rest of the session still undoes as one step.
#[test]
fn a_copied_vi_mid_insert_opens_a_group_in_the_new_editor() {
    let mut a = Editor::new();
    a.type_keys("ia").unwrap();
    let mut b = Editor::with_input("", a.input().clone());
    let carried = a.input().undo_group_id().unwrap();
    let fresh = b.input().undo_group_id().unwrap();
    assert_ne!(fresh, carried);
    assert_eq!(b.input().insert_group_edits(b.surface()).count(), 0);
    b.type_keys("bc<Esc>u").unwrap();
    assert_eq!(b.buffer().to_string(), "");
    a.type_keys("x<Esc>u").unwrap();
    assert_eq!(a.buffer().to_string(), "");
}

/// An insert group the surface closed behind vi is forgotten, and the
/// session goes on in a new one.
#[test]
fn an_insert_group_closed_behind_vi_is_replaced() {
    let (mut va, mut sa) = (Vi::default(), Surface::from_text(""));
    for k in ["i", "a"] {
        va.handle_key(&mut sa, key(k).unwrap());
    }
    sa.end_group(1);
    for k in ["b", "c", "<Esc>", "u"] {
        va.handle_key(&mut sa, key(k).unwrap());
    }
    assert_eq!(sa.buffer().to_string(), "a");
    assert_eq!(sa.document().history().undo_depth(), 1);
}
