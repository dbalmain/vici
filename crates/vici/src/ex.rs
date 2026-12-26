//! The `:s` line: reading it, and building what a match is replaced with.
//!
//! The host keeps the prompt and its own commands. This is only the
//! substitute command: `[range]s/pattern/replacement/[flags]`.

use regex::{Captures, Regex};

use crate::editor::Effect;

/// What a `:s` did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Substituted {
    /// One [`Effect::Edit`] per changed match, applied last to first.
    pub effects: Vec<Effect>,
    /// How many matches were replaced, ones replaced by the same text included.
    pub count: usize,
    /// How many rows those matches were on.
    pub rows: usize,
}

/// A row named in a range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Address {
    /// One-based, as typed. `None` when it is too large to hold.
    Row(Option<usize>),
    Current,
    Last,
    /// `'<` and `'>`: an end of the last visual selection.
    VisualFirst,
    VisualLast,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Substitute {
    pub first: Address,
    pub last: Address,
    pub pattern: String,
    pub replacement: String,
    pub every: bool,
    pub ignore_case: Option<bool>,
}

/// What may surround a command: only these, since the two engines' ideas of
/// Unicode white space differ.
const BLANK: [char; 2] = [' ', '\t'];

/// Read `line`, which is what follows the `:`. `None` when it is not a
/// substitute command, so the host can try its own.
pub(crate) fn parse(line: &str) -> Option<Result<Substitute, String>> {
    let line = line.trim_start_matches(BLANK);
    let (first, last, rest) = if let Some(rest) = line.strip_prefix('%') {
        (Address::Row(Some(1)), Address::Last, rest)
    } else {
        match address(line) {
            None => (Address::Current, Address::Current, line),
            Some((first, rest)) => match rest.strip_prefix(',') {
                None => (first, first, rest),
                Some(rest) => {
                    let (last, rest) = address(rest)?;
                    (first, last, rest)
                }
            },
        }
    };
    let rest = rest.trim_start_matches(BLANK).strip_prefix('s')?;
    let delimiter = rest.chars().next().filter(|ch| matches!(ch, '/' | '#'))?;
    let (pattern, rest) = field(&rest[1..], delimiter);
    let (replacement, flags) = field(rest, delimiter);

    let mut command = Substitute {
        first,
        last,
        // `\/` is only how the delimiter is written here, not an escape the
        // pattern should see.
        pattern: unescape_delimiter(pattern, delimiter),
        replacement: replacement.to_owned(),
        every: false,
        ignore_case: None,
    };
    for flag in flags.trim_matches(BLANK).chars() {
        match flag {
            'g' => command.every = true,
            'i' => command.ignore_case = Some(true),
            'I' => command.ignore_case = Some(false),
            other => return Some(Err(format!("unsupported flag: {other}"))),
        }
    }
    Some(Ok(command))
}

fn address(text: &str) -> Option<(Address, &str)> {
    for (spelling, address) in [
        (".", Address::Current),
        ("$", Address::Last),
        ("'<", Address::VisualFirst),
        ("'>", Address::VisualLast),
    ] {
        if let Some(rest) = text.strip_prefix(spelling) {
            return Some((address, rest));
        }
    }
    let end = text
        .find(|ch: char| !ch.is_ascii_digit())
        .unwrap_or(text.len());
    let (digits, rest) = text.split_at(end);
    (!digits.is_empty()).then(|| (Address::Row(digits.parse().ok()), rest))
}

/// Everything up to the next delimiter no backslash precedes, and what
/// follows it.
fn field(text: &str, delimiter: char) -> (&str, &str) {
    let mut chars = text.char_indices();
    while let Some((at, ch)) = chars.next() {
        if ch == '\\' {
            chars.next();
        } else if ch == delimiter {
            return (&text[..at], &text[at + 1..]);
        }
    }
    (text, "")
}

fn unescape_delimiter(pattern: &str, delimiter: char) -> String {
    let mut out = String::new();
    let mut chars = pattern.chars();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        let next = chars.next();
        if next != Some(delimiter) {
            out.push('\\');
        }
        out.extend(next);
    }
    out
}

/// A replacement, checked against the pattern whose groups it names.
#[derive(Debug)]
pub(crate) struct Template(Vec<Part>);

#[derive(Debug)]
enum Part {
    Text(String),
    Group(usize),
}

impl Template {
    /// `$1` and `\1` are groups, `$0` the whole match, `${12}` and `${name}`
    /// the ones that need braces. An unbraced number is one digit, so `$1x` is
    /// group 1 and an `x`. `$$` is a dollar, and so is a `$` before anything
    /// else. `\n` and `\r` start a row, `\t` is a tab, and a backslash before
    /// punctuation or a space is that character.
    pub fn parse(text: &str, regex: &Regex) -> Result<Self, String> {
        let mut parts = Vec::new();
        let mut literal = String::new();
        let mut rest = text.chars();
        while let Some(ch) = rest.next() {
            let mut ahead = rest.clone();
            let group = match (ch, ahead.next()) {
                ('$' | '\\', Some(digit)) if digit.is_ascii_digit() => digit.to_string(),
                ('$', Some('$')) => {
                    literal.push('$');
                    rest = ahead;
                    continue;
                }
                ('$', Some('{')) => {
                    let Some((name, after)) = ahead.as_str().split_once('}') else {
                        return Err("missing } in the replacement".to_owned());
                    };
                    ahead = after.chars();
                    name.to_owned()
                }
                ('\\', None) => return Err("the replacement ends in a backslash".to_owned()),
                ('\\', Some(next)) => {
                    literal.push(match next {
                        'n' | 'r' => '\n',
                        't' => '\t',
                        _ if next.is_ascii_alphabetic() => {
                            return Err(format!("unsupported in a replacement: \\{next}"));
                        }
                        _ => next,
                    });
                    rest = ahead;
                    continue;
                }
                _ => {
                    literal.push(ch);
                    continue;
                }
            };
            rest = ahead;
            let index = if !group.is_empty() && group.bytes().all(|byte| byte.is_ascii_digit()) {
                group
                    .parse()
                    .ok()
                    .filter(|&index| index < regex.captures_len())
            } else {
                regex.capture_names().position(|name| name == Some(&group))
            };
            let index = index.ok_or_else(|| format!("no such group: {group}"))?;
            if !literal.is_empty() {
                parts.push(Part::Text(core::mem::take(&mut literal)));
            }
            parts.push(Part::Group(index));
        }
        if !literal.is_empty() {
            parts.push(Part::Text(literal));
        }
        Ok(Self(parts))
    }

    /// A group that took no part in the match adds nothing.
    pub fn expand(&self, found: &Captures<'_>) -> String {
        self.0
            .iter()
            .map(|part| match part {
                Part::Text(text) => text,
                Part::Group(index) => found.get(*index).map_or("", |group| group.as_str()),
            })
            .collect()
    }
}
