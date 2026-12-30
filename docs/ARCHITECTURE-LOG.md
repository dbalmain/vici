# Architecture log

One entry per Bulk or Stepped review, written at the end of its design series
(Astra's, or whichever series runs last) and before new work starts. Small
changes, reviewed by a single series, get no entry of their own; the next Bulk
or Stepped review covers them. The work styles: Bulk (one strong writer, then a
detail series and a design series), Stepped (a planned series of steps with one
detail round each, then a design series) and Small.

Every entry answers one question: **would a different design have made this
change easier?** Write the entry when the answer is no as well. The log is the
evidence for or against an architectural change, so it has to show how often a
part of the design caused no trouble, not only the times it did.

When an entry proposes a change to the architecture, look back through earlier
entries for the same part of the design before acting on it, and say in the new
entry what they show.

## Entry template

```markdown
## YYYY-MM-DD: <the change, in a few words>

- **Range:** <first>..<last> commit, and the reviews that closed it.
- **What changed:** two or three sentences.
- **Friction:** what was harder than it should have been, and where. "None" is
  a valid answer.
- **Would another design have made it easier?** No, or yes: which design, and
  which parts of this change it would have removed.
- **Earlier entries on the same part:** links, or "none".
- **Verdict:** no action, watch, or propose a change (and where it is recorded).
```

## Entries

## 2026-12-20: editor-tools moves into vici

- **Range:** the 17 commits on `merge-edit-tools` from `main` to 19e8db2, plus
  the log entry itself. Closed by a detail series alternating Sol and Gemini
  (eight rounds each) and a one-round Astra design series.
- **What changed:** the DOM editor, the language pipeline and its browser
  runtime, and the markdown editor moved in as a plain copy, as
  `@dbalmain/vici-editor`, `@dbalmain/vici-lang`, `@dbalmain/vici-markdown`
  and the `languages/` tree with two Rust crates. No editing behaviour changed.
- **Friction:** most of it was the language runtime's module-level asset URL.
  Its setter, the same-URL/different-URL rules, their tests and the hosts'
  setup calls took a large part of step 4, and three later review rounds
  hardened it. The rest was ordinary relocation: workspace wiring, path
  rewrites, package checks.
- **Would another design have made it easier?** Yes, in one place. A language
  service constructed with its asset URL and passed to each editor would have
  removed the setter protocol and its tests, and shrunk two of the hardening
  commits. Splitting the keymap first would have removed none of the
  relocation, and would have mixed behaviour changes into a move.
- **Earlier entries on the same part:** none (first entry).
- **Verdict:** propose a change: an instance-scoped language service, with
  parse results owned per document so highlighting, formatting and the LSP
  share one tree per revision. Recorded in the plan's "Left for after the
  move". The review's other findings are input to the keymap split, which
  comes next: the replaceable unit is the whole input interpreter (Vim's
  modes, pending grammar, key aliases, dot-repeat), not the key tries;
  completion reads the undo journal's representation and the mode name; the
  markdown editor depends on Vim's dispatch order through untyped
  internals.

## 2026-12-21: the input interpreter splits out of the editor

- **Range:** bab1181..0d2bf6f on `keymap-impl` (the plan's drafts, steps 1 to
  8, the checkpoint seam and the whole-branch fix rounds), plus this entry.
  Closed by a Sol review of every step, an Astra whole-branch series, and four
  Kimi rounds on undo-group ownership, exception safety and host input. Kimi's
  fourth round (7ba6aaa) said ready to merge; 0d2bf6f fixes the four optional
  validation gaps it listed.
- **What changed:** `Editor` became a façade over a `Surface` (document,
  history, caret, directed selection, jumps, viewport, indent, host edit
  transactions) and an `Input` interpreter. `Vi` is the old behaviour,
  unchanged against all 707 vi fixtures and the fuzzer; `Plain` is a non-modal
  text-field interpreter with its own fixture file, run by both runtimes, and
  the DOM editor drives either. Host operations call phased hooks
  (`before_host_edit`/`after_host_edit`, `before_reset`/`after_reset`,
  `on_jump`, `attach`) that get a `HostView`, which reads the surface and may
  only open or close undo groups. History steps carry an opaque interpreter
  checkpoint, which vi uses for Vim's visual-area undo rule.
- **Rules the review rounds established**, now in the code and its docs:
  - _Per-begin group tokens._ Undo groups still nest into one step, but each
    begin gets a `GroupToken`, and its owner ends that begin and no other
    (`end_owned_group`, `holds_group`). A host closing the innermost level
    ends an interpreter's begin, and the interpreter can tell. A step
    committed by undo inside an open group records each outstanding begin's
    share, so `insert_group_edits` reports only the current begin's
    still-applied edits across undo and redo, and limit eviction and redo-tail
    truncation keep the shares consistent. Tokens mean something only to the
    history that issued them.
  - _Install semantics._ Installing an interpreter is one-way and calls
    `attach`. The built-ins drop document state there (mode, pending count,
    marks, open group and its tokens) and keep configuration (keymap,
    registers, macros, last find and search). JS refuses an interpreter
    another editor holds, and frees it if `attach` throws. Cloning a whole
    Rust `Editor` copies a live session; the built-in interpreters are driven
    only through the `Editor` that installed them.
  - _Exception safety._ Two kinds of failure, with different promises.
    The editor validates arguments and obtains the host values and
    interpreter bounds it needs before changing its own state for the
    operation. If one of those reads or checks throws, changes made by host
    code during the call still stand. Once the edit or reset has taken
    effect, a throwing `afterHostEdit` or `afterReset` leaves its result in
    place under the usual history and grouping rules. A vi command that
    unwinds part way, such as a shift whose indent a host assigned straight
    to the surface field and whose getter throws between rows, keeps the
    rows it had shifted and the mode it was in. What is restored is the
    bookkeeping that would otherwise strand later work: `Document::grouped`
    closes the group it opened when its closure panics. Vi closes the
    command's group on unwind and restores the previous replay depth on
    leaving replay. A shaped dot repeat also restores its saved change keys,
    edit and visual shape if an iteration fails. A completed command within
    a macro can become the last change even if a later macro key throws. A
    history walk hands over its checkpoint before moving history, so a walk
    that throws leaves the history where it was.
  - _Host input (JS)._ Each host object's fields are read once, and later
    work uses the values captured then: edits and options in `applyEdits`,
    viewport, indent, group selections, keymap bindings, reported keys, edits
    handed to `shift` and `invertEdit`. Edits, bindings, viewport and indent
    are kept as frozen copies; options and reported keys become private
    records the host never sees again. Anything that is not data is refused: text and key
    sequences that are not strings (`TypeError`), offsets and rows that are
    not nonnegative safe integers (`TypeError` at the surface, `RangeError` at
    buffer and document, as before), and empty bindings (`KeyError`). History
    results are copies, and edit effects are frozen.
- **What a dependent must change.** Rust:
  - `Editor` is `Editor<I = Vi>`. Code naming `Editor` gets vi as before;
    code generic over an editor names the parameter. Vi-only queries live on
    `Editor<Vi>`.
  - `set_indent` and `with_indent` return `Result<_, IndentError>`, with
    widths capped at `MAX_INDENT_WIDTH` (2^20).
  - `Document::grouped`'s closure gets `&mut GroupEdits<'_>`, not
    `&mut Document`.
  - New public items: `Surface`, `Input`, `HostView`, `HostEdit`,
    `EditBatch`, `Status`, `InputKey`, `vi_key`, `Plain`, `PlainOp`, `Vi`,
    `GroupToken`. `ApplyOptions` and `Register` moved module but are still
    exported from the crate root.

  JS:
  - `Editor`'s state is read through getters, not fields, so assigning
    `editor.cursor`, `mode`, `viewport` and the rest no longer has any
    effect. Vi's own state (`marks`, `pending`, `lastFind` and the rest) is
    on `editor.vi`.
  - Vi's queries (`mode`, `selection()`, `register`, …) throw on a custom
    interpreter. `Editor.plain`, `Editor.withInput`, `handleInput`,
    `inputKey`, `viKey`, `coreKey`, `status()`, `undoGroupId` and
    `insertGroupEdits()` are new.
  - The host-input refusals above throw where the old code coerced: a
    number passed as text, a NaN offset, an `options` that is not an object
    or a `joinInsert` that is not a boolean, a viewport row that is not a
    nonnegative safe integer, an indent width past `MAX_INDENT_WIDTH`, a
    binding holding a function.
  - The DOM editor takes `input: new Plain()` for non-modal input; its vi
    hooks and filters see the historical key spelling.

- **Friction:** little in the split itself. The phased hooks and `HostView`
  held from step 3 on (one narrowing, in Sol's step review), and the
  checkpoint seam took three commits. Most of the review effort went to two
  places. Undo-group ownership took about eleven commits: the history counted
  begins anonymously, which was safe while vi was the only party opening
  groups and stopped being safe once a host and an interpreter both could.
  JS host input took about nine: public fields and arbitrary host objects
  had to be swept entry by entry for double reads and coercion, which Rust's
  types make free.
- **Would another design have made it easier?** Yes, in both places. An
  owned begin (a token from the start, as now) would have removed the
  ownership rounds: the shares, the kept edits and their eviction and
  truncation fixes all came from retrofitting ownership onto a counter. In
  JS, private state plus one boundary in the `Editor` façade that snapshots
  and checks host input would have shrunk the sweep to that boundary. The
  sweep is done for the methods, but public writable fields (`Surface`,
  `Vi`, `Keymap` and `TextBuffer` state) still bypass every check. Splitting
  the interpreter out earlier would not have helped: the move needed none of
  it.
- **Earlier entries on the same part:** [the move](#2026-12-20-editor-tools-moves-into-vici).
  Its finding that the replaceable unit is the whole interpreter held:
  `Input` owns modes, pending grammar, key aliases and dot-repeat, and a
  keymap stayed vi's data. Completion no longer reads the undo journal or
  the mode (step 8: `undo_group_id`, `insert_group_edits` and per-interpreter
  policies). The markdown editor still depends on vi's dispatch order; it
  accepts vi input only, and its extension contract is still later work.
- **Verdict:** no action on undo groups (owned begins are built). Propose a
  change for JS: make the remaining public writable state private. Recorded
  in `ROADMAP.md` ("Bigger, later"). The language-service proposal from the
  move stands.

## 2026-12-26: regex search and `:s`

- **Range:** 95522f6..fd5d64a, plus this entry. The plan was reviewed by Astra;
  the code by a two-round Gemini detail series and a two-round Astra design
  series.
- **What changed:** `/` and `?` take regular expressions, each engine using its
  own language's. `Editor.substitute(line)` runs a `:s` line that the host's
  prompt collected, and `:s//x/` uses the last search.
- **Friction:** little. The two regex dialects differ, so the shared fixtures and
  the fuzzer had to keep to patterns both read alike. Both fixture runners had
  to act as a prompt, and disagreed about keys with a modifier until a review
  noticed. Edits that are each a change but cancel out together were missed at
  first: a batch drops an identical edit, but does not compare whole rows.
- **Would another design have made it easier?** No. The existing edit batch,
  checkpoints and jump list did the hard part. Moving the prompt into the engine
  would remove some duplicated key handling and let macros hold a `:s`, but
  would bring prompt state and host commands into the core. An abstraction over
  the matchers has no second user.
- **Earlier entries on the same part:** the interpreter split (2026-12-21), whose
  rule that text from a host is checked at the façade `substitute` first missed.
- **Verdict:** no action. Watch the prompt boundary if `:s` inside macros, or
  more ex commands, are wanted.

## 2026-12-27: host key bindings and key help

- **Range:** 8ad0dca to this entry. Gemini reviewed the plan and the code.
- **What changed:** a keymap can hold a host's keys (`Binding::Host`), typing
  them gives an effect with the host's id, and every binding can say what it
  does. The browser editor adds `bind`, a `g?` list and `keysAfter`. A host that
  used to hold keys back and replay them no longer needs to.
- **Friction:** fallback between layers. Visual mode and operators inherit from
  normal mode, and a host's key must not be, so first the binding and then the
  prefix that leads to it needed an exception in both cores. The browser spelled
  a space differently from the keymap, which no test had caught because tests
  fed keys in the keymap's spelling.
- **Would another design have made it easier?** Partly. If a layer named what it
  inherits, instead of falling back to all of normal mode, there would be no
  exception. One spelling for a key at every door would have avoided the other
  bug.
- **Verdict:** no action. If a second kind of binding needs to opt out of the
  fallback, make inheritance explicit.

## 2026-12-28: the browser editor in parts, and private state

- **Range:** c7c8781 to ff33b54, and the fixes after it. Gemini reviewed all but
  the last two commits in six rounds, then Codex the whole range.
- **What changed:** the browser editor went from one 1,100-line file to parts
  with one job each: vi and Plain sit behind one `Input`, a page's keys behind
  `PageKeys`, and parsing behind a `LanguageService`. An editor can be destroyed
  and subclassed. In JS every field of vi, the surface, the buffer, the keymap
  and the register is private, with a checked way to set what a host may set.
- **Friction:** lifetime and leftovers. `destroy()` took three rounds, because
  completion, hooks, bindings and the language server each kept a way back into
  the editor. Once the fields were private, the values they returned were still
  live: two getters gave out the array or bytes they were meant to protect.
- **Would another design have made it easier?** Yes, for `destroy()`: if
  everything attached to an editor registered with one owner that ends it, there
  would have been one place to get right. The Rust core needed none of the
  privacy work, since a borrow can't be written through.
- **Verdict:** done, after the second review showed that one end that throws kept
  the rest from going. A `Lifetime` holds what to take away, `editor.onDestroy`
  adds to the editor's, and the `onDestroy` hook is gone. The same review found
  an edit made inside a report reaching later hooks first, so edits and modes now
  share one queue. An operation holds that queue until it is over, so that a key's
  edit and its mode are one report. A server that learned of edits only from a
  hook was then behind for whatever a hook asked it. Waiting for the queue made a
  command act on a later text, so the attachment brings the server up to date
  before each question instead.

## 2026-12-30: jq, highlighted and formatted

- **Range:** b07d2cf to this entry. Sol reviewed it in six rounds, then Astra in
  two.
- **What changed:** jq is a language, with a formatter in a style of our own,
  since jq ships none to score against; `harness/jq_format.test.mjs` checks it
  instead. The package language gains the `repeat` opcode and two header fields
  about comments that only jq sets.
- **Friction:** jq's grammar puts the stages of a pipe, their signs and their
  suffixes in one flat list. `each` walks to the last match in the whole list,
  so it reached over a pipe, and the suffixes were written out 24 times until
  `repeat`. Comments took most of the review: jq comments can go on over a line
  end, and jq and the grammar disagree about where a carriage return ends one.
- **Would another design have made it easier?** Yes: `repeat` from the start
  would have removed both workarounds. A grammar node per operand would give the
  same boundary, but needs new trees. The two comment fields are separate
  concerns and should stay separate. The one about carriage returns could go if
  the grammar ended a comment where jq does.
- **Verdict:** done for `repeat`. Two things to watch. `highlight_only` now means
  "has no reference to score against", which is not what it says; split it when
  another unscored formatter arrives. And the two runtimes give up at different
  depths: brackets nested 60 deep print in JS, while `fmt-rust` refuses to load
  the tree, and at 400 JS runs out of stack where the Rust library still prints.
  Both are older than jq, and want one stated limit.
