# Architecture log

One entry per Bulk or Stepped review, written at the end of its design series
(Astra's, or whichever series runs last) and before new work starts. Small
changes, reviewed by a single series, get no entry of their own; the next Bulk
or Stepped review covers them. The work styles are defined in the review-process
skill: Bulk (one strong writer, then a detail series and a design series),
Stepped (a planned series of steps with one detail round each, then a design
series) and Small.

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

None yet.
