# REVIEW.md — editor-tools review notes

Repo-specific review guidance, accumulated by the review-craft skill. The skill
reads **Standing checks** before every review and appends to the **Findings
log** when a review uncovers a durable lesson. Keep entries terse.

## Standing checks

Mandatory extra criteria every review applies here (promoted from recurring
findings). Each should name the guard that will eventually retire it.

- **A document that lands on `main` alone brings its branch's frame of
  reference with it.** Prose written on a branch says "tracked", "here" and
  "this file" about that branch's tree. When only the document lands, those
  words silently retarget, and nothing but a reader following the path finds
  out. Three instances in one week: a report named in `FINDINGS.md` that lived
  only on `spike/rust-subwidth`; `docs/a2-inline-price.md`'s Appendix B calling
  seven files "(tracked)" when three stayed on `archive/spike/a2-price`; and
  `docs/parse-all-languages.md` naming `spike/scanner-vm/toml.program.js` after
  the file moved to `harness/scanners/`. *Retired by:*
  `ProseRoutesResolveTests` in `harness/test_repo_layout.py`, which resolves
  every backticked repo path in tracked prose and carries an allowlist of
  deliberate absences with a reason each. **Applied.**
- **A merged note is evidence, and it may disprove the canonical record.** The
  campaign that merged `.ai/done-share-line.md` also inherited its argument:
  the note's whole subject is that `FINDINGS.md` entry 9 was wrong in three
  particulars. Read a newly tracked note against the docs it touches before
  treating it as history. *Retired by:* nothing automatic — a note's claims are
  prose about prose. The cheap discipline is to grep the canonical docs for the
  note's subject at merge time.

- **A new source-byte read is a new `parity_fuzz.py` site.** Any change that
  reads `node.start`/`node.end` or a child's range in either runtime must add a
  generator to `all_cases()` in `harness/parity_fuzz.py`. That tuple is
  hand-maintained, so a missing entry is invisible. *Retired by:* a test that
  asserts the generator count against the site count named in the docstring.
  Still prose as of 2026-09-12; the count is now 14 (blank_owner, 2026-12-01).
- **A changed runtime rule must be mirrored, and the refusal text must match
  byte for byte.** Assert the exact message in both suites, not `contains`.
  *Retired by:* the shared-fixture table in `harness/fixtures/`.
- **An offload's done-note is not a repo file.** Check for a stray `*.md` at the
  repo root addressed to the orchestrator rather than to the reader.
- **Every gate dependency must be tracked, or produced by an earlier gate
  step.** Verify by trackedness, not by whether it passed in your worktree. A
  new test that reads a gitignored, generated path is green for whoever
  generated it and red for everyone else, and the author's `./test.sh` report
  is truthful and useless. Trace the chain — `test.sh` to discovery to the
  suite to every top-level `existsSync`/`readFileSync`/import — and for each
  file ask `git ls-files`, `git check-ignore`, and which earlier step writes
  it. Measured here: `lang_parse.test.mjs` reached through `web/vendor/`,
  written only by `./web/gen.py`, which `test.sh` never runs; the convention it
  broke was stated two lines above the only other web entry in `test.sh`. Read
  a "needs `./web/gen.py`" comment as a contradiction of the script's
  hermeticity claim, not as reassurance. *Retired by:* a check that enumerates
  gate inputs and fails on an ignored one.

- **A test generator can share the blind spot of the thing it tests.** Before
  trusting a green mutation/fuzz count, check what the generator *enumerates*.
  `check_gate3.py`'s `adversarial_mutations` walks `node.is_named` nodes only,
  so it could never generate the anonymous-token or untokenised-gap mutations
  that `_generic` was blind to — 804 destructive mutations stayed green over
  `a + b` == `a - b` in four languages. A count is evidence about the generator
  before it is evidence about the code. The cheap proof, once a generator is
  extended: revert the thing under test and confirm the count *fails*. Zero →
  95 is a guard; 8,428 useful mutations on its own is not.
- **Grep `docs/onboarding/FINDINGS.md` before writing an offload brief.** An
  agent briefed on a problem the repo has already analysed re-derives the
  analysis and bills for it. Search the finding, not just the code.
- **A positive control must fail for the reason it names.** A control that
  accepts *any* failure only proves something is broken, not that the check
  under test is what caught it. Measured here: `probe_prose.py`'s phase-B
  control disabled both `project()` and `reasons()` in the JavaScript driver,
  so phase B failed on the empty verdict list and never reached the document
  comparison — deleting that comparison outright left the whole probe green.
  The control now disables only `project`, and reads the failure message back
  to confirm it failed at the document comparison. *Retired by:* nothing; write
  the control's expected failure message into the control.
- **A whitelist cannot be validated by sweeping real data.** Real inputs vary
  on everything at once, so widening a predicate by one character usually
  changes nothing measurable and the unsafe edit looks free. Measured here: of
  ten deliberately unsafe edits to `harness/prose.py`, only four changed which
  paragraphs were eligible across the 101 tracked, cleanly-parsing markdown
  files that are not the refusal fixture, and the sweep passed for the other
  six. (This bullet first said "209 real markdown files": that was a glob,
  which swept gitignored offload notes and other worktrees, so the sweep's
  input set was not reproducible from the commit. The 4-of-10 result is the
  same either way.) The guard is a **fixture of near misses** — one file whose
  every entry is admissible except in the single respect it is named for, which
  the probe requires to yield zero matches. `harness/fixtures/prose-refused.md`
  took the same battery from 4/10 to 12/13. *Retired by:* nothing; a
  corpus-derived predicate should ship with its refusal fixture in the same
  commit.
- **A reparse only detects damage its grammar models.** "Reparse and compare"
  reads like a total check and is bounded by what the parser represents.
  Markdown's block grammar makes a paragraph's contents one opaque `inline`
  node, so a reflow sweep built on it caught 1 of 10 unsafe edits — emphasis,
  code spans and links were mangled invisibly. Name the grammar a round-trip
  check actually exercises, and reach for an independent oracle (here, the
  package's separate *inline* grammar) for the layer it cannot see. *Retired
  by:* nothing; the habit is to ask "what would this reparse NOT notice?"
- **A measured zero needs a positive control.** A sweep that finds nothing and a
  sweep that runs on nothing are the same output. Before recording a zero, make
  the probe report what it *visited* — files opened, nodes walked — and check
  that number against something independent. Caught here when a reviewer
  contradicted a figure marked VERIFIED: the probe globbed
  `corpus/reference/<lang>/` and that directory is flat, so it opened zero files
  and the true answer was 2,219. *Retired by:* nothing yet; the habit is to
  print the denominator.

- **A policy moved out of a function has to land on the *artifact writer*, not
  the next function up.** A dirty-secondary-range rule was moved off the
  attachment operation and onto `gen_trees.parse_doc` -- which is the general
  parse API that gate 2's re-parse and the review page both call, and to both a
  `problems` entry is a document failure. The browser tolerated a range every
  native consumer refused, which is the asymmetry the move was meant to end.
  Ask of any relocated policy: *who else calls this, and do they want the
  rule?* *Retired by:* a control asserting the general API returns
  `problems == []` on the input the policy rejects -- added here as the
  `parse_doc` arm of `probe_secondary_grammar.py`.
- **Ask what invokes the new work, not just what it returns.** Four review
  rounds examined what one parse produces, what it refuses, and whether its
  asset loads lazily, and none asked how often the application runs it.
  Secondary attachment went onto the browser's general parse path, which fires
  on open and 150 ms after editing quiet, so every inline range is parsed on
  every reparse for a consumer that does not exist yet. A caching asymmetry was
  seen and dismissed as "performance-only", which retired the category instead
  of assessing it. *Retired by:* nothing; the measurement is incremental
  main-thread time with the work on versus off, and it must be taken before a
  consumer lands and erases the baseline.

- **Name the headline number, then ask what guards it.** Controls get built
  where the prompt points, not where the value is: a probe can carry four
  genuine controls over its inputs and none over the figure it reports. For any
  measurement, identify the number a reader will quote and mutate the code that
  produces *it* — not the code that feeds it. Retire this when a probe harness
  makes the reported quantities assert their own conservation by construction.
  (2026-09-20, `probe_prose_ceiling.py`.)

- **A refusal masks every check downstream of it, in both runtimes.** This repo
  has twin implementations of the same logic, and a guard that refuses an input
  class means nothing below it has ever run on that class -- so the two copies
  can drift indefinitely with every gate green. When a slice *widens* what is
  admitted, review the code downstream of the removed guard for constructs whose
  two implementations differ: regex classes (`\d`, `\w`, `\s`, `\b` -- Python
  matches Unicode, JS without `u` does not), case folding, string indexing (JS is
  UTF-16, Rust `char` is a scalar), and normalisation. *Retired by:* nothing
  automatic -- the mirror gate catches it only once the widening lands, which
  makes it a late failure in someone else's slice rather than a finding.
  (2026-09-20, `_ACQUIRES` `\d` vs `[0-9]`, found by reading before A2.3 was
  written.)

## Findings log

### 2026-10-15 — trail_min widened both numeric and macro policy

- **What:** `trail_min` disagrees between loaders on explicit null, integral
  floating JSON numbers, unsafe-integer diagnostics and invalid-value spelling.
  Rust's `Option<Value>` loses presence on null; `as_u64()` rejects `1.0`, which
  JS accepts. The two newly added refusal tests covered only 1 and 1.5.
- **Guard:** applied. `harness/fixtures/trail_min_headers.json` is the shared
  raw-JSON table. Both runtimes assert every row, including explicit null,
  integral spellings, and the value-independent safe-integer diagnostic.
  Format gates run oldest-first; overlaps then `trail_min`'s value then the
  tab conflict. The diagnostic does not quote the rejected value.
- **What:** lowering Rust's threshold also reaches `token_tree` through
  `paren_list`. A broken one-identifier macro invocation gains a comma and no
  longer matches a `($x:ident)` arm. Input and base output compile; both current
  runtime outputs fail with `no rules expected ','` (the diagnostic prints the
  comma in backticks). The done-note identified the macro exception but treated
  the absent corpus case as sufficient reason to leave the call site unchanged.
- **Guard:** applied. `harness/fixtures/trail_min_macros.json` is formatted
  at width 30 by both runtimes. The one-ident arm stays free of a synthesised
  comma, the two-ident arm keeps its source punctuation, and a macro whose
  name is `vec` is verbatim too: the spelling does not identify the prelude
  macro. A clean CST reparse cannot establish that an invocation still
  matches its macro arm.

### 2026-09-20 — every control guarded the input, none guarded the answer

- **What:** `harness/probe_prose_ceiling.py` shipped with four working
  controls — a paragraph floor, an eligible floor, a per-file cross-check
  against `prose.reasons()`, and a pin on the live blocker kinds. Two of three
  semantic mutations were caught with the exact messages its docstring
  promised. The third — stopping the blocker-set counter from recording —
  left **every one of them green** and printed the rung table as zeros.
  "A2.2 frees 0 of 1779" is precisely the shape of answer the probe exists to
  produce, so nothing about the output would have looked wrong.
- **Why missed:** the brief asked for controls on *the census*, and the census
  is what got controlled. The rung yields were downstream of it, were the
  actual deliverable, and were named by nobody. This is the vacuous-gate class
  again, one level out: not a gate that checks nothing, but a gate that checks
  everything except the number it exists to report.
- **Guard:** applied. A conservation check — every `inline construct` refusal
  must contribute exactly one blocker set — rather than a floor, so it needs no
  magic number and does not go stale as the corpus moves. The transferable half
  is the review question, promoted below.

### 2026-09-20 — a per-kind tally read as a yield

- **What:** the punctuation whitelist was priced at "`|` blocks 564 paragraphs,
  35× A2.4's entire yield", and reported that way. The real figure is **4**:
  those 564 paragraphs also contain emphasis, so admitting `|` frees almost
  none of them. All sixteen punctuation characters together free 79, against
  A2.2's 1547.
- **Why missed:** the two quantities have the same units and look alike in a
  `Counter`. A blocker is a property of a paragraph, but a paragraph is only
  freed when **every** blocker in its set is admitted — so the set is the unit
  and the per-kind count is an upper bound that can be arbitrarily loose.
- **Guard:** applied. `probe_prose_ceiling.py` reports blocker *sets* and
  computes each rung by subset test; the per-kind tally is not printed as a
  yield anywhere. It also prints the set distribution, which is what makes the
  difference visible: `{strong_emphasis}` alone is 1147 of 1779.

### 2026-09-20 — a document landed without the tree it describes

- **What:** three tracked documents named repository paths that are not in this
  tree. Two were reports retained on spike branches on purpose, described as
  though they were here; one was a file that had moved between directories.
  Every gate was green throughout, because prose is valid whatever it names.
- **Why missed:** no review was looking at *paths inside prose* as routes. The
  documentation principle was read as "is the claim true", and "does the path
  resolve" is a different and mechanically checkable question.
- **Guard:** `ProseRoutesResolveTests` in `harness/test_repo_layout.py`.
  Applied, and it found the third instance on its first run. It discriminates
  branch names from paths by asking git, so renaming a branch that prose cites
  now fails the suite — which is the right moment to learn it.

### 2026-09-20 — a test renamed a tracked package file to make its case

- **What:** `test_score.py` moved `packages/json.json` aside and restored it in
  `finally`, to exercise the pending-package closure against the real roster.
  A SIGKILL in that window leaves a checkout missing a language, and the test
  could not run against a read-only tree.
- **Why missed:** the `finally` reads as careful, and the suite is green either
  way. Nothing in the repo distinguishes a test that *reads* the tree from one
  that *writes* it.
- **Guard:** the closure now takes an `available(name)` predicate rather than a
  submission path, so the test passes a set and touches nothing. The general
  check is now **applied**, as `harness/check_test_writes.py`: `./test.sh`
  reaches the Python suite through it, and it installs a `sys.addaudithook`
  that makes any write under the repository raise at the syscall.
  - The grep originally proposed here would not have worked. It has to decide
    whether each receiver is a temporary path, which is dataflow a grep cannot
    do — all twenty test modules write legitimately into `tempfile` dirs — and
    it would have missed the shape that bit, a rename aside and back, which
    leaves no trace for anything inspecting the tree afterwards to find.
  - Proven by mutation: ten mutations of the guard, ten caught, against a
    zero-failure baseline. Its own positive control runs on every invocation —
    it attempts one write into the checkout after arming and fails the run if
    that write is allowed, so a renamed audit event cannot silently disarm it.
  - Known blind spots, stated in the module: writes by a child process, and
    `dir_fd`-relative names, which are only judged when absolute.


### 2026-09-13 — the control that could not tell a deleted check from a working one

- **What:** `probe_prose.py`'s phase-B positive control set `PROSE_NO_PROJECT=1`,
  which made the JavaScript driver return *both* an empty verdict list and an
  unprojected document. Phase B compares verdicts first, so the control always
  failed there and never exercised the document comparison it exists to
  validate. Deleting the document comparison entirely left `./test.sh` green —
  verified by mutation, both before and after the fix.
- **Why missed:** the control was written in response to an earlier vacuous
  check, and was read as "does phase B fail?" rather than "does phase B fail
  *here*?". Nothing in the probe asserted which check did the catching.
- **Guard:** applied. The inert driver now computes verdicts normally, and
  `phase_b_control` requires the failure message to name the projection
  comparison. Promoted to a standing check.

### 2026-09-13 — published figures whose definitions were never written down

- **What:** the A1 relaxation table in `docs/prose-projection.md` published
  674 / 1,084 / 1,290 eligible paragraphs for three relaxations of the
  predicate. The scratch script that produced them recorded neither its
  definitions nor its commit, and none of the obvious readings reproduces any
  of the three numbers.
- **Why missed:** the figures were checked for *internal* consistency (the
  ordering they implied was the point being made) and never for
  reproducibility. A number that supports the argument reads as verified.
- **Guard:** the table now names its commit and spells out each relaxation in
  prose, and the withdrawn figures are recorded rather than replaced. *Retired
  by:* nothing yet; a measurement that appears in a doc should come from a
  committed script, not a scratch one.


### 2026-09-13 — a reflow predicate admitted a GFM table delimiter row

- **What:** `harness/prose.py` decides which markdown paragraphs may have their
  whitespace repacked, by admitting only characters that cannot open inline
  syntax. `:` was admitted with a written argument about CommonMark inlines and
  reference definitions. GFM needs a pipe only *between* table cells, so a
  one-column delimiter row is just `:-`: `a :- b` is a paragraph, and reflowing
  it to `a\n:-\nb` is a table with header `a` and body `b`. Confirmed against
  prettier 3.9.6. That is destruction, not a formatting difference.
- **Why missed:** the per-character argument reasoned entirely about **inline**
  constructs, because that was the framing of the whole predicate — "no
  character here can begin an inline construct". A GFM-only **block** construct
  whose opener is neither `-` nor a digit was outside the frame. Neither the
  reflow-and-reparse sweep nor the inline-grammar oracle could see it:
  tree-sitter-markdown 0.5.1 does not parse a pipeless table at all.
- **Guard:** **applied**, two of them. `_ACQUIRES` refuses `:-+:?\Z`, and
  `harness/fixtures/prose-refused.md` carries three spellings so re-admitting
  them fails the probe. The general lesson is promoted above: a CST oracle is
  bounded by what its grammar models, and the only thing that found this was a
  renderer.
- **Found by:** an offload asked for exactly one thing — a paragraph the
  predicate admits whose reflow changes meaning — with my five best guesses
  listed *as guesses* and the dead ends marked eliminated. None of the five was
  the answer. Worth repeating: the value was in asking for a counterexample
  rather than for a review.

### 2026-09-13 — a mutation battery driven by `sed` reported zero survivors

- **What:** the first mutation check of `harness/prose.py` ran its edits through
  a shell `for`/`sed` loop and reported 0 failing tests for two of three
  mutations — read at the time as "the tests do not catch this". The patterns
  contained quotes and slashes that the shell mangled, so `sed` matched nothing
  and the unmutated file was tested. Re-run from a Python mutator, all five
  mutations failed tests as they should.
- **Why missed:** a mutation that does not apply and a mutation that is not
  caught produce the same output. This is "a measured zero needs a positive
  control" one level up — the control belongs on the *mutator*, not only on the
  thing being measured.
- **Guard:** **applied** as `harness/mutate.py`. `mutated(text, old, new)`
  replaces and then raises `AnchorMissing` unless something actually changed —
  anchor absent, replacement equal to the original, or fewer occurrences than
  the requested `count`. `harness/check_gate3.py`'s injection cases and
  `harness/test_ts_transcode.py`'s four lexer mutations now go through it.
  - Note which half of the defect is the dangerous one. A control expecting a
    **rejection** fails loudly when its mutation no-ops, because nothing was
    broken; one expecting an **acceptance** passes, having proved only that the
    check accepts the text it was already handed. Both call sites here have
    cases of the second kind.
  - Its own tests are the discriminating ones: a membership-only
    implementation (`if old not in text: raise`) passes four of the six and
    fails exactly the two that matter.

### 2026-09-13 — the one producer-agreement gate reported success on zero files

- **What:** `harness/probe_injection_parity.py` is the only check comparing the
  Python parse path against the browser parse path — a *producer* surface, not
  the runtime surface `fmt-rust`/`fmt-js` agreement covers. It returned `0`
  after printing SKIP whenever a generated web blob was missing, and `test.sh`
  runs it unconditionally. Agreement and absence were indistinguishable in the
  output.
- **Why missed:** it reports `24/24` today because the blobs happen to be
  present, so the skip path had never been seen. This is the playbook's "a gate
  that ran zero tests is not a gate" with the exit status, rather than the test
  count, as the tell.
- **Guard:** **applied.** Missing prerequisites now fail; `--allow-missing` is
  an explicit opt-out for working without generated blobs, and `test.sh` uses
  the required mode. Verified by removing `json.blob.json`: required mode exits
  1, `--allow-missing` skips and exits 0.
- **Still open, and it is the larger half:** the required blob set is derived
  from `language` keys in the produced document, so a producer dependency that
  is not an injected language is never required and never missed. Markdown's
  inline grammar would be exactly that if the prose projection used it. A new
  producer dependency has to be *declared* in this probe, not discovered.
  Recorded at the top of the file.

### 2026-09-13 — a probe that swept nothing reported zero, and I believed it

- **What:** I recorded "no reference output contains an untokenised gap that
  survives a valid parse (measured: zero across every language)" in a commit
  message, a module docstring and this file, marked VERIFIED, and used it to
  justify *not* writing a mutation family. The probe globbed
  `corpus/reference/<lang>/` as a directory; `corpus/reference/` is flat
  (`<lang>__<stem>@<width>.txt`), so every language hit `continue` and the sweep
  visited no files. True count: **2,219 gaps across ten languages** — Markdown
  prose, the digits of a CSS number before its named `unit`, TOML and YAML
  string interiors, Rust comment bodies.
- **Why missed:** zero was the answer I expected, so it read as confirmation
  rather than as the signature of an empty sweep. Worse, I discovered the flat
  layout fifteen minutes later while fixing a *different* script, and did not go
  back. An offloaded reviewer contradicted the figure; I re-ran it and the
  reviewer was right.
- **Guard:** promoted to a Standing check above. Concretely applied: the gap
  families now exist (`gap-shorten`, `gap-rewrite`, and a `damaged-gap`
  destructive mutation), and reverting `gate3.py` to the pre-fix signature
  fails 24 of them — the check that "nothing to mutate" had made impossible.

### 2026-09-13 — 50 destructive checks were vacuous by construction

- **What:** the destruction arm mutates the *formatted* reference and compared
  the mutant's signature against `before`, the **source's** signature. For a
  file listed in `incomparable`, `before != after` by definition, so a mutant
  the gate failed to reject still differed from `before` and the check passed
  having tested nothing. 50 of 1,010 destructive mutations, exactly the
  incomparable set across seven languages.
- **Why missed:** the arm was written when `before == after` held for every
  scored file, and `incomparable` was introduced later as an exemption from
  check 1 only. Nothing re-read the destruction arm in that light.
- **Guard:** compare against `after`. **Applied**; all 50 now run and pass, so
  the vacuity hid no live defect. Found by an offloaded reviewer, not by a gate
  — the general shape ("a gate that ran zero tests is not a gate") is in
  `~/.claude/agent-playbook.md` and deserves a repo-local check that every
  destruction mutation is compared against a signature it could actually equal.

### 2026-09-13 — spelling-keyed token declarations cannot express a trailing separator

- **What:** `optional_tokens` / `equivalent_tokens` are keyed on spelling alone,
  with no parent kind, slot or cardinality. Declaring `,` free for a language's
  trailing separators also frees it in positions where it is load-bearing.
  Accepted today: `[1, 2]` vs `[1, , 2]` (js/ts array hole), `g!(a, b)` vs
  `g!(a,, b)` (rust macro arm selection), `x = ",\n"` vs `x = "\n"` (python
  `string_content`, via the gap path). Two independent reviewers found these
  from different directions.
- **Not a regression:** verified by replaying every generated mutation of every
  reference output against both signatures — 1,395 mutants newly rejected,
  10 verdict changes the other way, all of them a trailing `,` before a closing
  bracket in YAML flow collections, which is the declaration doing its job. The
  gate accepted all three counterexamples before it compared anonymous tokens
  at all.
- **Why missed:** `FINDINGS.md` entry 5 prescribed *named transformation
  classes*; I implemented the compare-by-default half and then reached for a
  per-language spelling list, which is the shape entry 5 argued against. The
  justifying comment I wrote in ten manifests — that reparsing still catches a
  load-bearing separator — is false in general, and I asserted it rather than
  constructing the counterexample that would have shown it.
- **Guard:** the false claim is corrected at its source (`manifest.py`, on the
  field) and the ten manifests point there. The mechanism itself is an open
  decision, on the board. Note that the destructive arm **cannot** find this
  class: `respell_a_token` skips any token the manifest declares free, so an
  unsound declaration suppresses the probe that would expose it. A declaration
  audit has to be a separate check that does not consult the declaration it is
  testing.

### 2026-09-13 — the non-destruction gate did not compare operators

- **What:** `_generic` recursed into named children only, so every anonymous
  token and every untokenised gap under a node with a named child was invisible
  to gate 3. `a + b` == `a - b` in python, javascript, go and rust; `a and b`
  == `a or b`; and in markdown a two-line list item's whole signature was
  `('inline', (('block_continuation', '  '),))`, holding none of its prose, so a
  deleted word on a continuation line passed.
- **Why missed:** it was *not* missed — `FINDINGS.md` entry 5 recorded it, open,
  reported by YAML's builder, and prescribed the fix that was eventually
  implemented. It was missed by *me*, twice reported to Dave as a new finding,
  because I briefed an agent before searching the findings log. What was new is
  narrower: entry 5 sweeps deletions, so it never saw that respellings are the
  larger class, and untokenised gaps are outside its framing entirely.
- **Guard:** applied. Anonymous tokens and non-whitespace gaps are compared by
  default; `optional_tokens` and `equivalent_tokens` declare the permitted
  transformation classes per language, each derived from a sweep of what
  actually differs rather than guessed. Closed the same day on the generator
  side: three anonymous-token mutation families (`token-respell`, `token-swap`,
  `token-drop`) and a third destructive mutation, `respell_a_token`, which the
  gate must reject for every reference output. Mutation-tested by reverting
  `gate3.py` to the pre-fix signature — 95 failures across 10 languages, exit 1,
  where before the whole suite stayed green. Promoted to a Standing check above.
  One branch stays defensive rather than generated: no reference output in the
  corpus holds an untokenised gap that survives a valid parse (measured: zero,
  every language), so there is nothing to mutate.

### 2026-09-13 — a declaration reachable from only one branch

- **What:** `layout_leaves` silently stopped applying. `_layout` was reached
  only from `_generic`'s no-named-children branch, so once anonymous children
  became visible `pipe_table_delimiter_cell` — which holds anonymous `-` tokens
  — routed into the recurse branch and had the ruler dashes compared that
  `_layout` exists to reduce. Self-inflicted, in the same change.
- **Why missed:** the condition `if not kids` was doing two jobs — "is this a
  leaf" and "should this use the layout reduction" — and only the first was
  named. A declaration whose reachability depends on an unrelated branch test
  will be dropped by the next edit to that test.
- **Guard:** `layout_leaves` is now checked before the children test, with the
  reason in a comment at the site. A stronger guard, not yet applied: a test
  asserting every declared layout leaf in every manifest actually routes to
  `_layout`, which would have failed loudly instead of silently widening the
  gate.

### 2026-09-11 — rustfmt churn rides along with every Rust slice

- **What:** the `source_partitions` slice carried ~14 pure-`cargo fmt` hunks in
  `crates/vici-lang/src/eval.rs`, tripling its reviewable surface, and left `align.rs` still
  drifting — so the repo is now formatted inconsistently.
- **Why missed:** no earlier review looked, because `cargo fmt` is in neither
  `build.sh` nor `test.sh` and nothing declares whether the repo uses it. An
  agent reaching for the obvious tidy-up is behaving reasonably.
- **Guard:** decide once, centrally — either `cargo fmt --check` joins `test.sh`
  (after a separate commit fixing `align.rs`), or `docs/onboarding/WORKFLOW.md`
  says rustfmt is not used here. Not applied.

### 2026-09-11 — a new top-level directory with no route to it

- **What:** `testdata/source_partitions/` was added as an eleventh top-level
  directory. The repo already had a convention for hand-written non-corpus
  trees — `corpus/trees-{dirty,injected,edited}/<lang>__<stem>.tree.json`,
  read through `corpus_in()` / `readTreeIn()`, with the flat-naming rule at
  `docs/onboarding/WORKFLOW.md:233`. Fixtures now live in
  `corpus/trees-partition/`.
- **Correction to this entry:** it first cited `WORKFLOW.md:29-31` as "the
  routing table" and proposed `harness/test_manifest.py` as the guard's home.
  Both were wrong — those lines are the A–C pipeline, not a directory
  inventory, and `test_manifest.py` holds TOML injection-manifest tests.
- **Guard:** `harness/test_repo_layout.py` pins the top-level directory set.
  **Applied.**

### 2026-09-11 — source-byte checks added without a fuzz site

- **What:** `check_source_partition` reads node ranges and refuses on stale
  ones, making it a thirteenth format-path source-byte site.
  `harness/parity_fuzz.py` exists precisely to sweep those, its docstring claims
  "the 12 format-path source-byte sites", and `all_cases()` gained nothing.
- **Guard:** promoted to a Standing check above; the real fix is making the site
  count checkable rather than prose. `partition_cases()` **applied**; the
  count-vs-docstring assertion is not.

### 2026-09-12 — `contains` hid a live twin-runtime parity split

- **What:** applying the "assert refusal text byte-for-byte" standing check
  uncovered a divergence that had shipped: the unknown-package-format refusal
  read ``expected `et-doc-rules/1`…`` in Rust and `expected "et-doc-rules/1"…`
  in JS. The tests asserted it with `contains` and a prefix regex, so neither
  suite could see it. Unified on the Rust spelling.
- **Why missed:** every earlier review read the two implementations as
  mirrored because the *logic* mirrored. The message is part of the contract
  and nothing compared it.
- **Guard:** the standing check found this on its first application, which is
  the evidence it should stay. The durable fix is the shared-fixture table in
  `harness/fixtures/` covering refusal text, not just trees. Not applied.

### 2026-09-12 — a gate that reads another tool's human output

- **What:** `test_javascript_lexer_tests_pass` scrapes `ℹ pass N` from Node's
  test reporter, so it fails whenever `FORCE_COLOR` is set in the environment.
  `NO_COLOR=1` does not help — Node prefers `FORCE_COLOR`. Two separate agent
  runs hit it and each worked around it, which is the reasonable move and also
  how a broken gate survives.
- **Guard:** parse `node --test`'s machine-readable output (`--test-reporter
  tap` or `--test-reporter json`) instead of its human reporter. Not applied.
