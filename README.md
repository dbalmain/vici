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

| Layer           | Knows about              | Does not know about         |
| --------------- | ------------------------ | --------------------------- |
| `Buffer`        | bytes, rows, ropes       | modes, keys, undo           |
| `LinearHistory` | changes                  | ropes, keys, rendering      |
| `Document`      | both of the above        | modes, keys, rendering      |
| `Keymap`        | key sequences → bindings | buffers, cursors            |
| `Pending`       | vi's command grammar     | buffers, cursors            |
| `Editor`        | all of the above         | rendering, terminals, files |

A change carries the text it displaced, so it is self-inverting: undoing one is
applying its inverse. Undo therefore stores no document snapshots and needs to
know nothing about ropes — the history layer never sees one.

Keymaps are four layers mirroring vi's `nmap`/`omap`/`vmap`/`imap`, with
fallback, which is how `i` can mean _insert_ in normal mode and _inner_ after an
operator. Bindings are plain data — no closures — so a keymap can be
deserialised from config without redesigning anything.

## What's implemented

Normal, insert, replace and visual (character and line) modes. Motions
`h j k l 0 ^ $ w W b B e E f F t T ; , / ? n N G gg H M L % { }`. Operators
`d c y > <` over motions, doubled (`dd`, `>>`, `<<`), and text objects
`iw aw i( a( i" a" ip` and friends. Counts, including the multiplication in
`2d3w`. `x X r ~ J p P`, all six insert entries, undo, redo, dot-repeat and
macros — with `J` in visual mode joining every selected row onto one. Surround
supports `cs{from}{to}`, `ds{delim}`, and visual `S{delim}` with nvim-surround's
spacing convention.

Shifting has to know what an indent is worth, so the host supplies an `Indent`:
shift width, tab width, and whether to render tabs. That is the one place
display width reaches the core, and it arrives as a parameter rather than as
ownership of layout. A host that expands tabs on screen must hand over the same
tab width it renders with, or `<<` removes something other than what you can
see.

The host also reports a `Viewport`: its first displayed buffer row and height.
That is a fact about the host's window, not layout the core owns. Supplying it
whenever the host renders or resizes lets page moves carry the caret and makes
`H`/`M`/`L` meaningful; stale viewport facts make those motions answer for the
wrong screen.

Edits made outside the editor — a formatter's, a language server's — go through
`apply_edits` rather than `set_text`, which resets the caret and the history:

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

Within a changed run it pairs lines, so a caret inside a re-indented block,
a CRLF-to-LF conversion or a run that gained a `;` on every line keeps its row
and character. Lines pair when they differ only in whitespace, even if the run
also gained or lost lines; the rest of a run pairs line for line when its two
sides have as many lines, and stays one edit when they don't. So a caret on a
line the formatter re-wrapped goes to the start of that line's edit, and a
caret on a re-indented line next to it stays put.

It costs `O((N + M) · D)` for `D` lines inserted plus deleted, once on the
lines and once more, inside the changed runs, with whitespace ignored. Past
`D` = 1000 a pass gives up and treats its whole changed region as one run. So
an answer that changes more than about 1000 lines beyond their whitespace and
also adds or removes a line is one edit, and a caret inside it goes to its
start (the re-wrapped row below). On a 10,000-line document
(release build, one machine, median of 15):

| Change                        | `edits_between` | Edits  | `apply_edits` | `u`      |
| ----------------------------- | --------------- | ------ | ------------- | -------- |
| 10 scattered lines            | 2.4 ms          | 10     | < 0.1 ms      | < 0.1 ms |
| 400 lines                     | 5.3 ms          | 400    | 0.5 ms        | 0.1 ms   |
| 1000 lines (past the limit)   | 15 ms           | 1000   | 1.0 ms        | 0.3 ms   |
| 1000 lines and one re-wrapped | 14 ms           | 1      | 0.4 ms        | 0.2 ms   |
| every line re-indented        | 12 ms           | 10,000 | 10 ms         | 4 ms     |
| every line gains a `;`        | 18 ms           | 10,000 | 8 ms          | 2 ms     |

Dot-repeat and macros are both implemented as key replay, so they cost almost
nothing and behave correctly for free — including `.` after an insert session.
A recorded visual change keeps the seam between the keys that made the
selection and the edit that ran on it, so `.` in normal mode replays the whole
`viwS)` while `.` pressed inside visual mode applies just the `S)` to the
selection in hand.

Search is literal and wraps around the buffer. Its smartcase policy is simple:
an all-lowercase pattern matches case-insensitively, while any uppercase letter
makes the pattern case-sensitive. There is deliberately no regex dependency.

## What isn't

- **Ex commands.** `:` opens a host prompt; the core does not parse or execute
  ex commands itself.
- **Named registers.** One unnamed register, deliberately. This is a core for
  self-contained single-buffer editing, not a vi clone.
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

cd js
npm install
npm test                                        # every fixture case, plus layer tests
npm run fuzz -- --oracle rust --cases 5000      # random scripts, diffed against the crate
```

Search is the one documented split: Rust stays literal/smartcase, JS may grow a
JS-regex path later. Everything else has to match.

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

## License

MIT OR Apache-2.0, at your option.
