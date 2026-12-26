# vici — roadmap

Written 2026-08-02, at `c27f95e`. Safe to read cold: it says where things stand,
what was decided and why, and what to build next in enough detail to start.

## Todo (2026-12-20)

The sections after this one were written in August and are kept as history;
this list is the current one.

- **Done (2026-12-22): the keymap split** ([plan](docs/plans/keymap-split.md),
  architecture log entry of 2026-12-21): an editing surface plus a replaceable
  input interpreter, vi by default and a non-modal `Plain`. Selection on undo
  came with it: history stores the selection before and after each step,
  Plain restores it, and vi saves `'<`/`'>` per undo step so `gv` after an
  undo reselects them. Still open: Plain's undo grouping waits on a survey of
  what VS Code, Zed and similar editors do.
- **`replaceText(text)` in the editor package**: replace the whole buffer as
  one undo step, keeping the caret on its character, marks and mode; a named
  wrapper over `applyEdits(editsBetween(text(), next))`.
- **Later, each its own piece:** markdown's extension contract, an
  instance-scoped language service in place of the module-wide data URL (see
  `docs/ARCHITECTURE-LOG.md`), and an emacs interpreter.

## Where things stand (August 2026)

226 tests. `cargo fmt --all --check`,
`cargo clippy --workspace --all-targets -- -D warnings` and
`cargo test --workspace` all clean. `origin/main` is at `19588e6`; `c27f95e` is
local.

Since `ceaa3fb`:

| commit    | what                                                        |
| --------- | ----------------------------------------------------------- |
| `17a6a99` | insert-mode `<C-o>`, counted text objects, `gu`/`gU`/`g~`   |
| `4a155e1` | `>>` and `<<`, with a host-supplied `Indent`                |
| `ae1a34f` | host-reported `Viewport`; paging carries the caret; `H M L` |
| `9b9bbb7` | text objects seek forward when the cursor is outside a pair |
| `2105069` | fix: linewise operators that reach the last row             |
| `4430c97` | inner block shrinks when its delimiters own their rows      |
| `3813303` | `%`                                                         |
| `19588e6` | `.` repeats a visual operator                               |

`stash@{0}` holds a reverted experiment: per-row `U` snapshots, so `U` could
reach a row you had wandered off and come back to. It worked and cost about
twenty lines, but was dropped as not worth it. `U` itself has since gone the
same way, so the stash is now of historical interest only.

## Decisions already taken — don't relitigate these

- **ropey stays on the latest release**, currently `2.0.0-beta.1`. Not a blocker
  for publishing 0.1.0.
- **A trailing newline yields a phantom final row.** `"aa\nbb\ncc\n"` is four
  rows, the last empty, so `G` lands below the last line of the file and `G>>`,
  `Gx`, and `GgUU` do nothing there. Rows are newline-_separated_ here, where vi
  treats a newline as a terminator. Known, measured, accepted.
- **`.` after a characterwise visual selection re-aims the motion** rather than
  repeating a character count, so `vwd` then `.` deletes to the next word
  boundary where vi deletes the same number of characters. Matching vi means
  giving visual mode a second, geometry-based repeat path alongside key replay —
  about fifty lines and a hole in the "everything is key replay" story.
- **A count on `i"` is ignored**, where vi treats any count above one as
  "include the quotes". Documented in FEATURES §8; not worth the code.
- **`3.` replays the whole command three times** rather than substituting the
  count. Differs from vi, documented in FEATURES §11.
- **Normal-mode `s`/`S` remain unbound** deliberately, as do named registers —
  one unnamed register is the design. Operator-pending `s` and visual `S` live
  in different keymap layers and do not change that.
- **FEATURES.txt ticks are Dave's**, recorded by walking the harness. An agent
  must not tick them: a tick asserts a walk that did not happen. Add entries
  unticked. (`1f4d2f3` isolates a batch that arrived pre-ticked, if the
  checklist ever needs resetting: `git revert 1f4d2f3`.)
- **Search is a core-resolved motion.** `Pending` collects `/` and `?` patterns
  as ordinary replayable keys, so operators, counts, dot-repeat and macros use
  the same paths as every other motion. Matching is private, smartcase and by
  row, with the `regex` crate here and `RegExp` in JS; there is no `Matcher`
  trait.
- **`:s` is the core's and the prompt is the host's.** The host collects the line
  and offers it to `substitute` before its own commands. So a macro replays the
  `:` and not the line; collecting the line in `Pending`, as `/` does, would fix
  that.
- **A JS pattern can hang the page**, because `RegExp` backtracks. Accepted until
  someone hits it; the fix is a worker killed after a time limit. See
  js/README.md.

## Position store and jump list

The jump list, caret and active selection anchor live on `Surface`. Its
replace and history operations carry the jump list and anchor through each
`Edit`. `Editor::set_text` clears them when it replaces the buffer. Normal-mode
`<C-o>`/`<C-i>` navigate the jump list, and `Editor::jump_to(offset)` is the
public host landing move.

Edits a host makes on the user's behalf — a formatter run on `<Esc>`, an
accepted completion — go through `Editor::apply_edits`, which shifts the same
store and carries the caret, rather than `set_text`, which clears it. The edits
are their own undo step (decision D52: the first `u` takes back the formatting,
the second the typing) unless `ApplyOptions::join_insert` folds them into the
open insert session. They never enter `.` or a macro. Since 0.4.0 each edit is
trimmed to the bytes it changes, so a formatter's identical or whole-row edits
leave positions alone; `cursor_after` names an edit rather than an absolute
offset; the caret's sticky column survives edits that don't move it; and
`edits_between` turns a whole-text formatter answer into minimal edits. Since
0.4.1 the sticky column survives any edit that leaves the caret's column alone,
including rows added above it, and `edits_between` pairs the lines of a changed
run, so a caret inside a re-indented or otherwise rewritten block keeps its row.
Since 0.4.2 it diffs the tokens of a changed run, whitespace aside, so the caret
also keeps its place when the run gained or lost lines (a re-wrap, a blank line,
a duplicated line), best effort where byte trimming crosses a token boundary or
distinct lines share a whitespace-blind key; past the diff limit, lines and
tokens found once on each side anchor the diff iteratively, with charged spans capped at four times the trimmed input plus
an `O(K log K)` LIS search over `K` candidates. When an interval's remaining
budget cannot cover it (before trying the direct diff or anchor search for that
interval) or has no unique anchor, lines first try whitespace-blind alignment
within the 1000-step limit, and otherwise fall back to proportional strips. Once
strips are used — whatever the trigger — caret preservation is best effort, and
unevenly shifted runs can lose exact-occurrence alignment (in 3,000 repeated
lines with 600 bunched lines: 70–83% same spelling, 0–4% exact occurrence; in a
real Prettier bunched-wrapping case: 13,237/14,400 same spelling, 430/14,400
exact occurrence). `editor.vici` drives them with `apply` and `diff` lines, so
both engines are held to the same semantics.

Vi holds its named-position table and carries its marks through edits.
`set_text` clears them through vi's reset hooks. `m{a-z}`, `` `a `` and `'a`
are the grammar; mark motions become a concrete `Motion::ToOffset` before
the motion resolver runs. `gv` reselects the saved visual area. Undo and
redo restore that area according to vi's history rule.

## Bigger, later

- **Visual block.** The expensive one: it touches every operator.
- **surround.vim.** Partly shipped: `cs`, `ds`, and visual `S` use
  nvim-surround's delimiter spacing, repeat with `.`, and group both delimiter
  edits into one undo step. The old blocker was wrong: after normal-layer `c` or
  `d` sets the operator, the next key is looked up in `Layer::Operator`, where
  `s` can begin the character awaits without a timeout or parser special case.
  Delimiter offsets come directly from the pair/quote scanners rather than from
  subtracting object spans, because multi-row inner spans deliberately shrink.
  **`ys` is the only remaining surround command**; it needs the real
  motion/text-object target grammar that was out of scope here. `t` for HTML
  tags can wait with it.
- **leap.vim.** Needs the viewport (done), the jump list, and a literal scan. Its resolved destination now has a public seam:
  `Motion::ToOffset { offset, linewise }`. Operator-pending can consume the
  label keypress and hand that concrete motion back to the core. Its dot-repeat
  is the first genuine break in "everything is key replay" — vim re-searches the
  two-char pattern rather than replaying the label. **Build it as a separate
  `vici-leap` crate against the public API.** If that turns out to be
  impossible, the missing seam is a more interesting finding than another
  built-in, and a better README argument than the one currently made in prose.
- **Private JS state.** The keymap split's review swept every public JS method
  for host input that is read twice or is not data, but public writable fields
  still bypass those checks: `Surface`'s caret, anchor, jumps, viewport and
  indent, `Vi`'s register, marks, last change and keymap, `Keymap`'s layers and
  objects, and `TextBuffer`'s storage. A host can write `NaN` into
  `editor.surface.cursor`. Make them private (`#`), with read-only getters where
  hosts need them, and keep one checked route in for each. See the architecture
  log, 2026-12-21.
- **A browser adapter for a third interpreter.** The DOM component accepts a
  Plain instance or defaults to vi. A third interpreter needs a host adapter
  paired with its headless editor. The adapter would decide key claims and
  dispatch, caret and selection presentation, DOM gestures and edits, and
  completion policy. Focus, layout, clipboard, IME and the idle clock stay in
  the DOM component. Design it with the first third interpreter, mounted
  through the production component with keys and selection driven there. The
  current key recorder uses a separate headless editor.

## Later vi fidelity pass

- Keep a newer visual area on the original row when redoing a column-zero Enter that saved no visual area.
- Match Vim's column-zero clamp when J trims a second-row indent wider than the join column.
- Keep visual marks on their row when P inserts multiline characterwise text at column zero.
- Include the line break at a characterwise Visual endpoint beyond the row end, including gv after shortening a row and Visual $.
- Ignore dot in Visual mode, as Vim does.
- Give '< and '> the same stored area as gv and revisit legacy mark snapshots against Vim.

## Browser follow-up

- On a real Mac with scrollbars set to “When scrolling”, verify that dragging a visible overlay thumb scrolls Plain without moving its caret or selection.

## How to check vi fidelity

Worth keeping: every behaviour question in this stretch was settled by running
real vim rather than reasoning about it, and it repeatedly overturned confident
guesses.

```fish
# one shot, cursor forced to line 1
printf 'x (a (b) c) y\n' > in.txt
vim -u NONE -N -es -c 'set sw=4 ts=8 expandtab' -c 'call cursor(1,1)' \
    -c 'normal! d%' -c 'wq! out.txt' in.txt
```

Three traps, all of which bit:

- **`vim -es` starts the cursor on the last line.** Always
  `-c 'call cursor(1,1)'` first, or multi-row probes silently test something
  else.
- **`-c "normal! <C-d>"` sends the literal text**, not the key. Use
  `-c 'exe "normal! \<C-d>"'`.
- **`vim -es` has no window**, so `H`/`M`/`L` and paging need `nvim --headless`
  instead, which has a real 80×24 screen. `line("w0")` and `line("w$")` report
  the visible range.

To read what an object actually _covers_, don't infer it from a delete — select
it and read the marks, which also tells you whether vi made it linewise:

```fish
nvim --headless -u NONE -n -c 'call cursor(1,1)' -c 'exe "normal! vi{\<Esc>"' \
  -c 'call writefile([visualmode()." ".string(getpos("''<")[1:2])], "out")' -c 'q!' in.txt
```

Diff a table of cases against the same table run through `Editor::type_keys` in
a throwaway `crates/vici/tests/probe.rs`, then delete it.

## Notes for whoever picks this up

- Dave's shell is **fish**. Shell snippets for him need fish syntax.
- Commit when the work is done; **do not push** — he pushes when ready.
- The harness is the acceptance test: drive it over a pty, then `:w` and read
  the file from disk. Screen-scraping is unreliable because ratatui only
  repaints changed cells.
