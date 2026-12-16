//! Minimal edits between two texts, for hosts whose formatter hands back the
//! whole document rather than edits.
//!
//! `js/src/diff.js` is the same algorithm line for line, so both engines
//! produce the same edits; the `diff` step in `editor.vici` pins that.

use std::collections::HashMap;
use std::ops::Range;

use crate::TextEdit;

/// Beyond this many ids inserted plus deleted (lines or tokens) Myers'
/// search gives up. It bounds the search at `O((N + M) · LIMIT)` time and
/// `O(LIMIT²)` memory; past it the ids found once on each side anchor the
/// diff, or a run of lines is paired line by line.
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
/// Lines are diffed first, with Myers' algorithm; past the limit, lines found
/// once on each side anchor the diff, as in patience diff, and the stretches
/// between anchors are anchored again iteratively on what is unique within
/// them. The charged spans across those passes are capped at four times the
/// trimmed input (what lies between the common ends), plus `O(K log K)` for the
/// longest-increasing-subsequence search over `K` unique-match candidates in a
/// pass. An interval reached after the budget is exhausted skips the direct
/// diff and anchor search for that interval (even if unique matches exist) and,
/// like an interval with nothing unique, tries aligning lines on
/// whitespace-blind keys within the 1000-step limit before falling back to
/// proportional strips of under 1000 ids, each diffed on its own. Neighbouring
/// runs of changed lines are
/// grouped when the unchanged lines between them are a single line or hold no
/// word (blank lines, `}`): a line diff matches those for free, often to the
/// wrong one when a formatter re-indents or re-wraps. Each group is then diffed
/// by token with whitespace set aside, where a token is a run of word
/// characters (ASCII letters, digits, `_` and any non-ASCII character) or any
/// other single character. Whatever differs between two matching tokens becomes
/// an edit, trimmed to the bytes that differ. So a caret normally stays on its
/// character wherever the formatter kept the token it is on: through a
/// re-indent, a re-wrap, a semicolon added to every line, CRLF to LF, or a line
/// added or removed. A line changed by at most one token, once trimmed, becomes
/// its edit without a token diff (so character retention is best effort when
/// byte trimming crosses a token boundary, for example `"foo foobar"` to
/// `"foobar"`), and where the text between two kept tokens spans lines
/// that correspond on both sides, each keeps its line feed, so a re-indented
/// blank row is its own edit.
///
/// When a group's tokens differ past the limit, or keep no token across more
/// than one line, each run in it is diffed alone. A run that still does has its
/// lines paired first (ignoring whitespace, then one to one where as many went
/// out as came in), and each pair or leftover run is diffed by token, anchored
/// the same way on the tokens found once on each side. Caret preservation is
/// also best effort where distinct lines share a whitespace-blind key, or once
/// proportional strips are used — whether triggered by absent anchors or an
/// exhausted budget — where unevenly shifted runs may lose exact-occurrence
/// alignment (moved lines also remain a deletion plus insertion).
///
/// Cost is `O((N + M) · D)` for `N` and `M` lines and `D` lines inserted plus
/// deleted, after the common first and last lines are skipped, plus the same
/// for the tokens of the changed runs, with each `D` at most 1000. Past it,
/// charged spans are capped at `4 · (N' + M')` on the trimmed input plus
/// `O(K log K)` for the LIS over `K` candidates in a pass, whitespace-blind
/// fallback stays within the 1000-step limit, and each strip costs at most
/// `1000²`. It runs on the calling thread: about 3 to 30 ms in Rust and 10 to
/// 65 ms in JS for a 10,000-line document, the high end when every line
/// changed.
#[must_use]
pub fn edits_between(old: &str, new: &str) -> Vec<TextEdit> {
    let old_lines: Vec<&str> = old.split_inclusive('\n').collect();
    let new_lines: Vec<&str> = new.split_inclusive('\n').collect();
    let mut exact = Interner::default();
    // Each line by its id, for the whitespace-blind keys anchoring may ask for.
    let mut by_id: Vec<&str> = Vec::new();
    let (mut a, mut b): (Vec<usize>, Vec<usize>) = (Vec::new(), Vec::new());
    for (lines, ids) in [(&old_lines, &mut a), (&new_lines, &mut b)] {
        for &line in lines {
            let id = exact.id(line);
            if id == by_id.len() {
                by_id.push(line);
            }
            ids.push(id);
        }
    }
    let mut loose = Interner::default();
    let mut keys: Vec<Option<usize>> = vec![None; by_id.len()];
    let found = {
        let mut blind =
            |id: usize| *keys[id].get_or_insert_with(|| loose.id(&without_space(by_id[id])));
        anchored(&a, &b, Some(&mut blind)).0
    };
    let starts = |lines: &[&str]| {
        let mut at = vec![0];
        for line in lines {
            at.push(at[at.len() - 1] + line.len());
        }
        at
    };
    let mut diff = Diff {
        old,
        new,
        old_at: starts(&old_lines),
        new_at: starts(&new_lines),
        old_lines: &old_lines,
        new_lines: &new_lines,
        loose,
        words: Interner::default(),
        edits: Vec::new(),
    };
    for group in clusters(&found, &old_lines) {
        let span = Hunk {
            old: group[0].old.start..group[group.len() - 1].old.end,
            new: group[0].new.start..group[group.len() - 1].new.end,
        };
        if group.len() > 1 && diff.refine(&span, false) {
            continue;
        }
        for hunk in group {
            if !diff.refine(hunk, false) {
                diff.by_lines(hunk);
            }
        }
    }
    diff.edits
}

/// The texts being diffed and the edits found so far.
struct Diff<'a> {
    old: &'a str,
    new: &'a str,
    old_lines: &'a [&'a str],
    new_lines: &'a [&'a str],
    old_at: Vec<usize>,
    new_at: Vec<usize>,
    loose: Interner,
    words: Interner,
    edits: Vec<TextEdit>,
}

impl Diff<'_> {
    /// Edits for a run of old lines and the new lines it became: diff their
    /// tokens, whitespace aside, and emit what changed between each pair of
    /// matching tokens. Unless `force`, `false`, with nothing emitted, if the
    /// tokens differ past the limit or keep none across more than one line.
    fn refine(&mut self, run: &Hunk, force: bool) -> bool {
        let was = &self.old[self.old_at[run.old.start]..self.old_at[run.old.end]];
        let now = &self.new[self.new_at[run.new.start]..self.new_at[run.new.end]];
        if was == now {
            return true;
        }
        if run.old.len() <= 1
            && run.new.len() <= 1
            && self.local(was, now, self.old_at[run.old.start])
        {
            return true;
        }
        let before = tokens(was, &mut self.words);
        let after = tokens(now, &mut self.words);
        let changes = if force {
            anchored(&before.ids, &after.ids, None).0
        } else {
            match hunks(&before.ids, &after.ids, Past::None) {
                Some(changes) => changes,
                None => return false,
            }
        };
        // A token diff that keeps no token says nothing about which line became
        // which, so unless the lines were already paired, pair them first.
        let kept = before.ids.len() - changes.iter().map(|c| c.old.len()).sum::<usize>();
        if !force
            && kept == 0
            && !before.ids.is_empty()
            && !after.ids.is_empty()
            && (run.old.len() > 1 || run.new.len() > 1)
        {
            return false;
        }
        let base = self.old_at[run.old.start];
        let (mut x, mut y, mut x0, mut y0) = (0, 0, 0, 0);
        let ends = changes
            .iter()
            .map(|change| (change.old.start, change.old.end, change.new.end))
            .chain(std::iter::once((
                before.ids.len(),
                before.ids.len(),
                after.ids.len(),
            )));
        for (stop, next_x, next_y) in ends {
            while x < stop {
                self.gap(base, &before, &after, (x0, y0), (x, y));
                (x0, y0) = (x + 1, y + 1);
                x += 1;
                y += 1;
            }
            (x, y) = (next_x, next_y);
        }
        self.gap(
            base,
            &before,
            &after,
            (x0, y0),
            (before.ids.len(), after.ids.len()),
        );
        true
    }

    /// The edit for the text between the tokens matched before `x0`/`y0` and
    /// the tokens `x`/`y`, if it changed.
    fn gap(
        &mut self,
        base: usize,
        before: &Tokens,
        after: &Tokens,
        (x0, y0): (usize, usize),
        (x, y): (usize, usize),
    ) {
        let from = if x0 == 0 { 0 } else { before.end[x0 - 1] };
        let to = before.start.get(x).copied().unwrap_or(before.text.len());
        let was = &before.text[from..to];
        let now = &after.text[if y0 == 0 { 0 } else { after.end[y0 - 1] }
            ..after.start.get(y).copied().unwrap_or(after.text.len())];
        if was == now {
            return;
        }
        let at = base + from;
        let (prefix, suffix) = common_ends(was, now);
        let (gone, come) = (
            &was[prefix..was.len() - suffix],
            &now[prefix..now.len() - suffix],
        );
        // With no line feed among the bytes that differ, the rows already
        // correspond, and pairing them would find this same edit.
        if !gone.contains('\n') && !come.contains('\n') {
            self.push(at + prefix..at + was.len() - suffix, come);
            return;
        }
        let (olds, news) = (rows(was), rows(now));
        // Rows on both sides that correspond: as many on each, or only
        // whitespace. The first rows pair with the first, the last with the
        // last, and the rows one side has over go in or out between, so a
        // re-indented blank row or a CR dropped from CRLF stays its own edit.
        if olds.len() == 1
            || news.len() == 1
            || (olds.len() != news.len() && !(blank(was) && blank(now)))
        {
            self.push(at + prefix..at + was.len() - suffix, come);
            return;
        }
        let both = olds.len().min(news.len()) - 1;
        let mut byte = at;
        for (old, new) in olds[..both].iter().zip(&news[..both]) {
            self.emit(old, new, byte);
            byte += old.len();
        }
        let gone = olds[both..olds.len() - 1].concat();
        self.emit(&gone, &news[both..news.len() - 1].concat(), byte);
        self.emit(
            olds[olds.len() - 1],
            news[news.len() - 1],
            byte + gone.len(),
        );
    }

    /// The edit that turns `was`, at byte `at` of the old text, into `now`,
    /// trimmed to the bytes that differ; none if they are equal.
    fn emit(&mut self, was: &str, now: &str, at: usize) {
        if was == now {
            return;
        }
        let (prefix, suffix) = common_ends(was, now);
        self.push(
            at + prefix..at + was.len() - suffix,
            &now[prefix..now.len() - suffix],
        );
    }

    /// Emit the edit from `was` to `now` as it is, if once trimmed it stays on
    /// one row and holds at most one token on each side, not the same one: then
    /// there is nothing to align, and a token diff would only cost (a megabyte
    /// of minified code) or match the wrong copy of a repeated `;`.
    fn local(&mut self, was: &str, now: &str, at: usize) -> bool {
        let (prefix, suffix) = common_ends(was, now);
        let (gone, come) = (
            &was[prefix..was.len() - suffix],
            &now[prefix..now.len() - suffix],
        );
        match (lone(gone), lone(come)) {
            (Lone::One(a), Lone::One(b)) if a == b => false,
            (Lone::Many, _) | (_, Lone::Many) => false,
            _ => {
                self.push(at + prefix..at + was.len() - suffix, come);
                true
            }
        }
    }

    /// Changes that touch once trimmed are one edit: two at one offset say
    /// less.
    fn push(&mut self, range: Range<usize>, text: &str) {
        match self.edits.last_mut() {
            Some(last) if last.range.end == range.start => {
                last.range.end = range.end;
                last.text.push_str(text);
            }
            _ => self.edits.push(TextEdit::new(range, text)),
        }
    }

    /// Too many tokens changed to diff a run whole: pair its lines first.
    fn by_lines(&mut self, run: &Hunk) {
        let ka: Vec<usize> = self.old_lines[run.old.clone()]
            .iter()
            .map(|line| self.loose.id(&without_space(line)))
            .collect();
        let kb: Vec<usize> = self.new_lines[run.new.clone()]
            .iter()
            .map(|line| self.loose.id(&without_space(line)))
            .collect();
        for piece in pieces(run, &ka, &kb) {
            self.refine(&piece, true);
        }
    }
}

/// Ids: equal strings get equal ids.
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
    line.chars().filter(|&ch| !is_space(ch)).collect()
}

/// The tokens of a text other than whitespace, as ids, with the byte offsets
/// where each starts and ends.
struct Tokens<'a> {
    text: &'a str,
    ids: Vec<usize>,
    start: Vec<usize>,
    end: Vec<usize>,
}

/// Cut `text` into tokens: a run of word characters (ASCII letters, digits,
/// `_`, and any non-ASCII character) or any other single character, whose id
/// is its code; `words` numbers the words from 128.
fn tokens<'a>(text: &'a str, words: &mut Interner) -> Tokens<'a> {
    let mut out = Tokens {
        text,
        ids: Vec::new(),
        start: Vec::new(),
        end: Vec::new(),
    };
    let mut chars = text.char_indices().peekable();
    while let Some((at, ch)) = chars.next() {
        if is_word(ch) {
            let mut stop = at + ch.len_utf8();
            while let Some(&(next, ch)) = chars.peek() {
                if !is_word(ch) {
                    break;
                }
                stop = next + ch.len_utf8();
                chars.next();
            }
            out.ids.push(128 + words.id(&text[at..stop]));
            out.start.push(at);
            out.end.push(stop);
        } else if !is_space(ch) {
            out.ids.push(ch as usize);
            out.start.push(at);
            out.end.push(at + 1);
        }
    }
    out
}

/// ASCII letters, digits, `_`, and every non-ASCII character.
fn is_word(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_' || !ch.is_ascii()
}

/// ASCII whitespace: space, tab, line feed, vertical tab, form feed, carriage
/// return.
fn is_space(ch: char) -> bool {
    matches!(ch, ' ' | '\t' | '\n' | '\x0b' | '\x0c' | '\r')
}

/// `text` cut after each line feed; the last row holds what follows the last.
fn rows(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    for (at, _) in text.match_indices('\n') {
        out.push(&text[start..=at]);
        start = at + 1;
    }
    out.push(&text[start..]);
    out
}

/// Whether `text` is only ASCII whitespace.
fn blank(text: &str) -> bool {
    text.chars().all(is_space)
}

/// What [`lone`] finds in a stretch of text.
enum Lone<'a> {
    /// No token.
    None,
    /// One token, this one.
    One(&'a str),
    /// More than one token, or a line feed.
    Many,
}

/// The one token in `text`, if there is at most one and no line feed.
fn lone(text: &str) -> Lone<'_> {
    let mut found = Lone::None;
    let mut chars = text.char_indices().peekable();
    while let Some((start, ch)) = chars.next() {
        if ch == '\n' {
            return Lone::Many;
        }
        if is_space(ch) {
            continue;
        }
        if matches!(found, Lone::One(_)) {
            return Lone::Many;
        }
        let mut end = start + ch.len_utf8();
        if is_word(ch) {
            while let Some(&(at, next)) = chars.peek() {
                if !is_word(next) {
                    break;
                }
                end = at + next.len_utf8();
                chars.next();
            }
        }
        found = Lone::One(&text[start..end]);
    }
    found
}

/// Hunks grouped across the unchanged lines between them when those are a
/// single line or hold no word. A line diff matches a `}`, a blank line or a
/// lone line that happens to recur for free, often to the wrong one when a
/// formatter re-indents or re-wraps, so only a token diff over the whole group
/// can say which line became which.
fn clusters<'a>(found: &'a [Hunk], old_lines: &[&str]) -> Vec<Vec<&'a Hunk>> {
    let mut out: Vec<Vec<&Hunk>> = Vec::new();
    for hunk in found {
        match out.last_mut() {
            Some(group)
                if {
                    let between = &old_lines[group[group.len() - 1].old.end..hunk.old.start];
                    between.len() == 1 || !between.iter().any(|line| line.chars().any(is_word))
                } =>
            {
                group.push(hunk);
            }
            _ => out.push(vec![hunk]),
        }
    }
    out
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

/// A run of changed lines or tokens: `old` replaced by `new`.
struct Hunk {
    old: Range<usize>,
    new: Range<usize>,
}

/// The runs of lines that differ between `a` and `b`, in order; past the
/// limit, everything between the common first and last lines.
fn line_hunks(a: &[usize], b: &[usize]) -> Vec<Hunk> {
    hunks(a, b, Past::Whole).expect("a whole run never gives up")
}

/// What [`hunks`] does past the limit.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Past {
    /// Give up.
    None,
    /// Call everything between the common ends one run.
    Whole,
}

/// The runs of ids that differ between `a` and `b`, in order.
fn hunks(a: &[usize], b: &[usize], past: Past) -> Option<Vec<Hunk>> {
    let (head, tail) = ends(a, b);
    let all = Hunk {
        old: head..a.len() - tail,
        new: head..b.len() - tail,
    };
    if all.old.is_empty() && all.new.is_empty() {
        return Some(Vec::new());
    }
    if all.old.is_empty() || all.new.is_empty() {
        return Some(vec![all]);
    }
    let (mid_a, mid_b) = (&a[all.old.clone()], &b[all.new.clone()]);
    if mid_a.len() + mid_b.len() > LIMIT {
        // Counting is linear: two sides that share no id differ in full, and
        // a script sure to pass the limit is refused before the search pays.
        let lower = apart(mid_a, mid_b);
        if lower == mid_a.len() + mid_b.len() {
            return Some(vec![all]);
        }
        if lower > LIMIT {
            return match past {
                Past::None => None,
                Past::Whole => Some(vec![all]),
            };
        }
    }
    let Some(steps) = myers(mid_a, mid_b) else {
        return match past {
            Past::None => None,
            Past::Whole => Some(vec![all]),
        };
    };
    let mut out = Vec::new();
    for (x, y, deleted) in steps {
        let (x, y) = (x + head, y + head);
        add(
            &mut out,
            if deleted {
                Hunk {
                    old: x..x + 1,
                    new: y..y,
                }
            } else {
                Hunk {
                    old: x..x,
                    new: y..y + 1,
                }
            },
        );
    }
    Some(out)
}

/// How many ids `a` and `b` share at the start, and then at the end.
fn ends(a: &[usize], b: &[usize]) -> (usize, usize) {
    let head = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let tail = a[head..]
        .iter()
        .rev()
        .zip(b[head..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    (head, tail)
}

/// Append `hunk` to `out`, joining it to the last hunk when they touch.
fn add(out: &mut Vec<Hunk>, hunk: Hunk) {
    match out.last_mut() {
        Some(last) if last.old.end == hunk.old.start && last.new.end == hunk.new.start => {
            last.old.end = hunk.old.end;
            last.new.end = hunk.new.end;
        }
        _ => out.push(hunk),
    }
}

/// How many ids, as a multiple of both inputs' length, anchoring may scan in
/// all. Each level of anchoring scans what is left between its anchors, so a
/// pair built to yield one new anchor per level would cost quadratic time.
const WORK: usize = 4;

/// The runs of ids that differ between `a` and `b`, in order, never giving up.
/// Past the limit the ids found once on each side anchor the diff (patience
/// diff) and the stretches between anchors are diffed the same way, until the
/// ids scanned reach [`WORK`] times the length of what differs. A stretch with
/// no anchor, or reached after that, is aligned on `blind`'s keys if it is
/// given and they differ within the limit (see [`aligned`]), and otherwise
/// diffed in strips. Also returns the ids scanned.
fn anchored(
    a: &[usize],
    b: &[usize],
    mut blind: Option<&mut dyn FnMut(usize) -> usize>,
) -> (Vec<Hunk>, usize) {
    let (head, tail) = ends(a, b);
    // Charged on what lies between the common ends, so a long common prefix
    // buys no more scanning than it costs.
    let budget = WORK.saturating_mul(a.len() + b.len() - 2 * (head + tail));
    let mut left = budget;
    let mut out = Vec::new();
    // The stretches still to diff, leftmost on top. A stack, not recursion:
    // each level of anchors can open another, and the levels a budget allows
    // grow with the input, which a call stack must not.
    let mut pending = vec![(0..a.len(), 0..b.len())];
    while let Some((xs, ys)) = pending.pop() {
        let (whole_a, whole_b) = (&a[xs.clone()], &b[ys.clone()]);
        let (head, tail) = ends(whole_a, whole_b);
        let (a, b) = (
            &whole_a[head..whole_a.len() - tail],
            &whole_b[head..whole_b.len() - tail],
        );
        let (x, y) = (xs.start + head, ys.start + head);
        let shifted = |out: &mut Vec<Hunk>, hunk: Hunk| {
            add(
                out,
                Hunk {
                    old: hunk.old.start + x..hunk.old.end + x,
                    new: hunk.new.start + y..hunk.new.end + y,
                },
            );
        };
        if a.is_empty() && b.is_empty() {
            continue;
        }
        let fallback = |blind: &mut Option<&mut dyn FnMut(usize) -> usize>| {
            blind
                .as_mut()
                .and_then(|key| aligned(a, b, &mut **key))
                .unwrap_or_else(|| strips(a, b))
        };
        if a.is_empty() || b.is_empty() {
            shifted(
                &mut out,
                Hunk {
                    old: 0..a.len(),
                    new: 0..b.len(),
                },
            );
            continue;
        }
        if a.len() + b.len() > left {
            for hunk in fallback(&mut blind) {
                shifted(&mut out, hunk);
            }
            continue;
        }
        left -= a.len() + b.len();
        if let Some(direct) = hunks(a, b, Past::None) {
            for hunk in direct {
                shifted(&mut out, hunk);
            }
            continue;
        }
        let found = anchors(a, b);
        if found.is_empty() {
            for hunk in fallback(&mut blind) {
                shifted(&mut out, hunk);
            }
            continue;
        }
        let mut next = (a.len(), b.len());
        for &(i, j) in found.iter().rev() {
            pending.push((x + i + 1..x + next.0, y + j + 1..y + next.1));
            next = (i, j);
        }
        pending.push((x..x + next.0, y..y + next.1));
    }
    (out, budget - left)
}

/// The runs of lines that differ between `a` and `b`, found by diffing their
/// whitespace-blind keys, if those differ within the limit: lines whose keys
/// match correspond one to one, and adjacent changed pairs or unmatched runs
/// are coalesced into hunks via [`add`], so a re-indent that also adds lines
/// in one place keeps unchanged and key-matched lines aligned. `None` past the
/// limit. This is the correspondence 0.4.1 found, kept for runs that would
/// otherwise fall to strips.
fn aligned(a: &[usize], b: &[usize], key: &mut dyn FnMut(usize) -> usize) -> Option<Vec<Hunk>> {
    let ka: Vec<usize> = a.iter().map(|&id| key(id)).collect();
    let kb: Vec<usize> = b.iter().map(|&id| key(id)).collect();
    let runs = hunks(&ka, &kb, Past::None)?;
    let mut out = Vec::new();
    let (mut x, mut y) = (0, 0);
    let last = Hunk {
        old: a.len()..a.len(),
        new: b.len()..b.len(),
    };
    for run in runs.into_iter().chain(std::iter::once(last)) {
        while x < run.old.start {
            if a[x] != b[y] {
                add(
                    &mut out,
                    Hunk {
                        old: x..x + 1,
                        new: y..y + 1,
                    },
                );
            }
            x += 1;
            y += 1;
        }
        (x, y) = (run.old.end, run.new.end);
        if !run.old.is_empty() || !run.new.is_empty() {
            add(&mut out, run);
        }
    }
    Some(out)
}

/// Proportional strip boundaries `floor(c * len / count)` stepped by quotient
/// and remainder so `c * len` never overflows `usize` (on 32-bit targets like
/// `wasm32`, `2046 * 2_100_000` wraps `u32`).
struct StripCuts {
    pos: usize,
    rem: usize,
    quot: usize,
    part: usize,
    count: usize,
}

impl StripCuts {
    fn new(len: usize, count: usize) -> Self {
        Self {
            pos: 0,
            rem: 0,
            quot: len / count,
            part: len % count,
            count,
        }
    }

    fn next(&mut self) -> Range<usize> {
        let start = self.pos;
        self.pos += self.quot;
        if self.rem >= self.count - self.part {
            self.pos += 1;
            self.rem -= self.count - self.part;
        } else {
            self.rem += self.part;
        }
        start..self.pos
    }
}

/// The runs of ids that differ between `a` and `b`, diffed in strips of at
/// most [`LIMIT`] ids cut in proportion on each side, so no strip can pass the
/// limit. Where the two sides drift evenly (a `;` on every line of a
/// repetitive run) the strips still line up; a strip whose sides share no id
/// is one run.
fn strips(a: &[usize], b: &[usize]) -> Vec<Hunk> {
    let count = (a.len() + b.len()).div_ceil(LIMIT - 2);
    let mut old_cuts = StripCuts::new(a.len(), count);
    let mut new_cuts = StripCuts::new(b.len(), count);
    let mut out = Vec::new();
    for _ in 0..count {
        let old = old_cuts.next();
        let new = new_cuts.next();
        let (strip_a, strip_b) = (&a[old.clone()], &b[new.clone()]);
        let found = if apart(strip_a, strip_b) == strip_a.len() + strip_b.len() {
            vec![Hunk {
                old: 0..strip_a.len(),
                new: 0..strip_b.len(),
            }]
        } else {
            hunks(strip_a, strip_b, Past::None).expect("a strip is within the limit")
        };
        for hunk in found {
            if hunk.old.is_empty() && hunk.new.is_empty() {
                continue;
            }
            add(
                &mut out,
                Hunk {
                    old: hunk.old.start + old.start..hunk.old.end + old.start,
                    new: hunk.new.start + new.start..hunk.new.end + new.start,
                },
            );
        }
    }
    out
}

/// The ids that occur exactly once in `a` and once in `b`, as `(i, j)`
/// positions, keeping the longest run increasing in both (patience diff's
/// anchors). Among equal-length runs, a later candidate with a smaller ending
/// position in `b` replaces the tail.
fn anchors(a: &[usize], b: &[usize]) -> Vec<(usize, usize)> {
    // Per id: its count in `a`, its count in `b`, and its last place in `b`.
    let mut seen: HashMap<usize, (usize, usize, usize)> = HashMap::new();
    for &id in a {
        seen.entry(id).or_default().0 += 1;
    }
    for (j, id) in b.iter().enumerate() {
        if let Some(entry) = seen.get_mut(id) {
            entry.1 += 1;
            entry.2 = j;
        }
    }
    let pairs: Vec<(usize, usize)> = a
        .iter()
        .enumerate()
        .filter_map(|(i, id)| match seen[id] {
            (1, 1, j) => Some((i, j)),
            _ => None,
        })
        .collect();
    // Longest increasing run of `j`: `tails[n]` ends the best run of length
    // n + 1.
    let mut tails: Vec<usize> = Vec::new();
    let mut before: Vec<Option<usize>> = Vec::new();
    for (k, &(_, j)) in pairs.iter().enumerate() {
        let lo = tails.partition_point(|&t| pairs[t].1 < j);
        before.push(lo.checked_sub(1).map(|n| tails[n]));
        if lo == tails.len() {
            tails.push(k);
        } else {
            tails[lo] = k;
        }
    }
    let mut out = Vec::new();
    let mut k = tails.last().copied();
    while let Some(at) = k {
        out.push(pairs[at]);
        k = before[at];
    }
    out.reverse();
    out
}

/// A lower bound on the steps between `old` and `new`: each id whose count
/// differs needs that many inserts or deletes. Counting is linear, so a script
/// sure to pass the limit is refused before the search pays for it.
fn apart(old: &[usize], new: &[usize]) -> usize {
    let mut count: HashMap<usize, isize> = HashMap::new();
    for id in old {
        *count.entry(*id).or_default() += 1;
    }
    for id in new {
        *count.entry(*id).or_default() -= 1;
    }
    count.values().map(|n| n.unsigned_abs()).sum()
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
            [
                TextEdit::new(1..1, " "),
                TextEdit::new(2..2, " "),
                TextEdit::new(15..15, " "),
                TextEdit::new(16..16, " "),
            ]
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
        // Every line changed, so the line diff finds no anchor (D = 2400); the
        // token diff keeps every token and each indent is its own edit.
        let old = rows(1200, |i| format!("{i}\n"));
        let new = rows(1200, |i| format!("    {i}\n"));
        let edits = edits_between(&old, &new);
        assert_eq!(edits.len(), 1200);
        assert_eq!(edits[1], TextEdit::new(2..2, "    "));
        assert_eq!(apply(&old, &edits), new);
    }

    #[test]
    fn past_the_limit_a_changed_line_count_with_no_shared_token_is_one_edit() {
        let old = rows(1200, |i| format!("{i}\n"));
        let new = rows(1201, |i| format!("{i}x\n"));
        let edits = edits_between(&old, &new);
        assert_eq!(edits.len(), 1);
        assert_eq!(apply(&old, &edits), new);
    }

    /// `i` spelled in `width` words of `x` and `y`: lines that are unique
    /// while their words repeat, so only line anchors can align them.
    fn spell(i: usize, width: usize) -> String {
        (0..width)
            .map(|bit| if i >> bit & 1 == 1 { "x" } else { "y" })
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn lines(lines: &[String]) -> String {
        lines
            .iter()
            .flat_map(|line| [line.as_str(), "\n"])
            .collect()
    }

    #[test]
    fn past_the_limit_unique_lines_anchor_a_run_whose_words_repeat() {
        // The first 550 lines gain three `;`, later ones one in fifty gain one,
        // and line 900 goes. The drift is uneven and no word is unique, so
        // without line anchors the run is diffed in misaligned strips.
        let old: Vec<String> = (0..1200).map(|i| spell(i, 11)).collect();
        let new: Vec<String> = (0..1200)
            .filter(|&i| i != 900)
            .map(|i| match i {
                ..550 => format!("{} ; ; ;", spell(i, 11)),
                _ if i % 50 == 0 => format!("{} ;", spell(i, 11)),
                _ => spell(i, 11),
            })
            .collect();
        let (old, new) = (lines(&old), lines(&new));
        let edits = edits_between(&old, &new);
        assert_eq!(apply(&old, &edits), new);
        assert_eq!(edits.len(), 563);
        let replacing: Vec<_> = edits.iter().filter(|e| !e.range.is_empty()).collect();
        assert_eq!(replacing.len(), 1);
        assert_eq!(old[replacing[0].range.clone()].trim(), spell(900, 11));
    }

    #[test]
    fn past_the_limit_an_id_unique_only_between_anchors_anchors_too() {
        // Two gaps each hold a line `r` and a block `q` of 300 lines, both
        // found in each gap, so neither anchors the whole; the unique lines
        // around the gaps split them, and inside each gap `r` and `q` are
        // unique. Each gap's 1500 `tick()` lines become 100 different ones, so
        // without that second look strips cut `q` apart and replace it.
        let (mut old, mut new) = (Vec::new(), Vec::new());
        let mut unique = 0;
        let mut both = |old: &mut Vec<String>, new: &mut Vec<String>, count: usize| {
            for _ in 0..count {
                old.push(spell(2048 + unique, 12));
                new.push(spell(2048 + unique, 12));
                unique += 1;
            }
        };
        both(&mut old, &mut new, 100);
        for _ in 0..2 {
            old.extend((0..1500).map(|_| "tick()".to_owned()));
            new.extend((0..100).map(|_| "tick(); ;".to_owned()));
            old.push("x x x x x x x x x x x x x".to_owned());
            new.push("x x x x x x x x x x x x x".to_owned());
            for i in 0..300 {
                old.push(spell(i, 11));
                new.push(if i % 40 == 0 {
                    format!("{} ;", spell(i, 11))
                } else {
                    spell(i, 11)
                });
            }
            new.push(spell(299, 11));
            both(&mut old, &mut new, 100);
        }
        let (old, new) = (lines(&old), lines(&new));
        let edits = edits_between(&old, &new);
        assert_eq!(apply(&old, &edits), new);
        for edit in &edits {
            let gone = &old[edit.range.clone()];
            assert!(
                gone.chars().all(|c| "tick();\n".contains(c)),
                "{edit:?} replaces {gone:?}"
            );
        }
    }

    #[test]
    fn past_the_limit_sections_of_repeated_lines_keep_every_word() {
        // Unique headers, then bodies of `tick()` that each gain `;`, uneven
        // in size, some gaining a line: every edit is an insertion.
        let (mut old, mut new) = (Vec::new(), Vec::new());
        for s in 0..60 {
            old.push(format!("{} {{", spell(s, 11)));
            new.push(format!("{} {{", spell(s, 11)));
            let body = if s % 7 == 3 { 120 } else { 6 };
            old.extend((0..body).map(|_| "  tick()".to_owned()));
            new.extend((0..body).map(|_| "  tick();".to_owned()));
            if s % 5 == 1 {
                new.push("  tick();".to_owned());
            }
            old.push("}".to_owned());
            new.push("}".to_owned());
        }
        let (old, new) = (lines(&old), lines(&new));
        let edits = edits_between(&old, &new);
        assert_eq!(apply(&old, &edits), new);
        assert_eq!(edits.len(), 1386);
        assert_eq!(edits.iter().filter(|e| !e.range.is_empty()).count(), 0);
    }

    /// Sol's family: each level's pad differs and holds the next level's id,
    /// so anchoring finds one new anchor per level and would rescan what is
    /// left each time; 501 differing tails keep every level past the limit.
    fn levels(n: usize) -> (Vec<usize>, Vec<usize>) {
        let (mut a, mut b) = (Vec::new(), Vec::new());
        for i in 0..n {
            a.push(0);
            b.push(1);
            if i + 1 < n {
                a.push(10 + i + 1);
                b.push(10 + i + 1);
            }
            a.push(10 + i);
            b.push(10 + i);
        }
        a.extend([2; 501]);
        b.extend([3; 501]);
        (a, b)
    }

    #[test]
    fn anchoring_scans_a_bounded_number_of_ids_however_many_levels_it_finds() {
        // Unbounded, 4000 levels scan about 48 million ids; the budget caps
        // it at WORK times what lies between the common ends (the 50,000
        // shared ids in front buy nothing), and the strips after it still
        // find the minimal script: only the pads and the tails change.
        let (a, b) = levels(4000);
        let (a, b) = ([vec![4; 50_000], a].concat(), [vec![4; 50_000], b].concat());
        let (found, work) = anchored(&a, &b, None);
        assert!(work <= 4 * (a.len() + b.len() - 100_000), "{work}");
        assert_eq!(found.len(), 4001);
        assert_eq!(found.iter().map(|h| h.old.len()).sum::<usize>(), 4000 + 501);
        let (mut x, mut y) = (0, 0);
        for hunk in &found {
            assert_eq!(a[x..hunk.old.start], b[y..hunk.new.start]);
            (x, y) = (hunk.old.end, hunk.new.end);
        }
        assert_eq!(a[x..], b[y..]);
    }

    /// [`levels`] as text, then `spare` lines both sides share and a last
    /// line that differs, so the budget has room for every level.
    fn deep(levels: usize, spare: usize) -> (String, String) {
        let (mut old, mut new) = (Vec::new(), Vec::new());
        for i in 0..levels {
            old.push("oldPad".to_owned());
            new.push("newPad".to_owned());
            for side in [&mut old, &mut new] {
                if i + 1 < levels {
                    side.push(format!("u{}", i + 1));
                }
                side.push(format!("u{i}"));
            }
        }
        old.extend((0..501).map(|_| "oldTail".to_owned()));
        new.extend((0..501).map(|_| "newTail".to_owned()));
        for i in 0..spare {
            for side in [&mut old, &mut new] {
                side.push(format!("k{i}"));
            }
        }
        old.push("oldEnd".to_owned());
        new.push("newEnd".to_owned());
        (lines(&old), lines(&new))
    }

    #[test]
    fn anchoring_runs_in_a_small_stack_however_many_levels_it_finds() {
        // 400 levels, each found only once the level above it is anchored:
        // diffed by recursion, each would be a stack frame, and 128 KiB is
        // too few for them (f3f90e2's recursive version overflows here).
        let (old, new) = deep(400, 60_000);
        let (edits, old, new) = std::thread::Builder::new()
            .stack_size(128 * 1024)
            .spawn(move || (edits_between(&old, &new), old, new))
            .unwrap()
            .join()
            .unwrap();
        assert_eq!(edits.len(), 902);
        assert_eq!(apply(&old, &edits), new);
    }

    fn line_starts(rows: &[String]) -> Vec<usize> {
        let mut at = Vec::with_capacity(rows.len());
        let mut byte = 0;
        for row in rows {
            at.push(byte);
            byte += row.len() + 1;
        }
        at
    }

    fn assert_carets(
        old_rows: &[String],
        new_rows: &[String],
        step: usize,
        align: impl Fn(usize) -> usize,
    ) {
        let old = lines(old_rows);
        let new = lines(new_rows);
        let edits = edits_between(&old, &new);
        let old_at = line_starts(old_rows);
        let new_at = line_starts(new_rows);
        let mut checked = 0;
        for row in (0..old_rows.len()).step_by(step) {
            let mut editor = crate::Editor::from_text(&old);
            let old_col = old_rows[row].find(|c: char| c.is_alphanumeric()).unwrap();
            editor.jump_to(old_at[row] + old_col);
            editor
                .apply_edits(&edits, crate::ApplyOptions::default())
                .unwrap();
            if checked == 0 {
                assert_eq!(editor.buffer().to_string(), new);
            }
            let want = align(row);
            let new_col = new_rows[want].find(|c: char| c.is_alphanumeric()).unwrap();
            assert_eq!(
                editor.cursor(),
                new_at[want] + new_col,
                "row {row} -> expected row {want}"
            );
            checked += 1;
        }
        assert!(checked > 0);
    }

    fn repeated_block() -> (Vec<String>, Vec<String>) {
        let old: Vec<String> = (0..3000)
            .map(|i| match i % 4 {
                0 => "  value()",
                1 => "A()",
                2 => "B()",
                _ => "C()",
            })
            .map(str::to_owned)
            .collect();
        let mut new: Vec<String> = old
            .iter()
            .map(|row| row.replacen("  value", "    value", 1))
            .collect();
        new.splice(1500..1500, std::iter::repeat_n(String::new(), 600));
        (old, new)
    }

    #[test]
    fn repeated_rows_keep_every_caret_through_a_reindent_and_blank_insertion() {
        // 750 repeats of four rows, re-indenting `value()` and inserting 600
        // blank lines at row 1500: no line is unique, so without the
        // whitespace-blind alignment before strips, proportional cuts shift
        // carets off their occurrence (f3f90e2 kept 62/429).
        let (old, new) = repeated_block();
        assert_carets(
            &old,
            &new,
            7,
            |row| if row < 1500 { row } else { row + 600 },
        );
    }

    #[test]
    fn budget_exhausted_reindent_with_uneven_insertion_keeps_every_caret() {
        // Embed the repeated block at row 9,000 of the nested indent family:
        // anchoring exhausts its budget on the outer levels with uneven lengths
        // remaining (15,488 vs 16,088), and whitespace-blind alignment still
        // keeps every sampled caret on its exact occurrence (f3f90e2: 338/419).
        let (mut old, mut new) = (Vec::new(), Vec::new());
        for i in 0..4000 {
            old.push("oldPad".to_owned());
            new.push("  oldPad".to_owned());
            for side in [&mut old, &mut new] {
                if i + 1 < 4000 {
                    side.push(format!("u{}", i + 1));
                }
                side.push(format!("u{i}"));
            }
        }
        old.extend(std::iter::repeat_n("oldTail".to_owned(), 501));
        new.extend(std::iter::repeat_n("  oldTail".to_owned(), 501));
        let (flat_old, flat_new) = repeated_block();
        let middle = 9000;
        old.splice(middle..middle, flat_old);
        new.splice(middle..middle, flat_new);
        assert_carets(&old, &new, 370, |row| {
            if row < middle + 1500 { row } else { row + 600 }
        });
    }

    #[test]
    fn past_the_limit_tokens_found_once_anchor_a_rewrap() {
        // Every line gains a `;` and one is re-wrapped: lines, tokens and the
        // whitespace-blind pass all pass the limit and the count changed, so
        // the run is diffed by token anchored on the names found once on each
        // side. Without the anchors it is one edit.
        let old = rows(1200, |i| format!("let v{i} = {i}\n"));
        let new = rows(1200, |i| {
            if i == 2 {
                "let v2 =\n  2;\n".to_owned()
            } else {
                format!("let v{i} = {i};\n")
            }
        });
        let edits = edits_between(&old, &new);
        assert_eq!(edits.len(), 1201);
        assert_eq!(
            edits[2..4],
            [TextEdit::new(30..30, "\n "), TextEdit::new(32..32, ";")]
        );
        assert_eq!(apply(&old, &edits), new);
    }

    #[test]
    fn strip_cuts_match_exact_floor_without_overflow() {
        // Includes Astra's 32-bit overflow cases (2046 * 2_100_000 and
        // 2864 * 1_500_002 both exceed u32::MAX) and usize::MAX / 2, where
        // c * len exceeds usize::MAX on 64-bit targets too.
        for (len, count) in [
            (0, 5),
            (3, 5),
            (100, 1),
            (2_100_000, 2105),
            (1_500_002, 3007),
            (usize::MAX / 2, 3007),
            (usize::MAX, 3007),
        ] {
            let mut cuts = StripCuts::new(len, count);
            for c in 0..count {
                let got = cuts.next();
                let start = usize::try_from((c as u128) * (len as u128) / (count as u128)).unwrap();
                let end =
                    usize::try_from(((c + 1) as u128) * (len as u128) / (count as u128)).unwrap();
                assert_eq!(got, start..end, "len={len} count={count} c={c}");
            }
        }
    }

    #[test]
    fn semicolons_added_to_every_line_become_one_insertion_each() {
        // Whole-run token diff keeps every word and operator and inserts each
        // semicolon in place.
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
    fn a_changed_run_with_no_shared_token_pairs_lines_one_to_one() {
        // None of the three word tokens survives across the run, so token diff
        // hands off to `by_lines`, which pairs the equal-count rows one to one.
        let old = "1E5\n2E5\n3E5\n";
        let new = "1e5\n2e5\n3e5\n";
        assert_eq!(
            edits_between(old, new),
            [
                TextEdit::new(1..2, "e"),
                TextEdit::new(5..6, "e"),
                TextEdit::new(9..10, "e"),
            ]
        );
    }

    #[test]
    fn a_rewrapped_line_keeps_its_tokens_while_its_neighbours_pair() {
        // One line becomes two and the rest are re-indented, so the run's line
        // count changes. Diffed by token, the re-wrap is a line break and an
        // indent, and `let a` is still paired with itself.
        let old = "{\nlet total = sum + tax;\nlet a = 1;\n}\n";
        let new = "{\n    let total = sum\n        + tax;\n    let a = 1;\n}\n";
        let edits = edits_between(old, new);
        assert_eq!(
            edits,
            [
                TextEdit::new(2..2, "    "),
                TextEdit::new(17..17, "\n       "),
                TextEdit::new(25..25, "    "),
            ]
        );
        assert_eq!(apply(old, &edits), new);
    }
}
