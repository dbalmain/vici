# Plan: regex search and `:s`

Status: proposed, awaiting review. No code is written.

## Why

There is no search and replace. `/` finds literal text and `:` only opens the
host's prompt. The request: `:s` and regexes in both `:s` and `/` together, and
one shared last search, so that `:s//new/` replaces whatever was last searched
for. Each engine takes the simplest path: `regex` in the crate, `RegExp` in the
JS port. **Differences in what a pattern means are accepted** (decided by the
owner after a first draft proposed a matching engine for JS). Everything around
the pattern (ranges, flags, replacement, caret, undo) stays the same in both.

This overturns two recorded choices: "search is literal, with deliberately no
regex dependency", and "`:` belongs wholly to the host".

## 1. Patterns

- Rust: `regex::Regex`, on each row's text.
- JS: `new RegExp(pattern, 'gu')`, plus `i`, on each row's text. No translation
  and no checks of our own: what `RegExp` refuses is an invalid pattern.

Known differences, to be documented and not worked around: JS has lookaround
and backreferences, and can take exponential time on a pattern like `(a+)+b`;
`\d`, `\w` and `\b` are ASCII in JS and Unicode in Rust; Rust has `(?P<n>...)`,
`\<` and `[[:alpha:]]`; the two step past empty matches differently, so
`s/x*/-/g` may differ; error wording.

**A pattern matches within one row**, never across the row's `\n` or `\r\n`.
Each row's content is a separate haystack. `^` and `$` are then the haystack's
ends, `.` matches anything in the row, and `[^"]*` cannot run on to later rows
(Vim agrees on that). Neither engine then needs multi-line or CRLF modes. What it costs: `:%s/,\n/, /` cannot join rows. `\n` in a pattern is
refused with a message in both engines, not silently unmatched.

**Matches in a row are found left to right without overlap**, by `find_iter`
and by `matchAll`. `/aa` in `aaaa` therefore stops twice, not three times as
today; Vim's default (`c` in `cpoptions`) agrees.

**Smartcase stays**: an uppercase letter in the pattern makes it
case-sensitive. A letter straight after a backslash does not count (`\S`), nor
does the `P` of `(?P<`. The same short scan refuses `\n`.

## 2. `/`, `?`, `n`, `N`

- The caret goes to `clamp(match start, bound)`: the character holding the
  match, or the last character for a match at a row's end (`/$`). Clamped
  positions are deduplicated **before** counting and comparing with the caret;
  otherwise `n` after `/$` would find the same place for ever. This replaces
  today's rule that a match must start at a grapheme boundary.
- An empty pattern (`/<CR>`, `?<CR>`) uses the last search, in the direction
  typed. With no last search it rings, as now.
- An invalid pattern rings, leaves the last search alone, and emits a new
  effect, `Effect::InvalidPattern(String)` (JS `{ type: 'invalidPattern',
  message }`), so the host can show why. Message wording may differ between the
  engines; fixtures compare only that it was emitted.
- Still a core-resolved motion made of replayable keys, so operators, counts,
  `.` and macros keep working.

The compiled pattern is cached beside the last search, and the JS match list
stays cached by buffer stamp.

## 3. `:s`

The core parses and runs it; the host keeps the prompt and its own commands.

```text
Editor<Vi>::substitute(&mut self, line: &str)
    -> Option<Result<Substituted, String>>
Substituted { effects: Vec<Effect>, count: usize, rows: usize }
```

`None` means "not a substitute command", and the host tries its own. `line` is
what follows `:`. JS has the same shape, returning `null`, `{ error }` or
`{ effects, count, rows }`.

**Line**: `[range]s<d>pattern<d>replacement[<d>flags]`. `s` may be spelt
`substitute`. `<d>` is any ASCII punctuation except `\`, `"` and `|`. The last
delimiter may be left out. `\<d>` in the pattern or replacement is the bare
delimiter.

**Range**: `%`, or one or two addresses separated by `,`. An address is a row
number, `.`, `$`, or a mark (`'a`, `'<`, `'>`), each with optional `+N`/`-N`.
None means the current row. A row past the end, an unset mark or a backwards
range is an error and changes nothing.

**Flags**: `g`, `i`, `I`, and `n` (count, change nothing). Any other flag,
`c` included, is an error that says it is not supported.

**Pattern**: as section 1, with `i`/`I` overriding smartcase for this command
only. Empty uses the last search. A pattern given here becomes the last search,
keeping its direction (forward when there was none), so `n` goes to the next
match and `:s//x/` can be repeated. A pattern with no match also becomes the
last search, as for `/`; an invalid one does not.

**Replacement**: `$1` or `\1`, `$0` or `\0` for the whole match, `${12}`,
`${name}`, and `$$` for a dollar. `$1x` is group 1 then `x`; Rust would read a
group named `1x` and silently insert nothing. `&` is itself, unlike Vim, since
`&&` is common in code. `\n` and `\r` both start a new row (with the row ending
Enter would use), `\t` is a tab, and a backslash before punctuation is that
punctuation. Other backslash letters (`\u`, `\U`) and a group the pattern lacks
are errors. A group that took no part in the match inserts nothing.

**Effect on the editor**: every match is found in the text as it stood, then
applied as one batch and one undo step. The position left behind goes on the
jump list, and the caret goes to the first non-blank of the last changed row.
Undo restores the caret as other commands do. `.` still repeats the change
before it. No match is an error, "no match: PATTERN". It runs in Normal mode
only and is an error in others.

**Prompt**: `:` is also bound in Visual mode, where it leaves Visual (setting
`'<` and `'>`). `Effect::CommandPrompt` gains the prompt's starting text:
`'<,'>` from Visual, `.,.+2` for a count of 3, otherwise empty.

**Macros**: a host answers `:`, so a recorded macro holds only the `:` and not
the line. That is so today. This plan leaves it; collecting the ex line in the
core as `/` does would fix it and is a separate change.

## 4. Hosts

- `editor-js`: `runEx` tries `substitute` first, applies its effects through the
  same path as keys, and shows "3 substitutions on 2 rows" or the error. The
  prompt starts with the effect's text.
- `vici-harness`: the same in `run_prompt`.

## 5. Tests

- **Editor**: `editor.vici` cases. The fixture runner and `vici-oracle` act as
  host, reading `:…<CR>` in `keys` as an ex line, so `:s` cases look like every
  other.
- **Fuzz**: `/` and `:s` lines in the existing script fuzzer, compared on text,
  caret, undo and redo, using only patterns both engines read alike: ASCII
  literals, `.`, bracket classes, groups, `^`, `$`, and repeats of one non-empty
  item.
- **Time**: `:%s` with a match on each of 10,000 rows; a literal search no more
  than twice today's time. If it is slower, the existing byte scan stays as a
  fast path for plain patterns.

## 6. Order

1. `/ ? n N` on `regex` and `RegExp`, the empty pattern, the invalid-pattern effect.
2. `:s` and the prompt's starting text, in both.
3. Hosts, README, `js/README.md`, `FEATURES.txt` (unticked), `ROADMAP.md`,
   architecture log.

## Questions for the reviewer

1. Is matching within one row the right limit for a first version?
2. Is `substitute(line)` the right seam, or should the core own the ex line?
3. What here can still be dropped or made simpler?
4. Outside the pattern itself, which rule will the two engines most likely
   disagree on?
