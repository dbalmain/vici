# Design findings

The point of onboarding fifteen languages is not fifteen packages. It is this
register: **the capabilities the Doc IR does not have, each one paid for by a
language that could not express something without it.**

Every entry is a decision waiting to be made, and the decision is always the
same shape — _add this and the runtime grows; leave it out and these files never
agree with their reference._ Neither answer is automatically right. A 25 KiB
budget and two hand-written runtimes are the reason the second answer is
allowed.

Entries are added by the orchestrator from stage-B and stage-D reviews, and from
anything a builder reports that a package could not reach. **Do not delete an
entry when a language works around it** — the workaround is evidence about the
cost, not a resolution. An entry closes only when the capability is added, or
when it is deliberately declined.

## How to read the cost column

- **Local** — one opcode, evaluated with what the runtime already has at that
  point in the walk.
- **Contextual** — the evaluator must carry state it does not carry today
  (ancestor decisions, a second pass).
- **Global** — the layout algorithm changes shape. Wadler/Oppen is one pass over
  a tree; anything needing measured siblings is not.

---

## 1. Sibling-width alignment

**Status:** **leaning build** (Dave, 2026-08-17) · **Cost:** global ·
**Languages:** Go (6 of its 10 divergences), TOML (3 of its 7)

**Go is merged and this is now a measured number, not an estimate.** Stage D
verified every one of the six claimed cases hunk by hunk rather than sampling:
`alignment`, `iota`, `kitchen`, `nesting`, `strings` and `structs` are alignment
padding and nothing else.

> **Go's agreement ceiling without alignment is 10/16 — 62.5%.**

Two independent methods agreed on the fraction before that: stage B's GOROOT
proxy scan (2,733 of 5,957 files showing alignment-like padding) and stage C's
per-hunk count (6 of 16 corpus files, 37.5%). Different evidence, same answer.

A rule cannot inspect a sibling's _rendered_ width, so it cannot pad one node to
line up with another. The runtime deliberately exposes no way to do it.

What it blocks:

- TOML and every prettier language: aligning trailing comments into a column.
  Three of TOML's seven accepted divergences are exactly this, and the reviewer
  called the one-space fallback "compact and cross-language consistent" — a
  defensible house style, but a house style, not agreement.
- Go: gofmt aligns consecutive struct field types, consecutive `const` values,
  and trailing comments on consecutive lines. This is not a garnish in Go, it is
  what gofmt output _looks like_.

Why it is global, not local: alignment is a width computed across a group of
siblings **after** each has been laid out, then fed back as padding. That is a
second pass. Wadler/Oppen has one.

### Go priced it, which is what this entry was waiting for

Go's stage-B review produced the number, by method rather than by adjective:

- **6 of 16 corpus files (37.5%)** show observable alignment.
- A proxy scan of GOROOT non-test sources found alignment-like padding in
  **2,733 of 5,957 files**. Allowing for literal-content false positives,
  declining alignment caps real-world byte agreement at roughly **55–60%** — so
  about **40–45% of real Go files would diverge**, permanently.
- The probe is sharp in both directions: ignoring alignment fails loudly, and
  aligning every child uniformly also fails.

That is the largest single cost in this register, and it is concentrated in one
language rather than spread thinly.

### The cheap partial does not work, and Go is why

The `column` opcode this entry used to propose — align within a single parent's
immediate children, computed during that parent's own layout — was costed and
**rejected** at Go's stage B. Immediate-child scope cannot distinguish
consecutive alignment _runs_: in Go a **blank line resets the run**, so two runs
with different column widths sit under the same syntax parent. Getting it right
needs layout-aware run boundaries, plus independent column schemas for fields,
tags, assignments and comments — which is most of the way to the general
feature, not a cheap partial.

So the honest choice is now binary: build real alignment, or accept that Go and
every aligning reference has a hard agreement ceiling. There is no cheap middle.

### Rust priced it far lower, and that reshapes the entry

Rust's stage A (2026-08-17) is the third independent price, and it is the first
one that argues _against_:

- **2 of 15 files (13.3%)** show observable alignment — `structs.rs` aligns
  field comments, `comments.rs` aligns an own-line comment with the preceding
  trailing-comment column.
- **1 of 15 files** shows true sibling-width _field_ alignment.

Against Go's 6 of 16 (37.5%), that is roughly a third of the rate, and most of
what Rust does have is trailing-comment alignment rather than the field-and-
value alignment that makes gofmt output recognisable.

So the honest summary changed shape: **alignment is largely a Go cost, not a
general one.** Go 37.5%, TOML 3 of 7 accepted divergences (all comment columns),
Rust 13.3%. That does not weaken Go's case — 40–45% of real Go files would
diverge permanently — but it does mean the global-cost feature buys one language
most of its value, and the register should say so rather than implying every
aligning reference pays equally.

Measurement against real Rust later put the rate lower still — **1.4%** of
rustfmt-clean crates.io files, a third of them in regions no rule can reach —
and established that this mode does not transfer at all: see
[entry 18](#18-alignment-go-on-rust-aligns-exactly-the-lines-rustfmt-leaves-alone).

### The spike answered it, and the answer is not the one this entry framed

Built on `spike/alignment` (2026-08-17), measured rather than argued. **The
recommendation is to decline this entry as an IR capability and handle Go as a
named exception.** Awaiting Dave.

**What it buys:** Go **6/16 → 12/16**. All six alignment files agree —
`alignment`, `iota`, `kitchen`, `nesting`, `strings`, `structs`. That is Go's
ceiling; the remaining four are entries 2 and 10 and have nothing to do with
alignment. Every other language is **byte-identical**, verified by re-scoring
with the mode removed from `packages/go.json` as the baseline rather than
assuming opt-in meant inert.

**What it costs:** runtime **10,680 → 13,307 B, +2,627 B**. The floor is about
2,400 B — measured, not guessed: deleting two of the three quote-aware scanners
outright saves only 255 gzip bytes, because gzip already deduplicates
near-identical text. That is **13% of the 25 KiB budget for one language**, with
nine still to onboard.

**What it did not cost:** the layout algorithm, and this is where the entry was
wrong. This is not a second pass inside Wadler/Oppen — it is a text post-pass
that runs after `print()` returns and never touches the printer. The JS mirror
was also _cheap_, which contradicts the standing assumption that parity is the
expensive part: the pass is pure `String → String` with no shared types, no IR
and no evaluator state, so it transliterates mechanically. Gate 1 was green
first try. Idempotence holds by construction — the pass re-splits on whitespace,
discarding prior padding — and was confirmed on all 4,816 GOROOT files.

### Why "no cheap middle, so build the real thing" pointed at the wrong thing

**The hard part is where the columns start and stop, not how wide they are.**
Half the work was reproducing policy that has nothing to do with widths:
`keepTypeColumn`, `DiscardEmptyColumns`, formfeed placement, `extraTabs`, and
the rule that a row with _fewer cells terminates the column_ so the rows below
start a fresh one — `err error` with no comment splits the comment column in
two; an embedded field splits the type column. Read out of `go/printer/nodes.go`
and `text/tabwriter`, not inferred.

A general `column` opcode in the IR would have padded a whole block uniformly
and stopped — the tabwriter-blocks row in the table below, 169 / 4814, which the
16-file corpus cannot see. The rejected cheap partial and the general feature
fail for the _same_ reason, which is why this entry's binary framing was
misleading: it offered "build the real thing" as the safe answer, and the real
thing would not have worked either.

### Each gofmt policy, priced independently (2026-08-17)

Dave asked for this after deciding alignment is in: the pass costs +2,627 B on
the then-baseline (live runtime is now **13,396 B gzip**, total **19,202 B**)
and nine languages are still to onboard, so each gofmt-matching policy has to
earn its bytes.

`harness/probe_alignment.py --align-only` is the committed fixpoint probe.
Headline on unmodified `main`: **10 mangled / 4,814 checked (0.21%)**, matching
the spike. The population is `GOROOT/src`, non-test, testdata skipped, then
`gofmt -l`; the two files gofmt would rewrite are the Nix-generated
`zdefaultcc.go` stubs. Default mode (the full formatter) is a different question
— the Go package still refuses node types the stdlib uses
(`expression_statement`, `type_assertion_expression`, short-var `if`) — and is
not the number that prices these features.

The probe is one-sided. Input is already gofmt output, so it sees
_over-alignment_ (we changed a file gofmt left alone) and is blind to
_under-alignment_ (we would have failed to pad an unaligned file). Removing the
whole pass therefore scores **0 / 4,814** on the probe and **6 / 16** on the
corpus. The register's earlier "10/16 ceiling without alignment" was the
pre-alignment package estimate, not this measurement: the six alignment files
all break, the four non-alignment divergences stay, six files still agree.

Features were excised independently against unmodified `main`, not cumulatively.
Gzip is `score.py`'s JS runtime figure; each feature was deleted from
`bundle.js` for that number. Probe and corpus used the matching excision in
`align.rs` only. The JS and Rust halves are line-for-line, so the JS gzip is the
budget number, not an estimate.

The spike grouped some of these as one increment. They are separate functions in
the code and the numbers are not close, so they are separate rows. Gzip savings
do not add: the eight policy rows sum to 555 B, the whole pass is 2,593 B, and
the leftover ~2,000 B is the scanner / splitter / padder the policies sit on.

| feature                             | gzip if removed | probe without it      | corpus                                                                           |
| ----------------------------------- | --------------: | --------------------- | -------------------------------------------------------------------------------- |
| whole pass (no alignment)           |         2,593 B | 0 / 4814 (0.00%)      | **6/16** — `alignment`, `iota`, `kitchen`, `nesting`, `strings`, `structs` break |
| tabwriter column blocks             |             5 B | 169 / 4814 (3.51%)    | 12/16                                                                            |
| merged name lists (`a, b int`)      |            63 B | 173 / 4814 (3.59%)    | 12/16                                                                            |
| `keepTypeColumn`                    |           169 B | 37 / 4814 (0.77%)     | 12/16                                                                            |
| `DiscardEmptyColumns`               |            55 B | 427 / 4814 (8.87%)    | **8/16** — `alignment`, `iota`, `strings`, `structs` break                       |
| block comments                      |           109 B | 39 / 4814 (0.81%)     | 12/16                                                                            |
| `}` / `)` group closers             |            39 B | 1,951 / 4814 (40.53%) | 12/16                                                                            |
| struct-tag / comment slot           |            87 B | 149 / 4814 (3.10%)    | **10/16** — `alignment`, `strings` break                                         |
| continuation lines are not siblings |            28 B | 49 / 4814 (1.02%)     | 12/16                                                                            |

The 49 / 4814 without continuation matches the spike's incremental last step
exactly. The 10 leftovers on the full pass are listed under `--verbose`: most
are a statement-pass comment column on `case` / `return` / `goto`, plus
`if       !ok {` in `unitchecker.go` and a tag jammed onto a `}` in
`jsontest/testdata.go`. Not a missing row in this table.

#### Examples

Each snippet is five lines or fewer.

**Whole pass.** Without it the input is unchanged, so the probe is silent and
the corpus is what pays.

```go
type T struct {
	A int
	Long string
}
```

With: `A    int` / `Long string`. Without: as written.

**Tabwriter column blocks.** A shorter row terminates the column. Without this,
the first column is one block and `Embedded` widens `A`.

```go
type T struct {
	A int
	Embedded
	Bcd int
}
```

With:

```go
	A int
	Embedded
	Bcd  int
```

Without:

```go
	A        int
	Embedded
	Bcd      int
```

**Merged name lists.** `r, w` is one cell. Without the merge it is two, and the
comma becomes padding.

```go
type T struct {
	r, w int
	err error
}
```

With: `r, w int` / `err  error`. Without: `r,  w int` / `err error`.

**`keepTypeColumn`.** Inside a value-run, a type on any spec keeps the type
column for the ones that omit it, so `=` lines up.

```go
const (
	a = 1
	bcd int = 2
	ef = 3 // c
)
```

With:

```go
	a       = 1
	bcd int = 2
	ef      = 3 // c
```

Without:

```go
	a   = 1
	bcd int = 2
	ef  = 3 // c
```

**`DiscardEmptyColumns`.** An all-empty column is dropped, not padded as a
one-space cell. Without it, comments and tags pick up an extra gap.

```go
const (
	A = iota // a
	Bcdefg // b
)
```

With: `A      = iota // a` / `Bcdefg        // b`. Without:
`A      = iota  // a` / `Bcdefg         // b` (the empty type column is now a
space).

**Block comments.** A multi-line `/* */` is opaque. Without that, the pass
formats the commented-out text.

```go
/*
type T struct {
	int r;
	char pad[4];
*/
```

With: unchanged. Without: `int  r;` / `char pad[4];`.

**Group closers.** `}` / `)` at the opener's indent ends the run. Without that,
a following same-indent line with a comment joins the comment column — including
the closer itself.

```go
type T struct {
	A int // a
	LongName string // b
} // end
func init() { // f
```

With: `} // end` flush against the brace. Without: `}             // end` lined
up with `// b` and `// f`.

**Struct-tag / comment slot.** Tags are their own cell, and comments sit in the
extraTabs column go/printer uses. Without it, the tag stays in the type cell.

```go
type T struct {
	Tag bool `json:"tag"`
	X string `json:"x"`
}
```

With:

```go
	Tag bool   `json:"tag"`
	X   string `json:"x"`
```

Without:

```go
	Tag bool `json:"tag"`
	X   string `json:"x"`
```

Names still pad; tags do not.

**Continuation lines.** A line ending in a binary operator or comma is one
expression, not a sibling. Without the skip, the operands become a column.

```go
const (
	flags = a |
		bb | // second
		cccccc | // third
		d
)
```

With: one space after each operand. Without: `bb     |` / `cccccc |`.

#### Decided: keep all nine (Dave, 2026-08-17)

Reviewed policy by policy against the table above. Dave's read: **block comments
and continuation lines are the two he would drop** — and the saving is too small
to be worth it. Together they are **137 B of 2,593 B**, about 5% of the pass and
0.7% of the 25 KiB budget, against 88 real GOROOT files.

That is the right conclusion for a reason the table makes plain: **the rows do
not sum.** The eight policies total 555 B while the whole pass is 2,593 B,
because roughly 2,000 B is the quote-aware scanners and cell machinery every
policy shares. Trimming policies cannot meaningfully reduce this feature — the
only decision with real bytes attached is whether to have alignment at all, and
that one is settled.

So this subsection is now a record of a closed question. Do not re-open it per
policy; re-open it only if the whole pass comes back up for debate.

#### What the measuring agent would have dropped

If the budget forced a cut, **`keepTypeColumn` is the one I would drop first.**
169 B — the largest single policy function — for 37 files and no corpus
movement. What it buys is `=` lining up across mixed typed / untyped const
specs, which is gofmt house style rather than readability. The without-it form
is still a column of names.

I would not drop, even under pressure:

- **Group closers** (39 B, 40.53%). Almost free, and without it one file in
  three grows a comment column across the next declaration.
- **`DiscardEmptyColumns`** (55 B, 8.87%, four corpus files). The extra gap is
  visible, and `alignment` / `iota` / `strings` / `structs` all move.
- **Tabwriter column blocks** (5 B, 169 files). Gzip barely sees the
  `else close()`. The corpus cannot see it either — same 12/16 as the first cut
  — which is exactly entry 16's warning.
- **Block comments** (109 B, 39 files). This is not style. Removing it formats
  the C inside a `/* */` cgo preamble.
- **The pass itself.** The probe going to 0/4814 if we remove it is not a
  saving; it is the probe going blind. Corpus 12/16 → 6/16.

Continuation (28 B) and merged names (63 B) are cheap and the without-it forms
look wrong (`bb     |`, `r,  w int`). The tag/comment slot is the other
corpus-moving policy (87 B, `alignment` + `strings`); I would keep it while
12/16 is the number we are defending.

The ~2,000 B that is not in any policy row is the quote-aware scanners and the
split/pad loop. Deleting two of the three scanners was already measured at 255
B, because gzip collapses them. There is no 2,000 B feature hiding there to cut.

**Decide when:** now. Recommendation on the table: build the narrow, opt-in,
explicitly Go-specific post-pass; **decline** sibling-width alignment as an IR
capability; and refuse the same trade for the second language that asks. TOML's
three comment-column divergences and Rust's two stay accepted — at ~2,400 B per
language-specific mode, the second is unaffordable and the third absurd. The
table above is the trimming order if the 25 KiB budget forces a cut inside the
Go pass rather than of it.

## 2. Ancestor break context

**Status:** open · **Cost:** contextual · **Languages:** TOML (1 accepted
divergence)

Groups are node-local. A rule cannot ask "did an enclosing group break?", so an
inner construct cannot inherit an outer one's decision.

TOML: arrays inside inline-table pairs cannot inherit the outer array's break.
Stage E fixed the rest of `nested.toml` by moving the group to `pair`, and
explicitly could not fix this part.

This is the classic "expanded parent forces expanded children" rule, and several
formatters have it. It is contextual rather than global because the information
flows **downward** — the enclosing group's break is known before the child is
laid out. That makes it much cheaper than finding 1, and worth separating from
it for exactly that reason.

**Decide when:** a second language hits it. One divergence in one language does
not buy an IR feature.

### Ruby is the second language, and it disproves the cheap version

**2026-08-23.** syntax_tree cascades a broken hash into a hash **value** — and
into nothing else. Five constructions run against the reference at width 80,
reproduced independently at stage D:

| Construction | Parent breaks | Inner |
| --- | --- | --- |
| hash of hashes | yes | **breaks** |
| hash of arrays | yes | stays flat |
| hash of calls | yes | stays flat |
| array of hashes | yes | stays flat |
| array of arrays | yes | stays flat |

So the "decide when" condition is met — **and the entry should be re-read before
it is built.** A generic *expanded parent forces expanded children* would break
the arrays and calls that syntax_tree leaves flat, trading `nesting.rb` for
`collections.rb` rather than fixing anything. Stage D tested the package-level
version of the same idea (a group-less `hash`) and measured exactly that: it
fixed `nesting@40` and regressed `collections@80`.

What Ruby needs is inheritance **the parent asks for, per child kind**. The
`pair` rule can already see that its value is a hash — `["all","f:value",["hash"]]`
is an existing predicate on an existing node — and needs a way to format that
child without its own group. That is one child-emitting opcode, decidable before
layout, which puts it on entry 10's side of the line stage D drew for CSS rather
than in the layout-time context this entry describes.

## 3. A break-only separator pins its group

**Status:** **closed 2026-10-15 — option B, built.** · **Cost:** local (+205 B
runtime gzip) · **Languages:** TOML `rules.array`, YAML `defs.flow_brackets`,
Rust `defs.paren_open`

The IR's only break-only separator policy also pins a group when it consumes an
existing comma, so a rule cannot consume a source comma without pinning the
group open. TOML's `arrays.toml` diverges at both widths because of it.

The reviewer accepted it as consistent with the cross-language magic-trailing-
comma policy, which is a real argument: prettier and black both treat an
existing trailing comma as an instruction to stay broken. So this may be a
**feature** rather than a gap, and the entry exists to make that a decision
rather than an accident.

**Two more languages want the opposite behaviour, and said why.** CSS's builder
went as far as extending `opt` in the runtime to escape it — the edit the
reviewer reverted (LEDGER row 4), which does not make the underlying want less
real, only the workaround unnecessary. YAML's reviewer states it plainly:
`trail` is the only policy that may consume the source comma and it pins the
group; replacing it with `opt` collapses the group but leaves the comma behind
and loses break-only commas everywhere else.

So the "feature, not a gap" reading is now the minority one. Three languages,
eight divergences, and the magic-trailing-comma argument only ever justified the
_pinning_ — never the fact that consuming a separator and pinning a group are
welded together in one opcode.

**Kotlin is the fourth language, and the first reference that _deletes_ the
comma.** Every earlier instance is a reference that keeps a magic trailing comma
and stays broken; ktfmt removes it. `collections.kt` carries the controlled pair
in one file: `listOf(1, 2, 3)` stays flat, `listOf(1, 2, 3,)` has its trailing
comma **deleted** and stays flat too, and an already-broken list keeps its commas
and stays broken. Removing `trail` from `paren_list` to chase that took the
package from 15/15 to 11/15 and made `comments.kt` refuse — tested and reverted.

This matters to the decision because it breaks the symmetry the "feature, not a
gap" reading rests on. That reading says pinning is right because an existing
trailing comma is an author's instruction to stay broken. ktfmt reads the same
comma as noise to be removed. The opcode cannot express either language's rule
without also expressing the pinning, and the two references disagree about what
the comma even means.

**Decided:** option B, 2026-10-15. The pin is optional. See below.

### Built — option B

`["trail", sep, sel, false]` consumes a source separator, emits it as
`IfBreak`, and does not emit `BreakParent`. Omitting the operand still pins.
Three constructs pass `false`: TOML `rules.array`, YAML `defs.flow_brackets`,
and Rust `defs.paren_open` only. CSS, Kotlin, JavaScript, and TypeScript stay
pinning. The orchestrator measured CSS's `;` trail at 18/30 either way.
Unpinning every Rust trail flattens struct definitions rustfmt 1.9.0 keeps
vertical, with or without the source comma, so only `paren_open` is opted in.
Unpinning Kotlin's `paren_list` collapses the source-broken list ktfmt keeps;
`collections.kt@100` stays an accepted divergence.

After retiring the reviews that now match: TOML 25/30 (`arrays.toml` at both
widths), YAML 14/32 (`flow_sequence.yaml` at both widths), Rust 25/36
(`generics.rs@100`). `yaml/normalisation.yaml` at both widths still diverges.
The comma hunk is gone. What remains is entry 9, the two comments indented
with the preceding list item, so those reviews were re-approved rather than
retired. They were first re-approved as also showing entry 4, on the claim
that linearity forbids deleting the explicit `?`. That was false: `drop`
deletes it, and `optional_tokens` permits it. Sol's review caught it. The YAML
package now drops `?` when `:` is present and the key is a single-line plain
scalar, so `? explicit` / `: value` prints prettier's `explicit: value`. Score
unchanged, because the comment hunks remain. A comment on the `?` itself now
refuses, through `drop`'s comment guard, where it used to format.

## 4. The reference rewrites the source, so the corpus cannot contain the case

**Status:** **decided — option 2, probe files** (Dave, 2026-08-17) · **Cost:**
measurement, not IR · **Languages:** YAML (five constructs), CSS (three), Go
(one), JavaScript (nine, inventoried), Python (dodged by flag)

**This is now the most-confirmed entry in the register, and it was confirmed by
languages that had no reason to agree.** Three of round 2's four builders hit it
independently, in two different languages, against the same reference. It is no
longer a YAML quirk.

This one is not a missing capability. It is a hole in **what the numbers mean**,
and it is the most important entry here.

The linearity invariant forbids a package from rewriting a token's text. Gate 3
enforces it, and `check_gate3.py` asserts the complementary rule: **the
reference formatter's own output must pass gate 3**, because a correct formatter
is the oracle. When a reference rewrites token text, those two rules collide and
the corpus loses:

- **Python** dodged it. black normalises quotes, so the manifest passes
  `--skip-string-normalization` — and says so, in the manifest, with the
  reasoning. Clean, because black has a flag.
- **CSS** cannot dodge it either. prettier rewrites `.5` to `0.5`, normalises
  hex-colour case, and changes quote style. Found at stage B, in a language
  picked as the round's _simplest_ — which is the strongest evidence here that
  this is structural rather than a property of hard languages.
- **YAML** cannot dodge it. Stage B enumerated prettier 3.9.6's unmatchable
  rewrites by experiment rather than by example:

  - quote delimiters and their escapes, chosen to minimise escaping, in values,
    keys, tagged and anchored values, and multiline quoted scalars — so
    `'hello'` → `"hello"` but also `"she said \"hi\""` → `'she said "hi"'`
  - block-scalar indentation reduced to the canonical parent-relative indent
  - block-scalar indicator order canonicalised: `|-2` → `|2-`
  - explicit mapping keys made implicit: `? key\n: value` → `key: value`
    (expressible since `drop`; the package matches it for a single-line
    plain key, entry 3)
  - terminal block-scalar whitespace and chomping layout normalised

  It does **not** respell numbers, booleans, nulls, tags, anchors, ordinary
  escapes, or plain-vs-quoted status — a useful negative result, since it bounds
  the exclusion rather than leaving it open-ended.

- **Go** widens the entry beyond token _text_. gofmt **sorts import specs**,
  which is a token **reordering**, and gate 3 correctly rejects sibling
  reordering under the same linearity contract. `imports.go` was written
  pre-sorted, so the behaviour is unmeasured for exactly the same reason. The
  entry is not "the reference rewrites token text" but "the reference rewrites
  the source in a way linearity forbids".

That was the correct call under the current rules and every builder reported it
plainly. But the consequence is that these agreement numbers are measured over
corpora chosen partly for being winnable. Every language whose reference does
something we forbid will quietly do the same.

### How much it removes, measured

YAML's stage B sampled real YAML from local checkouts — 745 files discovered, 303
unique by content, 227 parse-clean:

| Construct            | Files          |
| -------------------- | -------------- |
| single-quoted scalar | 16 (7.0%)      |
| block scalar         | 31 (13.7%)     |
| **either**           | **46 (20.3%)** |

At node level it is 84 of 10,543 scalar nodes, about 0.8%. The reviewer flags
this as a Kubernetes/Helm-heavy local sample rather than a global estimate,
which is the right caveat — but **roughly one file in five** is the number to
argue with, and it is the first real one this entry has had.

### The options, and what the reviewer recommends

1. **Accept it, and say so per language.** Each manifest names the constructs
   its reference rewrites and its corpus omits. Cheapest, and the omission at
   least stops being invisible.
2. **Let the corpus hold them as declared non-comparisons.** A manifest field
   marking files the reference is known to mangle; `check_gate3.py` exempts them
   from "the reference must pass", and the scorer counts them separately.
3. **Add a third sanctioned token policy.** Originally written here as "relax
   linearity — not seriously proposed". **Dave asked for it on 2026-08-17, and
   the framing was wrong, not the request.** See entry 14.

YAML's stage B argues for **option 2, refined**: one excluded construct per
dedicated probe file with a required reason, still counting for coverage,
idempotence, non-destruction and parity, but skipping the "reference passes gate
3" assertion, reported as a fifth count `excluded` alongside agreement /
accepted / stale / unreviewed, and **out of the agreement denominator**. Mixed
files that would hide otherwise comparable constructs are rejected.

Its argument against option 1 is the strong part: a manifest comment "neither
forces the omitted construct to exist nor quantifies the resulting measurement
hole". A comment decays; a probe file that must exist does not.

**Decision needed from Dave.** This is the one blocking round 2 — YAML's stage B
returned `rework`, and whether the reworked corpus carries non-comparison probes
changes what the builder is being asked to write.

**Partly decided, 2026-08-17.** Dave: _"I do want to rewrite quotes. You're
right that sorting of imports should be out of scope."_ That splits this entry
cleanly along the line Go's stage D drew:

- **Token-text rewrites** (quotes, and by the same machinery number spellings)
  become a capability to build — entry 14.
- **Token reordering** (gofmt's import sorting) stays out of scope permanently.
  It keeps its place here as a declared, measured omission.

Options 1 and 2 above are therefore still live, but for a smaller residue than
this entry was originally sized against.

## 5. Anonymous tokens are only compared when their parent has no named children

**Status:** partly closed, 2026-09-13 · **Cost:** gate change, not IR ·
**Languages:** YAML (reported), all (actual)

> **What changed.** `_generic` now compares anonymous tokens and untokenised
> gaps by default, and two manifest declarations — `optional_tokens` and
> `equivalent_tokens` — name the transformations a reference legitimately makes.
> Measured against the pre-fix gate over every reference output and every
> generated mutation: **1,395 mutants newly rejected** across eleven languages,
> and **ten verdict changes the other way, all of them a trailing `,` before a
> closing bracket in YAML flow collections** — which is the declaration working,
> not a regression.
>
> **What is still open, and it is the half this entry named first.** The
> declarations are keyed on **spelling alone**, and this entry asked for *named
> transformation classes* instead. The difference is measurable: `[1, 2]` vs
> `[1, , 2]` (js/ts array hole), `g!(a, b)` vs `g!(a,, b)` (rust macro arm) and
> `x = ",\n"` vs `x = "\n"` (python string content) are all accepted today. None
> is a regression — the gate accepted all three before it compared anonymous
> tokens at all — but a trailing-separator *class* would have closed them, and
> the spelling list cannot. See REVIEW.md, 2026-09-13.

Reported by YAML's builder, verified here. `_generic` recurses into **named**
children only, so an anonymous token is compared at all only when its parent has
no named children. prettier drops YAML's `...` document-end marker and gate 3
does not notice.

Measured, on the merged YAML grammar:

| Edit                         | Gate 3    |
| ---------------------------- | --------- |
| `...` document-end dropped   | **blind** |
| `---` document-start dropped | **blind** |
| flow trailing comma dropped  | **blind** |
| whole second document lost   | catches   |
| anchor `&x` dropped          | catches   |
| tag `!!str` dropped          | catches   |

The boundary is the interesting part, and it says this is **not simply a bug**:

- The trailing-comma row is blind **by design**. A formatter is allowed to add
  or drop one — that is the magic-trailing-comma policy every reference has —
  and `transparent_wrappers` exists for the same reason, because black inserts
  parentheses. Anonymous tokens are the formatter's to edit; that is the rule.
- The three "catches" rows are caught by the **named tree**, not by token
  comparison. Losing a document changes `stream`'s children; an anchor and a tag
  are themselves named nodes.
- What is left is a narrow tail: an anonymous token that is semantically
  meaningful, whose removal changes neither the named tree nor the parse. `---`
  and `...` are the first known members.

So a fix cannot be "compare all anonymous tokens" — that would reject the
trailing-comma and parenthesis behaviour the gate must tolerate.

### Stage B widened it, and proposed a better rule than a per-language list

A deletion sweep over all 42 YAML corpus files found clean, gate-equal loss of
the trailing commas (permitted), `...`, `---` in contexts that stay parseable,
and — new — the explicit-key `?` indicator. So the tail has four known members,
not two.

It also argued `...` is **not** cosmetic, which corrects the assumption above:
the YAML 1.2.2 specification defines it as the signal that a parser may resume
scanning for directives, so it can matter to a streaming consumer even when a
completed file loads identically. And the behaviour is **version-specific** —
prettier 3.6.2 drops the markers, 3.9.6 preserves them — which is its own small
lesson about pinning references.

The recommended shape avoids the per-language list this entry previously
expected: **compare anonymous tokens by default, and permit only named
transformation classes** — optional trailing separator, declared transparent
wrapper, explicit-key canonicalisation. That mirrors how the IR already
enumerates permitted mutations rather than enumerating forbidden tokens, and it
protects document markers by default instead of by remembering to list them.

It is the better design. It is also a real change to the gate's centre, and the
gate has now been wrong in both directions once each this round, so it deserves
its own slice rather than being folded into a language merge.

**Decide when:** as its own harness slice, before round 3. Round 2's languages
can merge without it — no package exists that would exploit the hole.

## 6. A group cannot fit itself while ignoring a trailing comment

**Status:** open · **Cost:** local · **Languages:** YAML, TOML (opposite
directions)

**Update (2026-10-15, `wt/fits-suffix`):** Dave chose the per-construct mode.
`["group", "ignore-suffix", …]` sets the flag; absent, the comment still
counts. The package header and format 4 were removed: once the mode is the
spelling, a header that ORs on for every group has no consumer, and it cannot
name a group that should still count the suffix. `decorate` emits the suffix
and its `BreakParent` after the group's doc, so that `BreakParent` does not
pin the group. `fits` was counting the suffix because it is still on the
printer stack. The comment in `doc.rs` about flushing a queued suffix beside
`BreakParent` is the print-time flush (entry 33), a different question.
`paren` and `autoparen` build their own groups and do not take the mode.
Effective agreement, with a resolved review counted as agreement:
YAML 12/32 → 14/32, Ruby 14/28 → 17/28, Rust 22/36 → 23/36. JavaScript
stays 15/28 (the final hunk of `comments.js@40` agrees; the file still
diverges on entry 9). TypeScript stays 15/32: no group there was the
deciding one. This entry stays open because the compound files still need
entries 9 and 10, and the default has to keep counting the comment for
black and taplo.

References disagree about whether a trailing comment counts toward the width a
group must fit in. When this entry was opened, the IR had no way to say either.

- **taplo** counts it: it will break a TOML collection to make room for the
  comment.
- **prettier** does not: it will not break a YAML collection to fit one, and
  simply overruns.

Both are defensible and both are observable. When this entry was opened, a
package could express neither choice: the group measured whatever it contained.
The shape that was asked for is a group-fit mode that excludes suffix trivia,
and the two references between them prove both modes are needed.

**YAML's stage D produced them: five of its twenty accepted divergences cite
this entry** (`comments@40`, `keys@40`, `nested@40`, `kitchen@40`, `tags@40`).
The reviewer's reason is the same each time and is worth quoting once: removing
the pair `group` fixes those scalar lines and regresses every broken flow
collection, so the package has a choice between two wrong answers and no way to
ask for the right one.

**Ruby is the third language, and the second in prettier's direction.**
syntax_tree never counts a trailing comment: `configure(…)` is exactly 80
characters, its comment takes the line to 108, and the formatter still refuses to
wrap it. Stage D attributed **eight of Ruby's fourteen divergent pairs** to this
entry — `collections@40`, `comments@40`, `normalisation@40`, `long_sequences@80`
and four more where it compounds with another cause. Ruby's report notes that
syntax_tree therefore *manufactures* overflow, which is reference behaviour and
not a package defect.

**Decide when:** the compound files, entries 9 and 10. The spelling is
decided: per-construct `ignore-suffix`, no package header. The measurement
is in `.ai/done-fits-suffix.md`.

## 7. A rule cannot tell a comment-forced break from a width-forced break

**Status:** open · **Cost:** contextual · **Languages:** CSS (**not** YAML — see
below)

prettier uses a **different** layout depending on _why_ the group broke: a break
forced by an interior comment is laid out differently from one forced by width.
A rule sees only that its group broke.

### This entry was wrong when written, and YAML disproved it

It was opened on YAML stage B's report and marked "needs stage-C confirmation".
Stage C, with an actual package to test against, refuted it:

> prettier's _broken_ flow layout is the same whether a comment or the width
> forced it; what differs is whether the collection breaks at all.

Stage D confirmed the refutation against prettier 3.9.6 directly. So YAML never
had this problem; stage B misread its own evidence.

The entry survives only because **CSS independently reported the same gap** at
its stage D, on separate evidence. Languages: CSS, and the count is one.

Worth keeping visible rather than quietly editing, because it is the register's
first false entry and it says something about how the register should be read: a
finding reported from _corpus_ observation is a hypothesis about the reference,
and only a package makes it a claim about the IR. That is exactly why "needs
stage-C confirmation" exists, and it earned its place on the first use.

**Scheme was considered for it and ruled out, 2026-08-23.** Its package hits
something adjacent — `srcsoft` double-breaking against the runtime's own comment
flush — and stage D ruled that this is earlier and narrower than break
provenance: not *why* the group broke, but whether a break is about to be
emitted for me. That is **entry 28**, not this one. Recorded here because the
temptation to bank it as the second language was real and the entry has already
been overcounted once.

**Decide when:** a second language genuinely hits it. One divergence in one
language does not buy an IR feature, and this entry has already been overcounted
once.

## 8. `fill` — pack as many items per line as fit

**Status:** **built** (2026-08-17), **CSS opted in** (2026-08-17), **`all`
unblocked JSON** (2026-08-17) · **Cost:** local, **+365 B gzip** `fill` runtime
then **+86 B gzip** `all`, **+133 B gzip** JSON package, **+17 B gzip** CSS
package on top of the earlier **+44 B** · **Languages:** CSS (measured), JSON
(measured, 6/6)

The IR breaks a group all-or-nothing: every separator breaks, or none does.
Neither reference does that. prettier packs short items onto a line and wraps to
the next, and it decides per line rather than per group.

**XML is a third language and it uses `fill` without asking for anything.**
`@prettier/plugin-xml` packs the doctype's external ID — both literals on the
`PUBLIC` line at width 80, all three lines at 40 — and a `group` gets one of the
two widths wrong whichever way it is written. The whole rule is
`["indent", ["fill", "*", ["line"]]]`, and the `*` is the interesting part: the
`PUBLIC` keyword has to be a fill **item** rather than a fixed prefix, because
the first break falls after it at 40 and not at 80. Third language, third
construct shape, no extension needed.

**`fill` does not reserve the separator `trail` adds afterwards.** Found by
TypeScript's stage D on `sequences.ts@40`: `fill` decides whether the next item
fits using the item's own width, and `trail` then appends a comma that `fill`
never budgeted for, so the last item on a line can overrun by exactly one
character. It is a small, precise interaction between two built opcodes rather
than a limit of either, and it is why that file stayed divergent after the `@80`
case was recovered.

**This is the best-evidenced request in the register, and the cheapest.** It was
asked for by CSS's stage-C builder, corroborated independently against JSON
before any reviewer saw it, and then costed at CSS's stage D.

JSON's only outstanding file exposes two gaps, and the combined diff gets both
directions wrong at once:

```
ours                                   prettier
"matrix": [[1,2,3],[4,5,6],[7,8,9]]    "matrix": [
                                         [1, 2, 3],
                                         [4, 5, 6],
                                         [7, 8, 9]
                                       ]
"long_flat_array": [                   "long_flat_array": [
  100,                                   100, 200, 300, 400, 500, 600,
  200,                                   700, 800, 900, 1000, 1100, 1200
  ... one per line ...                 ]
]
```

Implementation corrected the diagnosis: these are two prettier behaviours, not
one. `fill` accounts for packing the numeric literals in `long_flat_array`.
`matrix` is the separately deferred static test from `docs/roadmap.md` pile A:
all of an array's children are arrays or objects. It needs an all-child-kind
predicate and an always-broken package branch, not a different fill algorithm.
That predicate is also required to opt JSON into fill safely: prettier does not
fill a mixed scalar array after its first overlong string. Applying fill to all
arrays fixed `long_flat_array` at both widths but regressed `scalars.json` at
both, moving JSON from **4/6 to 2/6**. The experiment was reverted.

Stage D's costing, which is what makes this decidable:

| Question                        | Answer                                               |
| ------------------------------- | ---------------------------------------------------- |
| Same construct in CSS and JSON? | Yes for per-line packing; `matrix` is a second shape |
| Divergences it contributes to   | **13 of 21** (CSS, stage-D estimate)                 |
| Divergences it fully resolves   | **9 of 21** estimated; **7 of 19** measured          |
| Cost on this register's scale   | **local**                                            |
| Effect on merged packages       | CSS 11/30 → 18/30; JSON 4/6 → 6/6 once `all` landed  |

Local is the important word. It needs a new Doc node and one printer case using
the width state the runtime already carries: no sibling measurement, no second
pass, no ancestor state. Wadler/Oppen has a fill combinator already, so this is
a known quantity rather than a research problem — the exact opposite of entry 1,
which is global and was just proved to have no cheap partial.

Checked against the other merged languages before recording this, so the
two-language count is not inflated: python's four divergences are
operator-precedence breaking, a different gap, and TOML's seven are entries 1, 2
and 3.

The shipped shape is `["fill", sel, sep]`, deliberately parallel to `each`. The
evaluator already has exactly the information needed to build alternating
content and separator Docs, and the printer makes the three ordinary Wadler fill
choices per line. Hard breaks and `BreakParent` propagate through it, and both
runtimes retain scalar-value width counting.

### CSS measured it, and the 9/21 estimate was optimistic

CSS is the language that asked for `fill` and where stage D costed it. The
package now uses it in two places, both behind predicates the IR already had:

- Comma-separated declaration values that contain a `string_value`
  (`font-family`).
- Space-separated declaration values that contain a `call_expression`, hanging
  after the colon (`1px solid color-mix(...)`).

Agreement moved **11/30 → 18/30** (7→10 at @80, 4→8 at @40). **7 of the 19**
accepted divergences resolved: `nested@80`, `nesting@80`, `nesting@40`,
`normalisation@40`, `values@80`, `values@40`, `custom_properties@40`. No
previously-agreeing file moved. The CSS package grew 1,194 → 1,238 B gzip.

The stage-D "fully resolves 9 of 21" figure counted two constructs `fill` cannot
actually match:

- **`calc` both widths.** Hanging fill packs the first two `minmax()` calls and
  wraps the third _flat_. prettier starts the third _broken_ on the current line
  (`minmax(` then the args). The printer decides from the next item's flat form,
  so it will not open a group-valued item in broken mode on the remaining width.
- **`custom_properties@80`.** prettier fills comma-groups (`0 1px 2px rgba(...)`
  as one item). Our items are named CST children, so filling the list packs past
  the last comma and explodes the last `rgba()`.

Those are why 9/21 became 7/19, not a package that refused to try. Applying
`fill` to every comma list — the JSON-shaped opt-in — fixed `font-family` and
spoiled `box-shadow` / `transition` in the same file, leaving `values.css`
divergent and making `custom_properties` and `kitchen` worse. The
`string_value == 0` guard was the existing-predicate way around that wall.
`["all", "named", ["property_name", "string_value", "plain_value", "important"]]`
replaced it: declaration has no value field, so `all named` has to list
`property_name` and `important` or the predicate never fires. No corpus file
moved (still 18/30). An unquoted-only family list now takes the branch; the
corpus does not contain one.

JSON used the same predicate to opt in. `all named [number]` selects fill for
`long_flat_array` without regressing mixed `scalars.json`.
`all named [array, object]` plus a `count == 1` fallback explodes `matrix` on
this corpus (prettier also wants "parent is not an array", which is ancestor
context and was not built). Agreement **4/6 → 6/6**; both `nested.json` reviews
retired.

## 9. Comment placement cannot see the surrounding syntax

**Haskell is the second language, 2026-08-23**, which is this entry's own stated
trigger. The record-comment hunk in `comments.hs` is exactly it: an own-line
comment inside a record is bound to the following field by runtime attachment
before any rule runs, so no package expression can place it. Unlike TOML's
instance — which this entry correctly reassigns to entry 1 — Haskell's has
nothing to do with rendered widths, so it is this entry and not that one.


**Status:** open, **promoted** · **Cost:** contextual · **Languages:** CSS,
YAML, Go — and TOML retrospectively

**Three languages have now needed a runtime change to comment attachment, and a
reviewer has identified the shared root cause.** That makes this the
best-corroborated entry after alignment, and unlike alignment it has never been
costed.

The symptoms looked unrelated, which is why it took three:

| Language | Symptom                                                                                                        | Fix               |
| -------- | -------------------------------------------------------------------------------------------------------------- | ----------------- |
| TOML     | a comment absorbed the closing `]`, producing invalid source                                                   | stage E, +242 B   |
| CSS      | comments escaped a descend node with no named host                                                             | `51ea32e`, +149 B |
| Go       | `statement_list`'s range swallows the trailing newline, so an own-line comment before `}` attached as a suffix | `93338c9`, +180 B |

Go's stage D named the common cause: **runtime-owned comment attachment depends
on grammar-shaped node ranges.** Comments are trivia the runtime places, and
where it places them is decided by byte ranges each grammar draws differently.
So every new grammar is a fresh chance to place one wrongly, and the failure is
found by a corpus rather than by a rule.

That reframes 571 B of runtime growth: it is not three bug fixes, it is one
architectural gap paid for three times. A fourth language should be expected to
pay it again.

The original CSS observation — that a rule cannot say which neighbour a comment
belongs to, because prettier decides from surrounding syntax — is the same gap
seen from the package side rather than the runtime side.

**Decide when:** before round 3. Three languages and 571 B is past the point
where "fix it again next time" is the cheaper option, and Markdown in round 4 is
a comment-dense language whose whole premise is nesting other grammars.

Comments are runtime-owned trivia. A rule cannot say which neighbour a comment
belongs to, and prettier decides that from the syntax around it: an own-line
comment inside a call is glued to the **following** argument, and a comment in a
selector list pins the list's layout. Our suffix comments flush at the next
newline instead, so `.lead /* after */ {` becomes `.lead { /* after */`.

Raised at CSS stage B as a candidate and **confirmed at stage D with a package
to test it against**.

Stage D was explicit that this is **not** entry 1, and the distinction is worth
keeping: this needs attachment and flush context around adjacent syntax, while
entry 1 needs _rendered widths_ and a second pass. They look alike because both
are "the rule cannot see its siblings", and filing them together would hide that
one is contextual and the other global.

**Decide when:** a second language hits it. TOML's comment divergences are entry
1, not this.

### A leaf that swallows its own newline misplaces the next comment

Found by FINDINGS 30's stage D, 2026-08-23. Suffix-versus-own-line is decided by
`share_line` in `attach.rs`, which measures from the previous item's **last
child's** `end` — a repair made for tree-sitter-go's `statement_list`. A *leaf*
has no last child, so it falls back to `node.end`, and a leaf whose range
includes its own line ending therefore looks adjacent to whatever follows:

```
source   a
         # c
output   a
          # c        a stray leading space, not a suffix
```

**Corrected 2026-09-20, against `.ai/done-share-line.md`**, which investigated
the proposed fix and stopped without changing either runtime. Three things in
the original entry were wrong, and the third is the one that matters:

- **The output was `a # c`.** It is `a\n # c\n` — a stray leading space from
  the default one-column comment gap, not a suffix. `a # c` is reproducible
  only from a hand-authored leaf whose `text` is `"a"` while its range still
  ends at 2, and that text/range pair is not a shape `gen_trees.py` produces.
  The Python package emits two spaces, because it declares `comment_gap: 2`.
- **Measuring from `content_end` does not fix it.** Attachment correctly flips
  from suffix to own-line, but the leaf has already emitted its swallowed
  newline and the own-line comment then emits its own hard break, so both
  runtimes produce `a\n\n# c\n` — an invented blank line in place of a stray
  space. Correct output is `a\n# c\n` and the boundary change does not reach
  it. A complete repair has to settle ownership between a line terminator
  emitted by leaf content and the structural break before an own-line comment.
- **"It can only ever flip a false suffix to an own-line comment" is false**,
  and so is the safety argument built on it. `content_end(parent)` can exceed
  the last child's end whenever source belonging to an interior node is not
  represented by its children, and then the measured range *narrows*. Live in
  a shipped grammar, not a synthetic tree: with pinned
  `tree-sitter-toml==0.7.0`, `x = """a\nb""" # c` gives a `pair` whose
  `string` child spans the whole literal but has only the opening `"""` as a
  child. Today's boundary counts the literal's internal newline and both
  runtimes put `# c` on its own line, wrongly; the unified boundary renders it
  as a suffix, correctly. The own-line-to-suffix direction is real, and there
  it is the right answer.

So the general argument is not monotonicity. It is that **attachment must
measure from the previous node's own content boundary, and the last-child
heuristic can be wrong on either side of it.** A corpus scan over every frozen
tree with each shipped package's comment kinds found `content_end(previous
item)` equal to the current boundary at every actual attachment — which
explains the zero-file corpus delta, and is also why neither edge case is
covered by anything we run. The Go `statement_list` case that motivated the
last-child heuristic is unchanged under unification.

The slice is therefore still **open**, and larger than a boundary substitution.
Recorded here rather than under 30 because it is comment *placement*, which is
this entry's subject.

## 10. A rule cannot vary by where its node appears

**Status:** open · **Cost:** contextual · **Languages:** CSS, Go, YAML

Dispatch is on `node.type` alone. CSS needs `binary_query` formatted one way
under `@media` and another under `@supports` — the same node kind, different
parent, different correct layout. Stage D disproved the obvious workarounds:
wrapping `binary_query` globally fixes `@supports` and breaks `@media`.

Stage D was again explicit that this is **not** entry 2. Entry 2 is inheriting
an ancestor's _break decision_ at layout time; this is selecting a _different
rule_ by call site, which is a dispatch question and could be answered without
any layout-time context at all.

This is also the entry the roster predicted. `LANGUAGES.md` flags Scheme as "the
sharpest possible test" of node-type dispatch, because a Lisp's layout is driven
by the head of a form rather than the node kind. CSS has arrived at a milder
version of the same problem three rounds early, which is useful: it means the
question can be settled before a language exists that cannot work around it.

**Two more languages hit it in round 2, so the "two languages" bar is already
passed — three times over.** Go's stage D reassigned mixed-precedence spacing,
index-expression tightness and conditional-parenthesis handling here (the
builder had filed them under entry 2). YAML hit it hardest: **eight of its
twenty accepted divergences cite this entry**, because tree-sitter-yaml wraps
every value in a `flow_node`/`block_node` and a `pair` rule therefore cannot see
what kind of value it holds.

YAML also shipped **the first partial answer, and it is worth reading as a
warning**: a `child-count` predicate (LEDGER row 10, +58 B) that tallies a
selector's children one level down, so
`when (child-count f:value t:block_scalar 1)` can peer through the wrapper. It
works, it is cheap, and it composes with the existing `count` family — but it is
a one-level, count-only special case standing in for a dispatch question. The
risk is obvious: each language adds its own one-level peephole, and by round 5
there are six of them and still no answer for Scheme, where layout is driven by
the head of a form at arbitrary depth.

**Decide when: before round 3 launches.** This was previously "before Scheme
(round 5)". Three languages, eight accepted divergences and one shipped
workaround have moved it up.

## 10b. `drop` deletes the right token and the wrong one, for want of a parent

**Recorded 2026-08-23 under entry 10**, because it is entry 10's shape rather
than a limit of `drop`.

TypeScript's `normalisation.ts` wants prettier's deletion of a redundant
`((1 + 2))`. `drop` reaches it: the parens are declared punctuation, they carry
no comment, so both of `drop`'s guards pass and the token is deleted. **It also
deletes the parentheses around an `if` condition**, which are required, because
`parenthesized_expression` has one rule and that rule cannot see whether its
parent is an expression or an `if`.

So the capability is right and the dispatch is wrong, which is entry 10 exactly:
*a rule cannot vary by where its node appears*. It is worth recording here rather
than against `drop`, because the tempting fix — a narrower `drop` — would be
solving the wrong problem, and because it is the first case where entry 10's
absence would cause **destruction** rather than a layout miss. `drop` is the one
opcode that deletes, and a package that cannot tell a redundant paren from a
required one must not delete either.

## 11. Two smaller CSS findings, recorded but not yet argued

**Status:** open · **Cost:** unknown · **Languages:** CSS, Python, JavaScript
(first bullet); CSS (second)

Both from CSS stage D, both real, neither yet costed. They are kept together
because each is currently a single divergence in a single language, which is
below this register's bar for its own entry:

- **Anonymous heterogeneous-chain grouping.** Moving the selector group outward
  fixes `selectors.css@40` but forces breaks inside multi-selector lists, and
  the grammar supplies no fields for the existing `flatten` to work with.
- **Source-break-sensitive layout.** `grid-template-areas` needs to know where
  the author put newlines — its interior layout is meaningful — and no rule can
  reach preserved source breaks.

The second is a close relative of the block-scalar problem in entry 4: content
whose layout is data. If a third language wants it, it should probably become
one entry about **layout-as-content** rather than two per-language ones.

**The first bullet is no longer a single sighting, and should be split out.**
Reviewing the stage-0 python baseline found `chains.py@60` to be exactly it:
black treats `a.b().c().d()` as one flat chain that breaks at every dot, and the
chain is left-nested _alternating_ `attribute` and `call` nodes, so `flatten` --
which requires same-type, same-tightness -- cannot collect it. `DESIGN.md`
already names "method chains at the dots" as a known limit, which means this was
understood before the register existed and simply never got an entry.
JavaScript's stage A reports prettier doing the same thing, making three
languages.

So this is a **heterogeneous-chain `flatten`**: the existing opcode generalised
from "same type, same tightness" to a declared alternating spine. Probably
local, since `flatten` already walks a left-nested spine and the change is to
what it accepts rather than to when it runs -- but nobody has costed it.

The second bullet (source-break-sensitive layout for `grid-template-areas`) is
still a single CSS sighting, though Go's `srcline` work is a close relative.

**Decide when:** the first bullet now -- three languages and a `DESIGN.md`
acknowledgement is well past this register's bar, and it should get its own
entry number the next time this file is edited. The second when a second
language hits it.

## 12. Semantic content can live in the whitespace _between_ two nodes

**Status:** open · **Cost:** gate change, per-language · **Languages:** YAML

**This is the most serious entry in the register, because it is the only one
where the gate reported success while the formatter destroyed data.**

Formatting `block_scalars.yaml` at width 80 changes the loaded value:

```
key 'keep':  before 'keep blanks\n\n\n'
             after  'keep blanks\n\n'
```

`|+` is YAML's _keep_ chomping indicator — every trailing newline is part of the
scalar's value. Gate 3 reported 32/32 non-destruction anyway. Found by YAML's
stage-D reviewer with a real YAML loader; confirmed here on the real corpus
artefact, and then located exactly:

```
block_mapping_pair   [0,22)  'keep: |+\n  keep blanks'
  block_scalar       [6,22)  '|+\n  keep blanks'      <- node ends here
block_mapping_pair   [25,32) 'next: 1'
gap between pairs:           '\n\n\n'
```

The bytes carrying the value are **not inside the `block_scalar` node**. They
are a whitespace-only gap between two sibling pairs, and the generic default
drops whitespace-only gaps as layout — which is correct in every other language
and for every other YAML construct.

So this is **not** the same as the closed entry below. That one was untokenised
source _inside_ a node's range, and was fixable generically. This is outside
every node's range and is genuinely whitespace; no amount of care in the generic
default can distinguish it from indentation without knowing what `|+` means.

### What it costs the gate's promise

Gate 3 is the guarantee that a package cannot corrupt source. That guarantee now
has a stated exception: **it holds only where meaning lives inside node
ranges.** Every language should be asked whether it has such a construct, and
the honest answer for most is no — but nobody was asking, and YAML found it by
losing data rather than by anyone checking.

### The fix, and the rule it establishes

A per-language `gate3` override, composed as **`default AND extra`** rather than
as a replacement oracle.

That composition rule is the durable lesson. Two overrides have been tried and
removed — `tomllib` for TOML and `ast.dump` for python — and both were _weaker_
than the default, because both were **replacements**: data-model loaders that
collapse exactly the spelling distinctions a formatter must preserve. An
override built as "the default, and additionally X" **cannot** be weaker, by
construction, which is a much better guarantee than an adversarial run that
merely fails to find a counter-example.

So the corpus brief's advice should sharpen from "expect to stay at `default`"
to: _if you need an override, extend the default rather than replace it._

**Decide when:** YAML's stage E, which is building exactly this. The register
entry stays open until some language other than YAML is asked the question and
answers it.

**Stage E shipped it, and it holds.** `gate3 = "yaml"` is
`(generic_signature(text), chomp_evidence)`. The pre-fix verification is the
part worth keeping: the generic gate accepted the old, data-destroying output
(`True`); the override rejected it (`False`, "keep-chomping trailing newline run
differs"). The gate checker then found 524 useful mutations, 0 blind spots and 0
generic/override disagreements. The composition rule did its job — the override
could not be weaker, and it demonstrably caught the one case the default missed.

The runtime side cost +341 B (LEDGER row 9): `blank` gained a third operand
naming the leaf spellings after which the source gap is semantic, plus an EOF
escape from trailing-newline normalisation. **The first shape of that bypass was
over-broad** and the reviewer narrowed it (LEDGER row 11) — it searched the
whole preceding subtree for the declaring leaf, so a `|+` buried anywhere inside
an item uncapped the blank run after that item. The rightmost-spine test is both
correct and smaller. Worth recording as a general shape: _a predicate about "the
gap after X" must ask whether X **ends** the thing the gap follows, not whether
X appears in it._

**Go was the first asked, and answered no**, which is the outcome to expect from
most languages: semicolon insertion changes the reparse structure so gate 3
catches it, and a raw string literal's interior sits inside a protected CST node
and is emitted verbatim. A negative from a language that plausibly could have
had one is worth recording — it is what stops this entry becoming a vague fear.

## 13. A package cannot delete a token the reference deletes

**Status:** **decided — parked** (Dave, 2026-08-21). Opcode built 2026-08-20 and
correct; the gate-3 skeleton rework is **not** being done for it. · **Cost:**
local (+317 B runtime) · **Languages:** Go, Rust

The "used by no package" half of that status was true when written and is not
now: `drop` is used by `packages/haskell.json` and `packages/ruby.json`
(corrected 2026-08-29). What stays parked is `leading_pipes.rs` — `drop` deletes
the leading `|` and the bytes then match rustfmt, but gate 3 rejects the `| _`
arm, because an `or_pattern` holding only anonymous tokens cannot be declared
transparent. Ledger reasons still citing this entry as "no opcode can express
the deletion" are stale on the cause; see `harness/reason_rot.py`.

gofmt removes redundant parentheses and statement semicolons. Gate 3 permits it
— the reparse is unchanged and the tokens are anonymous — but **no opcode can
express the deletion.** A rule either emits a token or refuses at the cursor;
there is no declared consume-without-emit.

Found at Go's stage D. It is the mirror image of the linearity invariant: the
formatter may not _invent_ token text, and everyone has internalised that, but
nothing said it may not _drop_ a token the grammar marks as removable — and the
IR happens not to let it.

Worth separating from entry 4, which it superficially resembles. Entry 4 is
about rewrites we have decided a package may **never** perform, so the corpus
omits them. This is a rewrite a package **may** perform — gate 3 says so — and
simply cannot. The first is a measurement decision; this is a missing opcode.

Cheap, if it is wanted: a `drop` that advances the cursor past a named token
without emitting. The risk is obvious and is why it needs deciding rather than
just building — an opcode that deletes source is one typo away from destroying
it, and its only protection would be gate 3, which this round has caught out
three times.

**Decide when:** a second language wants it. Go can live without it; the
divergences it causes are a small part of the 10.

**The trigger fired (Rust, 2026-08-20).** rustfmt deletes the redundant leading
`|` in a match pattern. Rust's corpus carries a dedicated `leading_pipes.rs`
that is **declared incomparable for this reason alone** — the stage-B brief's
preferred handling, and a sharper signal than a divergence would have been,
because the language had to give up measuring the construct at all. Two
languages now want `drop`, which is the condition this entry set for deciding.

### Built. It works, and Ruby is the caller it was waiting for.

**2026-08-23.** `drop` was built for rustfmt's leading `|`, which is parked, and
this section said for three rounds that nothing used it. Ruby uses it:
`x = 1; y = 2; z = 3` becomes three statements only because the package can drop
the `;` its grammar leaves between them, and `normalisation.rb` matches the
reference at both widths on that basis. The parking argument was "no caller
worth the bytes"; there is now a caller, in a merged language, and entry 26
proposes a second from the opposite direction.

### The original note, for the record


`["drop", "|"]` consumes a token without emitting it. Absent is fine — a package
says "drop this if it is here". Two refusals guard it, because this entry said
gate 3 would be its only protection and gate 3 has been caught out three times:
the token must be **declared punctuation** in the package's `tokens` (dropping a
named node would delete meaning, not spelling), and it must **carry no comment**,
since a dropped token takes its trivia with it. Six unit tests, three per
runtime.

Applied to Rust's `or_pattern`, `leading_pipes.rs` becomes **byte-identical to
rustfmt at both widths, in both runtimes**. Then gate 3 rejected it, and the
rejection is correct and instructive:

```
FAIL rust__leading_pipes@100: … match_pattern:
     leaf text (('or_pattern', ('|', '_')),) became ('_',)
```

Two of the three arms can be declared away: `or_pattern` joins
`transparent_wrappers`, which is sound because the elision fires only on a
wrapper with **exactly one named child**, so `1 | 2` keeps both alternatives and
a formatter that deleted one is still caught. The third arm, `| _`, cannot. Its
`or_pattern` holds *only anonymous tokens*, and the wrapper rule is defined over
named children. Worse, eliding it changes which branch the **parent** takes:
`match_pattern` skeletons differently depending on whether it has any named
child at all, so the reference and our output take different paths through the
same function.

That is not a missing declaration. It is entry 5's blind spot seen from the
other side — the skeleton's two-branch design — and widening it to admit this
case would weaken the only thing standing between `drop` and corrupted source.
The opcode is therefore built and **not used by any package**.

Go cannot use it yet either, for an unrelated reason: `normalisation.go@80` is
the file that wanted consume-without-emit, and its stage-D review says the same
file also needs parent-position-sensitive formatting (entry 10). One capability
short in each language, and they are different capabilities.

**So the bill is +317 B of runtime for zero agreement, in a 25,600 B budget with
552 B left.** By `house-style.md`'s own argument that is a bad trade today. It
is kept rather than reverted because both blockers are named and neither is
`drop`'s fault.

**Decided 2026-08-21: parked.** Neither of the two options that would give the
opcode a caller is being taken — not the gate-3 skeleton rework, and not
entry 10 for Go. The code stays built, tested and unused until one of those
happens for its own reasons, and this entry stays open as the place that will
record it.

The reason to prefer parking over reverting is that the expensive part of this
entry was never the 317 B; it was **finding out that gate 3's two-branch
skeleton is what blocks the deletion**, which cost a full build to learn. That
result is written down here whether the code ships or not, but a package that
wants `drop` later gets a working opcode rather than an archaeology exercise.
The standing cost is bytes, and bytes are the one thing a revert can recover at
any time — `6a357bd` is a single-commit revert with no dependents, so parking
forecloses nothing.

## 14. A third sanctioned token policy, for respelling

**Status:** **decided — build it** (Dave, 2026-08-17) · **Cost:** contextual,
plus a narrow gate change · **Languages:** JavaScript, YAML, CSS, Python, TOML,
Markdown

Dave: _"I do want to rewrite quotes."_ This entry exists because the register
had that filed under "relax linearity — not seriously proposed", and **that
framing was wrong.**

### Linearity was never "do not touch tokens"

`DESIGN.md` states it as: a rule's consumed children must be a disjoint, ordered
partition, and **token mutation is allowed only through enumerated policies**.
There are already two, and both mutate tokens:

- `trail` adds a separator the source did not have.
- `autoparen` adds parentheses the source did not have.

So respelling is a **third enumerated policy**, not a broken invariant. The
architecture already has the shape; what it lacks is the third entry in the
list. That is a much smaller claim than the one this register was making, and it
is why the request is reasonable.

`DESIGN.md`'s stated reason for declining still stands as the thing to answer,
not to dismiss: _"a formatter that can rewrite a token can corrupt one."_ The
protection has to be real, and it has to be gate 3.

### What it costs, from JavaScript's stage-A inventory

JavaScript's stage A established each rewrite by experiment. The column that
matters is whether the generic gate already accepts it:

| Rewrite                                    | gate 3      | What is missing              |
| ------------------------------------------ | ----------- | ---------------------------- |
| `'hello'` → `"hello"`, fragment unchanged  | **accepts** | only the opcode              |
| `{ 'hyphen-key': 1 }` → `{ "hyphen-key" }` | **accepts** | only the opcode              |
| `'it\'s'` → `"it's"` (re-escaping)         | **rejects** | opcode **and** a gate change |
| `''` → `""` (empty string)                 | **rejects** | opcode **and** a gate change |
| `0xFF`→`0xff`, `.5`→`0.5`, `1E10`→`1e10`   | **rejects** | opcode **and** a gate change |

Two useful consequences fall out of that table:

- **The simple quote swap needs no gate work at all in JavaScript**, because
  tree-sitter-javascript represents both quote styles as one `string` node with
  an anonymous quote token. The blocker there is purely the missing opcode.
- **Re-escaping is the hard half.** prettier picks the quote that minimises
  escaping, which means counting occurrences and re-escaping the body — and that
  is _logic_, not data. A data-only package cannot carry it. It has to live in
  the runtime, per language family, which is the real cost and the reason this
  is `contextual` rather than `local`.

Number canonicalisation is the same machinery pointed at a different token, and
should be built with it rather than as a second entry later.

**Markdown is the sixth caller, and it is a gate-3-accepts row.** `list_markers.md`
is excluded from Markdown's denominator for exactly this opcode. Verified against
live prettier 3.9.6:

```
* star item        →     - star item
+ plus item        →     * plus item
```

Note the second mapping: `+` becomes `*`, **not** `-`. Prettier alternates the
marker so that two adjacent bullet lists stay two lists — give both `-` and
CommonMark merges them into one. So the respelling is not a fixed token→token
table even here; it depends on the preceding sibling list's chosen marker. The
exclusion is right, but the reason recorded in `harness/languages/markdown.toml`
said "both become `-`" until 2026-08-24 and was wrong.

### The gate change, and why it must not be a loader

For the rejecting rows, gate 3 has to compare a **decoded value** rather than a
spelling — and that is exactly the shape that was tried twice and removed
(`tomllib` for TOML, `ast.dump` for python), because a data-model loader
collapses every spelling distinction at once and is therefore _weaker_.

The composition rule from entry 12 is the guard: an override must be
`(default_signature, extra)` and so cannot be weaker. Respelling breaks that
rule by construction — it is a deliberate _weakening_, for one declared class of
token. So it must be scoped the narrow way round:

> the generic default still compares token text exactly, **except** for node
> kinds a manifest explicitly declares respellable, where it compares the
> decoded value.

Narrow, declared per language, and auditable by reading one manifest field. Not
a loader, and not a blanket relaxation.

### What is explicitly out of scope

Dave, same message: _"You're right that sorting of imports should be out of
scope."_ **Token reordering stays forbidden permanently.** gofmt's import
sorting keeps its place in entry 4 as a declared, measured omission. The line is
now: a policy may respell a token in place; nothing may move one.

**Sequence:** after `fill` (entry 8), which is cheaper and unblocks JSON
completely. Land it before round 3 reaches stage C, so its packages are written
against the final policy list rather than retrofitted.

## 15. The IR commits to one layout per group; the references choose among candidates

**Status:** open; (a) measured and parked 2026-10-15 · **Cost:** local for the
verified case, contextual in general
· **Languages:** Python (2 divergences)

A Wadler group has exactly two states: flat if it fits, broken if it does not.
`fits` is asked once, about the flat form. **The references do not work that
way** — they generate candidate layouts and pick one, which lets them decline a
break that would not help, and prefer one break site over another.

Found while reviewing the stage-0 python baseline, which nobody had ever
classified. Two faces, both verified against committed reference output.

### (a) Do not break if breaking does not help

black wraps a too-long assignment RHS in parentheses **only when the wrapped
form actually fits**. Measured on `strings.py`, all six data points agreeing:

| line          | flat | wrapped @ indent 4 | black @88 | black @60 |
| ------------- | ---- | ------------------ | --------- | --------- |
| `long_string` | 95   | 85                 | **wraps** | leaves it |
| `formatted`   | 82   | 74                 | flat fits | leaves it |
| `astral`      | 74   | 69                 | flat fits | leaves it |

At 88 the wrap buys something (85 ≤ 88) so black takes it. At 60 nothing fits
either way, so black leaves the line long rather than adding parentheses that do
not help. Our `autoparen` cannot express that: its `IfBreak` fires whenever the
flat form misses, regardless of whether the broken form lands.

**This was verified by experiment, not inferred.** Adding `string` to python's
`optional_parens` fixes `strings.py@88` exactly as predicted — and breaks
`strings.py@60` exactly as predicted, wrapping all three lines in parentheses
that still overflow. Net agreement unchanged at 20/24: one divergence traded for
another. The experiment was reverted.

### (b) Prefer one break site over another

`kitchen.py@60`, where **both** layouts fit and black picks the other one:

```
black                              ours
if on_error is None or not on_error(   if (
    record, error                          on_error is None
):                                         or not on_error(record, error)
                                       ):
```

black splits the trailing call bracket in preference to splitting the top-level
boolean operator. Ours breaks the outermost group first, which is what
Wadler/Oppen does. This is a _preference order over candidates_, not a fit
question — which is why it belongs with (a) rather than being its own entry.

### What it would take

For (a) specifically, the change is small and local: a group mode that breaks
only if the broken form fits, otherwise stays flat. The runtime already computes
both measurements; it simply never compares them.

The general form — prettier's `conditionalGroup`, a list of candidate layouts
tried in order — is **contextual**, because it means laying out a candidate,
measuring it, and discarding it. That is speculative work the single-pass
printer does not do today.

**Do not build the general form to fix (a).** The verified case needs one
comparison; the general case is a different and much larger decision that only
(b) argues for, and (b) is one divergence in one language.

**Decide when:** (a) with `fill` (entry 8), which touches the same fit
machinery. (b) when a second language wants it.

**Measured and parked (2026-10-15).** (a) was built as a group mode on
`wt/group-overflow` (`7ae3f74`), enabled for Python strings only. It moves
`python/strings.py@88` to agreement and nothing else in either runtime, at
+1,641 B gzip of runtime. That would take TypeScript over its 25,600 B soft
budget. Dave chose to park it: the branch is kept unmerged. Reopen when a
second file or language needs "wrap only if the wrapped form fits". Entry 9's
comment placement is the likeliest trigger, because once it is fixed
`comment_fill.ts` would also depend on this. The JavaScript and TypeScript
files once listed here are (b), which this mode cannot fix.

## 16. Nothing discovers a case the corpus does not already contain

**Status:** open, **methodological** · **Cost:** one ledger verdict, plus
per-language probe corpora · **Languages:** Go found it; the lesson is not
language-specific

This one is about **this register's own evidence**, so it outranks most of what
is above it.

### The model this exercise is actually running

Dave's statement of it (2026-08-17), which the harness already implements more
of than it looked:

> _"a series of real snippets that (1) show the formatter working as expected,
> (2) show aspects that differ from the canonical formatter — (a) in a way that
> we want it to differ, (b) in a way we've accepted as a complexity tradeoff,
> although we wish it would be better. Every time we change the base model we
> run the tests again. If any snapshot for 1 or 2a changes, that is a bug. If a
> 2b snapshot changes, we analyse critically to see if it has made things
> worse."_

The corpus **is** that snapshot set, and the review ledger **is** the
classification. The snapshot property is already exact: a record's
`hash = sha256(our_output + reference_output)`, so any change to either side
marks it `stale`, and `stale > 0` fails the scorer
([`harness/score.py:127`](../../harness/score.py)). Nothing silently drifts.

The mapping, and where it is short:

| Dave's class                        | how the harness records it           | state          |
| ----------------------------------- | ------------------------------------ | -------------- |
| **1** — works as expected           | agrees with the reference; no record | complete       |
| **2a** — we differ, and we're right | `reference-quirk`                    | **incomplete** |
| **2b** — accepted tradeoff          | `design-limit`, `package-bug`        | complete       |

**Class 2a has only half a verdict.** `reference-quirk` says _the reference is
being arbitrary_. It has nowhere to put the other and more common 2a claim: _the
reference is defensible and we chose differently anyway, for readability or
cross-language consistency._ Stage D's own brief asks reviewers to judge exactly
that — "does the difference improve readability or cross-language consistency
enough to justify a house rule" — and then offers no verdict named for the
answer.

The gap is about to bind. Alignment is in **because it reads better**, not
because gofmt does it (`LEDGER.md`, 2026-08-17). The moment it is turned on for
a language whose reference does not align, every affected file is a deliberate
2a divergence, and today it would have to be filed as a `design-limit` (wrong —
nothing failed) or a `reference-quirk` (wrong — prettier is not being
arbitrary).

**The fix is one verdict: `house-rule`.** Add it to `review_formatter.py`'s
`--verdict` choices and to the stage-D brief. It costs nothing at runtime and it
is the difference between a register that records _what we cannot do_ and one
that also records _what we chose_.

A second, smaller gap: **staleness is uniform across all three classes.** A 2a
snapshot changing is a bug; a 2b snapshot changing wants judgement. Both produce
the same `stale` count and the same re-approval command. Treating them alike is
the safe default and not worth changing until the noise is real — but it should
be a deliberate choice rather than an accident of the schema.

### Class 1 is where the corpus goes blind, and the number is not small

The alignment spike built a **fixpoint probe**: feed 4,814 gofmt-clean non-test
GOROOT files through our alignment pass. The input is already gofmt output, so
_any_ change is by construction a disagreement — no hand-written expectations,
no false positives, no judgement calls.

| version                                                          | real files mangled      |
| ---------------------------------------------------------------- | ----------------------- |
| first working cut                                                | **682 / 4814 = 14.17%** |
| + real tabwriter column blocks, merged name lists                | 205 = 4.26%             |
| + go/printer cell model, `keepTypeColumn`, `DiscardEmptyColumns` | 67 = 1.39%              |
| + block comments, `}{` closers, tag/comment slot                 | 49 = 1.02%              |
| + continuation lines are not siblings                            | **10 = 0.21%**          |

> **All 16 Go corpus files are clean at every row of that table.** The version
> that mangles one real Go file in seven scores exactly the same **12/16** as
> the final one.

The corpus is not bad. It was reviewed twice and it is the reason six alignment
divergences were found and priced at all. It cannot see this _class_ of bug
because 16 hand-written files cannot contain the long tail of shapes real code
contains — and the missing cases are all class 1, the class with no ledger row
to go stale.

So agreement is sound as a measure of **whether a capability is needed** — six
diverging files was a real signal and it was right. It is unsound as a measure
of **whether an implementation is correct**, and this exercise has been using
one number for both.

### The probe is a source of snapshots, not a pass/fail gate

This is the part worth getting right, and it is Dave's framing rather than the
one this entry was first written with:

> _"we pull code from GitHub, format it with the canonical formatter, look for
> differences, and see if they classify into the three classes above. If not, we
> add a new mini sample to exercise that case and decide whether to address it
> (class 1) or leave it in 2a or 2b."_

The probe's output is therefore a **queue of candidate corpus files**, and its
error count is a discovery rate, not a score. A file it flags is not yet a
failure — it is a shape nobody has classified. The decision about that shape is
still a human one, and the durable artefact is the small file added to the
corpus, not the probe run.

That distinction matters because it changes what the probe must be. As a gate it
would need a vendored sample, hermetic execution, and a stable threshold — all
of which we would then be tempted to tune. As a discovery tool it needs none of
that: it can be slow, external, non-hermetic, and run when someone asks.

`harness/probe_alignment.py` is the first instance (`--align-only` reproduces 10
/ 4814). `harness/probe_rust_subwidth.py` is the second, and it found entry 17 —
a 44.8%-of-real-files gap in a language whose package does not exist yet, which
is the loop working a stage earlier than it was designed to. Neither is wired
into `test.sh`: one needs a Go toolchain and a GOROOT checkout, the other a
rustfmt and a populated cargo registry.

### What is still open

- **Minting the samples.** The probe reports counts and diffs; nothing turns a
  flagged file into a reduced corpus entry. That reduction — from a 400-line
  GOROOT file to five lines — is currently manual and is the real cost of the
  loop.
- **Per-language probes.** Most references are idempotent and most languages
  have a large corpus lying around: `node_modules` for the prettier languages,
  the standard library for Go and Python, crates.io for Rust. The cost is
  repository weight and wall-clock, not design.
- **Whether class 1 deserves a stricter check than 2a/2b.** Under Dave's model
  it does; under the current schema it gets a weaker one, because class 1 has no
  record at all.

**Decide now:** the `house-rule` verdict, before alignment reaches a
non-aligning language. **Decide later:** per-language probes, when a second
language's implementation-correctness is in question.

---

## 17. A group fits against the line width; rustfmt has nine widths

**Status:** **closed — built and landed** (`b1f456c`, 2026-08-19) ·
**Cost:** **local**, confirmed by the spike · **Languages:** Rust

A leading number on `group` is a fraction of the printer width:

```json
["group", 0.18, ["tok", "{"], ["indent", ["line"], "…"], ["line"], ["tok", "}"]]
```

The group breaks unless its flat form is **both** within the remaining columns
**and** within `round(max * width)` of its own span. No number means the old
test. **+228 B** on the runtime, the cheapest of the three local capabilities
on this register — `fill` was +365 B and alignment +2,627 B. Rust 17/32 → 19/32;
every other language byte-identical, verified by re-scoring at 91/138 unchanged
rather than by reading the code.

The spike is `spike/rust-subwidth`; its report is
`corpus/reports/rust/subwidth-spike.md`, which is now in this tree -- it was
named here for weeks while living only on the branch. Three things it corrected in the
account below, all of which had been stated too confidently here:

- **The thresholds are fractions of `max_width` only at or above 100.**
  rustfmt's `WidthHeuristics::scaled` uses ratio 1.0 whenever
  `max_width <= 100`, so below the default they are *constants*. This entry
  claimed a clean fraction throughout on the strength of a single 100-vs-200
  probe, which was right in the direction it tested and does not generalise
  downward. A true fraction is still the better IR — one package, every width,
  no magic 100 — but it is **not** rustfmt-identical at narrow widths.
- **`chain_width` is not this feature.** A method chain is an alternating
  `field_expression` / `call_expression` spine with no group around it, so
  there is nothing to cap. Its 69 wild files belong to entry 11, not here.
  That is the second-largest knob and it moved out of this entry's column.
- **The 44.8% is a rustfmt-vs-itself count**, not an agreement prediction for a
  package that still cannot flatten a method chain. It measured how much real
  Rust layout a sub-width decides; it never promised that much agreement.

One fidelity gap, recorded rather than fixed: **our cap measures the whole
group, delimiters included; rustfmt's `struct_lit_width` measures the fields
only.** Two columns of brace, two of paren. Invisible on this corpus — the
literals sit at 36 and 5 columns of fields — but it means a 15-column field
list that rustfmt keeps flat would break under a 0.18 cap on the brace group.
Wrapping only the fields hugs the wrong way without a `BreakParent`, so the
approximation was taken deliberately.

### The original entry, as written before the spike

**Cost:** **local** · **Languages:** Rust (44.8% of real files), and no other
reference onboarded so far

Every reference in the roster so far breaks when a construct does not fit the
line. **rustfmt does not.** It carries nine width thresholds, and `max_width` is
only the outermost one:

```text
max_width                            100
fn_call_width                         60      chain_width                    60
attr_fn_like_width                    70      array_width                    60
struct_lit_width                      18      struct_variant_width           35
single_line_if_else_max_width         50      single_line_let_else_max_width 50
short_array_element_width_threshold   10
```

A `Branch { leaves: [1, 2, 3, 4], label: "north" }` at indent 4 occupies 61 of
100 columns and rustfmt breaks it anyway, because a struct literal's body may
not exceed 18. Our `group` asks one question — does the flat form fit the
remaining columns — so it cannot produce that output **at any width**. It is not
a tuning problem.

### Measured, not inferred

Three probes, each isolating one knob against rustfmt 1.9.0:

| probe                                                                | default    | one knob raised               |
| -------------------------------------------------------------------- | ---------- | ----------------------------- |
| `let b = Branch { leaves: [1, 2, 3, 4], label: "north" };` (61 col)  | breaks     | flat at `struct_lit_width=80` |
| `let v = items.iter().map(transform)….collect::<Vec<_>>();` (75 col) | breaks     | flat at `chain_width=90`      |
| the same chain behind an 87-column binding, chain span 35            | stays flat | —                             |

The third is the one that makes this cheap to implement: **the threshold is
measured against the construct's own span, not the line.** That is exactly what
a group already measures.

The thresholds are also **fractions of `max_width`**, not constants — the
26-column struct body above stays broken at `max_width=100` and goes flat at
200, matching 18%. So a package declares a percentage, not a byte count, and one
package works at every scored width.

### How much of real Rust this decides

`use_small_heuristics = "Max"` sets all nine thresholds to `max_width` and
changes nothing else, which makes the measurement a subtraction. Population: a
1,200-file random sample of `~/.cargo/registry`, non-test, restricted to the 905
files rustfmt already leaves untouched at its defaults — so, as in entry 16,
every difference is real by construction.

The tool is committed as `harness/probe_rust_subwidth.py`, the second instance
of entry 16's discovery loop and the first written before a package existed.

> **405 of 905 rustfmt-clean files — 44.8% — have their layout decided by a
> sub-width.** Those files are unreachable for us at any line width.

Attribution, from a separate 400-file run raising one knob at a time (147 files
moved; a file can count against more than one knob):

| knob                                  | files |
| ------------------------------------- | ----- |
| `struct_lit_width`                    | 83    |
| `chain_width`                         | 69    |
| `fn_call_width`                       | 56    |
| `short_array_element_width_threshold` | 18    |
| `attr_fn_like_width`                  | 12    |
| `single_line_if_else_max_width`       | 12    |
| `array_width`                         | 8     |
| `struct_variant_width`                | 0     |
| `single_line_let_else_max_width`      | 0     |

Three knobs carry it. A package that could express `struct_lit`, `chain` and
`fn_call` would reach most of the 44.8%.

### The corpus sees one file of fifteen

Running the same subtraction over the Rust corpus: **1 of 15 files at each
width** — `nesting.rs`, the struct-literal case — has its layout decided by a
sub-width. 6.7% locally against 44.8% in the wild.

That is entry 16's lesson recurring, found by applying entry 16's method, and it
is the first time the method has been used on a language _before_ its package
was written rather than after. It is also actionable: **Rust's stage B should
add probes for `chain_width` and `fn_call_width`**, which the corpus does not
exercise at all, before stage C measures anything.

### Why this is local, and what it would cost

`group` already computes the flat width of its own contents in order to ask
`fits`. The change is a second comparison against a package-declared fraction:

```json
["group", { "max": 0.18 }, ["seq", …]]
```

No sibling measurement, no ancestor state, no second pass — the same local-cost
profile as `fill` (entry 8), which came in at +365 B. This is plausibly cheaper.

Two caveats before anyone builds it:

- **`short_array_element_width_threshold` is not this feature.** It is a
  per-_element_ test that decides whether an array packs several items per line,
  which is `fill`'s decision (entry 8), not a group's fit. 18 files.
- **The Rust package does not exist yet**, so the 44.8% is a prediction about
  stage C, not a measured divergence count. It is a strong prediction — the
  output is unreachable at any width — but it is still a prediction.

### The smaller Rust findings, recorded so they are not rediscovered

- **rustfmt inserts braces when a closure body breaks.**
  `.map(|(i, p)| f(i, p))` becomes `.map(|(i, p)| {\n f(i, p)\n })`. That is
  token insertion conditioned on layout — the same shape as `autoparen`, whose
  `paren` helper hardcodes `(` and `)`. Generalising it to a declared delimiter
  pair is small. Gate 3 already tolerates the wrapper via
  `transparent_wrappers = ["block"]`, so the gate is not the obstacle; the
  package's inability to emit it is.
- **rustfmt reorders `use` declarations.** Excluded. This entry originally said
  *permanently* excluded, on the grounds that no policy shape would make
  reordering safe; **entry 19 withdraws that** — a sort is a checkable
  permutation and is a policy like `trail`. It is still excluded, but on cost
  now, not on principle. `modules.rs` is written in the
  reference's order so the corpus does not silently absorb it.
- **Alignment is 2 of 15 files (13.3%)**, against Go's 37.5% — already recorded
  in entry 1, and the reason that entry says alignment is largely a Go cost.

**Decide when:** at Rust's stage C, which is the first point where the 44.8% can
be confirmed as a real divergence count rather than a predicted one. Do not
build it before then.

---

## 18. `alignment: "go"` on Rust aligns exactly the lines rustfmt leaves alone

**Status:** **closed 2026-08-19 — option 3 built, measured and merged.**
· **Reopened in part as [entry 22](#22-comment_cells-is-one-package-wide-switch-and-the-two-languages-want-opposite-scopes)
(2026-08-20).** · **Cost:** **negative** (−1,601 B runtime) · **Languages:**
Rust (1.4% of real files), Go (merged), Scheme (unonboarded)

**Correction.** This entry closed saying Rust alignment is "package rules only,
~0 B of runtime". Measurement at the point of writing those rules says
otherwise: no package expression aligns a Rust struct field's trailing comment,
because the comment attaches to the separator comma — a token — and
`comment_cells` skips tokens. The capability landed; the *scope* it needs did
not. Entry 22 has the three experiments.

Entry 1 closed with "alignment is largely a Go cost, not a general one", on the
strength of Rust showing 2 of 15 corpus files against Go's 6 of 16. Dave then
decided alignment is in as a house rule, which raised the question this entry
answers: **what does `alignment: "go"` actually do to a language that is not
Go?**

The answer is worse than "not much". It is **strictly negative**.

### rustfmt aligns one thing, and it is not the thing gofmt aligns

Measured against rustfmt 1.9.0 at `max_width=100`, `--config-path /dev/null`:

| construct                           | gofmt  | rustfmt (default) |
| ----------------------------------- | ------ | ----------------- |
| struct field **types**              | aligns | no                |
| `const` / `var` **values**          | aligns | no                |
| enum discriminants                  | —      | no                |
| struct tags                         | aligns | —                 |
| trailing comments on **statements** | aligns | **no**            |
| trailing comments on **list items** | **no** | **aligns**        |

rustfmt does have `struct_field_align_threshold` and
`enum_discrim_align_threshold`, which turn on gofmt-style type and value
alignment. **Both default to 0**, so neither is reference behaviour.

So the surfaces are almost disjoint, and on the one surface they share —
trailing comments — the triggers are exact opposites. `goAlign` terminates a run
at a comma:

```js
"+-*/%&|^,".includes(info.body[info.body.length - 1]);
```

and rustfmt's run **requires** one. A row ends in `,` (or is a match arm whose
body is `{}`); a group closer (`}`, `)`) is excluded; a blank line, an indent
change, or a row without a comment terminates the run. Those last three are
gofmt's rules exactly, which is the part worth reusing.

### What `alignment: "go"` does to Rust, measured

The Go mode's `field` and `value` triggers are literal Go text — `struct {` at
end of line, `const (`, `var (`. Rust's `struct T {` matches none of them, so on
Rust **only the statement path fires**, which is precisely the case rustfmt
leaves at one space.

Population as in entry 16: a random crates.io sample, restricted to files
rustfmt already leaves untouched, so every difference is real by construction.

> **`alignment: "go"` changes 10 of 905 rustfmt-clean files (1.1%), and produces
> none of rustfmt's alignment.** It is pure added divergence.

That disposes of the cheapest option. It is not that reusing the Go rules buys
little; it is that it costs and buys nothing.

### A Rust mode, prototyped and priced

`archive/spike/rust-alignment` adds `alignment: "rust"` to
`lang-js/src/bundle.js` only. The JS gzip is the budget number (entry 1), so a
JS-only prototype prices the feature without paying for a parity the decision
may never need. It is **not** merged and nothing declares the mode.

| piece                                     |   gzip |
| ----------------------------------------- | -----: |
| whole mode                                |  796 B |
| — of which a Rust lexer                   |  270 B |
| — of which the width rule                 |   78 B |
| — of which run detection, trigger, padder | ~450 B |

For comparison, the Go pass is **2,593 B**. The Rust mode is cheaper because
~2,000 B of scanner, splitter and padder is already spent and gets reused. That
is the good news, and it is the answer to "can these rules be shared": the
shared part is **already** shared.

The 270 B is the part that does not share. Rust needs three lexical things Go's
scanner does not have — block comments that **nest**, `r#"..."#`, and `\`
continuing a string across a line break — so the scanner is a variant, not a
reuse. **Every further language pays this again.**

### How well the cheap rule does

Scored two-sided against 3,743 rustfmt-clean files. One-sided is not enough
here: feeding rustfmt's output straight through only catches _over_-alignment.
Collapsing every code-to-comment gap to one space and demanding the original
back catches _under_-alignment too.

| measure                            | result            |
| ---------------------------------- | ----------------- |
| files carrying alignment at all    | 53 / 3,743 (1.4%) |
| over-aligns (changed a clean file) | 13 / 3,743 (0.3%) |
| restored from collapsed            | 26 / 53           |
| **unreachable by any rule**        | **19 / 53**       |
| genuine rule gaps                  | 8 / 53            |

The 19 matter more than the 26. Twelve sit inside macro bodies and seven under
`#[rustfmt::skip]` — both are regions rustfmt **reprints verbatim**, so the
spacing is the author's and no alignment rule can reproduce it. On the reachable
population the cheap rule gets **26 of 34, 76%**.

A first pass measured 92% under-alignment and it was entirely the probe's fault:
the collapse regex was eating the indentation _inside_ `///` and `//!` doc
comments. Worth recording because the bug looked exactly like a finding, and the
only thing that caught it was that 92% was too large to believe.

### The part that does not reduce to a rule

rustfmt's alignment is **width-dependent**, and gofmt's is not — gofmt has no
`max_width` at all, so its tabwriter is a genuine text post-pass. Two arms
differing only in the length of one comment:

```rust
// max_width = 100, both inputs written with a single space
"arm64ec" => "arm64ec", // https://github.com/rust-lang/rust/issues/131172
arch if arch.starts_with("aarch64") => "aarch64", // arm64e | arm64_32
arch if arch.starts_with("arm64") => "aarch64", // aarch64 | aarch64_be
```

rustfmt aligns none of that. Shorten the first comment and it aligns all three.
So there is a fit rule — but sweeping the row widths at `max_width` 60, 100 and
200 shows the trigger tracks `max_width` **without** reducing to "the padded row
must fit". A short row is aligned where a longer one is not, which is backwards
from a width cap, and the flip moves with `max_width`.

That is entry 17's shape again: a threshold that is a fraction of `max_width`
and is measured against the construct rather than the line. **I could not reduce
it to a single predicate by black-box probing, and I am recording that rather
than guessing a constant.** The 78 B "width rule" above is an all-or-nothing fit
test that is demonstrably not what rustfmt does; it is what got 76%.

### The generalisation is a Doc node, not a schema

Dave's instinct — generalise the rules, so Scheme's `let` bindings can align too
— is right, but the schema is the wrong lever. Widening `alignment` from a named
mode to a declared policy would parameterise the ~450 B of run-and-pad logic
that is **already shared**, and would not touch the 270 B lexer that is the
recurring per-language cost.

The lexer exists only because the pass re-derives, from rendered text, something
the parser already knew. gofmt does not do this: `go/printer` emits vtab
characters into the output and `text/tabwriter` aligns on **markers**, never
re-lexing. Our spike reproduced the tabwriter and skipped the marker.

So the proposal is a `cell` doc node:

- a package writes `["cell"]` where a column may break — it can, because it is
  building the Doc;
- `print()` emits a marker instead of measuring anything;
- one language-independent pass aligns runs of rows over markers, with entry 1's
  run semantics (contiguity, indent scope, terminate on a missing cell) kept
  intact.

This is **not** entry 1's rejected `column` opcode. That one padded a whole
block uniformly and failed for the same reason a naive general feature would;
the run semantics are what made the Go pass work, and they are preserved here.

What it would buy: no per-language lexer ever again, Scheme `let` and Rust
comments and Go fields on one mechanism, and alignment that is finally aware of
the tree rather than guessing at it from text. What it would cost is unmeasured
— a new Doc node, printer support, and a migration of the Go mode — which is why
this entry's status is open and its cost is marked **structural**.

### The decision Dave has

1. **Decline for Rust.** 0 B. Loses 1.4% of real files, 3 of 16 corpus files
   (`structs.rs`, `comments.rs`, and the `widths.rs` probe added at stage B).
2. **`alignment: "rust"`.** 796 B for ~76% of the reachable cases, and a second
   named mode with a third one already foreseeable.
3. **The `cell` node.** Unpriced, replaces both modes, and is the only option
   that answers "and then Scheme".

Option 1 is not embarrassing: Rust's alignment prevalence is **1.4%** against
Go's 37.5% of corpus files, and 36% of what alignment there is sits in regions
no rule can reach. The register's job is to make that comparison, not to prefer
the feature.

**Do not decide before Rust's stage C**, for entry 17's reason: 1.4% is a
prediction about a package that does not exist. What stage C can confirm is
whether alignment is even in Rust's top five divergences — entry 17 says the
sub-widths are 44.8%, which is thirty times larger.

### Decided: option 3, and it was not the expensive one

Dave chose the `cell` node and it is merged. Full working in
`docs/onboarding/cell-spike.md`; the numbers that decided it:

| | before | after |
| --- | ---: | ---: |
| runtime gzip | 13,923 B | **12,322 B** (**−1,601 B**) |
| `packages/go.json` | 2,200 B | 2,314 B (+114 B) |
| Go corpus | 12/16 | **12/16** |
| all languages | 91/138 | **91/138** |

**The unpriced option turned out to be the cheapest**, which inverts how this
entry framed the choice. It was written as "0 B / 796 B / unknown", with the
unknown implicitly the expensive one. The scanners were the expensive part —
about 2,000 B of quote-aware lexing that every named mode had to carry — and
deleting them pays for the capability twice over. **Rust alignment now costs
~0 B of runtime**, a handful of `["cell"]` / `["cellblock"]` in the package,
and the 270 B per-language lexer never recurs. Option 2 would have bought
one language for 796 B; option 3 bought all of them for less than nothing.

Three qualifications, so this is not read as a clean sweep:

- **rustfmt's width-dependent trigger still does not fall out** (the part of
  this entry that never reduced to a rule). Cells will over-align some runs.
  Same ~76% of the reachable 1.4%.
- **One node was not enough.** `cellblock` exists because a rule cannot see
  its parent — [entry 10](#10-a-rule-cannot-vary-by-where-its-node-appears) —
  and `var_spec` serves both grouped and standalone `var`. Placement implies
  columns; run *membership* needs a parent-owned section.
- **Two real-world regressions**, both the valueless-row empty-slot case, in
  the 1,231 GOROOT files the previous formatter could already handle (0.16%).
  Named and accepted in the spike report.

Entry 1's "alignment is largely a Go cost, not a general one" survives as a
statement about *prevalence* and is now irrelevant to *price*: the pass is
language-independent, so the second language and the tenth cost the same.

---

## 19. Three references sort imports, and sorting is not what linearity forbids

**Status:** open · **backlogged by Dave, 2026-08-18** — raised, registered, and
deliberately not scheduled · **Cost:** **contextual**, plus a declared
comparator per language · **Languages:** Go, Rust, Kotlin — and **not**
JavaScript or TypeScript

Dave's observation, 2026-08-18: import sorting keeps appearing as an excluded
behaviour, language after language, and an exclusion that recurs is a finding
rather than a footnote.

### First, the tally is three, not five

| Reference          | Sorts imports?                        |
| ------------------ | ------------------------------------- |
| gofmt              | yes, within blank-line groups         |
| rustfmt            | yes, within a contiguous group        |
| ktfmt              | yes, **and de-duplicates**            |
| prettier (JS / TS) | **no** — verified, not assumed        |

Prettier was worth checking rather than assuming, because "everyone sorts
imports" is true of ecosystems and false of formatters:

```text
$ printf 'import z from "zeta";\nimport a from "alpha";\n' \
    | npx prettier@3.9.6 --no-config --stdin-filepath x.js
import z from "zeta";
import a from "alpha";
```

Sorting in the JS world comes from eslint or a prettier _plugin_, neither of
which is our reference. That matters for the count: **eight** of the sixteen
roster languages use prettier, and none of them wants this. The three that do
are exactly the opinionated single-formatter languages.

### Sorting is a policy, not a linearity violation

The register has said "reordering is permanently forbidden — unlike respelling
(entry 14) there is no policy shape that would make it safe". **That was too
strong, and this entry withdraws it.**

Linearity forbids a rule from consuming its children in any order but the
source's, because that is what makes gate 3's nondestruction check meaningful
and what keeps a package data rather than code. But `trail` and `autoparen` are
already *enumerated exceptions* — mutations permitted because they are declared,
bounded and checkable. A sort can be the same kind of thing:

- the output is a **permutation** of the input, which gate 3 can verify as
  multiset equality rather than trusting the package;
- it is deterministic and idempotent;
- it is bounded to a declared node type, and does not cross a blank-line group
  boundary — which is what both gofmt and rustfmt actually do.

None of that is true of arbitrary reordering. So the honest statement is that
sorting is a **fourth token policy**, alongside `trail`, `autoparen` and the
proposed `respell`.

### What it actually costs, which is not the sorting

Three things, in increasing order of difficulty.

**1. The comparator is per-language and is not simple.** gofmt is byte order on
the path. rustfmt is multi-level — `self` / `super` / `crate` precedence, then a
case-aware ordering. ktfmt has its own. A package would have to *declare* the
comparator, which means the package format grows a small ordering language, and
that is exactly the kind of growth the 25 KiB budget exists to resist.

**2. Comments move with the line, and comment attachment is a runtime rule.** An
import carrying a trailing or leading comment must take it along. Our attachment
happens in the runtime, not the package, so a sort policy has to reorder nodes
*together with the trivia the runtime later attaches to them* — which is a
sequencing problem, not a sorting one. This is the real work.

**3. ktfmt also de-duplicates, and that is deletion.** Entry 13 says a package
cannot delete a token, and nothing here changes that. So even a full sort policy
leaves Kotlin's imports diverging, and `imports.kt` stays `[incomparable]`.
**Sorting would not close the case that raised it.**

### What would decide it

Not the count of languages — three of sixteen, already known. The number that
matters is how many *files* the exclusion costs, and that is measurable now:
Rust's stage B bounded rustfmt's behaviour to sorting within a contiguous group
(no merging, no regrouping, with `imports_granularity` and `group_imports` at
their `Preserve` defaults), and Go's exclusion has been in place since round 2
without anyone measuring what it costs.

**Do this before building anything:** run the entry-16 fixpoint probe with
imports as the only variable — take gofmt-clean and rustfmt-clean real files,
shuffle each import group, reformat, and count how many files the reference puts
back. That gives the divergence this entry would buy, per language, from real
code, and it costs an afternoon rather than a subsystem.

**Do not build the policy first.** Entry 1 is the precedent: alignment looked
like an obvious win, cost 2,593 B, and bought one language most of its value.

---

## Closed

### The generic default was blind to untokenised source

**Closed 2026-08-16, by fixing it.** Opened and closed inside round 2, which is
the only reason it is worth recording: it is the clearest evidence in this file
that the gate needs the same scepticism the packages get.

Fixing the over-strict empty-container defect (entry — see `LEDGER.md`) by
comparing a node's _child token texts_ silently discarded source the grammar
never tokenised. YAML's `block_scalar` is one anonymous `|` child with the whole
body an untokenised gap, so `d: |\n  hello` compared equal to `d: |\n  goodbye`
— a formatter could rewrite a block scalar's contents undetected.

Found by YAML's stage-B reviewer, which reported block-scalar bodies as
unprotected. The reviewer believed it was pre-existing; reproducing it against
`main` rather than against the builder's unmerged worktree showed the cause was
the fix earlier the same day. A gap is now dropped only when it is _entirely_
whitespace.

Two lessons worth keeping:

- **A strictness fix can trade a loud failure for a silent one.** The original
  defect rejected correct output — noisy, harmless. The regression accepted
  destroyed output. Those are not equally bad and a change that moves between
  them needs the destructive direction tested explicitly, which it was not.
- **Verify a reported defect against the tree the report is about.** The first
  reproduction used the builder's worktree, which had not merged the change, and
  said the hole did not exist.

---

## 20. `paren` waits for a break; prettier adds parens that never wait

**Status:** **built** (2026-08-23, by Haskell's stage C) · **Cost:** **+43 B
gzip**, as predicted · **Languages:** JavaScript (2 corpus files, unclaimed),
Haskell (built it), TypeScript (unonboarded, same reference)

### Built, by the second reference to demand it

`["paren", true, e…]` takes an optional leading boolean; the unflagged form is
unchanged, so no existing package moved. ormolu is the second reference: it
writes `class (Eq a) => Sized a` on a line that never breaks, and Haskell's stage
D confirmed by test that the unflagged policy emits nothing in flat layout at any
width, and that forcing the break to make `IfBreak` fire produces `(\n  a\n)` —
the wrong bytes. So this entry's "no opcode can express that today" was exact.

Stage D also verdicted the **shape**: the flag narrows rather than widens.
`always` is ignored when `adopt` fires, both refusal branches are unchanged, and
an unconditional wrap is easier to audit than a conditional one — which is what
this entry argued when it asked for it.

**TypeScript picked it up the same day, and it worked.** `assertions.ts` at both
widths — prettier wraps `(a + b) as number` while the line still fits — came back
as agreement for a one-word package edit, which is exactly what this entry
predicted for exactly the reason it gave. That is the second reference and the
first measured pickup.

**JavaScript's pickup is half of what this entry priced, and the other half was
a wrong rule that passed every gate.** The augmented-assignment branch is valid
and closes `modern.js@80` — prettier 3.x keeps the parens for **all fifteen**
compound assignment operators, not only the three logical ones the corpus
contains, so the rule is right off-corpus as well as on it.

The bitwise branch is reverted. It made `operators.js` byte-identical at **both**
widths and was still wrong, because prettier's boundary is **operator-pair**
sensitive rather than bitwise-membership sensitive. Measured against prettier
directly:

```js
const same       = a | b | c | d;      // unparenthesised -- flattened
const mixLogical = a && b | c;         // unparenthesised
const mixMod     = (a % b) * c;        // parenthesised, and not bitwise at all
const mixShift   = (a << b) | c;
```

A static bitwise set gets the first two wrong — it wraps every same-operator
chain, turning one flattened group into a nested staircase — and cannot reach
the third at all. JavaScript therefore reaches **8/14 at width 80, not the 9/14
this entry predicted**; the prediction was made from two corpus hunks and the
corpus contains no same-operator bitwise chain.

**The gates cannot see this and neither can the reference.** Byte-identical
output at both measured widths, all four gates green, and the rule is still
wrong on ordinary JavaScript. That is the third time in three slices that a
shared rule was clean only because no corpus file probed it — `decorators.ts`,
FINDINGS 33, and now this — and the first where the *builder's own* file agreed
with the reference. Corpus agreement is evidence about the corpus.

**The original state of this line, for the record:** The pickup this entry priced (7/14 → 9/14
at width 80) is still available, and it is not quite free: JavaScript's two
affected divergences carry accepted ledger reviews, and changing the package
makes those records **stale**, which is a hard scorer failure until a reviewer
re-approves or retires them. The work is a package edit plus a re-review, not a
package edit alone. `autoparen` also has no `always` form yet — only `paren`
does — so check which of the two JavaScript actually needs before starting.

### The original entry, as written before it was built

`paren` and `autoparen` are the two sanctioned token-addition policies, and both
are **break-driven**: they emit `(` `)` through `IfBreak`, so a group that fits
flat never gets them. That matches black, whose parens exist to make a wrapped
expression legal.

prettier has a second kind, and it fires on lines that fit:

```js
const masked = (mask & value) | (other << shift);   // bitwise mix
const coalesce = (config ??= defaults);             // logical assignment
```

These are **clarifying** parens, not wrapping parens. prettier adds them at any
width, on lines with room to spare, because the argument is precedence
readability rather than layout. No opcode can express that today — `paren` is
the right policy and the wrong trigger.

### What it costs

The builder priced it during JavaScript's stage C: `operators.js@80` (one hunk)
and `modern.js@80` (three wraps), taking @80 from **7/14 to 9/14**. Stage D
verdicted the shape as right and the cost as unmeasured.

Cheap, and cheap for a reason: the policy, the linearity argument, and the
gate-3 story are all already settled for `paren`. What changes is when it fires,
not what it may do. An always-on variant does **not** widen what a package may
do to tokens — it narrows it, because an unconditional wrap is easier to audit
than a conditional one.

### Why this is not entry 13

Entry 13 is a package that cannot **delete** a token the reference deletes. This
is a package that cannot **add** one the reference adds unconditionally. Same
family — the sanctioned-token-policy set — opposite direction, and JavaScript
hits both in the same file. Entry 14 proposed `respell` as a third policy in
that family; this would be a fourth.

**ASI semicolon insertion** is the same shape again and is *not* priced here:
prettier inserts a statement-terminating `;` where the source relied on
automatic semicolon insertion. Recorded so it is not rediscovered as new.

---

## 21. `trail`'s one-item skip is black's rule, not a general one

**Status:** **closed 2026-10-15 — built.** · **Cost:** **local** (+177 B runtime gzip) · **Languages:** Rust
(`patterns.rs@60`, `structs.rs@60`), JavaScript (the one-item trails)

`trail` adds a separator to the last item of a **broken** list, and declines to
when the list has exactly one item. That is black's rule — a single-element
collection keeps no magic trailing comma — and it is hardcoded in the opcode
rather than declared by the package.

Two references in this round want the opposite:

- **prettier**, `trailingComma: "all"` (its default since 3.0): a broken
  one-item argument list, array or object gets the comma.
- **rustfmt**: same, and `patterns.rs@60` is the corpus instance. Rust's stage C
  recorded it as a divergence it could not close.

### Why it is not entry 3

Entry 3 is about `trail` **pinning** its group: the policy consumes a source
separator, so a group carrying one cannot collapse. That is a different defect
in the same opcode and it bites even when the count is right. This one is
purely the `> 1` guard.

JavaScript's stage D found the only workaround, and it is an argument against
itself: a second `trail` branch selecting `*` rather than `named`, which reaches
the one-item case by counting the brackets into the tally. It works and it is an
abuse — the package expresses "one item" as "three children" and any change to
the rule's shape silently breaks it.

### The fix, and the choice inside it

The minimum is a package-declared threshold rather than a constant. Two shapes:

1. **A package header** — `"trail_min": 1`, one number for the language. Cheapest,
   and right if a reference is internally consistent.
2. **An operand** — `["trail", ",", "named", 1]`, per rule. Needed only if a
   reference wants the comma for calls and not for, say, generic parameters.

Nobody has yet found a reference that wants both behaviours in one language, so
(1) is the recommendation until someone does. Two languages hitting the same
constant from opposite sides is what makes this worth changing at all: one
language wanting a different constant is a package problem, two is a schema one.

### Built

`trail_min` is a package header. Absent, it is 2, and `tally >= trail_min` is the old `tally > 1` guard, so a package that does not mention it stays on black's skip. Saying the field at all requires `et-doc-rules/4`, including an explicit 2: an older runtime drops unknown headers, and a layout field it does not know would silently keep the skip. Rust and JavaScript set 1.

Rust agreement went from 22/36 to 24/36. `patterns.rs@60` and `structs.rs@60` now match rustfmt; their reviews were retired. Four already-divergent cases changed only by the comma on a one-item call this formatter already broke (`closures.rs` at both widths, `kitchen.rs@60`, `widths.rs@60`) and were re-approved on the same verdict. `ordered_field_declaration_list` had no group of its own, so the comma followed the enclosing enum and turned `kitchen.rs@100` into `Remove(String,)`. Giving that list a group put the file back in agreement. JavaScript's three one-item trails now select `named` instead of `*` and the corpus stayed 15/28. Python omits the field and stayed 20/24. A rustfmt 1.9.0 probe and a prettier 3.9.6 probe both write the comma on a broken one-item call and on a broken one-item generic. Macro token trees are not that case: a broken one-ident invocation was gaining a comma through paren_list and failing to compile. Every macro invocation is verbatim, including one named `vec`, because a local `macro_rules!` can shadow the prelude macro and the name is not an identity. That drops `macros.rs` at width 60, and Rust agreement with it, from 24/36 to 23/36: rustfmt breaks `vec!` and writes a trailing comma the source does not have, and verbatim keeps the source line. That divergence is reviewed as a design limit: macro token trees stay verbatim because the formatter cannot know a macro's grammar (the shadowed-`vec` fixture), so rustfmt's re-break and synthesised trailing comma are not reproduced. Merged with entry 6, whose `ignore-suffix` mode brings `normalize.rs@60` into agreement, Rust is 24/36.

---

## 22. `comment_cells` is one package-wide switch, and the two languages want opposite scopes

**Status:** **closed 2026-08-20 — built and measured.** · **Cost:** **local**
(+958 B runtime, +43 B package) · **Languages:** Rust (`structs.rs`,
`comments.rs`, `widths.rs` — six divergences), Go (the incumbent user)

rustfmt aligns the trailing comments on **list items** — struct fields, enum
variants, match arms — and leaves the trailing comments on **statements**
alone. gofmt aligns both. `comment_cells` is a package header with no scope, so
it can express gofmt's rule or nothing, and Rust cannot use it.

This is the finding entry 18 should have produced. Entry 18 closed on the claim
that Rust alignment is "package rules only, ~0 B of runtime". That claim is
wrong, and the three measurements below are why.

### A package-placed `["cell"]` cannot make a comment cell

A trailing comment is emitted as a line **suffix**, and the suffix text carries
its own gap:

```js
const gap = " ".repeat(fmt.commentGap);
const commentCells = fmt.pkg.comment_cells === true && !fmt.tokens.has(item.node.type);
parts.push(suffix(commentCells ? concat([cell, text(s)]) : text(`${gap}${s}`)));
```

So `comment_cells` is the *only* route from a comment to a cell. A package that
writes its own `["cell"]` before the suffix gets the tabwriter's pad (widest
`+ 1`) **and then** the suffix's `comment_gap`. Measured, with `["cell"]` after
the separator comma in `field_declaration_list` inside a `["cellblock"]`:

```
    short: bool,                       // enable the short path      <- ours
    short: bool,                      // enable the short path       <- rustfmt
```

Aligned, and one column too wide on every row, at every width. The package
cannot reach `comment_gap` per-rule, and setting it to `0` package-wide would
strip the space from every trailing comment that is *not* in a cell.

### Turning the header on does not reach Rust's struct fields at all

`comment_cells` skips tokens — `!fmt.tokens.has(item.node.type)` — so that a
closer's trailing comment cannot join the column. In tree-sitter-rust the
separator comma is a child of the **list**, not of the item:

```
'{'  'field_declaration'  ','  'line_comment'  'field_declaration'  ','  …
```

The comment's preceding sibling is therefore the `,` **token**, and the
attachment rule hands the suffix to it. With `comment_cells: true` and no other
change, `structs.rs` emits **zero** cell markers and its output is byte-identical
to the unaligned base. Match arms behave differently only because `match_arm`
owns its comma (`["opt", "t:,", …]`), so the comment lands on a named node.

The token exclusion is right about closers and wrong about separators — the
shape defect the stage-D brief warns about, invisible to every gate.

### Where the header *does* fire, it breaks gate 2

`comment_cells: true` aligns statement comments too, which rustfmt does not, and
that is not merely a divergence — re-formatting our own output aligns it again
against different neighbours:

```
failures:
  rust__comments.tree@100: not idempotent
  rust__comments.tree@60: not idempotent
DISQUALIFIED
```

`let second = 2;` and `let third = 3;` are consecutive, same-indent, both
comment-bearing, so the pass pads the shorter one and the next pass pads it
again. Idempotence is a hard gate, so this is disqualifying rather than
debatable.

### Scoping is the whole fix, and it is already half-built

`cellblock` exists and already means "this region aligns as a block". Adding a
`["cellblock"]` around `match_block` — with the header on — makes `widths.rs`'s
match arms **byte-identical to rustfmt**:

```
        1 => "one",         // aligns at both widths
        22 => "twenty-two", // aligns at both widths
```

So the capability works; only its scope is unsayable. The minimum change is to
let a `cellblock` opt its subtree into comment cells, leaving the package header
for Go — which genuinely wants them outside cellblocks, for consecutive
standalone `var`s (cell-spike, "Why not one node"). Narrowing the token
exclusion from *any token* to *closing delimiters* is needed as well, or Rust's
list items stay unreachable even inside a block.

### What it costs today

No file flips either way: 19/34 with the header and the `match_block` cellblock,
19/34 without. `widths.rs` is multi-cause — the method chain is entry 11 — and
file-level agreement cannot see a fix to one hunk of five. The six divergences
are `design-limit`, not `package-bug`: the package cannot express Rust's
alignment scope, and the two experiments that look like they should work are
disqualified by a gate and by a two-space column respectively.

### Built, and what it cost

`comment_cells` takes a scope: `true` (now `"all"`, gofmt's, unchanged) or
`"block"`, which emits markers everywhere and collapses them to the plain gap
outside a `cellblock`. The token exclusion narrowed from *any token* to the
closing delimiters it was always meant to name.

| piece | runtime | buys |
| --- | ---: | --- |
| scope + closer narrowing | +487 B | `structs.rs@100`, the corpus file |
| width-aware column | +471 B | correct hunks in `structs.rs@60`, `widths.rs@60`; **no file** |
| | **+958 B** | rust 19 → 20/32, go unchanged |

Against the register: alignment was +2,627 B, `fill` +365 B, the sub-width cap
+271 B. This is the second most expensive local capability so far, and half of
it buys no scored file. Total is 24,753 B of the 25,600 B budget.

The width half is kept anyway, and the argument is `house-style.md`'s: a person
editing a snippet in a box sees an over-aligned comment overrun the box, and
file agreement cannot see that because the file diverges for another reason
either way.

### What surprised me: rustfmt's overflow rule is not per-row

Two corpus files disagree under every simple rule, and the disagreement is the
finding. At width 60, `structs.rs` keeps its widest field in the column and
drops the *shortest* row out; `widths.rs` drops its widest arm and re-forms a
narrower column from the two survivors. "Pad, then drop what overruns" gets
`structs` right and `widths` wrong; "drop the widest, recompute" gets `widths`
right and `structs` wrong.

The rule that produces both is greedy and left-to-right: extend the current
column while every row that *could* fit still does; otherwise close it and open
a new one at the offending row. A row too long to fit at any column is
**hopeless** — it sets the column but never constrains it, which is exactly why
`much_longer_setting_name: String,` can anchor a column its shorter neighbour
above cannot reach.

Three samples confirm it, including a hand-built one at four widths. Reverse
engineering a reference from two corpus files would have shipped a rule that is
wrong on the third; the reference itself has to be the oracle. That is the
reusable lesson, not the algorithm.

---

## 23. `flatten` walks a spine by field name, and not every spine has fields

**Status:** **built** (2026-08-23, by TypeScript's stage C) · **Cost:** **+66 B
gzip** · **Languages:** Rust (`or_patterns.rs@60`, the case that opened it),
TypeScript (built it)

### Built — a positional fallback, narrowly gated

`flatten` now falls back to a positional `[operand, token, operand]` spine walk
**only when no child of the node carries a field at all**. Stage D verdicted it
`warranted` and confirmed the gate is the narrow one: the rename probe still
refuses `Field("left")`, so a grammar that names its spine fields differently is
still a refusal rather than a silent positional guess — which is what this entry
asked for and what makes the fallback safe.

Hand-diffing the two runtimes during that review found a parity defect in the new
code — Rust's missing-operator-text branch disagreed with JS — which was fixed
before the merge. Third such defect in three consecutive slices, all in newly
added runtime capability, none visible to any gate.

**Rust cannot pick it up, and measuring that is the correction this entry
needed.** `or_patterns.rs@60` opened the entry, and with the fallback in place
`flatten` no longer refuses it — so the entry read as unblocked. It is not.
`flatten` builds a `Doc::Concat`, so a `group` around it breaks **every**
separator:

```rust
        LongVariantNameOne
        | LongVariantNameTwo
        | LongVariantNameThree
        | LongVariantNameFour => {
```

rustfmt **packs**:

```rust
        LongVariantNameOne | LongVariantNameTwo
        | LongVariantNameThree | LongVariantNameFour => {
```

The entry's own body had both halves of this and did not put them together: it
records that `fill` gives "the right style, wrong packing" and that `flatten`
refuses, then proposes the spine walk as the repair. The spine walk was the
repair for the **refusal**. The layout wanted is a `fill` over a flattened run,
and no opcode composes the two — `fill` iterates the children of one node, and
`Doc::fill` asserts its parts alternate content and whitespace, which
`flatten`'s parts (comment docs and `flush_after` interleaved) do not.

So Rust's pickup is a **new capability**, not a package edit: a fill mode for
`flatten`. Nobody had measured `flatten`'s *output* here because it refused
before the output existed.

**The general lesson, which is not about `flatten`.** "The opcode stopped
refusing" and "the opcode produces the reference's bytes" are different claims,
and a refusal hides the second one until it is lifted. An entry marked built on
the strength of the first will send the next builder to a pickup that is not
there. Price a pickup by running it, not by reasoning that the blocker is gone.

### The original entry, as written before it was built

rustfmt wraps a long or-pattern by packing alternatives per line and putting the
`|` at the **start** of each continuation line:

```rust
        LongVariantNameOne | LongVariantNameTwo
        | LongVariantNameThree | LongVariantNameFour => {
```

Three IR expressions reach for that, and all three were measured rather than
argued.

### `each` — cannot break at all

The committed rule is `["each", "named", ["seq", ["sp"], ["tok", "|"], ["sp"]]]`.
There is no `group` and no `line`, so the pattern has no break point anywhere:
at width 60 the arm runs to 95 columns. This is the state the corpus now
records.

### `fill` — right style, wrong packing

`["fill", "named", ["seq", ["line"], ["tok", "|"], ["sp"]]]` produces the
leading-`|` wrap correctly. **That is worth recording on its own: a `fill`
separator may lead as well as trail.** Every shipped use of `fill` — CSS, JSON —
puts the `line` last, so nothing had established that the separator's `line` can
come first and put the operator at the head of the continuation line. It can.

The packing is what fails:

```
        Alpha | Beta | Gamma | Delta | Epsilon | Zeta | Eta
        | Theta
        | Iota
        | Kappa => "greek",
```

tree-sitter-rust builds `A | B | C | D` as a **left-nested** tree —
`or_pattern(or_pattern(or_pattern(A, B), C), D)` — so `fill "named"` sees
exactly two named children at every level: an inner `or_pattern` and one
alternative. Each nesting level therefore takes its own fill decision, measured
from the column where that whole subtree begins. Instrumented, every decision in
the chain is taken at `pos=8`:

```
fill pos=8 content="LongVariantNameOne" next="LongVariantNameFour" bothFit=false
fill pos=8 content="LongVariantNameOne" next="LongVariantNameThree" bothFit=false
fill pos=8 content="LongVariantNameOne" next="LongVariantNameTwo"  bothFit=true
```

The same instrumentation on JSON and CSS shows `pos` advancing normally
(`18 → 21`, `5 → 8`), which is the check that keeps this from being read as a
`fill` defect. `fill` is correct; it is being handed a nested tree where it
needs a flat run.

### `flatten` — refuses, and the refusal is the finding

`flatten` exists precisely to collect "a left-nested run of same-type,
same-tightness operators into one flat list, so the whole chain breaks together
instead of staircasing". This spine is same-type and left-nested — its target
shape exactly. It still refuses:

```
rule for `or_pattern` wants Field("left") but found `or_pattern`
```

`flatten` finds the next spine node with
`children.find(c => c.field === fields.left)`, reading `left` / `operator` /
`right` from the package's `flatten_fields` header. tree-sitter-rust gives
`or_pattern`'s children **no field names at all** — the tree is
`[or_pattern, "|", identifier]`, every one of them fieldless. The opcode's
spine-walk is field-driven, so a grammar that does not name its operands is
invisible to it.

### Why this is not entry 11

Entry 11 is a spine of **alternating** types (`field_expression` /
`call_expression`) with no group to hold it; it needs a flatten that tolerates a
heterogeneous chain. This is a spine of a **single** type — the homogeneous case
`flatten` already claims — blocked only by how it identifies the next link. Two
different repairs:

1. **Positional or type-based spine walk.** When `flatten_fields` does not apply,
   take the first child whose type matches the named kind. Cheapest, and it makes
   `flatten` work on any left-nested grammar rather than only on ones that label
   their operands.
2. **A declared spine per node type**, e.g. `flatten_fields` gaining an entry
   keyed by kind. More precise, more package surface, and nothing yet needs the
   precision.

(1) unblocks this case and costs one fallback in the spine walk.

### How it was found, which is the recurring part

`leading_pipes.rs` was written as a dedicated probe for one construct — rustfmt
deleting a leading `|` — and it contains only **short** patterns. The construct's
harder half, what happens when the same pattern must break, was never in the
corpus. Entry 16 again: a probe file isolates a construct and can still omit the
half of it that costs something. `or_patterns.rs` now carries the long case, with
no leading pipes, so it stays comparable and out of the incomparable table.

### The `matches!` refusal, and why the guard was the bug

Writing the probe turned up a refusal on ordinary Rust:
`matches!(tag, ShortOne | ShortTwo)` gave
`rule for token_tree wants the token , but found |`.

`token_tree` guarded its comma-list branch with three tests — no `.`, no `!`,
and every **named** child one of five content kinds. That is an enumeration of
things known to go wrong, and it could only ever be as complete as the last bug
report. It says nothing about the *anonymous* children, which is exactly where a
macro's separators live, so a token tree separated by `|`, `=>`, `;`, `..=` or
`::` was routed into a rule that emits commas.

The repair is one guard over the whole child list rather than three over part of
it:

```json
["all", "*", ["identifier", "integer_literal", "string_literal", "self",
              "metavariable", ",", "(", ")", "[", "]", "{", "}"]]
```

Every child must be content or list punctuation; anything else is token soup and
goes to `verbatim`. This subsumes all three old tests — `.` and `!` are simply
not in the list — and covers the separators nobody had hit yet. `allKinds`
compares `node.type`, which for an anonymous token is its text, so punctuation
and node kinds sit in one list without new machinery.

It is **smaller** than what it replaced: the rust package drops 22 B, and
`macros.rs` still agrees at both widths. This is the `all` predicate doing the
job entry 8 predicted for it — "are every one of my children of kind K" — in a
place nobody had connected to it.

`macro_patterns.rs` now carries the case. It agrees at width 100 and diverges at
60 on the opaque-leaf rule that `strings.rs@60` already records: rustfmt breaks
after the `=`, we keep an overlong opaque value flat. That verdict was recorded
as a house rule on a cited regression; the regression is now **measured**, and it
is larger than the citation said — a let-level group takes Rust from 22/36 to
17/36, regressing `sequences.rs` and `nesting.rs` at both widths, `macros.rs@60`
and `strings.rs@100`, while still not fixing `strings.rs@60`.

## 24. An injected region is spliced by offset, and a reflow invents lines the host never saw

**Status:** **built** (2026-08-24, **+300 B gzip**) · **Cost:** local, not
contextual — the entry mispriced it · **Languages:** Markdown (HTML next)

### Built, and the entry's own framing was the expensive part

The entry offered two shapes and asked for a choice between them: a per-line
prefix carried through the printer, or prefix re-application as a host post-pass
after `print()`. It leaned toward the post-pass, on the precedent that
`alignCells` is a whole-text pass. **Neither was needed.**

`Doc::Indent` has always carried a **string** unit rather than a column count —
that is how a gofmt region nests a tab-indented body inside a space-indented one,
and it was written down in `doc.rs` the whole time. A host's per-line marker is
that same mechanism with different bytes. The entry's own sentence, "the
printer's `indent` carries a column count, not a string", was simply **wrong**,
and it is what made this look contextual for two days.

So the built shape is a twenty-eighth opcode, `["prefix", sel, e…]`: consume the
`sel` child, indent the body by *that child's own source text*. The host marker
is already in the tree as a `block_continuation` leaf; the opcode reads it rather
than inventing it, so no token-policy question arises. Zero matches is an empty
prefix consuming nothing, which is what lets one fence rule serve a fence at the
top of a document and a fence four lists deep. Three refusals, all because the
child is consumed unemitted: a comment on the marker, an interior node, and a
marker spanning a line ending.

`verbatim` bodies cannot double-prefix, which was the risk worth checking before
building: `verbatim` emits one `Doc::Text` holding its own newlines, and the
printer only writes an indent at a break it issued itself.

**Measured.** `nesting.md` gates 2 and 3 go 26/30 → 28/30 for markdown, 401/405 →
403/405 corpus-wide; `nesting.md@40` now agrees with prettier outright. Rust and
JS byte-identical at 405/405.

### Fixing it exposed a second defect the gate had been masking

Gate 3 reports one failure per file, and "parsed content became verbatim content"
came first. Behind it: the blank line after a fence *inside a list item* was also
being dropped. `block_continuation` is declared a token, so `each named` skips
it, and `list_item`'s trailing `["opt", "t:block_continuation", …]` emitted it
with no gap in front. A `["blank", 1]` there restores it — the FINDINGS 30
runtime bound already measures *that* gap correctly, since it sits one nesting
level shallower than the one `lists.md` needs.

Worth stating as a general lesson: **a hard gate that stops at the first failure
per file hides the second one, and a fix that "should" close a file may only
uncover what was behind it.** Re-measure the file, do not assume the count moves
by one.

### The remaining `nesting.md@80` hunk is not markdown's

One hunk survives, and it belongs to `packages/json.json`: our `array` rule
hard-breaks any array of two or more objects, while prettier breaks only when
**every** element is an object or array with **more than one** child. Verified
live against prettier 3.9.6 — four 1-key objects stay flat, two 2-key objects
break, and a mixed pair stays flat.

No predicate expresses a per-child minimum arity. `child_count` is a **total**
across siblings, so `[{a,b,c},{a}]` and `[{a,b},{a,b}]` are indistinguishable to
it. The only expressible alternative — dropping the hard branch for the
width-based one — was measured and takes JSON's own corpus from **6/6 to 4/6**,
so the shipped rule is the better of the two policies the IR can state. Recorded
as a design limit, and it is a clean instance of entry 16: JSON's own corpus
contains no array of single-key objects, so nothing saw this until a markdown
fence put one there.

### The entry as written before it was built

**Measured, 2026-08-23.** `nesting.md` is the concrete case and it fails gate 3:
`embedded region 1: parsed content became verbatim content`. A ```` ```json ````
fence inside a nested list carries the list's indent on every line, so the guest
is spliced back without it — the first line keeps the host prefix and every
later line loses it, and the region stops parsing as JSON. The Markdown package
is otherwise complete around it: gates 0 and 1 are 405/405, and this is one of
only two gate failures left. **Markdown cannot merge until this is built**, since
gates 2 and 3 are hard.

**Verified on the spliced tree in stage D, not inferred.** `nesting.md`'s first
fence is spliced like this:

```
fenced_code_block 137..224
  delimiter          137..140   ```
  info_string        140..144   json
  block_continuation 145..149   '    '   ← host prefix, emitted once
  document           149..220   lang=json
    '[{"id": 1}, …]\n    '                ← the closer's indent is inside the guest slice
  delimiter          220..223   ```
```

The guest parses at all only by luck: the list prefix is spaces, and JSON treats
them as whitespace. The host emits its one `block_continuation` *before* the
guest; every `hard` the guest invents then starts at column 0, and the closer's
indent dies with the reflow because it was inside the guest's range.

**So the defect is not block-quote-only.** It is the same splice with a different
prefix — `    ` instead of `> ` — which means the fix cannot be a block-quote
special case. And **the package cannot reach it**: there is no per-line prefix
opcode, `indent` is a fixed column count from the package header rather than the
list depth (4, 6, 8, …), and the fence rule has no ancestor predicate to ask
whether it is inside a list at all. Entry 24's two proposed shapes — a printer
prefix or a host post-pass — remain the whole menu.

A guest region is extracted as a **byte slice** of the host document, parsed by
the guest grammar, and spliced back by adding one number to every guest offset.
That works for as long as the guest's bytes are a contiguous, unmodified run of
the host's bytes. **Markdown's block quote is the first construct where they are
not**, and it breaks the design in two different places — the second of which
has no proposed fix at all.

### What a quoted fence is, and what it does

A fenced code block inside a block quote carries a `> ` continuation marker on
every line:

````markdown
> ```json
> { "a": 1, "b": [1, 2, 3] }
> ```
````

tree-sitter includes those markers in the span of `code_fence_content`, so
`injection.region_for` hands the guest parser the markers along with the
content. Measured, both shapes in one document:

```
list item:   b'{ "a": 1, "b": [1, 2, 3] }\n  '   -> json.loads OK
block quote: b'{ "a": 1, "b": [1, 2, 3] }\n> '   -> json.loads FAILS
```

The list-item form works **by luck**: its continuation is spaces, and JSON
treats spaces as whitespace. Nothing about it is a designed success. Any host
construct whose continuation is not whitespace fails the same way — the parse
fails, the region falls back to `verbatim`, and the fence body is emitted
untouched with no warning.

### The first defect: stripping breaks the splice

The obvious repair — drop the `block_continuation` children from the region's
source — was proposed by markdown's stage A with correct file, function and line
numbers, and is **wrong**. `gen_trees.convert` rebases guest offsets onto the
host with a **single additive base** and reads each leaf's text from **host**
bytes. Remove characters from the middle and that correspondence becomes
piecewise: every leaf after the first stripped marker reads from the wrong
place. Two agents measured it independently on different fences — **16 of 17**
and **21 of 23** leaves wrong, `"alpha"` coming back as `' "alp'` — and
`check_clean` only looks for `ERROR`/`MISSING`, so the corrupted tree looks
healthy.

That much has a known fix: `Region` carries retained
`(guest_start, host_start, len)` runs and the consumers use the map instead of a
scalar. It is a real change across `injection.py`, `gen_trees.py` and
`gate3.py`, and it is not the hard part.

### The second defect, and the actual finding

**The offset map repairs reading and does nothing for writing.** Strip the `> `
prefixes and the guest sees clean JSON — then the guest **reflows it**, and the
lines it emits are lines the host document never contained. Each one needs a
`> ` prefix that nothing puts back. The host has already handed off; the guest
does not know it is inside a block quote; no opcode in the package format takes
a per-line prefix; and the printer's `indent` carries a column count, not a
string.

So the boundary is wrong in a way an offset map cannot reach: **a host construct
can own a per-line prefix, and the guest can create lines after the host has
stopped looking.** Splicing is a byte-range operation and this is not a
byte-range problem.

Found by codex-Sol on the harness slice, 2026-08-22, having been asked to build
the offset map and invited to refuse it. It reproduced the first defect, built
the map on paper, and declined — which is the outcome the prompt named as
acceptable and is worth more than the implementation would have been.

### Why this is not entry 12

Entry 12 is YAML: **semantic content living in the whitespace between two
nodes**, invisible to a gate that compares nodes. This one is visible to
everything — the `> ` markers are right there in the source, in the span, in the
tree. The problem is not that we cannot see them. It is that we have nowhere to
**put them back**, on lines that do not exist until after the guest has run.

### What it would take

Not one capability, but a choice between two shapes, and this entry exists to
make that choice rather than to prejudge it:

- **A per-line prefix on the region**, carried through the printer so every line
  the guest emits inside the region is prefixed on the way out. Cheap to state,
  and it puts a host concern inside the guest's printer.
- **Prefix re-application as a host post-pass**, after the guest returns its
  rendered block, using the same continuation the host stripped. Keeps the guest
  ignorant, and needs the host rule to know how many lines came back.

The second looks closer to how `alignCells` already works — a text post-pass
after `print()` — and cell alignment (entry 18, LEDGER row 1) is the precedent
for a whole-text pass being the right shape rather than a printer change. That
is an argument, not a decision.

**Decide when:** a second host language wants it. **HTML is the likely second
and is already onboarded** — `<script>` and `<style>` inside a construct with a
continuation marker would hit the identical wall. Markdown alone is not enough
to build on, which is why this is open rather than scheduled.

**What it costs to leave:** a fenced code block inside a block quote is not
formatted. It is a common shape in real documents — quoted examples, docs that
block-quote a snippet — and it is one of the shapes Dave's headline markdown
requirement is written in. Markdown's corpus avoids it deliberately and its
report says so, so nothing is silently wrong; the construct is simply out of
reach. `probe_injection.py` now reproduces the limitation permanently, so the
next person meets the real problem instead of rediscovering the shallow one.

## 25. Transparent parens are sound against loss and blind to legality

**Status:** open · **Cost:** **contextual — one language so far** · **Languages:** Haskell

`transparent_wrappers` elides a declared node kind when it has exactly one named
child, so a formatter that removes redundant parentheses is not accused of
losing a node. Haskell needs it: ormolu rewrites `class Eq a =>` to
`class (Eq a) =>`, and without the declaration **gate 3 would reject the
reference formatter's own output**. That is not a corner case, it is the normal
path.

The declaration was measured rather than assumed, and the sound half is the
larger half. Of nine paren-drop attacks built against the Haskell corpus, **six
are rejected**, including every load-bearing one: the application spine,
precedence, associativity, a negative literal, a type arrow, a lambda argument.
All 25 `parens` nodes across corpus and reference have exactly one named child,
so the elision precondition holds wherever it fires. Nothing is being smuggled
past the gate by accident.

### The hole

`g (do x; y)` elides to `g do x; y`. Gate 3 accepts it, because the two have the
same elided signature — and **the second is only valid GHC under
`BlockArguments`**. A formatter that stripped those parens would pass every gate
and emit a file that does not compile.

So the boundary is: **gate 3 asks whether the tree still means the same thing,
and cannot ask whether the text is still legal.** Those are different questions
in a language whose grammar is extension-dependent. Node equivalence is a
property of the tree; parseability is a property of the tree *plus a set of
enabled extensions the tree does not carry*.

Found by Haskell's stage B, 2026-08-22, which recorded it rather than
"fixing" it — correctly, because the obvious fix is worse than the defect.

### Why not just drop the declaration

Because the alternative fails harder and immediately. Not declaring `parens`
makes gate 3 reject ormolu's own output on the normal path, which means Haskell
cannot onboard at all. Trading a hole that no formatter on the roster falls
into for a gate that rejects the reference is not a trade.

Nor is a narrower declaration available today: the elision is keyed on the node
kind and the one-named-child rule, and `(do …)` is a `parens` with exactly one
named child like every other. Distinguishing it needs the gate to look at *what*
the single child is, which it currently does not.

### What it would take

A predicate on the elided child's kind — "elide `parens` unless its single named
child is a `do` block" — is about the smallest honest shape, and it is a
per-language exception list rather than a general rule, which is the part worth
disliking. The general version is bigger: a gate arm that re-parses the
formatted output with the language's own front end and asks whether it still
compiles. That is a different kind of gate from the four we have — it needs a
toolchain per language rather than a grammar — and it would subsume this entry
along with several others.

**Decide when:** a second language shows the same shape, or a package actually
attempts the strip. Neither has happened. Note the class is not rare in
principle — any language with optional syntax extensions can have two spellings
that are tree-equivalent and not both legal — and Haskell is simply the first on
the roster with one.

**What it costs to leave:** nothing today. No package strips those parens, and
the corpus does not contain the shape outside the probe that found it. The risk
is a future Haskell package that discovers the elision and uses it deliberately,
which is exactly the failure a recorded limit is meant to make visible before it
is built on.

Related: entry 13, whose mechanism is the same one seen from the other side —
there, elision **cannot** fire because the node holds only anonymous tokens; here
it fires where it should not.

## 26. A token that appears only when the group breaks, at the front

**Status:** open · **Cost:** **3 of 19 divergent pairs in TypeScript** · **Languages:** TypeScript (Rust is the mirror, entry 13)

prettier writes a union that fits as `type T = A | B;` and a union that does not
as:

```typescript
type Handler =
  | ((event: Event) => void)
  | ((event: Event) => Promise<void>)
  | null;
```

The leading `|` on the first alternative **is not in the source** and appears
**only when the group breaks**. Nothing in the opcode set emits it.

### Why none of the three near-misses works

- **`trail`** adds a token in the broken branch, which is the right conditional
  — but it is *trailing*, and it is count-gated (entry 21). It puts a token
  after the last item, never before the first.
- **`autoparen`** is genuinely `IfBreak`-shaped, and it is the proof the Doc IR
  can already express this: `IfBreak` exists in the IR. It is welded to
  parentheses and to one construct.
- **`drop`** (entry 13) is the exact inverse: rustfmt *removes* a leading `|`
  the source has, and `drop` was built to express that and then parked for want
  of a caller gate 3 accepts.

So the IR is not missing the mechanism. **The package format is missing the
opcode that reaches it**, and it is missing it in both directions at once.

### The shape that would work

`["lead", "|"]` beside `trail`: emit a declared punctuation token in the broken
branch only, before the first item, consuming no child. Roughly `trail` with the
position reversed and the count gate removed. TypeScript's stage C asked for
exactly this and, told not to fake it, declined to build it — correctly. Faking
an unconditional pipe changes the flat rendering and moves the failure somewhere
harder to see.

### What it does and does not buy

**It buys three of nineteen divergent pairs**: `unions.ts` at both widths and
`strings.ts@40`, where a template-literal union grows the pipe at 40. It also
appears inside `comments.ts@80` alongside other causes.

**It does not rescue TypeScript's agreement.** 11/30 becomes at most 14/30 —
still far under the 70% floor, because sixteen of the nineteen misses are
findings 2, 6, 9, 11, 13, 15 and 20 arriving together. **This entry exists to
stop `lead` being built for the wrong reason.** It is a capability question
about two languages, not a rescue for one score, and the number it moves is
small enough that mistaking one for the other is easy.

### Why it is worth building anyway

The two-language bar is met, and met unusually cleanly: **prettier inserts a
leading `|` and rustfmt deletes one**, and the same opcode family answers both.
Entry 13 has been parked since round 3 for want of a second caller; this is the
second caller, approaching from the opposite direction. Building `lead` and
`drop` together, as one decision about leading delimiters rather than two
opcodes, is the shape to consider — and it changes entry 13's parking argument,
which was "no caller worth the bytes", not "wrong idea".

**Decide when:** together with entry 13, not before. Neither is urgent; both are
now paid for twice.

**What it costs to leave:** three corpus pairs in one language, and entry 13
stays parked with a built, tested, unused opcode. Nothing is silently wrong —
every affected pair is classified `design-limit` in TypeScript's report with the
reason named.

## 27. The reference changes which named node the tree contains

**Status:** open (recorded, not yet argued) · **Cost:** structural · **Languages:**
Ruby (1 excluded file), HTML (1), XML (1) — three references, three spellings,
one limit

Three round-4/5 languages each had exactly one corpus file declared
`[incomparable]`, and after three independent stage-C slices the three reasons
turn out to be the same reason:

| Language | Reference does | Named-node change |
| --- | --- | --- |
| Ruby | `{ … }` → `do … end` when the body stops fitting | `block` → `do_block` |
| HTML | `<br>` → `<br />` | `start_tag` → `self_closing_tag` |
| XML | `<a></a>` → `<a />` | `STag` + `ETag` → `EmptyElemTag` |

None of these is a token rewrite that linearity forbids by itself — the runtime
could emit the bytes. What stops all three is **gate 3**: the reparsed output
holds a different named node than the source did, which is precisely what the
ordered structural comparison exists to catch, and it cannot distinguish "the
formatter chose an equivalent spelling" from "the formatter lost something".

`equivalent_kinds` is the manifest field that looks like the answer and is not.
Ruby's stage A considered it and rejected it in writing: brace blocks and
`do`/`end` blocks "are not the same construct under a different name — the
reference converts one to the other, but that is a token rewrite, not a
transparent wrapper". Declaring them equivalent would make gate 3 blind to a
real class of destruction in order to buy one file.

**Why record it now rather than argue it.** Each language on its own looks like
a curiosity worth one excluded file. Three of them, on three unrelated
references, is a pattern: **references normalise between spellings that the
grammar distinguishes**, and this design has decided — correctly, so far — that
non-destruction outranks agreement every time. The open question is whether a
fourth instance should still cost a file, or whether there is a sound way to
declare a *directional*, gate-3-checked spelling equivalence that is narrower
than `equivalent_kinds`.

**Decide when:** a fourth language hits it, or someone proposes a directional
equivalence with a story for how gate 3 stays honest. Not urgent: the cost is
one file per language and every one is declared, classified and visible.

## 28. A rule cannot see that a comment is about to be flushed

**Status:** open · **Cost:** local · **Languages:** Scheme (1 file, plus a
package-wide `blank_cap` workaround)

Scheme's package needs `srcsoft` before a closing paren, so a `)` the source put
on its own line stays there. When the last thing before that closer is an
own-line comment, **two breaks are emitted for one line ending**: the package's
`srcsoft`, and the runtime's own flush of the pending comment, which prepends
its own `Hard`. The result is a blank line that was not in the source — and on
the next pass that blank *is* in the source, so it grows by one line per pass
and fails idempotence.

The package ships `blank_cap: 0` to pin it at exactly one blank, which is
stable. Stage D confirmed the cause and also confirmed the cost: `blank_cap` is
package-wide, so it additionally deletes an intentional blank after any other
attached leading comment. It is a real trade, not a corpus-local setting.

**This is not entry 7**, and stage D ruled on that explicitly. Entry 7 is a
print-time choice based on *why* a group broke — width or a comment. This is
earlier and narrower: a rule cannot ask whether a comment is pending at the
cursor, so it cannot suppress its own break in favour of the one the runtime is
about to emit. A `srcsoft` that coalesced with a pending comment break would fix
it with no new predicate and no new context.

**Decide when:** a second language hits it, or Scheme's `blank_cap` workaround
blocks something. It is cheap enough that it may be worth doing on one language.

## 29. Indentation is a repeated unit; some references indent to a column

**Status:** open · **Cost:** local · **Languages:** Scheme (2 files, from
opposite directions)

Two distinct gaps, both about the same assumption — that one indent level is a
fixed unit repeated N times.

**(a) The column is relative to a delimiter, not to the nesting level.** emacs
`scheme-mode` indents a form's continuation lines to **one column past its open
paren**, wherever that paren actually sits. The IR's `indent` is relative to the
enclosing indent level; the two coincide only when the form starts at the
current indent, and any shift — a quote mark before the paren, a form beginning
mid-line — moves them apart. `quote.scm` is the one-character case: a leading
`` ` `` puts every continuation line one column out. `long_sequences.scm` is the
large one.

The runtime already exposes the source's line structure to *breaks* — that is
the whole `src*` family — and exposes nothing equivalent to indent. **There is
no `srcindent`.** Stage D confirmed the gap is real and distinct from entry 10
(`calls.scm` proves it: the same `list` head needs different anchors according
only to source line structure), while correcting the report's claim that it is
*larger* than head dispatch — some of those lines could also be bought by a head
table.

**(b) The column has to be rendered as tabs, then spaces.** **Built**
(2026-08-23, `tab_stop`, **+352 B gzip runtime, +11 B scheme.json**).
`indent-tabs-mode` is `t` in scheme-mode, so column 8 is one tab and column 9 is
a tab plus a space. `tab_indent` means one tab **per level**, which is right for
gofmt and cannot produce this. `nesting.scm` was the clean demonstration and was
worth more than a passing file: **every column in it was correct** and it failed
on nothing but the spelling.

`tab_stop` leaves the levels alone and respells the column they add up to, at
the one point the printer writes an indent. The prediction held exactly —
scheme.json gained one header line, no rule moved, and the file is byte-identical.
`kitchen.scm` shrank from 38 diff lines to 34; `bindings.scm` and `macros.scm`
kept their size with the spelling on their already-correct lines fixed. Nothing
regressed.

Two header combinations are refused rather than reconciled: `tab_stop` with
`tab_indent` (two answers to one question), and `tab_stop` with `comment_cells`
(the alignment pass counts characters in the rendered line, and a tab is one
character several columns wide). The second refuses a combination nothing uses
today, which is the point — it would have been a silent column bug the first
time something did.

Stage D found and fixed a **validator-domain** parity defect, the fourth in as
many slices and the first that was not in the layout code: JavaScript's
`Number.isInteger` accepts values Rust's integer deserialisation rejects, so a
package could load in one runtime and refuse in the other. Both now require a
non-negative **JSON-safe** integer, and Rust stores `tab_stop` as `u64`. Worth
naming as its own shape — the three before it were all conditionals, and this
one was the accepted numeric *domain*, which a branch-by-branch hand-diff walks
straight past.

At **+352 B** this is the most expensive of the three capabilities built this
week — `paren true` was +43, the fieldless `flatten` fallback +66 — and about a
third of it is refusal message text. Worth recording as the price of a header
flag that has to be validated in two runtimes rather than the price of the
rendering, which is four lines.

**Decide when:** (a) with entry 10, since a head table and a column anchor are
the two halves of Lisp indentation and building either alone leaves Scheme short.

## 30. A node that includes its terminating newline makes the gap measure short

**Status:** **built, both halves** — runtime bound 2026-08-23 (**+389 B gzip**),
gap ownership 2026-08-24 (**+425 B gzip**) · **Cost:** local · **Languages:**
Markdown (unblocked and merging), Ruby (survivable, worked around), TOML and
YAML (unaffected by construction)

### Built — and the repair this entry proposed was the wrong one

The entry proposed walking back to the last non-whitespace byte of the previous
item, and said so with the words "looks obviously right". Measured, it is wrong:
it costs TOML **8 of its 23 agreements** and takes Markdown from 4 to 0. Two
grammars swallow different amounts.

```
markdown  atx_heading         49..81   '…Alpha\n'        the line ending
toml      table_array_element 69..169  '…"orange"]\n\n'  the ending AND the blank run
```

TOML's swallowed blank is already visible to its own rule as trailing blanks, so
peeling it counts the same blank twice and every table grew a spurious one. What
shipped strips **at most one** line terminator, plus the horizontal whitespace
either side of it. One is the unique amount that separates "the node ate its line
ending" from "the node also ate a blank something else owns" — zero leaves
Markdown short, unbounded double-counts TOML.

Re-measured with the bound: **every language except Markdown is byte-identical**
to before. Stage D proved that directly rather than inferring it from agreement
counts — parent bundle against new bundle over every corpus tree at both widths,
442 identical, 26 diffs, all Markdown.

Stage D also found a **fifth** instance of the `slice::get` returns `None` /
`subarray` clamps asymmetry, pre-existing rather than introduced here: `newlines`
answered 0 in Rust for a range past the source while the JS loop clamped. No gate
could see it, because generated corpus trees never exceed their own source. Rust
now clamps, matching `Pred::SourceMultiline`'s existing choice.

### Three bounds measured, and why the third is the one Markdown still needs

| bound | TOML | YAML | Markdown | verdict |
| --- | --- | --- | --- | --- |
| `node.end` (before) | 23/30 | 12/32 | 4/24 | Markdown's blanks unreachable |
| walk all trailing whitespace | **15**/30 | 12/32 | **0**/24 | this entry's proposal; rejected |
| **strip one terminator** (built) | 23/30 | 12/32 | 10/24 | shipped |
| recurse to deepest non-empty child | **13**/30 | **10**/32 | 10/24 | rejected |

**The reason no single bound finishes Markdown is nesting.** tree-sitter-markdown
lets *each level* swallow one more newline: a `list_item` takes its terminator
and the blank that separates it from the next item, the enclosing `list` takes
one more, and the `section` above that takes another. One terminator reaches one
level. Recursing reaches the innermost, which is why it fixes Markdown's lists —
and it also strips TOML's and YAML's blank runs, which their own rules already
render, costing them 10 and 2. **The two languages want the walk to stop at
different depths, and the depth that is right depends on what the rule emits,
which the runtime cannot see.**

Measured the package-side alternative too: `["blank", 1]` at the end of
`list_item`, reading the item's own trailing blanks the way TOML's table rule
does. It takes the gates from 401/405 to 395/405, because the item's last child
has already swallowed the newline the blank count needs.

So Markdown's loose-versus-tight list distinction — the blank line between items
of a loose list — is **not reachable** with a runtime bound or a package rule
today. That is this entry's remaining half, stated precisely rather than as "the
package needs work".

**The gate-3 failure is not two lists merging.** That was this entry's own
guess, and stage D disproved it by reading the reparse rather than reasoning
about CommonMark. `lists.md` fails because rendering a loose list tight drops a
**zero-width `block_continuation`** from the last nested item:

```
list_item[2]/list[1]/list_item[1]/paragraph:
  2 named children became 1  (['inline', 'block_continuation'] vs ['inline'])
```

The blank that produced that continuation sits *inside* the preceding
`list_item`, one level deeper than one terminator reaches. Prettier keeps the
blank, so `check_gate3.py` accepts the reference — the gate is right and must
not be relaxed.

**Every package-side route was measured in stage D, and all of them lose.**
Baseline is gate 3 26/30, agreement 12/24.

| expression | gate 3 | agreement | what happened |
| --- | --- | --- | --- |
| `["blank", 1]` at the end of `list_item` | 20/30 | 10/24 | the 395/405 result above; still fails `lists.md`, and breaks comments/kitchen/list_markers |
| the same, plus dropping `list`'s trailing blank | 20/30 | 10/24 | identical |
| `["blank", 1, ["list_item"]]` as the list separator | **18**/30 | 8/24 | always-loose; nested and quoted items **escape** their list |
| `["hard"]` then `["blank", 1]` | 16/30 | 8/24 | same escape, worse |
| `["srcline"]` as the separator | 16/30 | 8/24 | always-loose |
| `["srcgap"]` as the separator | 26/30 | 12/24 | inert — adjacent items share a boundary, so the gap is empty |
| `list_item: ["verbatim"]` | 22/30 | 12/24 | a dodge that does not even dodge; section blanks still fire |

**The prefix is why "just insert a blank" cannot work.** A nested or quoted list
item carries the *next* line's indent or `> ` as a `block_continuation` inside
the **previous** item's verbatim. Any extra `Hard` between items lands the next
marker at column 0, and the item leaves its list or its quote. A floor fires
exactly there, which is exactly where the prefix lives — so the floor form is not
a patchable version of the trailing-blank form, it is the same defect one step
earlier.

### The half this entry did not have

**A correct measurement is not a blank-line policy.** Markdown's `verbatim`
blocks *emit* the swallowed terminator as content, so the separator's `hard` had
already manufactured a line break by accident — which is why `links.md` and
`strings.md` agreed *before* the blank policy and stopped agreeing after it.
Correct measurement adds a second break on top. Reconstructed nodes such as
`atx_heading` want the recovered newline; `verbatim` nodes do not, until the
package stops emitting the terminator.

The package answer is three separator shapes rather than one, because Markdown
blocks end in three different places — a `verbatim` block past its own newline, a
`section` wrapper past the blank that separates it from the next section, and a
paragraph inside a block quote *at* its trailing `>` continuation. With those,
Markdown reaches 10 of 24 and both gate 0 and gate 1 are perfect. That is a
package fact, not a second runtime bound, and it is why this entry's remaining
half is open rather than blocked. (Markdown now reaches **13** of 24: the 10 was
measured before `html_block` was dropped from the `blocks` floor, and before
FINDINGS 24 was built. The bounds table above is a controlled comparison taken
against the package as it stood then, so its cells are left as measured.)

**This is now the only thing between Markdown and a merge.** With entry 24 built,
gates 2 and 3 stand at 28/30 for markdown and 403/405 corpus-wide, and every
remaining failure is `lists.md` at both widths. Zero stale, zero unreviewed, zero
`package-bug`, review coverage 100%.

### Capability 1, specified — and it is not the capability that was approved

Dave approved "a package-visible source-gap newline predicate". Spiked and
measured on 2026-08-24, in both runtimes so parity could not mask the result:
**that is not the shape, and neither is any variant of it.**

**The spike.** `content_end` recurses into the last non-empty child instead of
stripping one terminator, bounded at depth *d*. Both runtimes, gate 1 green at
every setting, so these are real gate numbers rather than parity noise.

| gap bound | markdown gate 3 | markdown agree | TOML gate 3 | TOML agree | YAML gate 3 | YAML agree |
| --- | --- | --- | --- | --- | --- | --- |
| **1 — one terminator (shipped)** | **28/30** | **13/24** | 30/30 | 23/30 | 32/32 | 12/32 |
| 2 | 22/30 | 11/24 | 30/30 | 15/30 | 32/32 | 12/32 |
| 3 | 22/30 | 11/24 | 30/30 | 13/30 | 32/32 | 12/32 |
| unbounded | 22/30 | 11/24 | 30/30 | 13/30 | 30/32 | 10/32 |

**Every depth greater than one is worse than the shipped bound, for markdown
itself.** Not "worse for TOML, better for markdown" — worse for markdown. A
package-selected depth, a header integer, a per-rule depth: all of them are
choices along an axis that has no good value.

**Why, and it is visible in the failure text.** The two bounds fail in *opposite*
directions:

```
depth 1   list_item/paragraph: 2 named children became 1   ← a continuation LOST
depth 2+  list_item:           2 named children became 3   ← a continuation GAINED
```

Under-measure and the blank is never emitted. Over-measure and it is emitted
**more than once**, because a single source blank is simultaneously visible to
`list_item`'s trailing `blank`, to the enclosing `list`'s separator, and to
`section`'s `blocks` floor. Three rules, one gap, three renderings of it.

**So the axis is not depth. It is ownership: which rule is allowed to spend a
source gap, given that several can see it.** That is a different capability from
the one approved, and a larger one.

**What it also is not.** The other half of the earlier diagnosis — that a break
between list items escapes the list, because the next line's indent lives inside
the previous item's verbatim — was re-measured after FINDINGS 24 shipped and is
**not** a blocker. The tree really does put it there:

```
list_item 117..134
  list_marker_minus 117..119  '- '
  paragraph 119..134                      ← verbatim, emits 'nested tight\n  '
    inline             119..131  'nested tight'
    block_continuation 132..134  '  '     ← the NEXT line's indent, inside THIS item
```

but the escape only ever happened because the floor forced a blank at *every*
boundary including nested ones. Under a correct measurement the nested boundary
correctly takes no blank, and the outer boundary's trailing continuation is
**zero-width**, so the break lands at column 0 where it belongs. Confirmed in the
spike: the nested list stays tight, and the only remaining defect is the extra
blank from double-counting. Wrapping the separator in the new `prefix` opcode was
also tried and changes nothing (18/30 either way), which is the right answer —
`prefix` puts a marker on lines we invent, and this marker is one the source
already had.

**The three shapes worth pricing, none of them costed yet:**

1. **Claim-once on the source gap.** A gap a `blank` renders is marked spent, so
   an enclosing rule measures zero. Needs a tie-break rule — evaluation runs
   outside-in, so first-writer-wins hands the gap to `section`, which is the
   wrong owner. Innermost-wins is what markdown wants and is the harder one to
   implement, since the outer rule must emit before it knows.
2. **A package-declared gap owner.** The header names which node types may spend
   a gap between which children — markdown would say `list` owns the gaps between
   `list_item`s. Package data rather than runtime policy, which is this project's
   usual preference, and no tie-break is needed because the package states one.
   Costs a header field and a new kind of cross-rule coupling.
3. **Accept it.** Markdown ships blocked, or `lists.md` leaves the corpus. The
   second is corpus-fitting and should not be on the table; the first means the
   sixteenth language never merges.

**Recommendation: shape 2.** It states the answer as data, needs no tie-break,
and keeps the runtime bound at the value that is already right for every other
language. The one fact that would change it: if a second language turns out to
want gap ownership too and wants it *dynamically* — a rule that owns the gap only
sometimes — then a header list cannot say that and shape 1's protocol is the real
requirement.

### Built — option A, and the measurement is what chose it

Dave took shape 2, the package-declared owner. `gap_owner` maps a parent type to
the child types whose **following** gap that parent owns. For a declared pair the
gap is measured to the child's deepest non-empty descendant; every other consumer
keeps the shallow bound. Markdown declares one line:

```json
"gap_owner": { "list": ["list_item"] }
```

**The part that does not fall out of the design**, and the reason the first
attempt at it still scored 22/30: the node's own **trailing** blank measure must
keep the shallow bound *unconditionally*. A nested `list`'s trailing `blank` and
the enclosing `list`'s separator can otherwise see the same newline and both
render it — which is the same double-count as the global-depth spike, just one
level down. Splitting the two measurements is four lines and it is the whole
difference between 22/30 and 30/30. Both runtimes carry a test for it.

Validator domains were matched deliberately rather than discovered later: Rust
deserialises a map of node type to a set of node types, and the JS loader checks
the same shape instead of accepting what serde would reject. That is FINDINGS
29(b)'s lesson applied before it could bite, and both runtimes test the
acceptance domain.

**Measured, everything green:**

```
0-coverage       405/405   1-agreement      405/405
2-idempotence    405/405   3-nondestruction 405/405

markdown   15/24 agreement, 0 stale, 0 unreviewed, 0 package bug
corpus     251/384, review coverage 100%
TOML 23/30 and YAML 12/32, both byte-identical to before
```

`lists.md` now matches prettier at both widths, so its two accepted-divergence
records were retired rather than re-argued. `./test.sh` exits 0 with the
sixteenth language in it.

**What this entry cost in total, against what it predicted.** The entry proposed
walking to the last non-whitespace byte and called it "obviously right"; that was
measured wrong. It then framed the remainder as a choice of depth; that was
measured wrong too, and in a way that no amount of re-reading would have found —
every depth is worse than none. Both errors were the same shape: **reasoning
about where a bound should sit, when the question was who owns the thing being
bounded.**

**`share_line` is entry 9, not this entry.** It still decides
suffix-versus-own-line from the last child's `end`, a second spelling of "where
does this item's content actually end". Unifying it onto `content_end` is the
right spelling, but it is a comment-attachment change and was deliberately left
out so the "every language but Markdown is identical" measurement above stays
true. Stage D found the leaf that heuristic misses, and a later investigation
(`.ai/done-share-line.md`) found that the substitution does not fix it and that
the direction claim made here was wrong in both particulars — see entry 9, which
carries the correction. It is a live bug wanting its own slice, and a larger one
than a boundary substitution.

### The entry as written before it was built

`blank` measures the source gap between two items by counting newlines between
the previous item's end and the next item's start. That is correct only if a
node's range stops at its content. When a grammar lets a block node **swallow
the newline that ends its own line**, every gap after such a node measures one
newline short, and `blank` cannot tell "the source had a blank line here" from
"the source had none".

Markdown is where it bites hardest. In `headings.md` the `atx_heading` for
`# Alpha` spans 49–81 while its `inline` ends at 80, so the node covers the `\n`
that ends the line; the blank line before `## Bravo` is then measured as zero.
Both available policies are wrong, in opposite directions:

- `["blank", 1]` under-inserts wherever a block ate its own newline — most of
  `headings.md`.
- `["blank", 1, [block types]]` makes the cap a floor and fixes those, then
  over-inserts in `links.md` and `strings.md`, where adjacent blocks genuinely
  have no blank and prettier keeps none. **Both files matched before the floor
  and stopped matching after it**, which is the cleanest demonstration available
  that this is not a policy choice.

No package expression distinguishes the two cases: both present to `blank` as a
zero-newline gap.

**Ruby hit the same shape and survived it.** A heredoc body is a program-level
sibling that begins with its own newline, so a statement separator emitting
`hard` manufactured a blank line. There the fix was in reach — `srcsoft` mirrors
the source's own break instead of forcing one, and the `;` branch supplies its
own `hard` — because Ruby needed to *suppress* a break rather than *discover* a
missing one. Markdown needs the missing one, and mirroring cannot invent it.

**What it would take.** Either a gap measurement that walks to the last
non-whitespace byte of the previous item rather than trusting `node.end`, or an
opcode that reads the source gap the way `srcgap` does and exposes its newline
count to `blank`. The first is a runtime correction with no package surface and
would change nothing for any language whose grammar does not do this; the second
is a new opcode. The first looks obviously right and that is exactly why it
wants measuring before it is built — `srcgap` already reads the same bytes, so
the two are closer than they look.

**Decide when:** whenever Markdown is picked up again. It is the one thing
standing between that package and a blank-line policy, and the package cannot be
finished around it. Recorded now, from `wt/lang-markdown`, which **refuses on two
files and is not merged** — so this is a measured claim about the IR from a
package that does not yet work, and should be re-confirmed when it does.

## 31. A separator cannot compare a leaf across adjacent siblings

**Status:** open · **Cost:** local · **Languages:** Haskell (all three of its
accepted divergences reduce to this)

`blank`'s operands are a list of node **kinds** and a list of literal
**spellings**. Neither can express "these two siblings share a name".

ormolu's top-level blank-line rule is the case, and stage D established it by
experiment rather than by reading the report's assertion. **ormolu inserts a
blank between every top-level pair except a same-name group:**

```
add a b = …                    -- function, name `add`
                               -- blank inserted
scale x = …                    -- function, name `scale`

sigDiff :: Int                 -- signature, name `sigDiff`
                               -- blank inserted
other x = 1                    -- function,  name `other`

same :: Int                    -- signature, name `same`
same = 3                       -- function,  name `same`   -- NO blank
```

The discriminator is the **binding name**, not the node kind and not the source
gap. A kind-based floor gets the first two right and the third wrong; preserving
the source gap gets the third right and the first two wrong. The only package
expression left is enumerating this corpus's identifiers in the spellings list,
which is a rule that fires on one corpus and no other.

What it wants is small and it is worth saying precisely, because it is easy to
mistake for something expensive: a **separator predicate that compares a selected
leaf across the two siblings it sits between**. No rendered widths, so it is not
entry 1. No ancestor state and no dispatch change, so it is not entry 10. No
second pass. It is one comparison, available at the point the separator is
already being evaluated.

**Decide when:** a second language hits it. Haskell's builder asked for it
independently of the reviewer, which is worth one line of corroboration but not
two languages.

## 32. Layout selected by the source's span, not by width or by one break

**Status:** **built** (2026-08-23, `source-multiline`, **+42 B gzip**) ·
**Languages:** Haskell (built it), JavaScript (prettier's `objectWrap`, named but
not yet claimed)

A reference class no entry named: **the layout of a container is decided by
whether its source spanned more than one line**, as a whole, rather than by
whether it fits a width or by where a single break sat.

The `src*` family mirrors **one break position** — did the source break *here*,
before the child under the cursor. That is the wrong question for ormolu, which
asks whether the author broke the container *anywhere* inside it. A `group` is
the other candidate and is wrong by construction rather than by degree: it is
width-driven and ormolu is width-inert.

Stage D checked the shape by building the inputs that separate "the author broke
this container" from "there is a newline somewhere in the span" — a nested broken
list inside a flat outer list, a block comment carrying an embedded newline, a
Haskell string gap, and a newline inside the tested node but outside its braces.
**ormolu goes multiline on all four**, so the implemented predicate and the
reference's rule are the same rule, and the span-based spelling is faithful
rather than approximate.

**This is prettier's `objectWrap: preserve` too**, which JavaScript's stage B
named as a trap: an object literal whose source has a newline after `{` stays
expanded even when it fits flat, and a plain width-driven `group` is exactly the
`collapse` setting a naive package implements. JavaScript can pass its corpus
with a group and diverge on real input. Now that the capability exists, that is a
package edit and a re-review away.

---

## 33. A flat `fill` separator does not flush a suffix, and a line comment then eats the next one

**Status:** **built** (2026-08-23, **+123 B gzip runtime**) · **Cost:** local ·
**Languages:** JavaScript (built it, and took the pickup it had been blocking),
TypeScript (was latent-unsafe; now has the corpus file)

### Built — the invariant restored at the Line, not a change to `fill`

Every `Doc::Suffix` is emitted with a `Doc::BreakParent`, so a queued suffix
means the enclosing group is already open and a break is due before the next
content. A `fill` separator is the one place in the printer that picks its own
mode without consulting forced breaks, so it alone can reach a `Line` flat with
a suffix still queued. The repair is to say so at the `Line`: **if suffixes are
pending, this separator breaks.** Four lines in each runtime.

**The regression experiment came back empty, which is the reasoning confirming
itself.** `fill` is used by CSS, JSON and TypeScript, so forcing this break could
have moved packing anywhere. With the runtime change and no package change,
every language scored identically — 235/358, all four gates green, not one byte
of corpus output moved. Outside a fill, a pending suffix already implied a
broken group, so there was nothing else for the rule to change.

**JavaScript then took the pickup gate 3 had refused.** `javascript.json` gains
the `fill_list` def TypeScript already had, and `sequences.js@80` becomes
agreement. `comments.js` keeps its two runtime-attachment hunks (entry 9) and
all six of its comments.

`corpus/src/typescript/comment_fill.ts` is the file neither existing corpus
could be. Verified it earns its place rather than assumed: with the fix reverted
it fails gate 3 with two comments lost **and** gate 2 as non-idempotent, and
passes with it. Also verified valid under `tsc 5.9.3 --strict`, because the
previous TypeScript slice classified a divergence against a file the compiler
rejects.

### The entry as written when it was open

TypeScript's stage D found the old JavaScript note "`fill` mishandles suffix
comments" to be stale, and it was right about TypeScript: `fill` preserves
`BreakParent` now, and `sequences.ts@80` came back as agreement. JavaScript's
`sequences.js@80` is the same shape and the same one-line package edit, and
applying it **destroys data**:

```js
const arr = [
  1, // trailing on the first item
  // own-line comment between items
  2,
```

becomes

```js
const arr = [
  1, // own-line comment between items // trailing on the first item
  2, /* block comment inline */
```

Two comments on one line, the second inside the first. `// trailing on the first
item` is no longer a comment at all — it is text inside another comment, and
gate 3 reports it as lost. Reversed, too: the suffix of item 1 is emitted
**after** the leading comment of item 2.

**The mechanism is exact and is not about comments.** `Doc::Suffix` is deferred
into a `suffixes` vector and flushed at the next **breaking** `Line` / `Soft` /
`Hard`. A fill separator that stays flat is not a break, so it does not flush.
The suffix therefore outlives the item it belongs to and lands after whatever the
next item emits first — which, for a leading comment, is on the same line. `each`
never shows this because every separator in a broken group *is* a break.

So the repair is not "make `fill` carry comments". It is that **a fill separator
must break when a suffix is pending**, the same way a `BreakParent` already
forces the enclosing group. Either that, or `fill` refuses when it is handed a
run with suffixes — which is what the old, now-stale note believed already
happened.

**`BreakParent` reaching the enclosing group is not enough, and that is the
subtle part.** It forces the group open; it does not force the *particular
separator* the comment sits beside. Entry 8 records `fill` and comments as an
interaction; this is the sharp end of it, and the severity is different from
everything else in that entry: not a worse layout, but code deleted.

### How it was found, which is the recurring part

By taking a pickup another language's review had priced. TypeScript's report said
the coupling was stale and named JavaScript; the claim was true for TypeScript
and false for JavaScript, because **`sequences.ts` has a number array with no
comments and `comments.ts` has no number array, so nothing in that corpus routes
a commented number array through `fill`.** JavaScript's `comments.js` does.

This is the exact mirror of the `decorators.ts` finding from the same review — a
rule shared by two languages, clean in one only because that corpus never probes
it. Twice in two consecutive slices, in opposite directions, between the same
pair of languages. **A cross-language "this is stale, language X can pick it up"
is a hypothesis about X's corpus, not a measurement of it.**

And TypeScript is **latent, not safe**: the same `fill_list` sits in
`typescript.json` today, and the first commented number array a user writes hits
it. Gate 3 catches it on our corpus. Nothing catches it on theirs. Stage D
reproduced the destruction in **both** runtimes on an off-corpus TypeScript
commented number array, so this is the shipped behaviour of a merged package and
not a JavaScript-only hazard.

**TypeScript should not be called safe until three things exist**: the runtime
either breaks a fill separator when a suffix is pending or refuses that fill;
mirrored Rust and JS unit tests; and a commented-number-array file in the
TypeScript corpus, so gate 3 owns the regression instead of this entry. *All
three now exist; the first was the option taken.*

---

## 34. A comment anywhere in a list turns off packing for the whole list

**Status:** open · **Cost:** contextual — a rule cannot see comment decoration ·
**Languages:** JavaScript (`comments.js`, both widths), TypeScript
(`comment_fill.ts`, both widths)

Found by FINDINGS 33's stage D, as the *other* thing wrong with a commented
`fill` once the destruction was fixed. Distinct from entry 9 (where a comment
attaches) and from entry 8 (how `fill` packs an ordinary run).

prettier packs a numeric array — and abandons packing entirely the moment any
comment appears in it:

```js
const b = [1, 2, 3, …, 23];        // packs: "1, 2, 3, … 22," / "23,"
const a = [1, 2, 3, // note
           4, …, 23];              // every item on its own line
```

**It is retroactive, and that is the part worth recording.** The stage-D report
described it as prettier stopping "packing the remainder"; measured, it un-packs
the items *before* the comment too. `1`, `2` and `3` each get their own line
although nothing about them changed. So it is not a barrier the fill runs into
part-way — it is a property of the whole container, decided once by *whether the
container contains a comment at all*. The smallest case shows it: a six-element
array that fits flat becomes six lines because one item carries a trailing `//`.

Ours resumes the general fill after each comment-forced break, so it packs both
sides. The mandatory break itself is correct and is FINDINGS 33; what remains is
the policy either side of it.

**A package cannot reach this.** Comment attachment is runtime-owned and runs
before any rule, so no predicate in the `count` / `child-count` / `all` / `text`
/ `multiline` family can ask "does this node contain a comment" and route to
`each` instead of `fill`. That is the missing capability, and it is one
predicate rather than a new opcode — `fill` already does both behaviours.

### Why the probe cannot be made to agree, which answers the obvious objection

Stage D noted that `comment_fill.ts` bundles this with entry 9's attachment and
suggested a future split into a minimal destructive case. Measured, **no
commented-fill probe can agree with prettier**: the smallest one that exercises
the construct at all — one trailing comment on a short array — already trips
this entry. A split would produce a second file carrying the same two ledger
records, not a clean one. The bundling is a property of the construct, not a
defect in the probe, and entry 16's usual complaint does not apply here.

---

## 35. A container's per-line marker can be sealed inside the sibling above it

**Status:** resolved, 2026-09-09 · **Cost:** package rules only; no runtime
capability · **Languages:** markdown (originally off-corpus; now covered by
`blockquotes.md`)

**Resolution corrects the missing-capability diagnosis below.** The marker is
in the previous subtree, but already in the right *emission order*. The
`hard_blocks` separator then inserts a newline between that marker and the
paragraph it belongs to. A quote-specific separator using `srcsoft` sees their
adjacent source ranges and emits nothing there. Replacing the item's trailing
`blank` with `srcsoft` supplies the line ending before its marker; adding both
would double-count the gap after a nested fence (`nesting.md`). Headings also
consume their optional trailing marker after their own `hard`.

The exact repro, a nested quoted list followed by a paragraph, and a quoted
list followed by a heading now agree with Prettier. `blockquotes.md` was
formatted, reparsed and formatted again with **both runtimes at 80 and 40**:
the two outputs are byte-identical. The tree shape was observed correctly;
the claim that it requires cross-sibling attachment was not. Historical
diagnosis and failed experiment follow.

A block quote's blank line may be spelled `>` or `> `. Either way
tree-sitter-markdown attaches that marker to the block *above* it as a trailing
`block_continuation`, because that is where the line it terminates began. For
most pairs of blocks nothing goes wrong: the separator in `blocks` emits the
break, the marker follows it, and the next block starts on a marked line.

Two shapes break, and they are not the same defect.

**The first was an operand order and is fixed.** `fenced_code_block` ends its
own line, so it emitted the trailing marker and *then* its `hard` — putting the
`>` on the closing fence's line:

````text
> ```>
                        <- and the quote ends here
> after                 <- no longer quoted
````

Swapping the two operands fixes it, `blockquotes.md` covers it, and it is
recorded here only because the second shape looks identical and is not.

**The second was attributed to tree shape.** A quoted list followed by a
paragraph in the same quote:

```text
> - one
> - two
>
> after the list
```

(That fence says `text` and not `markdown` on purpose. A ` ```markdown ` fence
injects the markdown formatter into its own body, so labelling it honestly made
this entry reproduce its own defect every time the file was formatted.)

The `> ` that begins the paragraph's line is a child of the **last
`list_item`**, one level inside `list`. So `list_item` consumes it, the list's
own range ends after it, and the paragraph begins with nothing in front of it:

```text
> - one
> - two
>>                      <- the item's marker and the paragraph's, same line
after the list          <- outside the quote
```

Adding `["srcsoft"]` before the item's trailing `blank` separates the two
markers — the doubled `>>` becomes two lines — and does nothing for the
paragraph, which still starts unmarked; it also costs one corpus file. So half
the defect is reachable from the package and half is not.

**Original diagnosis (disproved above): what is missing is not an opcode.** The marker is in the tree, exactly once,
in the wrong place for the rule that needs it. `prefix` (entry 24) is the
nearest existing capability and points the wrong way: it takes a marker the
current node owns and pushes it down onto lines the node's guest invents. Here
a node needs a marker its *previous sibling's descendant* owns. That is the
same class as YAML's entry 9 — a token attached inside the preceding subtree
that a package cannot reach — and it is the third language to hit it, which is
the trigger this file exists to record.

Until then the output is not the same document, which puts this above every
padding or blank-line divergence in the queue. Repro:
`> - one\n> - two\n>\n> after\n`.

---

## 36. A blank line between two blocks is a node, and it gets a separator of its own

**Status:** resolved, 2026-09-09 · **Cost:** runtime trivia classification,
mirrored in JS and Rust; no opcode added · **Languages:** markdown (originally
43 files in the `~/w` sweep; now forced by `sections.md` and
`leading_sections.md`)

**Resolution corrects the proposed Doc-level fix below.** `whitespace_nodes`
declares kinds whose whitespace-only leaves are consumed before runtime
comment attachment and gap measurement. Markdown declares `section`. The
previous content end stays put when such a leaf is consumed, so the next real
item measures one source gap across it and receives one separator. Meaningful
sections remain items. Non-leaves and injected language roots cannot disappear;
the containing subtree must pass source/range validation before any trivia is
consumed. Comments attach across it rather than to it.

This is a new language fact available to every package, not a Markdown loader
special case. It requires `et-doc-rules/2` so older runtimes refuse the package
instead of silently ignoring the header. Version 1 packages remain supported;
the opcode set stays at 29 and the three sanctioned mutations are unchanged.

The harness also needs an independent `whitespace_nodes = ["section"]`
manifest declaration: its raw named-child count rejected **Prettier's own
output** when the leading leaf disappeared. Gate 3 now excludes only these
declared whitespace-only leaves, retaining meaningful sections, descendants,
injection boundaries and the universal comment check. No mutation generator
or oracle was weakened: all 792 destructive mutations are rejected (782 before
this session's added fixtures).

The exact front-matter/heading boundary and a leading three-blank-line run now
match Prettier. Both changed fixtures were formatted, reparsed and formatted
again in JS and Rust at widths 80 and 40: all first and second outputs are
byte-identical. The diagnosis of literal blank leaves plus two separators was
correct; the claim that the separator needs to inspect an already-built Doc
was not. Historical evidence and proposed mechanism follow.

**Measurement correction:** the exact `---\nname: x\n---\n\n# Title\n`
repro on the original runtime has 1, then 3, then 5 blank lines after the
metadata. `document` uses `hard_blocks`, so each pass adds two hard breaks;
neither those breaks nor the whitespace leaf's text is bounded by `blank`'s
cap. The original `sections.md` fixture had no front matter; the regression
boundary was added here rather than already being covered by that file.

tree-sitter-markdown gives a run of blank lines between two blocks its own
`section` node. That node has no named children, so it is emitted as a **leaf**
— its text, `"\n"` or `"\n\n"`, verbatim — and then the separator on each side
of it fires as well. The blank is counted twice, once as content and once as
layout, and the second copy survives into the input of the next run.

Two shapes, one cause:

```text
---                      ---
name: x                  name: x
---            ────▶     ---
                                         <- prettier writes one blank here;
# Title                                     we write two, then three, then …
                         # Title
```

```text
                         (three blank lines)
                ────▶
# Title                  # Title          <- prettier strips leading blanks
```

**It is not `blank_owner`** (LEDGER 21), although it looks like it. That field
subtracts the blanks a node's *own* text already carried, and it works because
the separator is the only other thing emitting them. Here the empty node is an
*item*, not the thing before one: `document` separates it from its neighbours
on **both** sides, so any subtraction has two separators to pay and no way to
tell which. Measured: `document` on a `blank`-based separator with `section`
declared as a blank owner gives two blanks after front matter instead of three,
and still not the one prettier writes.

**Original proposal (superseded above): a separator that vanishes.** `each` evaluates its
separator between every adjacent pair; nothing in the language asks whether the
item on either side emitted anything at all. Every other opcode is a function
of the *tree*, and this would be the first that is a function of the **doc
already built** — which is why it is recorded rather than added. The cheap
version, a predicate like `["empty"]` that tests whether the node under the
cursor has no named children, does not help: the separator runs between items,
and both of this one's separators would see the same answer.

`blank_cap` does not reach it either, for the same reason `blank_cap` did not
reach `indented_code_block`: the newlines are inside a node's text, where no
gap measurement looks.

## 37. A comment after a line-end operator has no stable place once the operator leads

jq is usually written with `|` at the end of a line; the package prints it at
the start of the next one. A comment after the operator is then on the wrong
side of it:

```text
.a |              .a                 .a
# why      ───▶   | # why     ───▶   | .b # why
.b                .b
```

The first run leads `.b` with the comment, so it lands on the operator's line.
The second run reads it there as trailing the `|`, and moves it again. With
`| # note` in the source the comment drifts to the end of the *next* stage,
which is usually not the one it describes.

No rule can fix this. Rules do not see comments (FINDINGS 9), so a package
cannot ask whether one is between the operator and its operand, and the item it
attaches to is chosen before any rule runs. Laying the operator out with a
`hard` break when it has a comment needs the same missing predicate. Leaving
the operator at the end of the line is stable, but gives up the layout.

**Fix: `comment_before`**, a header field naming the operators. Attachment
moves the comment in front of a listed node: it trails the previous item when
the operator ended that line, and otherwise leads the operator. Both are places
where the next run reads it back unchanged. A listed node that is its parent's
first child is left alone, because a unary `-` there has nothing before it to
trail. (jq puts the `-` of `{a: 1 | -2}` straight after the `|`, so that one is
still treated as binary.)
The first comment moved this way also carries its source gap and its line break
onto the operator, so a `blank` or `srcline` separator measures the comment it
now prints before. Only `jq` declares the field, so no other package's output
can change.

It does not suit an operator printed inline: `.a |= .b` keeps `|=` on the line,
so a comment moved in front of it still parts it from its operand. jq lists the
binary operators that lead a line and leaves out the assignments and
comparisons.

It costs 243 B of gzipped JS bundle (105 for the field, 138 for the gap and
first-child rules) and 4,096 B of the Rust `docfmt` binary. A package that does
not set the field prints what it did before: 532 runs over 266 trees in other
languages are byte-identical.
