# Plan: regex search and `:s`

Status: proposed, awaiting review. No code is written.

## Why

There is no search and replace. `/` finds literal text and `:` only opens the
host's prompt. The request: `:s` and regexes in both `:s` and `/` together,
Rust's regex syntax if that is simpler, and one shared last search, so that
`:s//new/` replaces whatever was last searched for. Both engines (the crate and
the JS port) must behave the same.

This overturns two recorded choices: "search is literal, with deliberately no
regex dependency", and "`:` belongs wholly to the host".

## 1. Patterns

**Syntax is the Rust `regex` crate's.** The crate uses `regex` itself.

**JS gets a small engine of its own, not a translation to `RegExp`.** `RegExp`
differs from `regex` in ways a translator can only refuse:

- it backtracks, so `(a+)+b` can hang the tab;
- it clears a group at each repeat: `(?:(a)|b)*` on `ab` leaves group 1 unset,
  where Rust keeps `a`;
- it treats a repeat of something empty differently, as in `(|a)*`;
- it has no `(?P<n>…)`, `\<`, `\z`, `[[:alpha:]]` or, in older browsers, `(?i:…)`.

So: a parser (needed for a translator anyway) to a tree, compiled to a Pike VM:
char, class, split, save, assert, match, with leftmost-first thread priority.
Time is linear in the row for a given pattern. A single character class is still
tested by a `RegExp` with the `v` flag (memoised for ASCII), so the Unicode
tables are the browser's. Estimate: 400 to 500 lines, against about 250 for a
translator that refuses the cases above.

JS refuses, with a message, what it does not read: class set operations
(`&&`, `--`, `~~`), the `x`, `U`, `R`, `u` flags, and an expanded program past
a size limit. Rust accepts those. Everything JS accepts must match as Rust does.

**A pattern matches within one row**, never across the row's `\n` or `\r\n`.
Each row's content is a separate haystack. `^` and `$` are then the haystack's
ends, `.` matches anything in the row, and `[^"]*` cannot run on to later rows
(Vim agrees on that). It removes every line-ending difference between the two
engines. What it costs: `:%s/,\n/, /` cannot join rows. `\n` in a pattern is
refused with a message in both engines, not silently unmatched.

**Matches in a row are found left to right without overlap**, as
`Regex::find_iter` does, including its rule that an empty match touching the
previous match is skipped. `/aa` in `aaaa` therefore stops twice, not three
times as today; Vim's default (`c` in `cpoptions`) agrees.

**Smartcase stays**: an uppercase letter in the pattern makes it
case-sensitive. A letter straight after a backslash does not count (`\S`), nor
does the `P` of `(?P<`. Ignoring case is Rust's simple folding, so `ß` no longer
gets the full folding it gets today. An inline `(?i)` or `(?-i)` overrides.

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

- **Patterns**: a shared table (pattern, row, every span with its groups, or
  "refused"), generated from the Rust side and read by both suites.
- **Editor**: `editor.vici` cases. The fixture runner and `vici-oracle` act as
  host, reading `:…<CR>` in `keys` as an ex line, so `:s` cases look like every
  other.
- **Fuzz**: random patterns from the accepted grammar over random rows, JS
  against the oracle, spans and groups; and `:s` lines with ranges in the
  existing script fuzzer, compared on text, caret, undo and redo.
- **Time**: `(a+)+b` over a long row of `a`s in JS; `:%s` with a match on each
  of 10,000 rows; a literal search no more than twice today's time. If it is
  slower, the existing byte scan stays as a fast path for plain patterns.

## 6. Order

1. Pattern reader and matcher in both engines, with the table and fuzz.
2. `/ ? n N` on it, the empty pattern, the invalid-pattern effect.
3. `:s` and the prompt's starting text, in both.
4. Hosts, README, `js/README.md`, `FEATURES.txt` (unticked), `ROADMAP.md`,
   architecture log.

## Questions for the reviewer

1. Is the Pike VM the right call for JS, against a translator to `RegExp`?
2. Is matching within one row the right limit for a first version?
3. Is `substitute(line)` the right seam, or should the core own the ex line?
4. Which rule here will the two engines most likely disagree on?
