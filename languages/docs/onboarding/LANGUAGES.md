# Language roster and status board

Orchestrator's source of truth for what is in flight. Update on every stage
transition.

Status: `-` not started · `A` corpus building · `B` corpus review · `B+` corpus
reviewed and merged, package not started · `C` package building · `C+` package
built and merged, review not started · `D` package review · `E`/`F` escalated ·
**merged** · **blocked**

`B+` was added 2026-08-22. The board had carried four languages as `C` for a day
while nothing was building a package, which is the same lie it complains about
twice below in the other direction. There was no token for "stage B passed and
nobody has started stage C", so the board reached for the nearest one and
overstated. A status with no token gets rounded to a wrong token.

`C+` was added 2026-08-26, for the same reason one stage later, and it is the
more dangerous of the two omissions. Markdown's package was built, gated, and
**merged to `main`** while its stage D had never been re-run — the only markdown
review predates two runtime capabilities and one ledger record signed by the
builder. Both available tokens lie: `C` says the package is unbuilt, and
**merged** says it has been through review. The board reached for `C`, so the
row that most needed a reviewer was also the row that looked furthest from
needing one.

The lesson is not "add a token" but **which direction the rounding goes**. `B+`
rounded *up* and overstated progress. `C+` rounded *down* and hid an unreviewed
runtime change on `main`, which is the failure that actually costs something. A
merge is not a review, and the board must never let one imply the other.

## Picking this up — paused 2026-08-22, resuming Friday

Read this, the branch table below, and the decisions page. Everything else on
this document is history.

**Do first, in this order:**

1. **Land the fast-forward** (branch table below). Until it lands, three things
   are blocked that look like they are not: markdown and XML stage C are waiting
   on `comment_kinds`, and Scheme's manifest cannot declare it either — that
   declaration is already made *on the branch*, so merging is what turns it on.
2. **Stage D for TypeScript and HTML, on codex.** Codex was promised the
   stage-D return two rounds ago and has not had it. TypeScript's brief must
   carry the `decorators.ts@40` analysis below — the reviewer rules on the
   label, and the orchestrator must not pre-empt it.
3. **Then round 4's remaining stage C** (markdown, XML) and round 5's (Ruby,
   Scheme, Haskell). Five packages outstanding.

**Two decisions are open and belong to Dave**, both on the decisions artifact
with options and tradeoffs: what happens to TypeScript's 11/30, and whether Aven
starts and by which route.

**One thing that will not be obvious:** the orchestrator session was
worktree-isolated, so its git operations against the shared checkout were
refused — including read-only ones. That is why the merge was performed in a
worktree and handed over as a fast-forward rather than done on `main`. If a
future session should merge directly, that has to be settled at launch, not
mid-run.

## Branches, 2026-08-22 — what is on each, for the backup

Work paused here until Saturday. Nothing has ever been pushed by an agent;
every branch below is local and clean, with `./test.sh` green where it applies.

| Branch | Base | Holds | State |
| --- | --- | --- | --- |
| `worktree-feat-cell-scope` | `fed4974` | The merge. Harness slice + Ruby + Scheme + Haskell corpora, Scheme's `comment_kinds`, the `score.py` tab fix, FINDINGS 24/25/26, board and ledger | **Ready — `git merge --ff-only` from main** |
| `wt/harness-slice` | `fed4974` | Injection relaxation, `comment_kinds`, the quoted-fence refusal | Contained in the above |
| `wt/lang-ruby` | `fed4974` | Stage A + B corpus | Contained in the above |
| `wt/lang-scheme` | `fed4974` | Stage A + B corpus | Contained in the above |
| `wt/lang-haskell` | `fed4974` | Stage A + B corpus | Contained in the above |
| `wt/lang-typescript` | `fed4974` | Stage C package, 4 commits, 11/30 | **Held — needs stage D** |
| `wt/lang-html` | `fed4974` | Stage C package, 2 commits, 23/26 | **Held — needs stage D** |

The two held branches both edit `lang-js/src/bundle.js` and `crates/vici-lang/src/eval.rs`,
so whichever merges second needs a real merge rather than a fast-forward. HTML
also adds 25 lines to `DESIGN.md`. That is a stage-D problem and it is written
down here so it is not a surprise later.

**Everything above the two held branches collapses into one fast-forward.** The
merge was done in a worktree rather than on main because the orchestrator
session is worktree-isolated and its git operations against the shared checkout
are refused — so the four merges, the conflict check and the green suite are
already done, and main only has to move.

## 2026-08-23 — the merge landed, and Claude takes the builder lane

`worktree-feat-cell-scope` fast-forwarded onto `main` (`b0a7791`). The branch
table above is now history: everything it listed as ready is on `main`, and only
the two held stage-C branches (`wt/lang-typescript`, `wt/lang-html`) are still
outside it, still waiting on stage D.

**Ruby and Scheme move to stage C with Claude as the builder.** This is a lane
swap, not a new lane: grok is still at a 402 with no reset hour, codex is the
reviewer, and five languages were sitting at `B+` with nothing building. Claude
has never built a package, so it is uncalibrated in exactly the way every other
builder was on its first slice.

The ledger's rule survives the swap and is the reason the pairing works: **a
reviewer is never the same family as the builder**, so Claude-built packages go
to **codex-Sol** at stage D. That also settles the two held branches — codex
takes TypeScript (grok-built), and HTML goes to an Opus subagent, because
codex-Sol built it and cannot review its own family.

Two of five, not five of five, deliberately. The first codex stage-D verdict on
a Claude-built package is the calibration; the remaining three (Haskell,
Markdown, XML) are held until it lands, so an uncalibrated builder cannot get the
same shape wrong five times in parallel.

## 2026-08-23 — html merged, and a parity defect the corpus could not hold

HTML's stage D ran on **Claude**, because codex-Sol built it and a reviewer is
never the same family as the builder. Verdict `merge after fixes`; merged.

All three of its runtime edits are warranted, and both new path predicates have
the narrow direct-child shape rather than the over-wide subtree search that YAML's
semantic-gap bypass shipped with. The review found one defect no gate could
see: `srcgap` refuses a non-whitespace gap, and the two runtimes disagreed on
what whitespace *is* — Rust's `is_ascii_whitespace` excludes vertical tab, which
matches the HTML spec, and the JS list included it. One U+000B split the
runtimes, one exited 1 and the other exited 0 on the same input.

**The general lesson is about where parity is measured.** Rust/JS parity is a
hard requirement checked by the scorer over the corpus, and the corpus can only
check the bytes it contains. A runtime capability with a **refusal condition**
has branches no corpus file reaches, and those branches are exactly where two
independently written implementations drift. When a slice adds one, diff the two
refusal conditions by hand and build an input for each branch.

The review's own template delta cuts the other way, at the reviewer: the first
version of the fix carried a five-line comment in `lang-js/src/bundle.js` that
cost **140 B gzip**, three times the fix, in a budget the builder had measured
edit by edit. A reviewer editing a scored file is spending the same budget.

## 2026-08-23 — where the Claude builder lane got to

Ruby **merged** (codex stage D, `merge after fixes`). HTML **merged** (Claude
stage D, since codex-Sol built it). Scheme built and **with codex now**. XML
built at **26/26** and waiting for stage D. Haskell is a **WIP draft that
refuses** — `wt/lang-haskell` `405873a` says so in its own commit message, and
that branch must not be merged or scored until it is finished or reverted.
Markdown is untouched.

Two things to carry, both from stage D rather than from building:

- **Parity is only measured over bytes the corpus contains.** HTML's `srcgap`
  refuses a non-whitespace gap, and Rust and JS disagreed about vertical tab, so
  one U+000B split the runtimes with every gate green. When a slice adds a
  runtime capability with a **refusal condition**, diff the two conditions by
  hand and build an input for each branch.
- **A grammar's fidelity, not the IR, has been the binding constraint three
  times running.** XML needs no runtime change and reaches full agreement
  because its grammar keeps whitespace and distinguishes every construct; HTML
  needed three additions because its grammar omits rendering-significant
  whitespace; Scheme reaches 2/15 because its grammar deliberately erases the
  distinctions its layout depends on.

## 2026-08-23, later — the register caught up with the round

`DESIGN.md` now documents all **twenty-eight** opcodes the loaders accept, after
three consecutive slices reported the drift. The count is worth a line of its
own: codex's review said twenty-six and I was one command from copying it into
the document — counting the loader's arms gives twenty-eight. That is two agents
in a row getting a number wrong by not deriving it, in the same week the Ruby and
Scheme reviews caught the builder doing exactly that twice. The document now
names `crates/vici-lang/src/pkg.rs` and `lang-js/src/bundle.js` as the contract and says
plainly that it has drifted behind them before.

Three new `FINDINGS` entries, all from round 4/5 stage-D work:

- **27** — the reference changes which named node the tree contains. Ruby's
  brace conversion, HTML's void slash and XML's empty-to-self-closing are one
  limit in three spellings, one excluded file each, and `equivalent_kinds` is
  the field that looks like the answer and is not.
- **28** — a rule cannot see that a comment is about to be flushed. Scheme's
  `srcsoft` double-breaks against the runtime's own comment flush. Stage D ruled
  this is *not* entry 7's second language.
- **29** — indentation is a repeated unit; some references indent to a column.
  Part (b) is the cheapest open item in the register: re-rendering the final
  indent column as tabs-then-spaces makes `nesting.scm` byte-identical without
  changing a rule.

Four existing entries moved: **2** (Ruby is the second language *and* disproves
the cheap version), **6** (third language, eight pairs), **8** (XML uses `fill`
with a token as a fill item), **13** (`drop` finally has a caller).

**Markdown is a WIP that refuses** — `wt/lang-markdown`, and like Haskell it says
so in its own commits. Its blocker is worth knowing before anyone picks it up:
tree-sitter-markdown's block nodes **include their terminating newline**, so the
gap between two blocks measures one newline short and both obvious blank-line
policies fail in opposite directions. No package expression distinguishes "the
source had a blank that the node ate" from "the source had none".

## 2026-08-23 — XML's stage D returned `escalate`, and it was right

The 26/26 was genuine for the corpus as it stood, and **the corpus was the
problem**. `XMLDecl` hard-coded `["tok","\""]` for every quote and
`["child","t:yes"]` for the standalone value, so both runtimes **refused**
`standalone="no"` and single-quoted declaration values — input prettier formats
without complaint. codex-Sol found it with two probes of its own, called them
package bugs rather than design limits, and declined to fix them itself, which is
what the stage-D brief asks for.

**A refusal on valid input is worse than a divergence, and only one of the two
is visible in the score.** A divergence is counted, classified and argued; a
refusal on a construct the corpus happens not to contain shows up the first time
someone formats a real file. Nothing in the gate suite can see it, because gate 0
only formats the corpus.

Fixed by the builder, `declaration.xml` added to probe all three variants, and
XML is now 28/28 — two pairs bigger corpus, not a luckier package. Back with the
reviewer for the re-review an escalation requires.

The reviewer's template delta is the one to adopt, and it is sharper than the
builder's. A report claiming full agreement should have to answer: **which
alternatives to every hard-coded token or type selector are absent from the
corpus, and what out-of-corpus probe tested them?** A perfect score is evidence
about the corpus at least as much as about the package.

## 2026-08-23 — Haskell built on Sol, and Opus has its stage D

The Claude draft refused on four rules and was committed saying so; codex-Sol
finished it from that diagnosis. **11/14 at width 80**, hard gates 16/16, no
refusals, no package bugs, and a width sweep of 1920/1920 across widths 1-120.

Three of the four diagnoses in the handover prompt were right and **one was
wrong in a way worth keeping**: `lists.hs` was not a single refusal but an
incorrect `descend` *plus* a width-driven bracket rule, and the builder's answer
was to empty `descend` entirely — every entry, not just the one named. The
prompt also overstated the collision set (`data` and `type` are not collisions)
and claimed 65 branch kinds where the draft covered 64.

**It edits both runtimes**, which is why stage D went to an Opus subagent rather
than another codex pass: the ledger reserves that lane for central changes to
`main`, and a wrong runtime shape costs all fifteen merged languages. Two
additions, +85 B gzip together — a `source-multiline` predicate (+42 B) for
source-broken lists and leading record commas, and an **unconditional balanced
`paren`** (+43 B), because the existing policy only adds parens when a region
breaks and ormolu writes `class (Eq a) =>` on a line that never breaks.

The reviewer was told to do one thing the brief does not yet ask for, and it
comes straight from HTML's stage D: **diff the two runtime implementations by
hand and build an input for each branch of each condition.** Parity is checked by
the scorer over the corpus, and the corpus can only check the bytes it contains —
which is how a vertical tab split the runtimes with every gate green. Both of
Haskell's additions are the shape that hides this: one reads the source, the
other mutates tokens.

## 2026-08-23 — TypeScript merged, and rounds 4 and 5 are closed

The last held branch, unreviewed since round 4. **11/30 was partly the
calendar.** Four of its nineteen divergences were stale rather than real, and
three of those were stale only because the branch sat while capabilities landed:
`assertions.ts` at both widths came back with the unconditional `paren` Haskell
built the same day — `FINDINGS` 20 had named TypeScript and priced this — and
`sequences.ts@80` came back with a guarded `fill`.

**The fourth was not stale, it was invalid.** `annotations.ts@40` was classified
against a corpus file the TypeScript compiler rejects: a rest parameter followed
by a comma is TS1013, confirmed against 5.9.3. tree-sitter parsed it happily, so
stage B's "do the corpus files parse cleanly" passed it. **Parsing cleanly is not
the same as being valid in the language**, and a divergence measured against
invalid input measures nothing.

**The contested `package-bug` is ruled `house-rule`.** The report's own words
gave it away — "Python's two-group list expresses that; JavaScript's `list` does
not" — so the design can express prettier's last-argument hugging and the package
chose not to fork a shared rule set. That is the *we chose not to* half of the
vocabulary wearing the *we could not* half's label, which is precisely what the
2026-08-21 decision predicted would happen once `package-bug` became a hard
failure. The board declined to relabel it to clear the merge bar and left it to
stage D; stage D relabelled it with a reason instead of an assertion.

And the cross-check is answered. JavaScript is clean **because its corpus never
probes a multi-argument call ending in an object**, not because its rules handle
it. The hole is in the shared rules and nobody had walked into it — "the shared
rules have a hole nobody probed" was the right one of the two candidate findings.

**Three consecutive slices, three parity defects, all found by hand-diffing the
two runtimes and none visible to any gate.** HTML's `srcgap` disagreed about
vertical tab; Haskell's `source-multiline` disagreed about a range past the end
of the source; TypeScript's `flatten` disagreed about missing operator text. The
instruction that finds them is now in the review brief rather than in a prompt.

`main` stands at **373/373 on all four gates, 0 package bugs, and 100% review
coverage** — every divergence in every merged language has a recorded verdict.

## 2026-08-23 — three register pickups, and the one that agreed and was wrong

No new language: the first round spent entirely on the open register, at
`wt/pickups-r6`, built by Claude and reviewed by codex-Sol at **medium** effort
rather than high. Three items were taken. **One landed, one landed after being
overturned in review, and one turned out not to exist.**

**FINDINGS 29(b) is built** — `tab_stop`, +352 B runtime and +11 B in
`scheme.json`. The entry predicted `nesting.scm` would go byte-identical without
changing a single rule and it did, exactly. Scheme is 2/15 → 3/15.

**FINDINGS 23's Rust pickup does not exist.** The entry was marked built and
said Rust could pick up `or_patterns.rs@60`; measured, `flatten` stops refusing
and then breaks every separator where rustfmt packs. The entry had both halves
of this already and read the spine walk as the repair for the layout when it was
the repair for the refusal. **"The opcode stopped refusing" is not "the opcode
emits the reference's bytes"**, and a refusal hides the second claim until it is
lifted.

**FINDINGS 20's JavaScript pickup was half right, and the wrong half passed
every gate.** The augmented-assignment branch stands and stage D strengthened it
against prettier. The bitwise branch made `operators.js` byte-identical at
**both** widths, with all four gates green — and mis-parenthesised `a | b | c`,
because prettier's boundary is operator-pair sensitive and the rule keyed on a
static bitwise set. The corpus has no same-operator bitwise chain. JavaScript
lands at 8/14 @80, not the 9/14 the entry priced from two corpus hunks.

That is the third consecutive slice in which **a rule was clean only because
nothing probed it** — `decorators.ts`, FINDINGS 33, and this — and the first
where the builder's own file *agreed with the reference* and was still wrong.
Corpus agreement is evidence about the corpus. The stage-D brief now carries the
check: for a rule keyed on a set, write the inputs the set is meant to separate
and run them against the reference.

**A fourth pickup was refused by gate 3, and became FINDINGS 33.** TypeScript's
review had called JavaScript's `fill`/comment coupling stale and named the
pickup. Applied, it **destroys code**: `Doc::Suffix` flushes only at a breaking
line, a flat fill separator is not one, so a trailing comment outlives its item
and lands inside the next item's `//` comment. Confirmed in both runtimes on
off-corpus TypeScript input, so `typescript.json` is latent-unsafe today.

**A fourth parity defect, of a shape the first three did not have.** The three
before it were conditionals; this one was the accepted numeric *domain* —
`tab_stop`'s two validators had identical conditions and different ranges,
because JS `Number.isInteger` admits values Rust's integer deserialisation
rejects. A branch-by-branch hand-diff walks straight past that, so the brief now
says to compare domains as well as branches.

`main` after this round: **373/373 on all four gates, 235/358 agreement, 0 stale,
0 unreviewed, 0 package bugs, 100% review coverage.**

## 2026-08-23, later — the destroying defect is fixed, and the fill was hiding two

`wt/fill-suffix`, built by Claude and reviewed by codex-Sol at medium. This was
the one open item about **correctness** rather than a percentage:
`typescript.json` shipped a path that deleted code.

**The fix is an invariant, not a change to `fill`.** Every `Doc::Suffix` is
emitted with a `Doc::BreakParent`, so a queued suffix already means the
enclosing group is open. The fill separator is the only site in the printer that
picks its mode without consulting forced breaks, so it alone could reach a
`Line` flat with a comment queued. Four lines per runtime: **if suffixes are
pending, break.** Stage D verified the invariant independently in both runtimes
and confirmed there are exactly two suffix emission paths in each.

**The regression experiment came back empty, which is the reasoning confirming
itself.** `fill` serves CSS, JSON and TypeScript, so this could have moved
packing anywhere. Runtime change alone, no package change: every language scored
identically, **zero bytes of corpus output moved**. Outside a fill a pending
suffix already implied a broken group, so there was nothing else to change.

JavaScript then took the pickup gate 3 had refused a round earlier —
`sequences.js@80` is agreement and the corpus is **236/360**.

**First slice in five with no parity defect.** HTML, Haskell, TypeScript and
`tab_stop` each hid one in new runtime code; the hand-diff here found nothing,
and stage D's own branch-by-branch check agreed. Worth noting the streak broke
on the slice where the change was four lines rather than a new opcode.

**A new register entry, and the review sharpened it.** Fixing the destruction
exposed FINDINGS 34: prettier turns packing off for a whole list the moment any
comment appears in it. The report described this as prettier stopping "packing
the remainder"; measured against prettier, it is **retroactive** — the items
*before* the comment are un-packed too, so it is a property of the container
rather than a barrier the fill runs into. A package cannot reach it, because
comment attachment is runtime-owned and no predicate can ask whether a node
contains a comment.

**And the probe criticism has a measured answer.** Stage D judged
`comment_fill.ts` imperfectly isolated and suggested a future split. No split
helps: the smallest commented array that exercises the construct at all already
trips entry 34, so every possible probe carries the same two ledger records. The
bundling is a property of the construct, and entry 16's usual complaint does not
apply.

`main` after this round: **375/375 on all four gates, 236/360 agreement, 0 stale,
0 unreviewed, 0 package bugs, 100% review coverage**, and no known
data-destroying path in any shipped package.

## Board

| Language   | Tier | Round | Builder       | Status | Grammar                | Reference                         |
| ---------- | ---- | ----- | ------------- | ------ | ---------------------- | --------------------------------- |
| JSON       | T1   | —     | —             | merged | tree_sitter_json       | prettier                          |
| Python     | T2   | —     | —             | merged | tree_sitter_python     | black                             |
| TOML       | T1   | 1     | grok          | merged | tree-sitter-toml       | taplo 0.10.0                      |
| YAML       | T1   | 2     | DS+grok+Terra | merged | tree_sitter_yaml       | prettier                          |
| CSS        | T1   | 2     | grok          | merged | tree_sitter_css        | prettier                          |
| Go         | T2   | 2     | DS+grok       | merged | tree_sitter_go         | gofmt                             |
| Rust       | T2   | 3     | unrecorded    | merged | tree_sitter_rust       | rustfmt                           |
| Kotlin     | T2   | 3     | unrecorded    | merged | tree_sitter_kotlin     | ktfmt                             |
| JavaScript | T2   | 3     | unrecorded    | merged | tree_sitter_javascript | prettier                          |
| Markdown   | T2   | 4     | grok+Claude   | C+     | tree_sitter_markdown   | prettier                          |
| TypeScript | T2   | 4     | grok-4.6      | merged | tree_sitter_typescript | prettier                          |
| XML        | T3   | 4     | grok+Claude   | merged | tree_sitter_xml        | prettier (`@prettier/plugin-xml`) |
| HTML       | T3   | 4     | grok+codex    | merged | tree_sitter_html       | prettier                          |
| Ruby       | T4   | 5     | grok+Claude   | merged | tree_sitter_ruby       | syntax_tree 6.3.0                 |
| Scheme     | T4   | 5     | grok+Claude   | merged | tree_sitter_scheme     | emacs `scheme-mode`               |
| Haskell    | T4   | 5     | grok+codex    | merged | tree_sitter_haskell    | ormolu 0.8.0.2                    |
| Aven       | T4   | 6     | tbd           | -      | **none — see below**   | `aven fmt`                        |

Grammar package names are the orchestrator's guess from PyPI naming convention.
Stage A confirms or corrects each one and records the pin in the manifest; a
wrong guess here is a template delta, not a failure.

**Round 3 stage B is complete and merged, 2026-08-18.** All three passed and all
three are on `main`. Two were cut off by a session limit mid-review and resumed
on DeepSeek; the Opus subagent runs that started them were off-lane — see
`LEDGER.md`, "Reviewer lane".

| Language   | Verdict                   | Reviewer        | Cross-check               |
| ---------- | ------------------------- | --------------- | ------------------------- |
| JavaScript | `pass with fixes applied` | Opus (off-lane) | orchestrator merge review |
| Kotlin     | `pass with fixes applied` | Opus → DeepSeek | grok, then orchestrator   |
| Rust       | `pass with fixes applied` | Opus → DeepSeek | orchestrator merge review |

Each found something the others could not have: JavaScript that prettier's
`objectWrap` defaults to `preserve`, so a width-driven `group` is the wrong
model for objects; Kotlin that ktfmt's `sortedAndDistinctImports` is two
exclusions, sorting _and_ de-duplication, not one; Rust that `FINDINGS` 4 was
already decided and the leading-`|` deletion needed a dedicated `[incomparable]`
probe rather than another deferral to Dave.

**Round 3 is closed. All three merged 2026-08-20** — `c5e90f3`, `bcadfc3`,
`7480e32`. Stage D reviewed every divergence in all three; the nine merged
languages now stand at **0 stale, 0 unreviewed, 0 `package-bug`**, 140 agreement
of 217 pairs, in 25,048 B of a 25,600 B budget.

**The board carried round 3 as `C` for two days after that**, which is the
second time this exact failure has been recorded here — the first was carrying
stage A as `-` for a day. The line below is not advice, it is the thing that
keeps being ignored: **update the board at the transition, not at the merge, and
not when someone next reads it.**

Round 3 also left one branch open rather than merged: `worktree-feat-cell-scope`
carries FINDINGS 22 (comment-cell scoping, LEDGER row 17) and FINDINGS 13
(`drop`, row 18, parked). It is stage-D follow-up work on Rust, not a stage of
its own.

Their builders are recorded as `unrecorded` because none of the three corpus
reports names the agent that wrote it. That is a template gap, not an
attribution dispute — a stage-A report should identify its builder the way the
runtime-change ledger identifies its agent, and `corpus-brief.md` does not ask
for it. Every earlier round's builder is known only because the orchestrator
launched them within one session's memory.

**Round 5 was started early and did not start** — 2026-08-21. Ruby, Scheme and
Haskell were launched on grok-4.6 in parallel worktrees when round 4's stage A
finished in a morning. All three died on
`status 402 Payment Required: Grok Build usage balance exhausted`, leaving three
clean worktrees and no commits. Scheme got furthest — 22 model calls, 2.19 M
tokens, ten minutes of API time — before hitting the wall mid-run.

**This is a balance, not a rate limit, so there is nothing to wait out.** It
does not reset at a known hour the way a session limit does, and the failure
mode is a clean exit 1 with a 402 in the log, not a hang — which is worth
knowing, because every _other_ way grok stops looks like a hang. The four
round-4 stage-A slices spent what was left of the allocation; those four are the
price list.

The three worktrees (`wt/lang-ruby`, `wt/lang-scheme`, `wt/lang-haskell`) and
their prompts are cut and waiting, the way `lang-css-agy` and `lang-go-agy` are.
Codex takes round 5 stage A when it returns.

Round 4's four stage-B reviews are unaffected — they run on Opus and Sonnet
subagents; see `LEDGER.md`, "Reviewer lane", for why that lane and not another.

All three round-5 references had to be established rather than assumed, and none
is an `npx` one-liner: **there is no emacs, no ormolu and no `syntax_tree` on
this machine**, though `nix`, `ruby`, `guile` and `scheme` are present. Each
brief names the pinned-runner shape to establish and says that a reference which
cannot be pinned reproducibly is a finding to report, not a reason to switch
references unilaterally. Two of the three are also suspected
`reference_width = "fixed"` languages — emacs `scheme-mode` and ormolu both
indent without reflowing to a column — and both briefs give that as a hypothesis
to test at two widths, explicitly not as a fact, so it cannot be inherited the
way black's 88 was inherited into TOML in round 1.

**Round 4 stage C is complete on two of four, 2026-08-22. Both built; neither is
reviewed.** HTML on codex-Sol (`77b635b`, `f17d03a`), TypeScript on grok-4.6
(`b043b9c` and three runtime commits). Both worktrees clean, nothing pushed.
Neither is merged: a package merges after stage D, not after stage C.

**HTML built rather than refused, and took the middle door.** Asked whether
per-tag behaviour wants a new selector, package data, or a refusal, it answered
*both of the first two*: generic exact-leaf-path predicates in the runtime, with
the block/inline tag names kept as **package data**. 32/32 coverage,
idempotence, non-destruction and Rust/JS parity all pass; agreement 11/13 @80
and 12/13 @40; width sweep identical across widths 1-120. Every divergence a
design limit, **no `package-bug`, no `reference-quirk`**, no refusals. Runtime
+381 B in three pieces: exact leaf-path text predicate +144 B, source-derived
whitespace gap +172 B, exact leaf-path multiline predicate +65 B. It also added
25 lines to `DESIGN.md`, which is a shared file and needs reading at stage D.

So the answer to the question HTML was on the roster to ask is **"a token inside
the node can drive layout, and the tag names belong in the package rather than
the runtime."** Scheme's stage B reached the same shape from the other end. That
is now two languages agreeing, which is the bar this project uses.

**TypeScript is at 11/30 agreement, and the leading `|` is only 3 of the 19
misses.** It parked the leading-`|` opcode for the same reason `drop` is parked
and classified every divergence: 17 design-limit, 1 reference-quirk, 1
package-bug (declined). Two isolated runtime edits, +188 B: a fieldless
`flatten` fallback (+61 B) that fires only when *no* child has a field, so the
rename probe still refuses `Field("left")`, and suffix-comment emission on a
skipped operand (+127 B) that was breaking `comments.ts` idempotence.

**The one `package-bug` was checked before routing stage D, and the finding is
that the facts are right and the label is wrong.** The divergence is prettier's
last-argument hugging: `@logged("debug", { … })` keeps `"debug"` on the head
line and breaks only the trailing object, while the package breaks every
argument. Reproduced from the committed reference, not taken from the report.

The builder's stated reason for declining it is *"re-deriving call rules would
contradict reuse-JS-where-the-construct-is-the-same"*. **That is a choice, not
an inability**, and the vocabulary is explicit about the difference:
`design-limit` and `package-bug` mean *we could not*; `reference-quirk` and
`house-rule` mean *we chose not to*. A divergence declined because fixing it
would fork a shared rule set is the second kind wearing the first kind's label.

Two things follow, and the second matters more than the first:

- **It is not relabelled here.** The 2026-08-21 decision that made `package-bug`
  a hard failure predicted exactly this pressure — "creates pressure to relabel
  to get through" — and the orchestrator relabelling it to unblock a merge is
  that prediction coming true. **Stage D rules on it**, with this analysis in
  front of it rather than instead of it.
- **JavaScript is the cross-check and it is clean.** Same reference, same reused
  call rules, fourteen divergences, **zero `package-bug`** and nothing of this
  kind among them. So either JavaScript's corpus never exercises a broken call
  with a trailing object literal, or its rules already handle it. Stage D should
  establish which, because "the shared rules have a hole nobody had probed" and
  "TypeScript diverged from the shared rules" are different findings with
  different owners.

**The number is not a verdict on the package; it is a measurement of the parked
decisions.** Sixteen of the nineteen misses are already-documented findings --
2, 6, 9, 11, 13, 15 and 20 -- landing in one language at once. TypeScript is the
first language to pay all of them together, and gate 4's floor is
**review coverage**, not raw agreement, so stage D approving the classifications
is what clears it. The one `package-bug` cannot be approved: that verdict is a
hard scorer failure by the 2026-08-21 decision, so it must be fixed or
overturned.

**Round 5 stage B is complete, 2026-08-22. All three pass with fixes applied.**
Ruby on Sonnet (`a9784fb`), Scheme on Opus (`e5f49a7`, `ecbcb82`), Haskell on
Opus (`ad73c31`, `924441a`). Every tree clean, nothing pushed, and all three
reviewers reproduced the builder's counts independently rather than taking them
— no mismatch of the round-1 kind in any of the three.

**All four defects found were the same shape, and it is a shape no count can
see: a rewrite the report claimed or implied, which no corpus file forces the
reference to perform.**

- **Ruby** claimed syntax_tree collapses three-or-more blank lines to one. No
  file contained three blank lines. (Verified: two are preserved, three and four
  both collapse to one.)
- **Scheme** described emacs's comment placement as nesting-driven. The real
  rule is **semicolon count** at every depth — `;` to `comment-column` 40, `;;`
  to code indent, `;;;` to column 0 — and `comments.scm` happened to contain
  only the two cells where both rules agree. A stage-C package built on the
  report would have passed while being wrong on **three of six cells**.
- **Haskell** declared `imports.hs` incomparable for sorting and stopped there.
  ormolu also **collapses** repeated imports of one module: an exact duplicate
  is dropped, and two imports of `Data.List` merge into one. That is the ktfmt
  `sortedAndDistinctImports` precedent landing exactly as the stage-B brief
  predicted it would — two exclusions wearing one name — in a second formatter.
  A second dedicated `[incomparable]` file now probes collapsing alone.
- **Haskell** also claimed ormolu inserts a blank line after `module X where`,
  which all fifteen source files already supplied.

**Not one of those four moved any of the four counts.** Every fix was a
width-insensitive rewrite in a file that already changed and already carried a
comment. This is now the third round in which the counts confirmed a corpus that
was not probing what its report said it probed, and it is the argument for the
report-to-corpus check existing at all: **the counts are a floor, not evidence.**

Three results worth carrying beyond round 5:

- **Two claims were tested rather than inherited, and both held.** Haskell
  rejected six different width flags and then generated a 266-character list
  that stays on one line and a trivially-fitting broken list that stays broken —
  line structure is source-driven in both directions, so `widths = [80]` is a
  measurement scale, not black's 88 smuggled in a second time. Scheme did the
  same with `fill-column` 40 versus 200 on a 100-column line: byte-identical.
- **FINDINGS 12 does not reach Haskell, with evidence instead of an argument.**
  The reviewer built eight layout edits that change meaning — a where-clause
  escaping its parent, a `do` statement leaving the block, a `let` binding
  vanishing, a guard becoming a new equation — and gate 3 **rejects all eight**.
  The offside rule is consumed into the tree. That is the expensive call to get
  wrong and it is now measured.
- **Scheme's two "decisions" were already settled precedent, and asking for them
  was an orchestrator error.** `go.toml` already declares
  `reference_width = "fixed"` with nearly the same rationale, and all sixteen
  gofmt reference files are tab-indented — so keep Scheme's tabs, and yes the
  corpus supports stage C, on exactly the terms Go is already accepted on. The
  rule that would have saved the work: **before ruling on a reference-shape
  question, grep the other manifests for the same shape.**

`comment_kinds` splits the round: **Scheme wants it** (`["comment",
"block_comment"]`, expect 0/15 to 15/15) and **Haskell does not** — its
`comment`, `haddock` and `pragma` are genuine tree-sitter extras, which the
16/16 comment count confirms. Neither could declare it: `manifest.py` at
`fed4974` rejects the field, because it lives only on the unmerged harness
slice. That is one more thing waiting on the merge.

**Round 5 stage A is complete, 2026-08-22. All three built, on grok-4.6.**
Ruby, Scheme and Haskell, relaunched into the same three worktrees the 402
abandoned the day before, with prompts regenerated so they carried round 4's
seven template deltas rather than the versions that were cut. Eight commits
across three worktrees, every tree clean, every shared-file diff verified empty,
`./test.sh` green in all three, nothing pushed.

Stage B is running now — **Scheme and Haskell on Opus, Ruby on Sonnet**. All
three corpora are grok-built, so none of their reviews may go to grok.

Each hit the thing its brief predicted, and two of the three landed on the same
structural point:

- **Scheme confirms the head-driven layout limit in a second language.**
  `(define ...)`, `(let ...)`, `(cons ...)` and `(list ...)` are all one `list`
  node and indent three different ways, because emacs indents on the **head
  symbol**. That is HTML's `tag_name` limit — a token *inside* the node deciding
  the layout *of* the node — arriving independently in a language with no markup
  in it. The board predicted this for Scheme and HTML found it a round early;
  both are now evidence rather than hypothesis, and HTML's stage C is the slice
  asked to decide what the design does about it.
- **Two of the three references are `fixed`-width, as hypothesised and now
  measured.** ormolu has no column flag at all — a 187-character export list
  stays on one line — and emacs `scheme-mode` indents without reflowing. Neither
  builder inherited that from the brief; both tested it. `widths = [80]` in
  Haskell's manifest is a measurement width, not a target, and that distinction
  needs to survive into stage C.
- **Ruby's reference rewrites tokens, not just layout.** Quotes, `%i`/`%w`, hash
  rockets, `if`->ternary and `while`->modifier all fire under syntax_tree, and
  most fail gate 3. The corpus is written in the reference's own form so they do
  not, which is the markdown policy applied to a much wider blast radius — and
  which stage B has been asked to judge as probing versus avoidance.
  `block_conversion.rb` is `[incomparable]` because `{...}` versus `do...end` is
  chosen by fit and goes **both directions**: there is no source form stable at
  both 80 and 40.
- **Scheme wants `comment_kinds` too** — `extras: []`, so 0/15 comments — which
  is the third language to pay for that field in two rounds. It is no longer a
  proposal; see the harness slice below.

**Round 4 stage C started 2026-08-22, on two of the four.** TypeScript is on
grok-4.6 in `wt/lang-typescript`; **HTML is on codex-Sol** in `wt/lang-html`,
because HTML's slice is the one that asks whether a node-type table is the right
dispatch at all, and a reasoned refusal is a first-class outcome there. Markdown
and XML are held at `B+` deliberately: both want `comment_kinds`, which is on
the unmerged harness slice, and starting them first would mean building against
a moving target.

**The harness slice is built and unmerged.** `wt/harness-slice`, three commits
on `main` at `fed4974`, by codex-Sol: the `[[injections]]` relaxation (`info`
and `content` optional, `info` xor `guest`, missing `content` means the host
node is the region), `comment_kinds` (XML `0/14 -> 13/14`, Markdown
`0/15 -> 15/15`, 26 and 30 dropped-comment mutations now rejected), and a
**reasoned refusal** of the third change. `./test.sh` green, verified
independently rather than trusted. It is the head of the merge queue and
everything else waits behind it.

**Round 4 stage B is complete, 2026-08-21. All four pass.** **TypeScript: `pass`**
(Sonnet) with nothing to correct. **XML: `pass with fixes applied`** (Sonnet),
one commit — the report had covered three of the plugin's four XML options and
never mentioned `xmlSortAttributesByKey`, which is off by default and therefore
free for a naive package, so it changed the record rather than the verdict.

Neither reviewer took a builder number on trust, and both went past the brief.
TypeScript regenerated **all 30** reference outputs rather than the three the
brief asks for, and settled the leading-`|` question empirically by running the
same overflowing union under `--experimental-operator-position start` and `end`
and getting byte-identical output — so the pipe is not that option. It also
proved the `union_type` transparency claim by parsing both forms and dumping the
tree: the leading-pipe form is a **unary** wrapper, every real union is a chain
of **binary** ones, so the elision cannot hide a dropped alternative. XML
regenerated its reference from a genuinely **cold** npm cache rather than the
warm one that produced the committed files, which is the check that would catch
a plugin resolving differently for the next person.

Three template deltas came out of the two reviews and are applied — see table 2.
The first was found **independently by both**: the brief's `x.{{LANG}}` stdin
filename is wrong for five of the ten roster languages.

**Markdown: `pass with fixes applied`** (Opus). **HTML: `pass with fixes
applied`** (Opus). Both re-derived the reference from scratch — 30 and 32
outputs regenerated straight from the manifest command rather than through
`gen_reference.py` — and both found documentation defects rather than corpus
defects. The corpora, pins, trees and reference output needed no change in
either.

Three results from those two are worth carrying forward:

- **A precise proposal is the one thing nobody runs.** Markdown's stage A
  proposed stripping `block_continuation` from `injection.region_for` — right
  diagnosis, wrong shape. `gen_trees.convert` rebases guest offsets with a
  single additive base and reads leaf text from host bytes, so stripping makes
  that mapping piecewise: **16 of 17 leaves** read the wrong host bytes on a
  multi-line quoted fence, and `check_clean` only looks for `ERROR`/`MISSING`.
  This is the propose-don't-apply rule earning its keep, and it is now a
  template delta.
- **HTML's `quotes.html` claim was backwards in the dangerous direction.** The
  report and manifest both said the quote rewrite passes gate 3. It fails — the
  delimiter swap passes, escape minimisation rejects — and describing only the
  passing half is the wrong half to hand to stage C.
- **The options survey was skipped by both builders**, having each plainly seen
  the behaviour in their own output. HTML has two input-sensitive defaults, and
  `--html-whitespace-sensitivity ignore` produces *exactly* what a naive
  width-driven package emits. That is the `objectWrap` shape for the third time.

**The two injection proposals are one change, not two.** HTML's `script_element`
has content and no info string; markdown's front matter has neither — the node
*is* the region. Both relaxations land in the same twelve lines of
`manifest.py::_injections`, so shipping HTML's alone means migrating that
validation twice. Land together: `info` and `content` both optional, require
`info` xor `guest`, and a missing `content` means the host node is the region.
`<script type="application/ld+json">` is correctly scoped out as a genuine third
change — its routing key is an attribute value, not a node type, so `guest`
structurally cannot express it.

**The quoted-fence splice needs more than the proposed offset map.** The map is
necessary: stripping continuation bytes makes guest-to-host offsets piecewise.
It is not sufficient: replacing the content node also removes the semantic `> `
prefixes, and the guest package can introduce new line breaks without a host or
runtime seam that can restore them. The harness slice therefore did not build
the map in isolation. The committed injection probe reproduces both the clean
stripped parse and scalar-offset corruption; `docs/injection.md` records the
additional prefix-emission requirement. This blocks no current gate because the
Markdown corpus deliberately avoids quoted fences.

**Round 4 stage A, 2026-08-21.** All four launched on grok-4.6 in parallel
worktrees, each with the corpus brief plus its own "known stresses" note. All
four are built and awaiting stage-B review, in 10 commits across four worktrees,
every tree clean and every shared-file diff verified empty. **All four corpora
are grok-built, so none of their stage-B reviews may go to grok** — a reviewer
is never the same family as the builder.

Each produced a finding its brief predicted, which is the argument for the
"known stresses" section existing at all:

- **HTML answers the markup question the board asked.** Every element is an
  `element` node, and whether prettier may break between two of them depends on
  the **`tag_name`**, not the node type: `<div>a</div><div>b</div>` always
  stacks, `<span>a</span><span>b</span>` packs and hug-wraps at 40. A node-type
  table cannot express that. Note this is the same limit the board predicts for
  **Scheme** in round 5 — "layout is driven by the head of a form, not the node
  type" — arriving a round early and in a second language.
- **HTML also breaks the injection schema.** `<script>` / `<style>` carry
  `raw_text` and no info-string child: the guest language is a fact of the node
  type, which `[[injections]]` cannot say. An optional `guest` field is proposed
  in the report with exact patch lines, not applied.
- **Gate 3's comment layer is inert in two of the four**, found independently.
  XML's comments are named `Comment` nodes; markdown's are `html_block`. Neither
  grammar marks them as extras, so `corpus_stats` reports 0 comments and
  `drop_a_comment` never fires — the universal extras layer, whose only input is
  comments, does nothing for either language. Same class as FINDINGS 12, and the
  proposed `comment_kinds` manifest field is now paid for twice in one round.
  Proposed with exact patch lines by XML, not applied.
- **Markdown found the first real defect in the injection machinery**, which is
  the machinery it exists to exercise. `injection.region_for` takes the raw byte
  slice of `code_fence_content`, so a fence inside a block quote carries its `>`
  prefixes into the guest parser: JSON fails to parse and the guest reformat
  becomes a verbatim gate-3 miss. List-item fences splice correctly, because
  their continuation is spaces. Patch proposed, not applied; the corpus's nested
  JSON lives in lists rather than quotes so the probe set stays honest about
  what works.
- **TypeScript found the mirror of FINDINGS 13.** prettier _adds_ a leading `|`
  to a broken union — a token the source does not have, inserted conditionally
  on breaking — where rustfmt _deletes_ one. `trail` and `autoparen` are the
  only sanctioned token additions and neither is leading-and-break-conditional.
  The Doc IR has `IfBreak`; no opcode exposes it.

Two numbers stage B should look at rather than take on trust. Markdown's
`proseWrap` defaults to **`preserve`**, so prettier reflows no paragraph, table,
list item or heading: only **5 of 15** files can tell the two widths apart, all
via fenced code, against a bar of one third. It clears the bar exactly and the
builder reported the number instead of padding the corpus, which is what the
brief asks for — but it means markdown's width sensitivity is entirely borrowed
from its guests. Its reference also changes only **9 of 15** files, the lowest
of the four.

**agy (Gemini 3.7 Flash) is not in round 2, and not by choice.** It was
allocated the second CSS and Go seats. In headless mode it auto-denies any tool
needing the `command` permission and exits 0 having done nothing — a 303-byte
log that looks exactly like a launch that worked. The two documented fixes are
`--dangerously-skip-permissions` or a `permissions.allow` list in
`~/.gemini/antigravity-cli/settings.json`; the first is blocked here and the
second is a standing, global widening of what every future agy session may run,
so it is with Dave. `--mode accept-edits` is **not** sufficient — it covers
edits, not commands. The worktrees `lang-css-agy` and `lang-go-agy` are cut and
waiting.

## Known stresses, placed deliberately

Each of these is a case the python-shaped template does not obviously cover.
They are spread across rounds so the template hardens against one class at a
time rather than all at once.

- **Go (R2)** — gofmt has no width knob and does not reflow. First test of
  `reference_width = "fixed"` and of a reference with exactly one correct
  output.
- **YAML (R2)** — whitespace is semantic; block vs flow style; the reference
  makes choices our Doc IR may have no way to express.
- **Markdown (R4)** — the only language on the roster whose defining feature is
  that it **contains other languages**. Dave's headline requirement is that
  JavaScript inside a ` ```javascript ` fence is formatted and highlighted as
  JavaScript, which is why it sits with JavaScript in R4 rather than earlier.
  Designed in [../injection.md](../injection.md); `indent` now carries its own
  column count, the package map has landed, and the harness machinery is proved
  before R4 without waiting for JavaScript: `probe_injection.py` formats
  markdown containing ` ```json ` with the JSON package that merged in stage 0.
  Markdown is also the language where refusing is the wrong default: a document
  with one unparseable snippet must still format.
- **HTML/XML (R4)** — inline vs block elements, and whitespace significance that
  depends on the element. The clearest test of whether a node-type →
  Doc-expression table is expressive enough for markup.
- **Ruby (R5)** — `do…end` vs `{…}` block forms chosen by context; optional
  parentheses. A formatter here makes decisions no delimiter table encodes.
- **Scheme (R5)** — homoiconic, so layout is driven by the _head_ of a form, not
  the node type. Dispatch is `node.type` today; Scheme is the sharpest possible
  test of that. Expect a runtime-change request; judge it carefully.
- **Haskell (R5)** — layout rule, operator sections, `where` clauses. Ormolu's
  style is fixed, so agreement is all-or-nothing per construct.
- **Aven (R6)** — no tree-sitter grammar, layout-sensitive, and user-declared
  custom operators. Three separate problems at once; it gets its own section
  below.

## Aven — a different shape of slice

**Aven has no tree-sitter grammar.** Confirmed by Dave, so stage A does not need
to go looking. It does have syntax highlighting in
`~/w/clex/aven-lang/editors/`, and **this document used to guess that was a
token-level regex/TextMate definition. That guess was wrong** — checked, and
recorded in [../highlight-design.md](../highlight-design.md). There is no
TextMate grammar. `editors/` holds only `nvim/aven.lua`, which starts
`aven lsp`; the colours are LSP semantic tokens from
`crates/aven-lsp/src/semantic_tokens.rs`, classified by a lexical default and
then overridden from the AST at binder sites and declarations.

That is better news than the guess. It means Aven's own parser already produces
something with tree structure and already survives being asked what contains
what — which is exactly what route 1 below needs, and it is independent evidence
that the route is open.

So Aven's stage A is not "build a corpus against a grammar" but "establish
whether there is a usable CST at all". Two routes, in order of preference:

1. **Emit a CST from the aven project itself.** `aven-lang` has a real parser —
   `aven check`, `aven fmt`, `aven lsp` and `aven layout` all imply a tree and a
   layout pass. If that parser can be made to emit a tree in the shape the
   runtime consumes, Aven onboards without tree-sitter at all. Dave's stated
   fallback: _"we'll develop the package from the aven project."_
2. **Write a tree-sitter grammar.** A separate project, not a
   language-onboarding slice. If route 1 fails, stop and report rather than
   starting this.

Route 1 is the more interesting result either way. It answers a question none of
the other fourteen languages touch: **is the runtime's tree interface actually
independent of tree-sitter, or has tree-sitter's node model leaked into the
design?** If a hand-rolled parser can feed the runtime, that is a real finding
about the architecture. If it cannot, that is a bigger one.

Note also that Aven is layout-sensitive and supports user-declared custom
operators (`aven fmt --operator TOKEN:ANCHOR:ASSOCIATIVITY`), so its correct
output depends on a declaration elsewhere in the file. Nothing in the design
addresses that. Aven is last on the roster for the accumulation of all three
reasons.
