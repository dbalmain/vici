# Plan: split the input interpreter out of the editor

Status: steps 1–8 are implemented on `keymap-impl` and passed their individual
reviews. Whole-branch sign-off is open. The implementation fixes and the
remaining design decisions from that review are recorded below.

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
  I: Input       handle_input(&mut Surface, InputKey) -> effects
                 phased host-operation hooks (below); status() for hosts
Vi               today's interpreter, unchanged in behaviour (the default)
Plain            a non-modal interpreter with VS Code-style keys
```

**Host operations are phased, per operation.** The surface prepares a host
operation once (validation, trimming, placement), and tells the interpreter at
the points where vi acts today:

- `apply_edits`: `before_host_edit` sees the validated, trimmed batch and its
  placement options before any mutation. Vi decides there as it does today: a
  batch that changes text splits an open insert group unless `join_insert` is
  set, and a split drops a count's copies even if the caret stays put; a batch
  that changes no text leaves the group open, so one undo still removes the
  typing on both sides of the move. `after_host_edit` gets the ordered edits,
  whether placement was requested, the unclamped offset carried through the
  edits, and the final clamped caret, before vi reopens its group. Only when
  placement was requested does vi compare the two and drop a count's copies if
  they differ. (From `🇺`, `2i`, a joined host insertion of `🇦` at byte 0, then
  `x<Esc>`: `xx🇦🇺` without `cursorAfter`, `x🇦🇺` with `cursorAfter: 0`, though
  the caret lands at byte 0 either way.)
- `set_text`: `before_reset` at the old caret (vi closes its insert group
  there) and `after_reset` once the buffer is replaced (vi clears its state).
- `jump_to`: place the caret and clear a collapsed past-end selection, then
  call `on_jump` with the clamped carets before and after (a count survives
  a jump that does not move the caret).

Every hook gets a `HostView`, not the surface: it reads the surface and may
open or close undo groups, and changes nothing else, so a hook cannot
invalidate the prepared batch or make an edit the returned effects omit (JS
also freezes the batch it sees). A batch is an undo step of its own only if the
interpreter closes any group it holds open around it; one left open takes the
batch in. (Added after Sol's review of steps 1 to 4.)

One callback owning the whole transaction was considered and rejected: it would
put the shared mutation sequence back into every interpreter.

**Ownership, state by state** (Sol's round-1 split):

- Surface: legal grapheme positions, the selection as two directed endpoints
  (the range is the ordered pair, half-open), the preferred column for vertical
  movement, including its row-end goal (a sentinel column that host edits
  carry like any other), the host navigation (jump) list that `jump_to` feeds,
  edit transactions with ordered edit and caret results, undo groups, offset
  remapping for positions an interpreter keeps.
- Vi: the mode and caret bound (on the character in normal mode), when to set
  the row-end goal (`$`), a counted insert's column, which motions push jumps,
  vi's named and automatic marks (`<`, `>`, `^`, `.`), the linewise register,
  raw-key macros, last find and search, the replay allowance, insert sessions.
- `Document` stays the owner of buffer and history; Surface wraps it.

**Undo never walks past pending edits.** History's undo commits what an open
group holds as a step of its own first (c8f6b38). Before that fix, a macro
containing `u` undid the step before the macro while the macro's own edits sat
in the open group: Rust panicked and JS restored the wrong text. Redo does not
commit (903ab18): recording a change discards the redo tail, so there is
nothing to redo under pending edits, and committing only split the group.
Plain still closes its typing group explicitly before undo, so each group
carries the checkpoints undo restores.

**Keys arrive losslessly, and vi's spelling is kept, in two stages.** Rust
`Key::new` and the JS notation parser fold `<C-i>` into Tab and `<C-[>` into
Escape, and the browser adapter drops Shift from navigation keys and lowercases
Ctrl+Shift+Z. Vi depends on that spelling beyond the core: Shift+Left is
`<Left>`, Ctrl+Shift+R redoes as `<C-r>`, Shift+Tab stays `<S-Tab>`, and the DOM
editor passes these strings to its filters, extension hooks and completion
before core dispatch, where `<C-i>` is still distinct from `<Tab>`. So the
browser builds a lossless `InputKey`; the vi path first projects it to today's
browser spelling for filtering, hooks and host dispatch, and only at core entry
folds the aliases into the canonical `Key`, as today. The vi notation and keymap
APIs stay as they are.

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
4. **Lossless keys.** Generic dispatch keeps the reported keys. Vi normalizes
   them using its terminal-compatible key notation, including Alt, shifted
   named keys and function keys. The browser adapter keeps vi's historical
   spelling for host hooks and filters. Ctrl+I stays distinct from Tab there
   (so it neither triggers nor accepts completion), then folds to Tab at
   core entry.
5. **Plain's primitives, specified by fixtures before bindings.** Selection
   preserve-or-collapse on each edit kind; directed selection checkpoints
   on undo and redo (see question 5); arrows across row
   ends, CRLF included; deletion by grapheme and by word; the word policy (VS
   Code's: runs of word characters, runs of punctuation, whitespace skipped);
   Enter copies the row's leading whitespace, with continuation left to the
   host. Fixture runners in both runtimes.
6. **Plain's bindings.** Insert printable characters using the case the host
   reports. Arrows, Home/End and PageUp/PageDown move the caret. Paging also
   scrolls the view with a two-row overlap. Control with Left/Right moves by
   word and Control with Home/End moves to the document boundary. Shift
   extends each motion. Backspace/Delete erase by grapheme,
   or by word with Control. Enter and Shift+Enter copy leading whitespace.
   Tab and Shift+Tab indent or dedent a selection. Control or Command with A
   selects all, Z undoes, and Shift+Z redoes. Control+Y also redoes. In the browser,
   these shortcuts use the physical A, Z or Y key when the layout reports a
   non-ASCII character.
   The browser owns copy, cut and paste. Leave collapsed Tab to browser focus
   navigation. Leave Alt navigation, platform-specific word and line
   shortcuts, line editing commands, remapping, and interactive multiple
   cursors out of this step.

   Typing and each deletion kind coalesce independently. A caret or selection
   change, a different edit kind, undo, redo and a validated host edit close
   an open group. Enter, indent/dedent, paste, cut, a completion edit, an IME
   commit and a host batch of edits for multiple cursors are each atomic.
   The browser signals an idle break after 500 ms, naming the group it was
   armed for. Step 6 wires the Plain browser input needed for the timer,
   clipboard and IME. Step 7 adds selection rendering and the demo switch.
7. **Finish the DOM interpreter integration.** Step 6 introduces the Plain
   opt-in, key claims, keyboard paging, clipboard and committed text. Draw
   Plain's selection on top of highlights and diagnostics, including
   line endings, with an insertion caret that adds no text. Keep a collapsed
   native insertion point for browser input and IME while Plain owns the
   selected range. Plain takes the pointer as a text field does: a click
   places its caret, a drag selects, Shift+click extends, and the browser's
   own mouse selection is cancelled, so copy, cut and typing act on what is
   drawn. During IME preedit a click is applied to the rendered buffer when
   composition settles. A drag outside the viewport selects to the
   visible edge. A cut with no selection still closes the typing group.
   Native scrollbar gestures keep their default action. Only a redraw
   from the drag itself skips revealing the full insertion caret.
   Browser Select All becomes a Plain selection, and browser Copy and Cut
   use that selection. Native text corrections replace the browser's
   reported range as one undo step, using the Plain selection or caret
   when the browser supplies no range.
   The core gains a `select` primitive (anchor and caret at host byte
   offsets, snapped to graphemes) in Rust and JS for this. Double- and
   triple-click selection, drag autoscroll and drag-and-drop are left out.
   A standalone editor demo switches input by building a new
   editor with the current text and caret, clamped for the new interpreter.
   Selection, undo history and the jump list start fresh. Vi remains the
   default with its leader, `:` and mode label. Markdown accepts vi input
   only so edits still pass through its dispatch override. The formatter
   and LSP demos keep their vi commands.
8. **Completion's contract.** The DOM editor sends edit origin (typed,
   completion or host) and the identity of the open undo group with each
   logical edit. A vi newline's report includes the subsequent autoindent
   geometry. Plain reports keyboard and native newlines as typed and
   atomic. The browser interpreter adapter supplies eligibility, the
   keys the popup can consume, and the acceptance operation. The popup
   checks eligibility on open, redraw, accept and asynchronous return.
   A result belongs to the text and caret it was requested for. An idle
   undo boundary alone does not invalidate the result.

   Vi retains its Insert-mode convention and refreshes after edits in
   Insert mode. Its accepted completion uses replayable backspaces and a
   quiet edit joined to the insert group. The core exposes the open vi
   group identity and its pending edits in both runtimes. The browser
   adapter recognizes quiet edits by identity, including edits from another
   host hook that joined the group. The popup does not read the mode,
   replay keys or undo records. `formatOnInsertLeave` stays on vi's mode
   transition hook.

   Plain offers completion at a collapsed caret outside IME preedit. Typed
   changes refresh the list, including committed IME text. A host edit or
   caret move closes the visible list and invalidates older requests when
   the change happens, even if a batch restores the original text and caret
   and emits no edit notification. If a host change supersedes a typing
   notification, that notification starts no refresh. An explicit request
   made after the last change stays active.
   Unmodified Up/Down navigate and Enter accepts a selected item. Escape
   dismisses a visible popup. An unseen request is cancelled without consuming
   Escape. Tab accepts a current visible item, holds focus while a visible
   list refreshes, and keeps its browser or indentation action when the popup
   is hidden. Ctrl+Y always goes to Plain for redo. Plain accepts a replacement
   as one undo step, separated from typing before and after. Both interpreters
   request again after accepting a completion ending in a declared trigger
   character.

Out of this plan, each its own later piece: markdown's extension contract, the
instance-scoped language service, and an emacs interpreter.

## Whole-branch review

The attached interpreter and surface keep their pairing for the editor's
lifetime. Configure a custom interpreter before attaching it. Use
`Editor::keymap_mut` to reconfigure vi in place. An interpreter can use
`Surface::place_selection` and the selection-restoring history operations
without changing the shape of Rust's `Step`. The editor keeps batch
preparation and application together; hooks inspect the validated batch.

Two seam decisions remain:

1. **Interpreter checkpoints in history.** History currently saves vi's
   visual area at the first text change and owns the exchange rule. Give each
   undo step an optional interpreter-owned checkpoint. History should own
   its timing, truncation and lifetime. Vi should decide whether to exchange
   saved and live marks on each walk, including when a reset cleared the
   live area. Decide how Rust carries a typed checkpoint through
   `Editor<I>`, `Surface` and `Document` while keeping the public `Step`
   unchanged. Use the existing vi fixtures to hold the move to Vim's rule.
2. **An adapter for a third browser interpreter.** The shipped DOM component
   accepts a Plain instance or defaults to vi. Introduce a host adapter
   paired with its headless editor. Give it the decisions for key claims
   and dispatch, caret and selection presentation, DOM gestures and edits,
   and completion policy. Keep focus, layout, clipboard, IME and the idle
   clock in the DOM component. Mount a third adapter through the production
   component and drive keys and selection there. The current key recorder
   uses a separate headless editor.

## Open questions for Dave

Sol's answers (round 1) are folded into the recommendations. Dave answered on
2026-12-20; each answer follows its question.

1. **Both runtimes in lockstep, or JS first?** Lockstep keeps the oracle's
   guarantee and the Rust crate as the reference, at about twice the work per
   step. JS first reaches the browser sooner but leaves the crate without Plain
   and the fixtures checked in one runtime. Recommendation: lockstep, with Plain
   fixtures running in both from its first case. It changes if the agent harness
   will drive the JS package and not the crate.

   **Answered: lockstep.** The core (`crates/vici` and `js/`) moves together:
   every step lands in Rust and JS at once, and the fixtures check that they
   agree. The web editor component (`editor-js`) is JS-only until there is a
   Rust UI component.
2. **Who writes?** A: I write steps 1 to 5 and the first end-to-end host case,
   which set the boundary and the contracts; a cheaper writer (Neon in agy)
   writes the bindings and the remaining host work against those fixtures. B: I
   write everything. C: Neon writes everything. Recommendation: A. A wrong cut
   in steps 1 to 5 is expensive; step 6 is mostly table-driven.

   **Answered: B, with review.** Claude writes; Sol reviews each step.
3. **How Plain groups typing for undo.** Answered 2026-12-20, option B.
   Apply the fixed boundaries in step 6 and let the browser explicitly close
   a group after a pause. Use CodeMirror's 500 ms rather than Zed's 300 ms to
   let a brief hesitation stay within the same typing run. Monaco's inspected
   history path uses fixed boundaries. The core has no clock.
4. **Name.** `Plain`, `Standard` or `VsCode`. Recommendation: `Plain`; it is a
   text field's default behaviour, and VS Code is one flavour of it.

   **Answered: `Plain`.**
5. **Does undo restore a selection?** Answered 2026-12-20.

   - Plain stores the directed selection before and after each step. Undo
     restores the pre-edit caret or selection, and redo restores the post-edit
     caret or selection. Rust's public `Step` keeps its shape.
   - vi restores the caret without entering Visual mode. It saves the previous
     visual area (the `'<` and `'>` marks and the visual kind) at the first
     text change in a step. As in Vim, undo and redo exchange a saved area
     with the live one. A step that saved no area leaves the live one in place.
     Later edits in the step do not remap the checkpoint. When a host reset
     clears the live area, history restores the saved one without replacing it.
   - For example, on `abcdefghij`, select `bcd` with `lvll` and run a macro
     containing `<Esc>$x0vld`. The first change saves `bcd`, so `ugv`
     reselects `bcd` even though the macro visually deleted `ab`.
