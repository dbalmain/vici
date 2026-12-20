// Regenerate deliberately with: INSTA_UPDATE=always cargo test -p vici --test plain_cases

use vici::fixtures::{parse_plain_cases, run_plain_case};
use vici::{ApplyOptions, Editor, Plain, PlainOp, TextEdit, Viewport};

#[test]
fn plain_cases() {
    let mut snapshot = String::new();
    for case in parse_plain_cases(include_str!("fixtures/plain.vici")) {
        snapshot.push_str(&run_plain_case(&case));
    }
    insta::assert_snapshot!(snapshot);
}

fn check_plain_invariants(editor: &Editor<Plain>, context: &str) {
    let buf = editor.buffer();
    let len = buf.len_bytes();
    let text = buf.to_string();
    let check_pos = |pos: usize, label: &str| {
        assert!(
            pos <= len,
            "{context}: {label} {pos} > len {len} in {text:?}"
        );
        assert!(
            text.is_char_boundary(pos),
            "{context}: {label} {pos} splits UTF-8 in {text:?}"
        );
        assert!(
            !(pos > 0 && pos < len && buf.byte(pos - 1) == b'\r' && buf.byte(pos) == b'\n'),
            "{context}: {label} {pos} sits between CR and LF in {text:?}"
        );
    };
    let cursor = editor.cursor();
    check_pos(cursor, "cursor");
    if let Some(raw_anchor) = editor.surface().anchor() {
        check_pos(raw_anchor, "surface.anchor");
    }
    if let Some(anchor) = editor.input().anchor(editor.surface()) {
        check_pos(anchor, "anchor");
        assert_ne!(
            anchor, cursor,
            "{context}: uncollapsed anchor == cursor ({cursor}) in {text:?}"
        );
        assert_eq!(
            editor.selection(),
            Some(anchor.min(cursor)..anchor.max(cursor)),
            "{context}: selection mismatch"
        );
    } else {
        assert_eq!(editor.selection(), None, "{context}: unexpected selection");
    }
}

const FUZZ_ATOMS: [&str; 4] = ["a", "\r", "\n", "\r\n"];

fn mix_u32(digest: &mut u32, value: u32) {
    *digest ^= value;
    *digest = digest.wrapping_mul(0x0100_0193);
}

fn mix_editor(digest: &mut u32, editor: &Editor<Plain>) {
    for byte in editor.buffer().to_string().bytes() {
        mix_u32(digest, u32::from(byte));
    }
    mix_u32(digest, 0xFF);
    mix_u32(digest, u32::try_from(editor.cursor()).expect("small"));
    mix_u32(
        digest,
        editor
            .input()
            .anchor(editor.surface())
            .map_or(u32::MAX, |a| u32::try_from(a).expect("small")),
    );
    let history = editor.document().history();
    mix_u32(digest, u32::try_from(history.undo_depth()).expect("small"));
    mix_u32(digest, u32::try_from(history.redo_depth()).expect("small"));
}

fn run_fuzz_step(editor: &mut Editor<Plain>, next: &mut impl FnMut() -> usize) {
    let extend = (next() & 1) == 0;
    let op = match next() % 27 {
        0 => PlainOp::MoveLeft { extend },
        1 => PlainOp::MoveRight { extend },
        2 => PlainOp::MoveUp { extend },
        3 => PlainOp::MoveDown { extend },
        4 => PlainOp::MoveWordLeft { extend },
        5 => PlainOp::MoveWordRight { extend },
        6 => PlainOp::MoveRowStart { extend },
        7 => PlainOp::MoveRowEnd { extend },
        8 => PlainOp::MoveDocStart { extend },
        9 => PlainOp::MoveDocEnd { extend },
        10 => PlainOp::PageUp { extend },
        11 => PlainOp::PageDown { extend },
        12 => PlainOp::SelectAll,
        13 => PlainOp::InsertText(FUZZ_ATOMS[next() % FUZZ_ATOMS.len()].to_owned()),
        14 => PlainOp::InsertNewline,
        15 => PlainOp::DeleteBack,
        16 => PlainOp::DeleteForward,
        17 => PlainOp::DeleteWordBack,
        18 => PlainOp::DeleteWordForward,
        19 => PlainOp::Indent,
        20 => PlainOp::Dedent,
        21 => PlainOp::BreakGroup,
        22 => PlainOp::Undo,
        23 => PlainOp::Redo,
        24 => {
            let target = next() % (editor.buffer().len_bytes() + 2);
            editor.jump_to(target);
            return;
        }
        25 => {
            let len = editor.buffer().len_bytes();
            let a = next() % (len + 1);
            let b = next() % (len + 1);
            let repl = if next() % 3 == 0 {
                ""
            } else {
                FUZZ_ATOMS[next() % FUZZ_ATOMS.len()]
            };
            let options = if (next() & 1) == 0 {
                ApplyOptions::default().cursor_after(0)
            } else {
                ApplyOptions::default()
            };
            editor
                .apply_edits(&[TextEdit::new(a.min(b)..a.max(b), repl)], options)
                .expect("valid ASCII range");
            return;
        }
        _ => {
            editor.set_text(FUZZ_ATOMS[next() % FUZZ_ATOMS.len()]);
            return;
        }
    };
    editor.perform(op);
}

/// Property-check Plain's EOF rule across short buffers of `\r`, `\n`, `\r\n`
/// and `'a'`, exercising placement, movement, deletion, indentation, undo/redo
/// and host edits. Mirrors `js/test/plain.test.js` with the same PRNG and
/// state digest so both runtimes agree step-for-step.
#[test]
fn plain_eof_fuzz_short_cr_lf_buffers() {
    let mut state: u32 = 0x5EED_1234;
    let mut next = || -> usize {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        state as usize
    };
    let mut digest: u32 = 0x811C_9DC5;

    for case in 0..300 {
        let count = next() % 5;
        let mut initial = String::new();
        for _ in 0..count {
            initial.push_str(FUZZ_ATOMS[next() % FUZZ_ATOMS.len()]);
        }
        let mut editor = Editor::plain(&initial).with_viewport(Viewport {
            top_row: 0,
            height: 3,
        });
        check_plain_invariants(&editor, &format!("case {case} init"));
        mix_editor(&mut digest, &editor);

        for step in 0..24 {
            run_fuzz_step(&mut editor, &mut next);
            check_plain_invariants(&editor, &format!("case {case} step {step}"));
            mix_editor(&mut digest, &editor);
        }

        // Unwind the entire undo stack back to `initial`.
        for undo in 0..64 {
            let depth = editor.document().history().undo_depth();
            editor.perform(PlainOp::Undo);
            check_plain_invariants(&editor, &format!("case {case} unwind {undo}"));
            mix_editor(&mut digest, &editor);
            if depth == 0 && editor.buffer().to_string() == initial {
                break;
            }
        }
        assert_eq!(
            editor.buffer().to_string(),
            initial,
            "case {case}: full undo did not restore initial buffer"
        );
    }
    assert_eq!(
        digest, 0x91a6_117f,
        "Rust and JS Plain EOF fuzz digests must agree"
    );
}
