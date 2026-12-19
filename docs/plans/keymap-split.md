# Plan: split the input interpreter out of the editor

Status: draft for review, revised after Sol's second round (2026-12-20). Branch
`keymap-split`, from `merge-edit-tools`.

## Why

vici is meant to be a pluggable edit field: vim, emacs and VS Code-style
bindings should all drive the same core, and "the core event loop shouldn't care
whether the editor is modal or not". Today `Editor` (Rust
`crates/vici/src/editor.rs`, JS `js/src/editor.js`) is two things fused:

- **an editing surface**: the document and its history, the caret, a selection
  anchor, the jump list, viewport and indent, and the host operations
  `apply_edits`, `set_text` and `jump_to`;
- **a vi interpreter**: the mode, `Pending`'s command grammar, the four keymap
  layers, the `q` that stops recording, insert sessions with their counted
  copies, visual-mode range rules, the caret bound that depends on the mode,
  vi's marks and registers, and the keys `.` replays.

`handle_key` is the vi interpreter's entry point. Supplying a different `Keymap`
changes the tries but still runs every one of those vi rules, so a VS Code-style
keymap cannot be a keymap. The design review of the move said so (Astra,
2026-12-20, recorded in `merge-edit-tools.md`).

The host operations are not interpreter-free either. Today `apply_edits` splits
and reopens an open insert group and drops a count's pending copies, `set_text`
discards an unfinished vi change and returns to normal mode, and `jump_to` can
end a counted insert. So the editor must coordinate every host operation with
the interpreter, not just keys.

## Target

```text
Editor<I = Vi>   the façade hosts hold; Editor (no parameter) is today's API
  Surface        document, history, caret, directed selection, preferred
                 column, jump list, viewport, indent; offset remapping;
                 edit transactions and undo groups
  I: Input       handle_key(&mut Surface, InputKey) -> effects
                 phased host-operation hooks (below); status() for hosts
Vi               today's interpreter, unchanged in behaviour (the default)
Plain            a non-modal interpreter with VS Code-style keys
```

**Host operations are phased, per operation.** The surface prepares a host
operation once (validation, trimming, placement), and tells the interpreter at
the points where vi acts today:

- `apply_edits`: `before_host_edit` sees the validated, trimmed batch and its
  placement options before any mutation (vi closes its insert group here and
  drops a count's copies, even for a batch that changes no text but moves the
  caret); `after_host_edit` gets the ordered edits and the final caret, before
  vi reopens its group.
- `set_text`: `before_reset` at the old caret (vi closes its insert group
  there) and `after_reset` once the buffer is replaced (vi clears its state).
- `jump_to`: `on_jump` with the clamped carets before and after (a count
  survives a jump that does not move the caret).

One callback owning the whole transaction was considered and rejected: it would
put the shared mutation sequence back into every interpreter.

**Ownership, state by state** (Sol's round-1 split):

- Surface: legal grapheme positions, the selection as two directed endpoints
  (the range is the ordered pair, half-open), the preferred column for vertical
  movement, the host navigation (jump) list that `jump_to` feeds, edit
  transactions with ordered edit and caret results, undo groups, offset
  remapping for positions an interpreter keeps.
- Vi: the mode and caret bound (on the character in normal mode), `$`'s
  end-of-row goal, a counted insert's column, which motions push jumps, vi's
  named and automatic marks (`<`, `>`, `^`, `.`), the linewise register, raw-key
  macros, last find and search, the replay allowance, insert sessions.
- `Document` stays the owner of buffer and history; Surface wraps it.

**Undo never walks past pending edits.** History's undo and redo commit what an
open group holds as a step of its own first (c8f6b38). Before that fix, a macro
containing `u` undid the step before the macro while the macro's own edits sat
in the open group: Rust panicked and JS restored the wrong text. Plain still
closes its typing group explicitly before undo, so each group carries the
checkpoints undo restores.

**Keys arrive losslessly, and vi's spelling is kept.** Rust `Key::new` and the
JS notation parser fold `<C-i>` into Tab and `<C-[>` into Escape, and the
browser adapter drops Shift from navigation keys and lowercases Ctrl+Shift+Z.
Vi depends on that spelling beyond the core: Shift+Left is `<Left>`,
Ctrl+Shift+R redoes as `<C-r>`, Shift+Tab stays `<S-Tab>`, and the DOM editor
passes these strings to its extension hooks before core dispatch. So a lossless
`InputKey` sits beside the canonical vi `Key`: the browser builds the
`InputKey`, and the vi path converts it to today's `Key` before the hooks, the
keymap and the core. The vi notation and keymap APIs stay as they are.

**Compatibility.** `Editor` keeps `mode()`, `Effect::ModeChanged`, the fixture
renderer and the harness on the vi path, and stays `Clone` and `Debug` (the
dot-repeat property test clones it). Generic hosts use `status()`.

**Fixtures.** The `.vici` files stay the vi contract, unchanged. Plain gets its
own fixture file, `input plain`, with an explicit group-break directive, read by
both runtimes' runners from its first case. The fuzzer stays vi-only; it
serialises vi key scripts and cannot express host lifecycle.

## Steps

Each step is a Rust commit and its JS mirror, small enough for one Sol round,
with every vi fixture, cargo test, JS test, the browser suite and the fuzzer
(`--oracle rust --cases 5000 --seed 1`) unchanged.

1. **Edit transactions on the surface.** Extract batch validation and
   preparation, edit application and history grouping into `Surface`, called
   from the existing vi entry points. No behaviour change.
2. **Caret and remapping on the surface.** Move caret placement, the preferred
   column, the jump list and offset remapping behind the same entry points. No
   behaviour change. After this, Surface compiles without `Mode` or `Command`.
3. **The `Input` seam.** `Editor<I = Vi>` with the host-operation hooks; vi's
   state moves into `Vi`. A test-only interpreter proves the seam: with a
   committed group already in history, type `x` at the end of `ab`, undo, redo;
   text, caret and effects round-trip, and the earlier group is untouched.
4. **Lossless keys.** `InputKey` beside vi's `Key`, with the conversion that
   reproduces today's spelling. Browser tests both ways: Plain receives
   Shift+Left and Ctrl+Shift+Z distinctly, and vi's hooks see exactly the
   strings they see today.
5. **Plain's primitives, specified by fixtures before bindings.** Selection
   preserve-or-collapse on each edit kind; whether undo restores the selection
   (history stores only a caret today; see open question 5); arrows across row
   ends, CRLF included; deletion by grapheme and by word; the word policy (VS
   Code's: runs of word characters, runs of punctuation, whitespace skipped);
   Enter copies the row's leading whitespace, with continuation left to the
   host. Fixture runners in both runtimes.
6. **Plain's bindings.** Typing; arrows, Home/End, Ctrl+arrows, PageUp/Down
   (needs the viewport height); Shift variants extend the selection;
   Backspace/Delete and their Ctrl forms; Enter; Tab and Shift+Tab on a
   selection; Ctrl+A; Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y. Cut, copy and paste are host
   effects. Undo groups break deterministically: on a caret move, a change of
   edit kind, undo or redo, and a host edit; paste and completion are a group of
   their own. These land first. A host-requested break (open question 3) names
   the typing group it was armed for, so a stale timer cannot close a newer one.
7. **The DOM editor takes an interpreter.** An `input` option, vi by default
   with its leader, `:` and mode label. The interpreter says which keys it
   claims. Plain needs a selection drawn (today only a block caret is), the
   viewport height reported, clipboard routing (today copy uses the native
   selection and cut is cancelled), and committed text (paste, IME) told apart
   from Enter. Markdown's dispatch route stays. The demo gets a vi/plain switch.
8. **Completion's contract.** Hosts pass edit origin (typed, completion, host)
   and typing-group identity instead of completion reading `changeKeys`,
   and which keys accept, and the acceptance policy is the interpreter's too:
   vi keeps its replayable backspaces plus a quiet edit joined to the insert
   group; Plain replaces the range atomically, in a group of its own. Ctrl+Y's
   precedence between redo and accept is decided per interpreter;
   `formatOnInsertLeave` stays with vi. Until this step, completion's current
   vi accessors keep working through the façade.

Out of this plan, each its own later piece: markdown's extension contract, the
instance-scoped language service, and an emacs interpreter.

## Open questions for Dave

Sol's answers (round 1) are folded into the recommendations.

1. **Both runtimes in lockstep, or JS first?** Lockstep keeps the oracle's
   guarantee and the Rust crate as the reference, at about twice the work per
   step. JS first reaches the browser sooner but leaves the crate without Plain
   and the fixtures checked in one runtime. Recommendation: lockstep, with Plain
   fixtures running in both from its first case. It changes if the agent harness
   will drive the JS package and not the crate.
2. **Who writes?** A: I write steps 1 to 5 and the first end-to-end host case,
   which set the boundary and the contracts; a cheaper writer (Neon in agy)
   writes the bindings and the remaining host work against those fixtures. B: I
   write everything. C: Neon writes everything. Recommendation: A. A wrong cut
   in steps 1 to 5 is expensive; step 6 is mostly table-driven.
3. **How Plain groups typing for undo.** VS Code also breaks a group after a
   pause, which needs a clock the core does not have. A: deterministic breaks
   only. B: those, plus a host-requested break the DOM editor makes after an
   idle interval. Recommendation: B, with the timer in the host so the core
   stays clock-free.
4. **Name.** `Plain`, `Standard` or `VsCode`. Recommendation: `Plain`; it is a
   text field's default behaviour, and VS Code is one flavour of it.
5. **Does undo restore a selection?** VS Code restores it; vi restores only a
   caret, and history stores only a caret. A: store directed selection
   checkpoints before and after each Plain group (vi's snapshots are
   unchanged, since the renderer prints only the current selection and history
   depths, and Rust's public `Step` keeps its shape). B: Plain collapses the
   selection on undo. Recommendation: A, as Plain users expect it.
