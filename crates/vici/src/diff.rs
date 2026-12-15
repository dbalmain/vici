//! Minimal edits between two texts, for hosts whose formatter hands back the
//! whole document rather than edits.
//!
//! `js/src/diff.js` is the same algorithm line for line, so both engines
//! produce the same edits; the `diff` step in `editor.vici` pins that.

use std::collections::HashMap;
use std::ops::Range;

use crate::TextEdit;

/// Beyond this many lines inserted plus deleted the diff gives up and replaces the whole
/// changed region in one edit. It bounds the cost at `O((N + M) · LIMIT)` time
/// and `O(LIMIT²)` memory; a change that big has no caret worth keeping.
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
/// Lines are diffed first (Myers' algorithm), then each run of changed lines
/// becomes one edit trimmed to the bytes that differ. So a caret between two
/// distant changes is outside both edits and stays where it is, which a single
/// whole-text replacement cannot give.
///
/// Cost is `O((N + M) · D)` for `N` and `M` lines and `D` lines inserted
/// plus deleted (a rewritten line counts twice), after the common first and
/// last lines are skipped. Past `D` = 1000 it returns one edit over the whole
/// changed region instead.
#[must_use]
pub fn edits_between(old: &str, new: &str) -> Vec<TextEdit> {
    let old_lines: Vec<&str> = old.split_inclusive('\n').collect();
    let new_lines: Vec<&str> = new.split_inclusive('\n').collect();
    let mut ids = HashMap::new();
    let mut intern = |line: &str| {
        let next = ids.len();
        *ids.entry(line.to_owned()).or_insert(next)
    };
    let a: Vec<usize> = old_lines.iter().map(|line| intern(line)).collect();
    let b: Vec<usize> = new_lines.iter().map(|line| intern(line)).collect();
    let starts = |lines: &[&str]| {
        let mut at = vec![0];
        for line in lines {
            at.push(at[at.len() - 1] + line.len());
        }
        at
    };
    let (old_at, new_at) = (starts(&old_lines), starts(&new_lines));
    let mut edits = Vec::new();
    for hunk in line_hunks(&a, &b) {
        let range = old_at[hunk.old.start]..old_at[hunk.old.end];
        let text = &new[new_at[hunk.new.start]..new_at[hunk.new.end]];
        let (prefix, suffix) = common_ends(&old[range.clone()], text);
        if prefix + suffix == range.len() && prefix + suffix == text.len() {
            continue;
        }
        edits.push(TextEdit::new(
            range.start + prefix..range.end - suffix,
            &text[prefix..text.len() - suffix],
        ));
    }
    edits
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

    #[test]
    fn past_the_limit_one_edit_covers_the_changed_region() {
        let rows = |tail: &str| -> String {
            (0..1200)
                .flat_map(|i| [i.to_string(), tail.to_owned()])
                .collect()
        };
        let (old, new) = (rows("\n"), rows("x\n"));
        let (old, new) = (format!("head\n{old}tail\n"), format!("head\n{new}tail\n"));
        let edits = edits_between(&old, &new);
        // Under the limit this would be 1200 edits, one per row.
        assert_eq!(edits.len(), 1);
        assert_eq!(apply(&old, &edits), new);
    }
}
