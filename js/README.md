# @dbalmain/vici

A headless vi editing core for JavaScript. Modes, motions, operators, counts,
text objects, visual mode, undo, dot-repeat, macros, marks and surround — with
no view attached.

```sh
npm install @dbalmain/vici
```

```js
import { Editor } from "@dbalmain/vici";

const editor = new Editor("select id, name\nfrom users");
editor.typeKeys("cwSELECT<Esc>");
editor.text(); // 'SELECT id, name\nfrom users'
```

This is a second implementation of the [Rust core](../README.md) in the same
repository, not a binding to it. The Rust crate is the behavioural oracle: this
engine passes all **904 vi** fixture cases, rendering the same state block
character for character, and a differential fuzzer keeps it that way.

## Why not WASM

A WASM build of the Rust core is a fine thing to ship, and this package is not
an argument against it. It is an argument that a host which already runs
JavaScript should not pay to cross a boundary for an editing core this small.
The comparison below used a separate TypeScript engine implementing the same
contract.

## Design

Three decisions account for most of the difference from a straightforward port.

**The buffer stores UTF-8 bytes.** The contract is byte offsets — every cursor,
edit, mark and register position is a UTF-8 byte offset, because that is the
shape `tree_sitter::InputEdit` wants. An engine that stores a JavaScript string
must convert on every offset it hands out, on every keystroke, forever. Storing
UTF-8 in a `Uint8Array` gap buffer makes the offsets _be_ the storage, and turns
the row index and word motions into byte arithmetic. Search pays the other way: a
`RegExp` needs a string, so it decodes the text. The rest of the cost lands on
`text()`, which decodes — so hosts should read it when they need to render, not
in a loop.

**ASCII is a fast path, not an assumption.** The buffer keeps a count of
non-ASCII bytes. While it is zero, grapheme columns are subtraction; when it is
not, only the rows that actually contain wide text pay for segmentation. The
engine stays correct for `🇦🇺` and combining marks either way — those cases are
in the fixture suite.

**`Intl.Segmenter` is built on first need.** Constructing one costs tens of
milliseconds of ICU startup, which for most editors is the largest single item
in their time-to-first-keystroke. An all-ASCII buffer never constructs one.

Two smaller ones: a key _is_ its canonical vi spelling (`"a"`, `"<C-r>"`,
`"<Esc>"`), so the keymap is a `Map` probe and dot-repeat storage is a
`join('')`; and the row index carries a pending shift from a pivot, so an edit
does not rewrite every row after it.

## Results

Node v24.18.1, AMD Ryzen 9 9955HX, linux/x64. Both engines in one process, same
workloads, same harness; p50 of bulk `typeKeys`. Full tables, including per-key
dispatch and p95, are in [reports/bench.md](reports/bench.md).

| Workload                              |    vici.js | Comparison engine |      |
| ------------------------------------- | ---------: | ----------------: | ---- |
| cold start (fresh process)            |  **10 ms** | 92 ms<sup>†</sup> | 9×   |
| `insert-1k` — type 1 000 characters   | **737 µs** |           8.41 ms | 11×  |
| `words-small` — `10w10b3dw`, 1 KiB    |  **14 µs** |             25 µs | 1.8× |
| `words-100k` — `50w50b`, 100 KiB      | **9.9 µs** |             33 µs | 3.3× |
| `words-1m` — `50w50b`, 1 MiB          |  **14 µs** |             35 µs | 2.5× |
| `delete-word` — 200 × `dw`, 100 KiB   | **428 µs** |           4.03 ms | 9.4× |
| `undo-storm` — 100 inserts, 100 undos | **305 µs** |           1.66 ms | 5.4× |
| `macro` — `qa~jq200@a`                | **391 µs** |            815 µs | 2.1× |
| `search` — `/needle<CR>nnn`, 100 KiB  | **629 µs** |           1.15 ms | 1.8× |
| `operator-all` — `ggdG`, 100 KiB      |      28 µs |        **7.7 µs** | 0.3× |
| `edit-session` — mixed script, 19 KiB | **112 µs** |           1.85 ms | 17×  |

<sup>†</sup> the comparison engine's cold-start figure, measured the
same way on the same machine; the others are measured here, side by side.

`operator-all` is the honest loss, and it is the trade-off working as designed:
deleting a whole buffer is where a JavaScript string wins, because V8 makes
`slice` and substring nearly free, while a byte buffer has to copy what it
displaced. Everything that touches offsets per keystroke goes the other way.

For scale, the same project measured its Rust-in-WASM build at 244 µs on
`edit-session` and 27 ms on `search`; this engine is faster than that WASM build
on both.

### Size

`esbuild --bundle --minify --format=esm`, then brotli — what a browser
downloads. Same pipeline for both. See [reports/size.md](reports/size.md).

| Artifact       |          raw |         gzip |       brotli |
| -------------- | -----------: | -----------: | -----------: |
| vici.js        | **40.9 KiB** | **13.2 KiB** | **12.0 KiB** |
| Comparison JS  |     47.9 KiB |     14.3 KiB |     12.9 KiB |

## Staying in step with the Rust core

Two mechanisms, both cheap to run.

**The fixture oracle.** `crates/vici/tests/fixtures/editor.vici` holds 904 vi cases
and `tests/snapshots/` holds the state each one produces. `pnpm test` runs every
case through this engine and compares the rendered block — text, cursor, mode,
selection, register, history depth, jumps, marks, pending keys, last change,
recording, and the full effect stream. Nothing is skipped and there is no
allowlist, so a divergence in any observable fails the suite.

`editsBetween` has its own: `crates/vici/tests/diff_cases.rs` diffs 600 seeded
random text pairs (line rewrites, CRLF, multi-byte characters), checks that each
answer rebuilds the new text through `apply_edits`, and snapshots the edits;
`test/diff.test.js` regenerates the same pairs and must match that snapshot line
for line.

**The differential fuzzer.** `pnpm run fuzz` generates buffers and keystroke
scripts, runs them through the in-tree Rust oracle and this engine, and diffs
the resulting state blocks.
Its patterns are ones both engines read alike, and grapheme-cluster traps are out
of scope; the generator hunts for differences in how editing commands are
interpreted.

```sh
pnpm run fuzz --cases 8000 --seed 7
pnpm run fuzz --campaign soup --cases 5000
pnpm run fuzz --oracle rust --cases 200   # explicit native oracle; needs cargo
```

Campaigns (`--campaign`, or all of them by default): a hand-picked corpus, a
cartesian grid of edge buffers × scripts, random key-soup, structured
operator/visual/surround/mark/indent/search families, and fixture mutations.
The generator writes cases in `editor.vici` format and takes a seed for
reproducibility. To use a separate WASM oracle and shrink failing cases, pass
`--oracle wasm --wasm <file>` with a CommonJS module exporting
`run_case(name, text, keys, viewport, indent)`. Add `--until` to that command
to run until the first disagreement.

Both mechanisms read the same block from the same code: `vici::fixtures` holds
one parser and one renderer, used by the crate's snapshot test and by
`vici-oracle`. There is no second Rust definition of the format to drift from.

## Running it

```sh
pnpm install       # once, at the repo root: the JS packages are one pnpm workspace
pnpm test          # vi and Plain oracle cases, diff pairs, layer tests and a TypeScript caller
                   # type-checked against the emitted declarations; no dependencies at runtime
pnpm run check     # typecheck the JSDoc types
pnpm run types     # rewrite types/*.d.ts, which are committed
pnpm run bench     # speed, to stdout
pnpm run size      # bundle size, to stdout
pnpm run fuzz      # Rust vs JS differential fuzz (needs cargo)
```

`pnpm run bench` and `pnpm run size` accept `--vs <entry>` to measure another
engine that exposes `createEngine(text)` or an `Editor` class through the same
`typeKeys` / `handleKey` interface.

## API

```js
const editor = new Editor(text); // or createEditor(text)
editor.handleKey("<C-r>"); // → Effect[]
editor.handleKeys(["d", "w"]);
editor.typeKeys("2d3w"); // vi notation

editor.text(); // decode the buffer
editor.cursor; // byte offset
editor.cursorPoint(); // { row, col }, col in bytes
editor.mode; // NORMAL | INSERT | REPLACE | VISUAL | VISUAL_LINE
editor.selection(); // [start, end] | null
editor.register.text; // decoded on demand
editor.mark("a"); // byte offset | null
editor.setViewport({ topRow, height }); // whenever the host renders or resizes
editor.setIndent({ shiftWidth, tabWidth, useTabs }); // widths 0..MAX_INDENT_WIDTH (2^20), else RangeError
editor.setLineComment("#"); // what gc writes, or null; RangeError when empty or with whitespace
editor.pendingKeys(); // keys of a half-typed command, for a showcmd indicator
editor.buffer; // TextBuffer: length, rowCount, rowStart(row), rowContentEnd(row), pointAt(offset), textIn(start, end), byteAt(offset)
editor.setText(text); // resets caret, marks, jumps and mode; one undo step, history kept
editor.select(start, end); // vi's visual selection, with the caret at `end`; none when that holds no character
editor.jumpTo(offset); // host-side navigation, clamped; throws TypeError unless a non-negative integer
editor.applyEdits([{ from, to, text }], { cursorAfter, joinInsert }); // → Effect[]; throws EditError
editor.substitute("%s/a/b/g"); // a `:s` line → { effects, count, rows } | { error } | null when it is another command
editsBetween(oldText, newText); // → [{ from, to, text }], minimal edits for applyEdits
```

Fields such as `cursor` and `mode` are for reading: assigning one throws.
Editing `buffer` or the document directly skips the bookkeeping that keeps
marks, the jump list and undo in step; `jumpTo` and `applyEdits` are the ways
in.

A host's own keys are bindings of kind `B_HOST`, holding an id, what the key
does and a group. Typing the keys gives a `{ type: 'host', id, count }` effect.
`keymap.entries(layer)` lists every binding a layer reaches, `bindingHelp` says
what one does, `plainHelp()` lists `Plain`'s bindings and what each does, and
`editor.pendingPath()` gives the keys half typed.
`editor.setKeymap(keymap)` replaces the keymap whole, dropping a half-typed
binding the new one lacks; `keymap.bindObject(key, object)` gives a text object
a key, as in `{ o: OBJ_DELIMITED, open: "«", close: "»" }`, and `keymap.objects()`
lists them.

`new Editor(text)` is vi. `Editor.plain(text)` uses non-modal bindings and
offers `plainSelection()` and `performPlain(action)`. `Vi` and `Plain` are
driven only through an `Editor`: apart from configuration (`Vi`'s keymap and
registers, `Plain`'s `status()`), their methods are private, and the editor
exposes what a host needs (`undoGroupId`, `insertGroupEdits()`, `selection()`,
`handleKey`). `Editor.withInput(text, input)` installs an interpreter, built-in
or your own: an object with `handleInput(surface, key)`, `status()` and
`bound()`, and optional hooks the host operations call (`src/input.js` lists
them, and the undo-step rule). Hooks get a `HostView`: they read the surface
(the text through `text()`, `textIn`, `pointAt` and the other buffer queries
above, never the buffer itself) and may open or close undo groups, nothing
more; the batch and the applied edits they see are frozen. Groups nest into
one undo step, but `beginGroup` returns a token for that begin alone: an
interpreter ends it with `endOwnedGroup(token, caret)`, and `holdsGroup(token)`
says whether a host closing the innermost level ended it first.

Installing is one-way. The editor calls the optional `attach(view)` hook, and
the built-ins answer it by starting their document state over (mode, pending
count, marks, the open undo group) while keeping their configuration (keymap,
registers, macros, last find and search). `withInput` throws for an
interpreter another editor has installed; if `attach` throws, the interpreter
is free to install again. A custom interpreter gets the same `applyEdits`,
`setText` and `jumpTo`; vi's own queries (`mode`, `selection()`, `register`,
…) throw on it. Rust's `Input` trait is the same contract.

`editor.handleInput(inputKey("Left", { shift: true }))` feeds a key as the host
reported it, every modifier kept, to whichever interpreter drives the editor.
Generic vi dispatch preserves bindings such as `<S-Left>`, `<M-x>` and
`<F5>` and folds Ctrl+I to Tab. For browser hosts, `viKey` gives the historical
spelling used by filters and hooks, where Ctrl+I is `<C-i>` and Ctrl+> is
`<C->>`. `coreKey` gives the canonical form of that browser projection.
`handleKey` accepts the browser spellings, so `<C->>` fires a `<C-gt>` binding.

### Edits from outside

A formatter, a language server or a completion hands back text edits.
`applyEdits` applies them without resetting anything, which `setText` does:

```js
editor.typeKeys("ix=1<Esc>");
editor.applyEdits([
  { from: 1, to: 1, text: " " },
  { from: 2, to: 2, text: " " },
]);
editor.text(); // 'x = 1'
editor.typeKeys("u"); // the formatting, alone: 'x=1'
editor.typeKeys("u"); // then the typing: ''
```

- **Offsets** are UTF-8 byte offsets into the buffer as it stands before the
  call, like every other offset here. An LSP `TextEdit` gives a line and a
  UTF-16 column by default: convert with `buffer.rowStart(line)` plus the
  column's UTF-8 length, or negotiate `positionEncoding: "utf-8"`.
- **One undo step**, separate from the insert before it — and from an insert
  still open: the typing before and after the call undo separately, and a
  pending insert count (the `3` of `3ix`) is dropped.
- **Edits are trimmed** to the bytes that actually differ (common prefix and
  suffix, on character boundaries), and edits that change nothing are dropped.
  Identical or over-wide edits leave the caret, marks and jumps alone; a batch
  that changes nothing returns no effects and leaves no undo step.
- **The caret stays on its character**, and so does a visual anchor. An
  insertion exactly at it pushes it along; a replacement covering it pulls it to
  the replacement's start.
- **The remembered column** for `j`/`k` is refreshed only when the caret's
  column changed, and `$` survives while the caret is still at its row's end, so
  an edit elsewhere, even one that adds or removes rows above the caret, doesn't
  change where the next `j` lands.
- **Marks and the jump list** are carried through as for any edit (`shift`). `[`
  and `]` mark the extent of the edits.
- **`.` and macros never see the edits.** `.` repeats the user's last change.
- **Refusal is whole.** Anything wrong throws an `EditError` before anything
  changes. Its `name` is `'EditError'` and its `kind` names the rule, matching
  the Rust variants, with the offending ranges as fields:

  | `kind`       | When                                                                             | Fields                           |
  | ------------ | -------------------------------------------------------------------------------- | -------------------------------- |
  | `Malformed`  | not an array, an element not `{from,to,text}`, offsets not non-negative integers | `index` (`null` for a non-array) |
  | `Reversed`   | a range ends before it starts                                                    | `edit: {from, to}`               |
  | `PastEnd`    | a range reaches past the buffer                                                  | `edit`, `len`                    |
  | `SplitsChar` | an end falls inside a character                                                  | `edit`, `at`                     |
  | `Overlap`    | two edits cover the same text                                                    | `first`, `second`                |
  | `NoSuchEdit` | `cursorAfter` is not an index into `edits`                                       | `index`, `count`                 |

  Edits may touch, and several may start at one offset if all but the last are
  insertions (LSP's rule); those land in list order. A host applying a range
  computed before the latest keystroke should catch `EditError`.

- **Options.** `joinInsert: true` records the edits in the open insert session's
  undo step instead — an accepted completion is part of the typing.
  `cursorAfter: i` puts the caret at the end of `edits[i]`'s text, wherever the
  other edits moved it — for a completion, the index of the completion's own
  edit, even with an auto-import inserted above it.

The returned effects are one `edit` per changed edit, applied last to first, so
each is in the coordinates of the buffer it was applied to — feed them to
tree-sitter in order.

A formatter that answers with the whole new text needs edits first.
`editsBetween(oldText, newText)` diffs lines (Myers), then trims each changed
run to the bytes that differ, so a caret between two distant changes stays put:

```js
const editor = new Editor("x=1\nkeep\ny=2");
editor.typeKeys("j"); // caret on `keep`
editor.applyEdits(editsBetween(editor.text(), "x = 1\nkeep\ny = 2"));
editor.cursor; // 6, still on `keep`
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
and once more on the tokens of the changed runs, with `D` at most 1000. (A pure
insertion or deletion skips the search at any size; in a pass whose trimmed
sides exceed 1,000 ids and share no id, that pass also yields one hunk without
running Myers, though a line-pass hunk is still refined by tokens or paired by
line afterward.) Past it, the lines found once on each side anchor the diff (as
in patience diff), and the stretches between anchors are anchored again on what
is unique within them. The charged spans across those anchoring passes are
capped at four times the trimmed input (what lies between the common ends), plus
an `O(K log K)` term for the longest-increasing-subsequence search over `K`
unique-match candidates in a pass. An interval whose remaining budget cannot
cover it skips the direct diff and anchor search for that interval (even if
unique matches exist) and, like an interval with nothing unique, tries aligning
lines on whitespace-blind keys within the 1000-step limit of the Myers search
before falling back to proportional strips of under 1000 ids, each diffed on its
own. A run whose tokens differ past the limit, or keep none across more than one
line, is diffed line by line first, its tokens anchored the same way. A line
changed by at most one token is emitted without a token diff, so one change in a
megabyte of minified code costs what comparing the two lines does.

A caret goes to the start of an edit on a token that has no counterpart in the
new text (including a moved line, which is a deletion plus insertion). Caret
preservation is best effort in three cases. When byte trimming on the
single-line fast path crosses a token boundary (`"foo foobar"` to `"foobar"`,
say, which trims to deleting `" foo"` at `3..7` and moves a caret at byte 4 to 3
rather than 0), 0.4.1 does the same. Where several distinct lines share a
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

`editsBetween` runs on the calling thread and is not interruptible. On a
10,000-line document it takes about 10 to 65 ms (this engine, Node, one machine,
median of 15), the high end when every line changed, bounded past that by the 4×
charged-span cap, the `O(K log K)` anchor search, and the 1000-step strip
ceiling. A caller on a UI thread that formats large files may want to run it on
a worker and pass the edits back.

| Change                        | `editsBetween` | Edits  | `applyEdits` | `u`      |
| ----------------------------- | -------------- | ------ | ------------ | -------- |
| 10 scattered lines            | 10 ms          | 10     | 0.1 ms       | < 0.1 ms |
| 400 lines                     | 15 ms          | 400    | 2 ms         | 0.2 ms   |
| 1000 lines (past the limit)   | 18 ms          | 1000   | 4 ms         | 0.3 ms   |
| 1000 lines and one re-wrapped | 17 ms          | 1001   | 4 ms         | 0.3 ms   |
| every line re-indented        | 41 ms          | 10,000 | 42 ms        | 2 ms     |
| every line gains a `;`        | 63 ms          | 10,000 | 42 ms        | 2 ms     |

Effects are the things the core cannot do itself. Everything else — cursor,
mode, selection — is queryable, so it is not duplicated into the stream:

```js
{
  type: "edit", edit;
} // startByte/oldEndByte/newEndByte + points
{
  type: "mode", mode;
}
{
  type: "scroll", scroll;
}
{
  type: "prompt", text;
} // `:`, with the text it opens with: "'<,'>" from a visual mode, else ""
{
  type: "searchFailed", message;
} // for the user: "no match: foo"; a bell follows
{
  type: "bell";
}
{
  type: "recordingStarted", register;
}
{
  type: "recordingStopped", register;
}
{
  type: "host", id, count;
} // a host's own key; count is null when none was typed
```

`edit` converts field for field into `tree_sitter.InputEdit`, which is the whole
reason the coordinates are bytes.

## Known divergences

None are reachable from the fixture suite or from 5 000 fuzzed cases, but they
are where to look first if one turns up.

- **Unicode tables.** Segmentation uses `Intl.Segmenter` where Rust uses
  `unicode-segmentation`; character classes use Unicode property escapes
  (`\p{Alphabetic}`, `\p{White_Space}`, `\p{Uppercase}`) where Rust uses its own
  tables. A Unicode version skew between the JavaScript engine and the Rust
  crate could show up on code points neither suite exercises.
- **Case mapping.** `recase` maps one code point at a time with
  `toUpperCase`/`toLowerCase`, which matches Rust's `char::to_uppercase` /
  `to_lowercase` including the one-to-many forms (`ß` → `SS`). Applying them to
  a single code point also avoids JavaScript's context-sensitive final-sigma
  rule, which Rust's per-character mapping does not have.
- **Patterns.** `/` and `:s` use JavaScript's `RegExp` with the `u` flag here and
  the `regex` crate in Rust, by choice: aligning them would take a matching
  engine of our own. Everything around the pattern is the same. What differs:

  | Pattern                            | Here                               | Rust                             |
  | ---------------------------------- | ---------------------------------- | -------------------------------- |
  | `(?=…)`, `(?<!…)`, `(a)\1`         | works                              | invalid                          |
  | `(?P<name>…)`, `[[:alpha:]]`, `\<` | invalid, or means something else   | works                            |
  | `\d`, `\w`, `\b`                   | ASCII                              | Unicode                          |
  | `.`                                | not `\r`, U+2028 or U+2029         | any character in the row         |
  | `x*`, where it matches nothing     | may match at a place Rust does not | may match at a place JS does not |

  The wording of an invalid pattern's message differs too.

### A pattern can hang the page

`RegExp` backtracks, so some patterns take time that is exponential in the text:
`(a+)+b` on a row of thirty `a`s takes seconds, and longer rows never finish.
It runs on the page's own thread, and nothing can interrupt it. Nested and
overlapping repeats are the usual cause. The Rust crate bounds its
backtracking, so there the worst is time quadratic in one row's length.

This is accepted for now. If it bites, the fix is to run the regexes in a worker,
which can be killed after a time limit, and to report an error.

## Next

- A first-party WASM entry point in this package.

## Releases

The package is [`@dbalmain/vici`](https://www.npmjs.com/package/@dbalmain/vici)
on npm and the crate is `vici` on crates.io. **They share a release line:
major.minor must match**, so a fixture case that lands in both is reachable from
one version number; patch is free to differ, because a bug in one engine is not
a reason to publish the other. `node scripts/versions.mjs` reports both and
`--check` fails when they drift; CI runs that check on every push. Pushing a
`v*` tag publishes the side whose version the tag names, or both when they
agree; a version already on its registry is skipped.

## License

MIT OR Apache-2.0, at your option.
