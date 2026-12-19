# Architecture log

One entry per high-level review, written once all of that review's series of
rounds have closed (for example Sol's series, then Astra's) and before new work
starts. Smaller changes with lighter reviews get no entry of their own; the next
high-level review covers them.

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
