# vici

A headless vi editing core in Rust. Modes, motions, operators, counts, text
objects, visual mode, undo, dot-repeat and macros — with no view attached.

[![crates.io](https://img.shields.io/crates/v/vici.svg)](https://crates.io/crates/vici)

```rust
use vici::Editor;

let mut ed = Editor::from_text("select id, name\nfrom users");
ed.type_keys("cwSELECT<Esc>").unwrap();
assert_eq!(ed.buffer().to_string(), "SELECT id, name\nfrom users");
```

## Why another one

Every other Rust vi implementation I looked at owns something it shouldn't: a
widget, a viewport, or a whole application framework. That is fine until you
want vi keybindings _plus_ syntax highlighting, linting and completions in the
same pane — at which point the editor and the language tooling are fighting over
who owns the buffer.

`vici` owns the buffer and nothing else. It has no rendering, no terminal, no
filesystem, no async, and no opinion about how text is displayed. The entire
interface is one function:

```rust
fn handle_key(&mut self, key: Key) -> Vec<Effect>
```

`Effect::Edit` carries a change in exactly the shape tree-sitter and LSP want,
so incremental reparsing is a `From` impl in your code rather than a dependency
in this crate's tree:

```rust
impl From<vici::Edit> for tree_sitter::InputEdit {
    fn from(e: vici::Edit) -> Self { /* field for field */ }
}
```

Cursor position, mode and selection are all queryable, so they aren't duplicated
into effects. Effects are only the things the core genuinely cannot do itself.

## Layers

Each is ignorant of the ones above it, and each is usable on its own.

| Layer           | Knows about                                 | Does not know about         |
| --------------- | ------------------------------------------- | --------------------------- |
| `Buffer`        | bytes, rows, ropes                          | modes, keys, undo           |
| `LinearHistory` | changes                                     | ropes, keys, rendering      |
| `Document`      | both of the above                           | modes, keys, rendering      |
| `Surface`       | a document, its caret, jumps and host edits | modes, keys, rendering      |
| `Keymap`        | key sequences → bindings                    | buffers, cursors            |
| `Pending`       | vi's command grammar                        | buffers, cursors            |
| `Vi`            | all of the above: what keys mean to vi      | rendering, terminals, files |
| `Plain`         | text-field keys, selection and typing groups | rendering, terminals, files |
| `Editor`        | a `Surface` and the `Input` that drives it  | rendering, terminals, files |

`Editor` is generic over its `Input` interpreter and defaults to `Vi`, so
`Editor::from_text` is a vi editor. Use `Editor::plain` for a non-modal text
field with VS Code-style bindings. Another interpreter implements `Input` and
gets the same host operations — `apply_edits`, `set_text`, `jump_to` — through
hooks that tell it where its own state has to follow. A hook gets a `HostView`,
which reads the surface and opens or closes undo groups and does nothing else,
so it cannot change the batch being applied; a batch is an undo step of its
own only if the interpreter closes any group it holds open around it. Groups
nest into one step, but each begin returns its own `GroupToken`: an
interpreter ends its begin with `end_owned_group`, and `holds_group` tells it
whether a host has already ended it by closing the innermost level. `Vi` and
`Plain` are driven only through the `Editor` that installs them: their methods
that take a surface are crate-private, and `Editor` exposes what a host needs
(`undo_group_id`, `insert_group_edits`, `perform`, `selection`). Installing an
interpreter calls `Input::attach`, and the built-ins answer it by dropping
everything tied to a document (mode, pending count, marks, open undo group)
while keeping configuration such as the keymap, registers and macros. Cloning
the whole `Editor` is the way to copy a live session. Keys reach an `Input` as
an `InputKey`, every modifier kept as the host reported it, through
`Editor::handle_input`. Generic vi dispatch keeps Alt, shifted named keys and
function keys. The browser's vi adapter uses its historical spelling for
filters and hooks.

```rust
use vici::{Editor, PlainOp};

let mut editor = Editor::plain("old");
editor.perform(PlainOp::SelectAll);
editor.perform(PlainOp::InsertText("new".into()));
assert_eq!(editor.buffer().to_string(), "new");
```

A change carries the text it displaced, so it is self-inverting: undoing one is
applying its inverse. Undo therefore stores no document snapshots and needs to
know nothing about ropes — the history layer never sees one.

Keymaps are four layers mirroring vi's `nmap`/`omap`/`vmap`/`imap`, with
fallback, which is how `i` can mean _insert_ in normal mode and _inner_ after an
operator. Bindings are plain data — no closures — so a keymap can be
deserialised from config without redesigning anything.

A host adds its own keys as data too: `Binding::Host` holds an id, what the key
does and a group to list it under. Typing the keys gives `Effect::Host` with the
id and any count, and the host does the rest. `Keymap::entries` lists what every
key in a layer does, for a help screen, `plain_help` and `PlainOp::help` do the
same for `Plain`'s bindings, and `Editor::pending_path` says which keys are half
typed.

## What's implemented

Normal, insert, replace and visual (character and line) modes. Motions
`h j k l 0 ^ $ w W b B e E f F t T ; , / ? n N G gg H M L % { }`. Operators
`d c y > < gc` over motions, doubled (`dd`, `>>`, `<<`, `gcc`), and text objects
`iw aw i( a( i" a" ip` and friends. Counts, including the multiplication in
`2d3w`. `x X r ~ J p P`, all six insert entries with their counts, undo, redo,
dot-repeat and macros — with `J` in visual mode joining every selected row onto
one. Surround supports `cs{from}{to}`, `ds{delim}`, and visual `S{delim}` with
nvim-surround's spacing convention.

A count stops at 999,999,999, as in vim, and one keystroke repeats at most
16 MiB of text or about 131,000 replayed keys. A `p`, `r`, `>`, `gc`, `.` or macro that
would go past that does nothing and rings the bell: the caret, the selection and
what `.` repeats stay as they were. An insert keeps its text once. One `p` typed
without a count is not limited, and `>` counts what it gives to all its rows.

Shifting has to know what an indent is worth, so the host supplies an `Indent`:
shift width, tab width, and whether to render tabs. That is the one place
display width reaches the core, and it arrives as a parameter rather than as
ownership of layout. A host that expands tabs on screen must hand over the same
tab width it renders with, or `<<` removes something other than what you can
see.

`gc` comments rows, or uncomments them when all are comments. The host says what
starts a line comment with `set_line_comment`, as `#` or `//`: something with no
whitespace, since vici writes the space after it. Until it does, `gc` rings the
bell.

The host also reports a `Viewport`: its first displayed buffer row and height.
That is a fact about the host's window, not layout the core owns. Supplying it
whenever the host renders or resizes lets page moves carry the caret and makes
`H`/`M`/`L` meaningful; stale viewport facts make those motions answer for the
wrong screen.

`set_text` replaces the whole buffer. The caret, marks, jump list and mode start
over, and an open insert session ends first. The undo history is kept, with the
replacement as a step of its own, so `u` brings back the old text.

Edits made outside the editor — a formatter's, a language server's — go through
`apply_edits` instead, which keeps the user's place:

```rust
use vici::{ApplyOptions, Editor, TextEdit};

let mut ed = Editor::from_text("");
ed.type_keys("ix=1<Esc>").unwrap();
let format = [TextEdit::new(1..1, " "), TextEdit::new(2..2, " ")];
ed.apply_edits(&format, ApplyOptions::default()).unwrap();
assert_eq!(ed.buffer().to_string(), "x = 1");
ed.type_keys("u").unwrap(); // the formatting, alone
assert_eq!(ed.buffer().to_string(), "x=1");
```

The edits are one undo step of their own, even during an insert session, so a
second `u` takes back the typing. Each edit is trimmed to the bytes it really
changes, so identical or over-wide edits leave the caret, marks and jumps alone,
and a batch that changes nothing leaves no undo step. The caret and a visual
anchor stay on the character they were on; marks and the jump list are carried
through like any edit; the remembered `j`/`k` column (including `$`) survives
an edit that leaves the caret's column alone, even one that adds or removes rows
above it; `.` still repeats the user's last change.
Overlapping edits, offsets past the buffer or inside a character, or a
`cursor_after` that names no edit are refused whole with an `EditError`, which is
`#[non_exhaustive]`.

`ApplyOptions` covers the completion case, built from its default:
`ApplyOptions::default().join_insert().cursor_after(0)` records the edits in the
open insert session's step and puts the caret at the end of edit 0's text.

A formatter that answers with the whole new text needs edits first:
`edits_between(old, new)` diffs lines, then trims each changed run to the bytes
that differ, so a caret between two distant changes stays put:

```rust
use vici::{ApplyOptions, Editor, edits_between};

let mut ed = Editor::from_text("x=1\nkeep\ny=2");
ed.type_keys("j").unwrap();
let edits = edits_between(&ed.buffer().to_string(), "x = 1\nkeep\ny = 2");
ed.apply_edits(&edits, ApplyOptions::default()).unwrap();
assert_eq!(ed.cursor(), 6); // still on `keep`
```

Within a changed run it diffs tokens rather than lines, with whitespace set
aside: a token is a word (letters, digits, `_` and any non-ASCII character) or
any other single character, and whatever differs between two tokens the
formatter kept becomes an edit. So a caret normally keeps its token through a
re-indent, a re-wrap, a CRLF-to-LF conversion, a `;` added to every line, or a
line added, removed or duplicated, however short or long the run. Changed runs
separated only by a blank line, a `}` or any single line are diffed together,
because a line diff matches those for free and, under a re-indent, often to the
wrong one. Over 56,644 word-start caret positions in 39 files reformatted by
Prettier and rustfmt, every caret stayed on its word.

It costs `O((N + M) · D)` for `D` lines inserted plus deleted, once on the lines
and once more on the tokens of the changed runs, with `D` at most 1000. (A
pure insertion or deletion skips the search at any size; in a pass whose
trimmed sides exceed 1,000 ids and share no id, that pass also yields one hunk
without running Myers, though a line-pass hunk is still refined by tokens or
paired by line afterward.) Past it, the lines found once on
each side anchor the diff (as in patience diff), and the stretches between
anchors are anchored again on what is unique within them. The charged spans
across those anchoring passes are capped at four times the trimmed input (what
lies between the common ends), plus an `O(K log K)` term for the
longest-increasing-subsequence search over `K` unique-match candidates in a
pass. An interval whose remaining budget cannot cover it skips the direct diff
and anchor search for that interval (even if unique matches exist) and, like an
interval with nothing unique, tries aligning lines on whitespace-blind keys
within the 1000-step limit of the Myers search before falling back to
proportional strips of under 1000 ids, each diffed on its own. A run whose
tokens differ past the limit, or keep none across more than one line, is diffed
line by line first, its tokens anchored the same way. A line changed by at most
one token is emitted without a token diff, so one change in a megabyte of
minified code costs what comparing the two lines does.

A caret goes to the start of an edit on a token that has no counterpart in the
new text (including a moved line, which is a deletion plus insertion). Caret
preservation is best effort in three cases. When byte trimming on the
single-line fast path crosses a token boundary (`"foo foobar"` to `"foobar"`,
say, which trims to deleting `" foo"` at `3..7` and moves a caret at byte 4 to
3 rather than 0), 0.4.1 does the same. Where several distinct lines share a
whitespace-blind key (`log("ab")` and `log("a b")`, say), the alignment can pair
the wrong occurrence; 0.4.1 does the same. And once proportional strips are used
— whatever the trigger, absent anchors or too little budget — strips align
unevenly shifted runs only roughly. On 3,000 identical changed lines with 600
lines bunched in one place, 70 to 83% of sampled carets kept the same word
spelling, while exact-occurrence survival was much lower (600 inserted at top:
357/429 same spelling, 0/429 exact; 600 inserted in the middle: 358/429 same
spelling, 18/429 exact; 600 deleted in the middle: 363/515 same spelling, 19/430
surviving exact). On a real Prettier bunched-wrapping case (1,500 `tick()`
calls, 600 identical calls wrapped across multiple lines, and 1,500 `tick()`
calls), 13,237/14,400 carets (91.9%) kept the same spelling and 430/14,400
(3.0%) kept the exact occurrence (0.4.1 kept 1).

`edits_between` runs on the calling thread and is not interruptible. On a
10,000-line document it takes about 3 to 30 ms (this engine, release build, one
machine, median of 15), the high end when every line changed, bounded past that
by the 4× charged-span cap, the `O(K log K)` anchor search, and the 1000-step
strip ceiling. A caller on a UI thread that formats large files may want to run
it on a thread of its own and pass the edits back.

| Change                        | `edits_between` | Edits  | `apply_edits` | `u`      |
| ----------------------------- | --------------- | ------ | ------------- | -------- |
| 10 scattered lines            | 3.1 ms          | 10     | < 0.1 ms      | < 0.1 ms |
| 400 lines                     | 6.3 ms          | 400    | 0.5 ms        | 0.1 ms   |
| 1000 lines (past the limit)   | 6.9 ms          | 1000   | 1.1 ms        | 0.3 ms   |
| 1000 lines and one re-wrapped | 6.8 ms          | 1001   | 1.1 ms        | 0.3 ms   |
| every line re-indented        | 15 ms           | 10,000 | 10 ms         | 4 ms     |
| every line gains a `;`        | 27 ms           | 10,000 | 8 ms          | 2 ms     |

Dot-repeat and macros are both implemented as key replay, so they cost almost
nothing and behave correctly for free — including `.` after an insert session.
A recorded visual change keeps the seam between the keys that made the
selection and the edit that ran on it, so `.` in normal mode replays the whole
`viwS)` while `.` pressed inside visual mode applies just the `S)` to the
selection in hand.

`/` and `?` search for a regular expression and wrap around the buffer. A
pattern matches within one row, so `^` and `$` are the row's ends. Its smartcase
policy is simple: an all-lowercase pattern matches case-insensitively, while an
uppercase letter, other than one straight after a backslash, makes the pattern
case-sensitive. An empty pattern is the last search. The syntax is the
[`regex`](https://docs.rs/regex/latest/regex/#syntax) crate's here and
JavaScript's in the port; see [the differences](js/README.md#known-divergences).

`:s` replaces: `[range]s/pattern/replacement/[flags]`. The host collects the line,
since it owns the `:` prompt, and hands it to `Editor::substitute`.

| Part        | What it takes                                                                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Range       | `%`, or one or two of a row number, `.`, `$`, `'<`, `'>`. None is the caret's row; `:` from visual mode fills in `'<,'>`                                                |
| Pattern     | As for `/`. Empty is the last search, and any other becomes it, so `:s//new/` replaces what `/` found                                                                    |
| Replacement | `$1` or `\1` for a group, `$0` for the whole match, `${12}`, `${name}`, `$$` for a dollar; `\n` starts a row, `\t` is a tab, and a backslash makes punctuation literal |
| Flags       | `g` for every match on a row and not only the first; `i` and `I` to ignore case and to heed it                                                                          |

The delimiter may be `#` in place of `/`, and `\/` is a `/` in either half. The
whole line is one undo step. `.` does not repeat it, and a macro records the `:`
but not the line, which the host has.

## What isn't

- **Ex commands**, apart from `:s`. `:` opens a host prompt, and any other line
  is the host's. `:s` has no `c` flag, no marks but `'<` and `'>`, and no
  offsets such as `.+3`.
- **Patterns across rows.** No match includes a line break.
- **Named registers.** One unnamed register, deliberately. This is a core for
  self-contained single-buffer editing, not a vi clone. The browser editor copies
  each yank to the system clipboard.
- **Visual block** and the normal-mode `s S` shortcuts.
- **Yank-surround.** `ys` is not built yet; surround currently covers only `cs`,
  `ds`, and visual `S`.
- **Display width.** The sticky column for `j`/`k` counts graphemes, not
  terminal cells, so it diverges from vi on tabs and CJK. Width is the view's
  knowledge; `motion.rs` documents where a layout trait would plug in.

## Coordinates

Everything public in the buffer layer is a **byte** offset, and every `Point`
column is a byte offset within its row. That is not a convenience — it is what
makes an `Edit` convert field-for-field into `tree_sitter::InputEdit`.

Grapheme space (so `l` and `x` step over combining marks and emoji as one unit)
belongs to the motion layer. Display-width space belongs to the view. Holding
this crate to one coordinate system is what stops those from leaking into each
other.

Rows are counted by LF only, matching tree-sitter. Line endings are preserved
byte-for-byte; a `\r` is ordinary content at the end of a row.

## Trying it

```sh
cargo run -p vici-harness
```

A terminal harness that opens `FEATURES.txt` — a checklist of every bound key
with sample text to try it on. The right pane logs every effect as it is
emitted, which is the quickest way to see that typing produces one `Edit` per
keystroke while undo still treats the whole insert session as one step. `F10`
quits, `F2` hides the log.

The harness is deliberately in its own unpublished crate, so `vici` never needs
a UI dependency. It is also the honest demonstration of the layering: owning the
viewport, expanding tabs, measuring display width, answering `:` prompts and
touching the filesystem are all _its_ code, not the core's.

## Two implementations

The behaviour is the fixture file `crates/vici/tests/fixtures/editor.vici`. Rust
and JavaScript both have to produce the same snapshot block for every one of its
cases. A new keybind is one change: the case, the Rust side, the JS side, both
suites green.

| Host        | Implementation                                              |
| ----------- | ----------------------------------------------------------- |
| TUI / Tauri | the `vici` crate — this one is the reference                |
| Web         | [`js/`](js/README.md), published to npm as `@dbalmain/vici` |

`js/` is a second implementation, not a binding: plain ESM, no runtime
dependencies, a UTF-8 byte gap buffer so the contract's byte offsets need no
conversion. It passes every fixture case, and it is faster than a WASM build of
this crate on the workloads a host actually runs.

`vici::fixtures` holds the one parser and renderer for the format, so the
snapshot test and the differential harness cannot drift. `vici-oracle` exposes
it: a whole fixture file in one process, or a single `text` + `keys` pair.

```sh
cargo test --workspace
cargo run -q -p vici-oracle -- --text 'one two' --keys dw

pnpm install                                     # at the root: the JS workspace
cd js
pnpm test                                        # every fixture case, plus layer tests
pnpm run fuzz --oracle rust --cases 5000         # random scripts, diffed against the crate
```

What a pattern means is the one documented split: each engine uses the regular
expressions its language has. Everything else has to match.

## Releasing

The two packages share a release line: **`vici` on crates.io and
`@dbalmain/vici` on npm must agree on major.minor**, so one version number names
one set of behaviour. Patch numbers are free to differ — a fix in one engine is
not a reason to publish the other.

```sh
node scripts/versions.mjs                 # what is set now
node scripts/versions.mjs --check         # what CI runs on every push
node scripts/versions.mjs --set 0.2.0     # bump both, and Cargo.lock with them
```

Pushing a `v0.2.0` tag runs the gates and then publishes each side only if that
exact version is not already on its registry, so a JavaScript-only patch and a
re-run of a half-failed release both do the right thing. Neither registry holds
a token here: both authenticate the workflow itself over OIDC.

## Status

Early but tested — the test suite reads as keystroke scripts, which is the main
argument for the headless shape:

```rust
assert_eq!(typed("one two", "ciwX<Esc>w."), "X X");
assert_eq!(typed("aa\nbb\ncc", "qa~jq@a@a"), "Aa\nBb\nCc");
```

The API will change. A `vici-ratatui` widget crate is planned.

**Until 1.0, breaking changes are made freely.** When a better design needs a
break, it ships as the next minor version (0.5 to 0.6), with no deprecation
period and no compatibility shims, and the projects that depend on vici are
fixed afterwards. Pin an exact version if that matters to you.

Each design review (the last review series on a large change) asks whether a different design would have made the
change under review easier, and records the answer in
[`docs/ARCHITECTURE-LOG.md`](docs/ARCHITECTURE-LOG.md), including when the
answer is no. Before an architectural change is made on the strength of a
recurring problem, that log is the evidence that the problem really recurs.

## License

MIT OR Apache-2.0, at your option.
