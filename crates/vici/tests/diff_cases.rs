// `edits_between` on seeded random text pairs: every case must rebuild the new
// text through `apply_edits`, and the edits are pinned in a snapshot that
// `js/test/diff.test.js` checks `editsBetween` against, byte for byte. The
// generator is duplicated there line for line; it is test input, not the rule
// under test, so a divergence shows up as a snapshot mismatch.
//
// Regenerate deliberately with: INSTA_UPDATE=always cargo test -p vici --test diff_cases

use std::fmt::Write;

use vici::{ApplyOptions, Editor, TextEdit, edits_between};

const CASES: u32 = 600;

const ATOMS: [&str; 16] = [
    "a", "b", "c", "\n", "\n", "\r\n", "é", "è", "©", "😀", " ", "  ", "\t", ";", "ab\n", "x",
];

/// A 31-bit LCG; JS reproduces it exactly with `Math.imul`.
struct Rng(u32);

impl Rng {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_mul(1_103_515_245).wrapping_add(12_345) & 0x7fff_ffff;
        self.0
    }

    fn below(&mut self, bound: usize) -> usize {
        self.next() as usize % bound
    }
}

fn atoms(rng: &mut Rng, count: usize) -> String {
    (0..count).map(|_| ATOMS[rng.below(ATOMS.len())]).collect()
}

fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// A formatter-ish change: character edits, or a whole-text line rewrite
/// (indent every line, a `;` on every line, CRLF to LF and back).
fn mutate(rng: &mut Rng, old: &str) -> String {
    let mut text = old.to_owned();
    let ops = 1 + rng.below(3);
    for _ in 0..ops {
        let mut chars: Vec<char> = text.chars().collect();
        let op = rng.below(6);
        let at = rng.below(chars.len() + 1);
        text = match op {
            0 => {
                let count = 1 + rng.below(3);
                let insert: Vec<char> = atoms(rng, count).chars().collect();
                chars.splice(at..at, insert);
                chars.into_iter().collect()
            }
            1 => {
                let end = (at + rng.below(4)).min(chars.len());
                chars.drain(at..end);
                chars.into_iter().collect()
            }
            2 => {
                let end = (at + rng.below(3)).min(chars.len());
                let count = 1 + rng.below(3);
                let insert: Vec<char> = atoms(rng, count).chars().collect();
                chars.splice(at..end, insert);
                chars.into_iter().collect()
            }
            3 => lines(&text).iter().flat_map(|line| ["  ", line]).collect(),
            4 => lines(&text)
                .iter()
                .flat_map(|line| match line.strip_suffix('\n') {
                    Some(body) => [body, ";\n"],
                    None => [*line, ";"],
                })
                .collect(),
            _ if text.contains("\r\n") => text.replace("\r\n", "\n"),
            _ => text.replace('\n', "\r\n"),
        };
    }
    text
}

fn hex(text: &str) -> String {
    text.bytes().fold(String::new(), |mut out, byte| {
        write!(out, "{byte:02x}").expect("writing to a String cannot fail");
        out
    })
}

/// The properties every answer must have, checked through the real editor.
fn check(index: u32, old: &str, new: &str, edits: &[TextEdit]) {
    for pair in edits.windows(2) {
        assert!(
            pair[0].range.end < pair[1].range.start,
            "{index}: edits must be ordered and apart: {edits:?}"
        );
    }
    for edit in edits {
        assert!(
            !edit.range.is_empty() || !edit.text.is_empty(),
            "{index}: empty edit"
        );
    }
    let mut editor = Editor::from_text(old);
    let effects = editor
        .apply_edits(edits, ApplyOptions::default())
        .unwrap_or_else(|error| panic!("{index}: refused: {error}"));
    assert_eq!(editor.buffer().to_string(), new, "{index}: wrong text");
    // Already fully trimmed: `apply_edits` neither drops nor merges anything.
    assert_eq!(effects.len(), edits.len(), "{index}: trimmed again");
}

#[test]
fn diff_cases() {
    let mut rng = Rng(1);
    let mut snapshot = String::new();
    for index in 0..CASES {
        let old = if rng.below(10) == 0 {
            String::new()
        } else {
            let count = rng.below(40);
            atoms(&mut rng, count)
        };
        let new = if rng.below(20) == 0 {
            String::new()
        } else if rng.below(5) == 0 {
            let count = rng.below(40);
            atoms(&mut rng, count)
        } else {
            mutate(&mut rng, &old)
        };
        let edits = edits_between(&old, &new);
        check(index, &old, &new, &edits);
        write!(snapshot, "{index}:").expect("writing to a String cannot fail");
        for edit in &edits {
            write!(
                snapshot,
                " {}..{}={}",
                edit.range.start,
                edit.range.end,
                hex(&edit.text)
            )
            .expect("writing to a String cannot fail");
        }
        snapshot.push('\n');
    }
    insta::assert_snapshot!(snapshot);
}
