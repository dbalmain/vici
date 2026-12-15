//! Minimal edits between two texts, for hosts whose formatter hands back the
//! whole document rather than edits.
//!
//! `js/src/diff.js` is the same algorithm line for line, so both engines
//! produce the same edits; the `diff` step in `editor.vici` pins that.

use std::collections::HashMap;
use std::ops::Range;

use crate::TextEdit;

/// Beyond this many lines inserted plus deleted a pass gives up and treats the
/// whole changed region as one run. It bounds the cost at `O((N + M) · LIMIT)`
/// time and `O(LIMIT²)` memory. A run that big is still split by the
/// whitespace-blind pass, which is what keeps a whole-file re-indent cheap.
const LIMIT: usize = 1000;

/// The lengths of the longest common prefix and suffix of `old` and `new`,
/// not overlapping, each ending on a character boundary of both.
pub(crate) fn common_ends(old: &str, new: &str) -> (usize, usize) {
    let (a, b) = (old.as_bytes(), new.as_bytes());
    let mut prefix = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    while !old.is_char_boundary(prefix) || !new.is_char_boundary(prefix) {
        prefix -= 1;
    }
    let limit = a.len().min(b.len()) - prefix;
    let mut suffix = a
        .iter()
        .rev()
        .zip(b.iter().rev())
        .take(limit)
        .take_while(|(x, y)| x == y)
        .count();
    while !old.is_char_boundary(a.len() - suffix) || !new.is_char_boundary(b.len() - suffix) {
        suffix -= 1;
    }
    (prefix, suffix)
}

/// The edits that turn `old` into `new`, for [`crate::Editor::apply_edits`].
///
/// Lines are diffed first (Myers' algorithm). Each run of changed lines is then
/// split so that a caret inside it keeps its row where the formatter kept the
/// line: the run's lines are diffed again ignoring whitespace, so a re-indented
/// or CRLF-to-LF line is paired with the line it became, and the lines left over
/// are paired one to one when as many went out as came in (a semicolon added
/// to every line). Only lines whose count changed (a re-wrap) stay one edit.
/// Every edit is trimmed to the bytes that differ, so a caret between two
/// changes, or on a re-indented line, stays on its character.
///
/// Cost is `O((N + M) · D)` for `N` and `M` lines and `D` lines inserted
/// plus deleted (a rewritten line counts twice), after the common first and
/// last lines are skipped, and the same again for the whitespace-blind pass
/// over the changed lines. Past `D` = 1000 a pass treats its whole changed
/// region as one run.
#[must_use]
pub fn edits_between(old: &str, new: &str) -> Vec<TextEdit> {
    let old_lines: Vec<&str> = old.split_inclusive('\n').collect();
    let new_lines: Vec<&str> = new.split_inclusive('\n').collect();
    let mut exact = Interner::default();
    let a: Vec<usize> = old_lines.iter().map(|line| exact.id(line)).collect();
    let b: Vec<usize> = new_lines.iter().map(|line| exact.id(line)).collect();
    let starts = |lines: &[&str]| {
        let mut at = vec![0];
        for line in lines {
            at.push(at[at.len() - 1] + line.len());
        }
        at
    };
    let (old_at, new_at) = (starts(&old_lines), starts(&new_lines));
    let mut loose = Interner::default();
    let mut edits: Vec<TextEdit> = Vec::new();
    for hunk in line_hunks(&a, &b) {
        let ka: Vec<usize> = old_lines[hunk.old.clone()]
            .iter()
            .map(|line| loose.id(&without_space(line)))
            .collect();
        let kb: Vec<usize> = new_lines[hunk.new.clone()]
            .iter()
            .map(|line| loose.id(&without_space(line)))
            .collect();
        for piece in pieces(&hunk, &ka, &kb) {
            let range = old_at[piece.old.start]..old_at[piece.old.end];
            let text = &new[new_at[piece.new.start]..new_at[piece.new.end]];
            let (prefix, suffix) = common_ends(&old[range.clone()], text);
            if prefix + suffix == range.len() && prefix + suffix == text.len() {
                continue;
            }
            let range = range.start + prefix..range.end - suffix;
            let text = &text[prefix..text.len() - suffix];
            // Pieces that touch once trimmed (a paired line and the line
            // inserted after it) are one edit: two at one offset say less.
            match edits.last_mut() {
                Some(last) if last.range.end == range.start => {
                    last.range.end = range.end;
                    last.text.push_str(text);
                }
                _ => edits.push(TextEdit::new(range, text)),
            }
        }
    }
    edits
}

/// Line ids: equal lines get equal ids.
#[derive(Default)]
struct Interner(HashMap<String, usize>);

impl Interner {
    fn id(&mut self, line: &str) -> usize {
        let next = self.0.len();
        *self.0.entry(line.to_owned()).or_insert(next)
    }
}

/// `line` without ASCII whitespace, the key for the whitespace-blind pass.
fn without_space(line: &str) -> String {
    line.chars()
        .filter(|ch| !matches!(ch, ' ' | '\t' | '\r' | '\n' | '\x0b' | '\x0c'))
        .collect()
}

/// Split a hunk of changed lines into the runs that become edits. `ka` and
/// `kb` are the whitespace-blind keys of its old and new lines. Lines whose
/// keys match pair one to one; so do the lines of a leftover run with as many
/// old lines as new; any other leftover run stays whole.
fn pieces(hunk: &Hunk, ka: &[usize], kb: &[usize]) -> Vec<Hunk> {
    let mut out = Vec::new();
    let pair = |out: &mut Vec<Hunk>, old: Range<usize>, new: usize| {
        for (offset, x) in old.enumerate() {
            out.push(Hunk {
                old: x..x + 1,
                new: new + offset..new + offset + 1,
            });
        }
    };
    let (mut x, mut y) = (0, 0);
    for run in line_hunks(ka, kb) {
        pair(
            &mut out,
            hunk.old.start + x..hunk.old.start + run.old.start,
            hunk.new.start + y,
        );
        if run.old.len() == run.new.len() {
            pair(
                &mut out,
                hunk.old.start + run.old.start..hunk.old.start + run.old.end,
                hunk.new.start + run.new.start,
            );
        } else {
            out.push(Hunk {
                old: hunk.old.start + run.old.start..hunk.old.start + run.old.end,
                new: hunk.new.start + run.new.start..hunk.new.start + run.new.end,
            });
        }
        (x, y) = (run.old.end, run.new.end);
    }
    pair(
        &mut out,
        hunk.old.start + x..hunk.old.end,
        hunk.new.start + y,
    );
    out
}

/// A run of changed lines: `old` lines replaced by `new` lines.
struct Hunk {
    old: Range<usize>,
    new: Range<usize>,
}

/// The runs of lines that differ between `a` and `b`, in order.
fn line_hunks(a: &[usize], b: &[usize]) -> Vec<Hunk> {
    let head = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let tail = a[head..]
        .iter()
        .rev()
        .zip(b[head..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let (a, b) = (&a[head..a.len() - tail], &b[head..b.len() - tail]);
    let whole = || Hunk {
        old: head..head + a.len(),
        new: head..head + b.len(),
    };
    if a.is_empty() && b.is_empty() {
        return Vec::new();
    }
    if a.is_empty() || b.is_empty() {
        return vec![whole()];
    }
    let Some(steps) = myers(a, b) else {
        return vec![whole()];
    };
    let mut hunks: Vec<Hunk> = Vec::new();
    for (x, y, deleted) in steps {
        let (x, y) = (x + head, y + head);
        match hunks.last_mut() {
            Some(hunk) if hunk.old.end == x && hunk.new.end == y => {}
            _ => hunks.push(Hunk {
                old: x..x,
                new: y..y,
            }),
        }
        let hunk = hunks.last_mut().expect("pushed above");
        if deleted {
            hunk.old.end += 1;
        } else {
            hunk.new.end += 1;
        }
    }
    hunks
}

/// The shortest edit script from `old` to `new`, as `(x, y, deleted)` steps in
/// order: delete `old[x]`, or insert `new[y]`, at old line `x` and new line `y`.
/// `None` past [`LIMIT`] steps.
#[expect(
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "line counts are far below isize::MAX, and x and y never go negative"
)]
fn myers(old: &[usize], new: &[usize]) -> Option<Vec<(usize, usize, bool)>> {
    let (old_len, new_len) = (old.len() as isize, new.len() as isize);
    let limit = (old_len + new_len).min(LIMIT as isize);
    // `reach[k + limit + 1]` is the furthest x reached on diagonal k = x - y.
    let at = |k: isize| (k + limit + 1) as usize;
    let mut reach = vec![0_isize; 2 * limit as usize + 3];
    let mut trace: Vec<Vec<isize>> = Vec::new();
    let mut found = None;
    'search: for d in 0..=limit {
        for k in (-d..=d).step_by(2) {
            let mut x = if k == -d || (k != d && reach[at(k - 1)] < reach[at(k + 1)]) {
                reach[at(k + 1)]
            } else {
                reach[at(k - 1)] + 1
            };
            let mut y = x - k;
            while x < old_len && y < new_len && old[x as usize] == new[y as usize] {
                x += 1;
                y += 1;
            }
            reach[at(k)] = x;
            if x >= old_len && y >= new_len {
                found = Some(d);
                break 'search;
            }
        }
        trace.push(reach[at(-d)..=at(d)].to_vec());
    }
    let found = found?;
    let mut steps = Vec::new();
    let (mut x, mut y) = (old_len, new_len);
    for d in (1..=found).rev() {
        let previous = &trace[d as usize - 1];
        let get = |k: isize| previous[(k + d - 1) as usize];
        let k = x - y;
        let down = k == -d || (k != d && get(k - 1) < get(k + 1));
        let from_k = if down { k + 1 } else { k - 1 };
        let from_x = get(from_k);
        let from_y = from_x - from_k;
        steps.push((from_x as usize, from_y as usize, !down));
        x = from_x;
        y = from_y;
    }
    steps.reverse();
    Some(steps)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(old: &str, edits: &[TextEdit]) -> String {
        let mut out = old.to_owned();
        for edit in edits.iter().rev() {
            out.replace_range(edit.range.clone(), &edit.text);
        }
        out
    }

    #[test]
    fn common_ends_stop_at_character_boundaries() {
        // é and è share their first byte; a byte-wise prefix would split it.
        assert_eq!(common_ends("café", "cafè"), (3, 0));
        // é and © share only their last byte: a byte-wise suffix would split it.
        assert_eq!(common_ends("aé", "a©"), (1, 0));
        assert_eq!(common_ends("aé", "bé"), (0, 2));
        assert_eq!(common_ends("Ωx", "Ωx"), (3, 0));
        // Prefix and suffix never overlap: "aa" -> "aaa" inserts one "a".
        assert_eq!(common_ends("aa", "aaa"), (2, 0));
    }

    #[test]
    fn distant_changes_become_separate_edits() {
        let old = "x=1\nkeep\nkeep\ny=2\n";
        let new = "x = 1\nkeep\nkeep\ny = 2\n";
        let edits = edits_between(old, new);
        assert_eq!(
            edits,
            [TextEdit::new(1..2, " = "), TextEdit::new(15..16, " = "),]
        );
        assert_eq!(apply(old, &edits), new);
    }

    #[test]
    fn edits_rebuild_the_new_text() {
        let cases = [
            ("", ""),
            ("", "a\n"),
            ("a\n", ""),
            ("a\nb\nc\n", "a\nc\n"),
            ("a\nb", "a\nb\n"),
            ("one\ntwo\nthree\n", "zero\none\nthree\nfour\n"),
            ("é\nx\n", "è\nx\ny"),
            ("a\nb\na\nb\n", "b\na\nb\na\n"),
        ];
        for (old, new) in cases {
            assert_eq!(
                apply(old, &edits_between(old, new)),
                new,
                "{old:?} -> {new:?}"
            );
        }
    }

    #[test]
    fn identical_texts_need_no_edits() {
        assert_eq!(edits_between("a\nb\n", "a\nb\n"), []);
    }

    fn rows(count: usize, line: impl Fn(usize) -> String) -> String {
        (0..count).map(line).collect()
    }

    #[test]
    fn past_the_limit_a_reindent_is_still_one_edit_per_line() {
        // Every line changed: the exact pass gives up (D = 2400) and the
        // whitespace-blind pass pairs each line with the one it became.
        let old = rows(1200, |i| format!("{i}\n"));
        let new = rows(1200, |i| format!("    {i}\n"));
        let edits = edits_between(&old, &new);
        assert_eq!(edits.len(), 1200);
        assert_eq!(edits[1], TextEdit::new(2..2, "    "));
        assert_eq!(apply(&old, &edits), new);
    }

    #[test]
    fn past_the_limit_a_changed_line_count_is_one_edit() {
        let old = rows(1200, |i| format!("{i}\n"));
        let new = rows(1201, |i| format!("{i}x\n"));
        let edits = edits_between(&old, &new);
        assert_eq!(edits.len(), 1);
        assert_eq!(apply(&old, &edits), new);
    }

    #[test]
    fn a_changed_run_pairs_lines_one_to_one_when_its_count_holds() {
        // Semicolons: nothing matches ignoring whitespace, but three lines went
        // out and three came in, so each pairs with its own row.
        let old = "let a = 1\nlet b = 2\nlet c = 3\n";
        let new = "let a = 1;\nlet b = 2;\nlet c = 3;\n";
        assert_eq!(
            edits_between(old, new),
            [
                TextEdit::new(9..9, ";"),
                TextEdit::new(19..19, ";"),
                TextEdit::new(29..29, ";"),
            ]
        );
    }

    #[test]
    fn a_rewrapped_line_stays_whole_while_its_reindented_neighbours_pair() {
        // One line becomes two and the rest are re-indented, so the run's line
        // count changes: pairing by position would put `let a` against the
        // rewrap's second half. The whitespace-blind pass pairs it with itself.
        let old = "{\nlet total = sum + tax;\nlet a = 1;\n}\n";
        let new = "{\n    let total = sum\n        + tax;\n    let a = 1;\n}\n";
        let edits = edits_between(old, new);
        assert_eq!(
            edits,
            [
                TextEdit::new(2..17, "    let total = sum\n       "),
                TextEdit::new(25..25, "    "),
            ]
        );
        assert_eq!(apply(old, &edits), new);
    }
}
