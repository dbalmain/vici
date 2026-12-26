# Regex search and `:s`

Status: built. `README.md` says how it behaves; this records why.

## The request

There was no search and replace: `/` found literal text, and `:` only opened the
host's prompt. The owner asked for `:s` and for regexes in both it and `/`, with
one shared last search, so that `:s//new/` replaces whatever was last searched
for. This overturned two recorded choices: "search is literal, with deliberately
no regex dependency", and "`:` belongs wholly to the host".

## Decisions

- **Each engine uses its own regexes**: the `regex` crate, and `RegExp`. The first
  draft proposed a matching engine for JS so that both read a pattern alike. The
  owner preferred the simplest path in each, and accepts differences in what a
  pattern means. Everything around the pattern stays the same and is held there
  by the shared fixtures.
- **No time limit on JS patterns yet.** `RegExp` cannot be interrupted on the
  page's thread, and can take exponential time. The owner's choice is to
  document it, and to move the regexes to a worker with a time limit if people
  hit it.
- **A match stays within its row.** Each row's content is its own text, so
  neither engine needs multi-line or CRLF modes, and `[^"]*` cannot run on to
  later rows. The cost: `:%s/,\n/, /` cannot join rows.
- **Search lands on characters.** A match's start is moved to the character
  holding it, or to the row's last for `/$`, and repeats are dropped before a
  count or the caret is compared with them. Otherwise `n` after `/$` would find
  the same place for ever.
- **Matches do not overlap**: `/aa` in `aaaa` stops twice, as in Vim.
- **`$1x` is group 1 and an `x`.** The `regex` crate's own templates read a group
  named `1x` there and silently insert nothing, so the replacement is parsed
  here, in both engines, and a group the pattern lacks is an error.
- **`&` is itself**, unlike Vim: `&&` is common in code.
- **`'<,'>` comes from the remembered selection**, not from the `'<` and `'>`
  marks. A linewise selection of the final row sets `'<` on the line break before
  it, which is on the wrong row.
- **A `:s` that changes nothing leaves no trace**: no undo step, jump or caret
  move, and redo survives. That is judged by row, since edits can cancel out.

## Dropped from the plan

- **Refusing `\n` in a pattern.** It is valid and never matches, since a match
  stays within its row. The refusal needed a scan of the pattern's own syntax.
- **Smart case ignoring the `P` of `(?P<name>...)`.** So that spelling heeds
  case. `(?<name>...)` has no capital and means the same.
- **Caching the compiled pattern.** Compiling once per search costs little beside
  searching.

## Left out

The `c` and `n` flags, other marks and `.+3` in ranges, `substitute` spelt out,
a count before `:`, delimiters other than `/` and `#`, and `:s` lines inside
macros. Each can be added without changing what is here.
