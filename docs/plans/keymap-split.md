# Plan: split the input interpreter out of the editor

Status: draft for review, 2026-12-20. Branch `keymap-split`, from
`merge-edit-tools`.

## Why

vici is meant to be a pluggable edit field: vim, emacs and VS Code-style
bindings should all drive the same core, and "the core event loop shouldn't care
whether the editor is modal or not". Today `Editor` (Rust
`crates/vici/src/editor.rs`, JS `js/src/editor.js`) is two things fused:

- **an editing surface**: the document and its history, the caret, a selection
  anchor, marks and the jump list shifted through every edit, registers, macro
  storage, viewport and indent, `apply_edits` and `set_text`;
- **a vi interpreter**: the mode, `Pending`'s command grammar, the four keymap
  layers, key aliases (`<C-i>`, `<C-[>`), the `q` that stops recording, insert
  sessions with their counted copies, visual-mode range rules, the caret bound
  that depends on the mode, and the keys `.` replays.

`handle_key` is the vi interpreter's entry point and the only way to edit
besides `apply_edits`. Supplying a different `Keymap` changes the tries but
still runs every one of those vi rules, so a VS Code keymap cannot be a keymap.
The design review of the move said so (Astra, 2026-12-20, recorded in
`merge-edit-tools.md`), and the first architecture-log entry carries it.

## Target

```text
Editor  = Surface + Box<dyn Input>        (JS: surface + input object)
Surface : document, history, caret, selection, marks, jumps, registers,
          macros, viewport, indent; apply_edits, set_text, undo, redo
Input   : handle_key(&mut Surface, Key) -> Vec<Effect>; status() for hosts
Vi      : the current interpreter, unchanged in behaviour (the default)
Plain   : a non-modal interpreter with VS Code-style keys
```

- **The surface knows no modes.** Its selection is an anchor and a caret,
  exclusive at the caret's end, as every non-modal editor has it. Vi's inclusive
  visual range and its linewise mode are the vi interpreter's reading of that
  anchor.
- **Undo and redo belong to the surface.** Groups are opened and closed by the
  interpreter (vi closes one when an insert session ends; plain closes one on a
  pause in typing or a caret jump, see open question 3).
- **Registers and macro storage stay on the surface**, near the history, as
  decided. What `q`, `@` and `.` mean is vi's; recorded keys re-enter the
  interpreter that recorded them.
- **`Effect::Mode` becomes an interpreter status change.** Hosts show whatever
  label the interpreter reports; the DOM editor stops importing vi's mode
  constants.
- **The `.vici` fixtures stay the vi contract** in both runtimes, unchanged. The
  plain interpreter gets its own fixture file in the same format, with an
  `input plain` line, run by the same oracle in both runtimes.

## Steps

Each step lands in Rust first and JS second, in one commit, with the oracle
fuzzer (`--oracle rust --cases 5000 --seed 1`) agreeing and every existing
fixture unchanged. One Sol detail round per step; Astra's design series after
the last.

1. **Surface extraction, no behaviour change.** Move the surface fields and
   their methods into `Surface`; `Editor` holds a surface and the vi state side
   by side and keeps its whole public API. Gate: all fixtures, cargo tests, JS
   tests and the fuzzer, untouched. This is the risky, mechanical step; it is
   where the boundary is found to be wrong if it is.
2. **The `Input` seam.** Vi's state and `handle_key` move behind an `Input`
   trait (JS: an object with `handleKey(surface, key)`). `Editor::with_input`
   takes one; `Editor::new` uses vi. `mode()` moves to the vi interpreter;
   `Editor` exposes `status()`. Gate: as step 1, plus one headless case through
   a test-only interpreter: at the end of `ab`, type `x`, undo, redo; text and
   caret round-trip and the edit effects are the ones a host sees.
3. **The plain interpreter.** Typing inserts; arrows, Home/End, Ctrl+arrows by
   word, PageUp/PageDown; Shift with any of those extends the selection;
   Backspace, Delete and Ctrl+Backspace/Delete by word; Enter with the surface's
   indent; Tab and Shift+Tab indent and outdent a selection; Ctrl+A selects all;
   Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo. Cut, copy and paste are host
   effects (the clipboard is the host's). Its fixture file holds a case per
   binding, a shifted variant, and the undo grouping cases.
4. **The DOM editor takes an interpreter.** `new VimEditor` becomes a field with
   an `input` option (vi by default, keeping the leader, `:` and the mode label
   as vi's). The interpreter says which keys it claims, replacing the walk of
   vi's layers at `editor-js/src/editor.js:330`. Committed text (typing, paste,
   IME) goes to the interpreter. The demo page gets a vi/plain switch.
5. **Completion stops reading vi's internals.** It is told about typing groups
   and edits instead of reading `changeKeys`, `doc.open` and the mode name, and
   the interpreter says when completion may open and which keys accept it. Works
   under both interpreters.

Out of this plan, each its own later piece: markdown's extension contract (table
navigation through the binding, a typed draw lifecycle), the instance-scoped
language service, and an emacs interpreter.

## Open questions for Dave

1. **Both runtimes in lockstep, or JS first?** Lockstep keeps the oracle's
   guarantee and the Rust crate as the reference, at roughly twice the work per
   step. JS first ships plain bindings to the browser sooner but leaves the
   crates without them and the fuzzer unable to check them. Recommendation:
   lockstep. It changes if the agent harness will drive the JS package rather
   than the crate.
2. **Who writes?** A: I write steps 1 and 2 (they set the boundary), and a
   cheaper writer (Neon in agy) writes 3 to 5 from the fixtures, with Sol
   reviewing each step. B: I write everything. C: Neon writes everything.
   Recommendation: A. Steps 1 and 2 are where a wrong cut is expensive; steps 3
   to 5 have fixtures and a seam to work against.
3. **Plain undo grouping.** VS Code groups consecutive typing and breaks a group
   on a caret move, a deletion after typing, or a pause. A pause needs time,
   which the core does not have. Options: no pause rule (groups break only on
   caret moves and kind changes), or a host-supplied `break_group()` call the
   DOM editor makes after an idle interval. Recommendation: both, with the timer
   in the host, so the core stays clock-free.
4. **Name.** `Plain`, `Standard` or `VsCode` for the non-modal interpreter.
   Recommendation: `Plain`; it is the default behaviour of a text field, and VS
   Code is one product's flavour of it.
