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
