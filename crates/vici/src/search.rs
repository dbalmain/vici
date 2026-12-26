//! Regex search over one row at a time, shared by `/`, `?`, `n`, `N` and `:s`.
//!
//! Every row's content is a text of its own, so `^` and `$` are the row's ends
//! and no match crosses a line break. The pattern language is the `regex`
//! crate's; the JS port uses JavaScript's own, and the two may differ.

use regex::{Regex, RegexBuilder};
use unicode_segmentation::UnicodeSegmentation;

use crate::buffer::Buffer;
use crate::motion::Bound;

/// Compile `pattern`. `ignore_case` of `None` is smartcase: case is ignored
/// unless the pattern holds an uppercase letter that no backslash precedes.
pub(crate) fn compile(pattern: &str, ignore_case: Option<bool>) -> Result<Regex, String> {
    RegexBuilder::new(pattern)
        .case_insensitive(ignore_case.unwrap_or_else(|| !has_uppercase(pattern)))
        .build()
        .map_err(|error| {
            // A syntax error is several lines that draw the pattern; the last
            // says what is wrong.
            let error = error.to_string();
            let last = error.lines().last().unwrap_or_default();
            format!(
                "invalid pattern: {}",
                last.strip_prefix("error: ").unwrap_or(last)
            )
        })
}

/// A pattern for `text` itself, and where `whole` only as a whole word.
pub(crate) fn literal(text: &str, whole: bool) -> String {
    let mut pattern = String::new();
    for ch in text.chars() {
        if r"\^$.*+?()[]{}|".contains(ch) {
            pattern.push('\\');
        }
        pattern.push(ch);
    }
    // JavaScript's `\b` knows only ASCII, and the two engines write one pattern.
    let edge = |ch: Option<char>| ch.is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_');
    let bound = |edge| if whole && edge { r"\b" } else { "" };
    let (start, end) = (edge(text.chars().next()), edge(text.chars().next_back()));
    format!("{}{pattern}{}", bound(start), bound(end))
}

fn has_uppercase(pattern: &str) -> bool {
    let mut chars = pattern.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            chars.next();
        } else if ch.is_uppercase() {
            return true;
        }
    }
    false
}

/// Find the counted match in `direction`, wrapping at either end.
pub(crate) fn search(
    buf: &Buffer,
    from: usize,
    pattern: &str,
    backward: bool,
    repeat: usize,
    bound: Bound,
) -> Option<usize> {
    let regex = compile(pattern, None).ok()?;
    let places = places(&buf.to_string(), &regex, bound);
    if places.is_empty() {
        return None;
    }

    // The first match is found from the cursor; the rest of the count walks the
    // list, wrapping.
    let count = places.len();
    let further = repeat.saturating_sub(1) % count;
    let landed = if backward {
        let first = places.partition_point(|&offset| offset < from);
        (first + count - 1 + count - further) % count
    } else {
        let first = places.partition_point(|&offset| offset <= from);
        (first + further) % count
    };
    Some(places[landed])
}

/// Where the caret goes for each match, in order and without repeats: the
/// character holding the match's start, or the row's last one for a match at
/// its end. Repeats go before anything counts or compares with the caret, or
/// `n` after `/$` would find the same place for ever.
fn places(text: &str, regex: &Regex, bound: Bound) -> Vec<usize> {
    let mut places: Vec<usize> = Vec::new();
    let mut start = 0;
    for row in text.split('\n') {
        let content = row.strip_suffix('\r').unwrap_or(row);
        let mut matches = regex.find_iter(content).map(|found| found.start());
        if let Some(first) = matches.next() {
            // Walked once per row that matches, not once per match.
            let mut chars: Vec<usize> = content.grapheme_indices(true).map(|(at, _)| at).collect();
            if bound == Bound::PastEnd || chars.is_empty() {
                chars.push(content.len());
            }
            let mut at = 0;
            for found in core::iter::once(first).chain(matches) {
                while chars.get(at + 1).is_some_and(|&next| next <= found) {
                    at += 1;
                }
                let place = start + chars[at];
                if places.last() != Some(&place) {
                    places.push(place);
                }
            }
        }
        start += row.len() + 1;
    }
    places
}
