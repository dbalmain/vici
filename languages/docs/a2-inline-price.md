# What A2 costs, measured before any of it was built

`docs/prose-projection.md` schedules A2 as five slices and quotes a payoff for
each. This is where those figures come from: a feasibility spike run on
`archive/spike/a2-price` against the frozen commit
`f2819822fa033987e86db79143ab8ffecb900a35`, which priced the inline grammar,
ported its scanner, and classified every paragraph A1 refuses -- before a line
of A2 was written.

It is a **dated measurement**, not a live one. Everything below is as it read at
that commit; where the tree has since moved, the next section says so rather
than the figures being quietly restated. Nothing here was remeasured to make it
agree with today.

## What has moved since

A2.0 has been built. **None of the report's shipping figures moved**, and the
one number that looks like it moved was never a measurement of this stack.

| Figure | Measured here | Measured today | |
| --- | ---: | ---: | --- |
| Inline blob, gzip | 43,110 B | 43,110 B | Unchanged. `web/data/blobs/markdown_inline.blob.json` is 450,325 B raw, and 43,110 B under this report's own metric, `gzip.compress(data, 9)`. |
| Block blob, gzip | 48,893 B | 48,893 B | Unchanged. `web/data/blobs/markdown.blob.json`, 469,172 B raw, same metric. |
| Scanner replay, markdown | 3,127 calls | 6,452 calls | **Not this stack.** The committed traces under `corpus/scanner-traces/markdown/` contain 6,452 `"op":"scan"` records and are byte-identical before and after A2.0. |

> **Corrected 19 September**, after a review counted the artifacts rather than
> reading this table. Every row above previously asserted a change. Two of them
> quoted shipped sizes -- 43,556 B and 50,464 B -- that the generated blobs do
> not reproduce under the metric this report defines; they are not a measurement
> of anything in the tree. The third named a cause that is false in both halves:
> it said "not a new corpus", and a new corpus is the entire explanation. The
> 3,127 was a **stale comment** in `harness/test_ts_transcode.py`'s scanner
> floor, written when it was true and never updated as the markdown corpus grew
> underneath it -- 3,127 at `cf34120`, then 5,347 at `dcb790a`, 5,714 at
> `168945e`, 6,452 at `1d4a2db`, all of them before this stack begins. `f076d9a`
> corrected the comment to match the traces it had always been describing.
> `harness/scanner_record/trace_scanner.c`'s 65,535-byte truncation fix is real
> and is in this stack, but it is not what changed this number: markdown's
> traces did not change here at all, and the fix is load-bearing only for
> `markdown_inline`, whose traces are new.

Two of the report's own qualifications have also been answered. The
`MIN_INTERPRETER_TESTS` failure it leaves visible in Appendix A is fixed --
`harness/node_suite.py` reads the TAP `1..N` plan rather than counting reporter
lines. And the "secondary-grammar manifest/package schema is not designed here"
uncertainty is now `[[secondary_grammars]]` in the manifest, with
`harness/probe_secondary_grammar.py` gating the 2,553 ranges this report
predicted.

The payload decision the report asks for as A2.0's exit criterion was taken: the
table is a separate lazily-fetched asset, not bundled. See
`web/README.md`.

> **Corrected, 19 September.** A2.0 attached on the browser's general parse
> path, as the slice below described. That is no longer the default. The
> attach stretch was measured at **354 ms median / 399 ms max** on
> `docs/onboarding/FINDINGS.md` (199 KB, 594 ranges), with `parse()` going
> 448 ms → 807 ms, and nothing reads the result. `web/js/lang.js` `parse()`
> now gates attachment behind `{ secondaries: true }` / `?secondaries=1`,
> default off. The harness producers are unchanged, so the 2,553-range
> agreement gate still measures attachment. This report remains a dated
> record of what A2.0 was built to do; `docs/prose-projection.md` and
> `web/README.md` are the live ones.

One figure is **corrected in place** rather than moved: A2.1's block-hazard count
in section 5 read forty and is thirty-five. That is an arithmetic correction
against the report's own `E2-COVERAGE.json` -- a count quoted against the wrong
denominator -- not a remeasurement, and it is marked where it occurs.

## Executive summary: price and shape

- Scanner-port price: **9,130 B source / 462 B packed**, with no new VM opcode
  found; replay is green over 8,631 calls. Budget **0.5–1 day** for production
  review/fuzz/trace landing.
- Inline grammar blob/runtime price: **450,325 B raw / 43,110 B gzip** for the
  transcoded blob including the 462 B scanner. That alone is +218% over the
  measured 19,770 B formatter runtime; the effective separate-asset payload
  becomes 62,880 B.
- Real A2 construct coverage: **2,532 of the 2,553 `inline token` refusals
  (99.2%) are safe-only**, giving 3,068 paragraphs / 60.6% including A1. If A2
  retains A1's ASCII-only policy, that falls to 2,168 / 42.8%; this policy fork
  must be explicit in the brief.
- Main hidden difficulty: **safe constructs do not imply safe breaks**. All six
  inline-reparse stress patterns preserve all 2,532 safe-only inline trees, but
  naive whole-paragraph gap flipping changes the standalone block parse for 138
  of them. Range plumbing is already available by slicing; grammar tables, at
  43,110 B gzip, are the large shipping price.
- Recommended slicing: **A2.0 loader/dual-parse plumbing; A2.1 ASCII code spans
  and links protected whole; A2.2 emphasis/strong with grammar-confirmed gaps
  and a block-reparse gate; A2.3 Unicode text policy; A2.4 deferred
  constructs.** Details in section 5.

## Reproducibility

- Branch: `archive/spike/a2-price`, which carries the probes, the coverage JSON,
  and the experimental scanner port. Only this report was brought forward.
- Starting commit claimed by brief: `f281982` (`wt/prose-a1`); verified as full
  commit `f2819822fa033987e86db79143ab8ffecb900a35`.
- Repository/corpus commit measured: immutable starting commit
  `f2819822fa033987e86db79143ab8ffecb900a35`. The report and its own new
  paragraphs are therefore not silently included.
- Commands and temporary inputs are in Appendix A. Raw per-paragraph
  classifications are committed on `archive/spike/a2-price` as
  `E2-COVERAGE.json` -- 1.2 MB of generated measurement, which is why it stayed
  there -- and can be regenerated by that branch's
  `harness/probe_a2_coverage.py`.
- Tracked files changed for measurement: this report; `E2-COVERAGE.json`; the
  experimental scanner program/artifact; two coverage/parity probes; and narrow
  secondary-grammar/oracle plumbing fixes listed in Appendix B. No projection
  predicate, package, corpus source/reference, or shipped web registry was
  changed.

## Brief fact check

Definitions: physical line counts use `wc -l`; byte sizes use `wc -c`; gzip
measurements record the exact command and inputs.

| Claim | Claimed | Measured | Result / notes |
|---|---:|---:|---|
| `lang-js/src/ts_lr.mjs` physical lines | 2,585 | 2,585 | Matches (`wc -l`). |
| `lang-js/src/ts_scanner_vm.mjs` physical lines | 504 | 504 | Matches (`wc -l`). |
| block scanner `.program.js` bytes | 54,591 | 54,591 | Matches (`wc -c`). |
| block scanner `.svm` bytes | 20,842 | 20,842 | Matches (`wc -c`). |
| current gzipped shipped runtime bytes | 18,676 | 19,770 | **Diverges by +1,094 B** for the repository's deterministic score metric, `len(gzip.compress(runtime-js/bundle.js, 9))`. `gzip -9 -c` gives 19,780 B because its header/method differs. |
| inline scanner source physical lines | 397 | 397 | Matches for 0.5.1 sdist `tree-sitter-markdown-inline/src/scanner.c`. |
| A2 ceiling, paragraphs | 3,083 | 3,089 | **Diverges by +6** at the requested starting commit. The document's 3,083 was correctly labelled as measured earlier at `3dbf9d3`. |
| A2 ceiling, percent | 61.1% | 61.0% | **Diverges by -0.1 percentage point** at `f281982`: 3,089 / 5,065 = 60.987%. |
| Python/native binding exports `inline_language()` | yes | yes | Verified in 0.5.1 binding source and by constructing/parsing with `Parser(Language(tsmd.inline_language()))`. This is a Python package, not a Rust crate API. |
| browser harness lacks included-range second pass | yes | yes | Literal claim matches. But A2 does not require true included ranges for contiguous top-level paragraphs: existing slice-and-rebase machinery suffices (section 2). |

Every divergence from the brief will be called out explicitly here and in the
relevant section.

## 1. Inline scanner port

### Pipeline audit: generic versus block-specific

The pipeline is reusable but not fully grammar-agnostic as checked out at
`f281982`:

- `ts_scanner_build.mjs`, the assembler, packer, and VM are scanner-name/data
  driven. Once a `.program.js` exists, `ts_scanner_build.mjs markdown_inline`
  produced the `.svm` without runtime changes.
- The pipeline does **not** compile C automatically. A `.program.js` is a
  reviewed hand-port of `scanner.c`; that is the actual port cost.
  `ts_scanner_record.py` records the C oracle but does not produce VM bytecode.
- The recorder selected only the manifest's `grammar_symbol = "language"`, hence
  the block grammar. An experimental `--grammar-symbol inline_language` override
  was added for this spike.
- That override exposed a second assumption in `ts_grammars.wanted`: it
  understood `language_inline`, not the binding's real `inline_language`
  spelling. The spike teaches it both spellings.
- Replay originally equated scanner artifact name, trace-directory name, and
  corpus-directory name. Experimental `--trace-dir` and `--source-language`
  overrides were needed to replay `markdown_inline.svm` against traces generated
  from `corpus/src/markdown`.

Thus the VM/package format is grammar-agnostic, but the checked-out
orchestration is one-grammar-per-manifest and therefore block-specific for
Markdown. The plumbing repair is small; authoring/verifying the bytecode remains
manual.

### Inline scanner source and build procedure

Source: PyPI sdist `tree-sitter-markdown==0.5.1`, fetched by the repository's
`ts_grammars.py`; `harness/wasm/grammars.tsv` records upstream tag `v0.5.1` and
tree hash `2dfd57f547f06ca5631a80f601e129d73fc8e9f0`. The fetched scanner is 397
physical lines and 15,883 bytes; generated `parser.c` is 2,259,663 bytes and
declares ABI 15 / 15 external tokens.

The experimental hand-port is `harness/scanners/markdown_inline.program.js`;
`node harness/ts_scanner_build.mjs markdown_inline` produced
`harness/scanners/markdown_inline.svm`. Neither is wired into a manifest or
shipped path.

### Artifact sizes

| Scanner | `.program.js` bytes | `.svm` bytes | Notes |
|---|---:|---:|---|
| Existing block scanner | 54,591 | 20,842 | Baseline; exact match to brief |
| Inline scanner | 9,130 | 462 | Experimental hand-port and its generated packed VM program |
| Delta | -45,461 (-83.3%) | -20,380 (-97.8%) | Inline versus block |

### VM capability gap

**No missing VM capability was found.** The inline scanner needs lookahead,
`advance(false)`, `mark_end`, `eof`, indexed `valid_symbols`, branches/calls,
integer comparison/add/subtract, bitwise AND/OR, token emit/fail, and four
persistent `uint8_t` fields. Every operation already exists. `uint8_t` counter
overflow is expressed as `ALUI AND 0xff`; the ASCII CommonMark punctuation test
is one class table.

The C `malloc(sizeof(Scanner))` / `free` lifecycle does not require an opcode:
VM registers are the scanner instance. Upstream serialisation is exactly four
raw `uint8_t` values; the VM serialises the four persistent registers as signed
LEB128. Bytes differ by design, but replay checks a bijection between upstream
and VM states. All four values are bounded to 0..255, so the VM form is at most
eight bytes, far below tree-sitter's 1,024-byte state cap. No stack, string
buffer, recursion, libc classifier, range-start query, or new serialisation
shape is required.

### Replay and verification results

| Check | Result | Scope and command | Failure, if any |
|---|---|---|---|
| `ts_scanner_replay.mjs` | PASS | 24 Markdown corpus files; 8,631 scan calls; 189 state observations | 0 mismatches |
| `ts_verify_lex.py` | PASS | 2,247 lexer states × 117 codepoint classes = 790,944 runs | 0 disagreements |
| `ts_verify_blob.py` | PASS | 83,595 table entries compared with compiled C memory | Every entry agrees |
| `ts_scanner_build.mjs --check` | PASS | Re-encode packed scanner | 462-byte artifact is current |

The recorder reported 17,451 trace records; replay's 8,631 figure counts scan
calls, while 189 counts serialisations. The remainder are deserialisations and
are still exercised by replay.

### Scanner-port estimate

The measured port is 282 lines of commented assembler source, 428 bytes of
executable VM code, one eight-range ASCII punctuation class, and a 462-byte
packed artifact. It required **zero VM/runtime changes**. The checked-in spike
port is complete enough to replay every observed scanner call, not merely a size
extrapolation.

Production price: **half a day to one day** to review the hand translation,
retain the secondary-grammar plumbing in a deliberate manifest shape, commit
inline-specific traces, and add delimiter/error fuzz cases. The principal
remaining uncertainty is oracle breadth: the 24 clean corpus files exercise
8,631 calls, but no dedicated malformed/delimiter-run fuzz corpus was added.
This is a day-shaped port, not a week-shaped VM extension.

## 2. Inline grammar blob and browser runtime

### Transcode result and blob size

| Artifact | Raw bytes | Gzip bytes | Measurement command |
|---|---:|---:|---|
| Current formatter runtime baseline | 70,957 | 19,770 | `wc -c`; repository `gzip.compress(..., 9)` metric |
| Existing block grammar blob | 469,172 | 48,893 | Like-for-like transcode with `markdown.svm` |
| Inline grammar blob | 450,325 | 43,110 | Like-for-like transcode with `markdown_inline.svm` |
| Formatter runtime + separately served inline blob | 521,282 | 62,880 | Assets are separately fetched/compressed, so gzip payloads add |
| Increment over measured formatter runtime | +450,325 | +43,110 (+218.1%) | Effective total is 3.18× baseline |

The inline row is compact JSON from `ts_transcode.py`, generated from the 0.5.1
inline `parser.c` with `--scanner harness/scanners/markdown_inline.svm`; it
therefore includes the 462-byte scanner as base64. It has 1,161 parse states,
2,247 lex states, no keyword lexer, and 15 external tokens. Without the scanner
attachment it is 449,711 B raw / 42,490 B gzip, so the scanner costs only 614 B
raw / 620 B gzip in this JSON container; the tables dominate.

The like-for-like block blob is 469,172 B raw / 48,893 B gzip. Inline is 96.0%
of its raw size and 88.2% of its gzip size: it is a second grammar, not a small
appendix. Against the brief's stale 18,676 B runtime figure the effective total
would be 61,786 B, still +230.8% / 3.31×. The JS driver code itself does not
grow merely because it receives a second data blob; the cost is required
Markdown-page data.

### Can `ts_lr.mjs` drive two grammars over one document?

Yes, sequentially. `parse(blob, sourceBytes)` constructs a `Language` and
`Parser` from the blob for each call; it has no singleton language state.
Loading block and inline blobs under distinct keys and calling the same parser
entry point for each is supported today. The spike exercised that path for every
coverage candidate.

### Range / included-range second pass

There is no range parameter in `ts_lr.mjs`: `Parser` constructs `Lexer(bytes)`
at position zero, EOF is the end of that view, and `atRangeStart()` is
hard-coded as `lexer.pos === 0`. Therefore the manifest's literal statement is
correct: this is not tree-sitter's included-range facility.

But top-level A2 paragraphs are contiguous ranges, so true included ranges are
unnecessary. `ts_inject.mjs` already proves the cheaper route for fenced guests:

1. take `source.subarray(start, end)` (a zero-copy `Uint8Array`/`Buffer` view);
2. call `parseRoot(inlineBlob, slice)` as a standalone document;
3. add `start` to every returned byte offset before attaching/associating the
   tree.

The inline scanner does not call `is_at_included_range_start`;
reset-at-slice-start is the correct scanner lifetime. `probe_a2_driver.mjs` ran
this exact route for all **2,553** target ranges and found **zero**
native/browser construct, error-status, or rebased-root-range mismatches.

Copying a substring is semantically equivalent for this grammar too, but JS need
not copy. Native Python `bytes[start:end]` does copy; that is small for
paragraph-sized inputs, or native can use tree-sitter ranges later if profiling
justifies it. Disjoint container ranges remain a separate future problem and are
not A2's top-level shape.

### Cost of the second pass

There is **no range-aware lexer/parser project** in A2. The required work is
orchestration: declare/fetch a secondary blob, create/cache the secondary
language/parser, walk block `inline` nodes, parse slices, reject dirty inline
roots, rebase/associate offsets, and keep the syntax tree separate from the
formatter projection. Existing injection code supplies the pattern, though A2
should factor rather than pretend an inline pass is a guest-language injection.

Estimate this plumbing at **one to two days across native + browser + parity
tests**, with loader/schema design the part most likely to expand. A true
included-range implementation should remain deferred until containers require
disjoint retained ranges.

## 3. Corpus coverage

### Corpus identity and denominator

Corpus: every path ending `.md` in `git ls-tree -r
f2819822fa033987e86db79143ab8ffecb900a35`, read from that commit with `git
show`. This is 103 tracked files. The pinned 0.5.1 block grammar parses 102
cleanly; `docs/parse-survey.md` is excluded because its block root has an error,
exactly as the existing prose probe does.

The 102 clean files contain **5,065 paragraph nodes** at any nesting depth. A1's
top-level walk reaches 3,210 of them and deliberately stops at containers; its
first-match results are 2,553 `inline token`, 536 eligible, 70 non-ASCII, 30
block acquisition, 18 single atom, 2 whitespace run, and 1 byte. The target set
is exactly those 2,553 first-match `inline token` paragraphs, using the block
tree's sole `inline` child range. It does not include container paragraphs.

### Bucket definitions

The primary histogram is **paragraph presence**, multi-label: a paragraph
containing ten code spans contributes one to `code_span`, not ten. Exact 0.5.1
public node mappings are:

- emphasis = `emphasis`;
- strong emphasis = `strong_emphasis` (both grammar symbols canonicalise to that
  public name);
- code span = `code_span`;
- inline link = `inline_link`;
- autolink = `uri_autolink` or `email_autolink`;
- outside-safe = `backslash_escape`, `entity_reference`,
  `numeric_character_reference`, `shortcut_link`, `full_reference_link`,
  `collapsed_reference_link`, `image`, `html_tag`, `hard_line_break`,
  `strikethrough`, or `latex_block`;
- helpers ignored as independently meaningless = root `inline`, `link_label`,
  `link_destination`, `link_title`, `link_text`, `image_description`, and the
  emphasis/code/latex delimiter nodes;
- parse error = `root.has_error`; unclassified = any other named node not in the
  complete lists above;
- `safe-only` = clean inline parse and every meaning-bearing named node belongs
  to the five requested construct families. The set may be empty: anonymous
  punctuation which the inline grammar leaves literal is ordinary text, recorded
  separately as `literal-token-only`;
- `genuinely hard` = cannot safely be made atomic/protected using only its local
  inline range, or can change the block parse merely by moving it to a line
  boundary. This is narrower than “outside this brief's safe list”.

Plain text, anonymous literal punctuation, and ASCII spaces/newlines are not
constructs. Backslash escapes and entities are constructs outside the requested
set rather than silently counted as text. GFM extended autolinks such as bare
`https://...` are not represented by this grammar; A1 already admits them when
their characters pass its whitelist, so they do not occur in this target set.
Angle-bracket autolinks are represented and counted.

### Histogram across A1 `inline token` refusals

| Construct/reason | Paragraphs | Percent of `inline token` refusals | Multi-label notes |
|---|---:|---:|---|
| Code span | 1,999 | 78.30% | `code_span` |
| Strong emphasis | 1,251 | 49.00% | `strong_emphasis` |
| Emphasis | 381 | 14.92% | `emphasis` |
| Inline link | 47 | 1.84% | `inline_link` |
| Autolink | 1 | 0.04% | One `uri_autolink`; zero `email_autolink` |
| Backslash escape | 6 | 0.24% | Outside requested safe set |
| Inline HTML | 4 | 0.16% | Outside requested safe set |
| Strikethrough | 4 | 0.16% | Outside requested safe set |
| Shortcut reference link | 3 | 0.12% | Outside requested safe set |
| Image | 2 | 0.08% | Outside requested safe set |
| Full reference link | 1 | 0.04% | Outside requested safe set |
| Entity reference | 1 | 0.04% | Outside requested safe set |
| Literal-token-only | 26 | 1.02% | No meaning-bearing named construct; overlaps none above |
| Parse error / unclassified | 0 | 0% | Every row classified cleanly |

Counts do not sum because safe constructs overlap heavily. The largest exclusive
combinations are code span only (1,049), code span + strong (634), strong only
(400), code + emphasis + strong (151), code + emphasis (129), emphasis only
(52), and emphasis + strong (44). All combinations and per-paragraph rows are in
`E2-COVERAGE.json`.

### Safe-only result and reachable coverage

- A1-eligible paragraphs: **536**.
- A1 refusals with reason `inline token`: **2,553**.
- Safe-only among those refusals: **2,532 (99.18%)**.
- Construct-safe A2 total: **3,068** = 536 + 2,532.
- Construct-safe share of all paragraphs: **60.573% (60.6%)**.
- Mechanical ceiling: **3,089 / 60.987% (61.0%)**; the safe-set result is only
  21 paragraphs below it.

The earlier unreproducible 1,084 is not close: under the recorded construct
definitions the total is 3,068, **2.83×** that withdrawn figure. The safe-only
increment is 2,532 paragraphs, **31.65×** the document's earlier +80 container
increment and gives 5.72× A1's total eligibility.

There is a second policy number the brief did not name. Of the 2,532 safe-only
candidates, **900 contain non-ASCII text**. If A2 retains A1's ASCII
restriction, the gain is 1,632 and the total is **2,168 / 42.8%**. Five more
safe-only paragraphs have no isolated ASCII space/newline outside a protected
code/link/autolink range; retaining A1's “must have a useful gap” condition
gives **2,163 / 42.7%**. The recommendation therefore makes Unicode its own
explicit slice instead of burying a 900-paragraph decision inside “inline
grammar”.

### Hard blockers

| Blocking construct/reason | Paragraphs | Why it is outside A2 / hard | Overlap policy |
|---|---:|---|---|
| Inline HTML (`html_tag`) | 4 | A tag/comment moved to line start can become a block; the existing design already observed HTML-comment reclassification. Refusing the paragraph is the safe initial answer. | Multi-label; one also has an inline link |
| Backslash escape | 6 | Outside requested scope, but not intrinsically hard: protect its two-byte range atomically. | No overlap with another outside-safe construct |
| Strikethrough | 4 | Outside requested scope; scanner support already exists and the projection shape resembles emphasis. | No overlap with another outside-safe construct |
| Shortcut/full reference link | 3 / 1 | Outside requested scope; protecting whole is local, but semantic gate work may need reference-definition resolution. | Mutually exclusive here |
| Image | 2 | Outside requested scope; protect whole initially. | No outside-safe overlap |
| Entity reference | 1 | Outside requested scope; protect the exact source range atomically. | No outside-safe overlap |

There are **21** outside-safe paragraphs total. Under the operational definition
above, the four HTML paragraphs are the genuinely hard inline bucket. The other
17 are deferred policy, not a missing parser/VM capability. There are zero
hard-line-break, latex, collapsed-reference-link, numeric-character-reference,
dirty-parse, or unclassified cases in the target set.

### Coverage caveats and validation

Every target was parsed twice: native tree-sitter for classification, then the
browser LR driver over the same byte slice. All 2,553 construct sets,
clean/error verdicts, and constant-rebased root ranges agree.

For safe-only paragraphs, the probe protects whole code spans, inline links, and
autolinks, then flips every remaining isolated ASCII space/newline through A1's
six adversarial patterns. **All 2,532 inline tree shapes remain identical**.
This is evidence that the named inline subset survives gap flips; it is not yet
a formatter projection.

The block side is the warning: parsing each paragraph slice as a block document,
naive flipping of every candidate gap changes the block shape for **138 of 2,532
(5.45%)**. Typical causes are a newly line-leading `=`, list/thematic marker, or
backtick sequence. This diagnostic is intentionally conservative and is not
subtracted from coverage: production can coalesce across only the hazardous gaps
and still reflow the rest. It does prove that “recognized safe construct” cannot
be the complete eligibility predicate. A2 needs the block-acquisition filter and
whole-document gate the design already demands.

The pinned inline grammar does not model GFM extended autolinks, and the pinned
block grammar is blind to pipeless GFM tables. Independent renderer/gate
coverage remains required for those known holes. `E2-COVERAGE.json` records
`ascii_text`, candidate-gap count, inline stress result, and standalone-block
diagnostic per paragraph so none of these qualifications is hidden in the
headline.

## 4. Native-side feasibility check

The 0.5.1 Python binding exports both `language()` and `inline_language()` and
maps them to `tree_sitter_markdown()` / `tree_sitter_markdown_inline()`. That
part of the brief is correct, except that calling it a Rust-crate export is
imprecise in this repository: `gen_trees.py` is Python and loads the Python
binding.

“One call” is false as a work estimate. `manifest.parser_for()` creates exactly
one parser from a manifest's one `grammar_symbol`, and `gen_trees.parse_doc()`
parses once before `convert()`. Native A2 must represent a secondary grammar,
create/cache a second parser, locate every block `inline` range, parse each
slice, reject dirty trees, rebase offsets, and associate the inline CST without
replacing the block CST. Existing injection `Region`/`convert(base=...)` code
demonstrates slice-and-rebase, so no native parser algorithm is needed; the
missing work is loader/orchestration and the formatter-view ownership described
in the design.

## 5. Recommended A2 slices

Do not write one A2 brief that says “add the inline grammar and widen the
predicate”. It hides a 43 KB product decision, a 900-paragraph Unicode decision,
and the block-safe-gap work behind one verb. Cut it this way:

### A2.0 — secondary grammar foundation, invisible

> **Corrected 19 September.** "Reject dirty roots" was implemented literally
> and was wrong. A dirty secondary parse threw, which let A2.0 stop a document
> formatting that formatted before it existed -- the opposite of the word
> *invisible* in this heading. What ships instead is a total outcome table:
> the dirty root is detected exactly as described and then *recorded*,
> `outcome: "dirty"` with no tree, costing that range and nothing more.
> Refusing a whole artifact over one is a corpus policy and lives with the
> corpus writer. The scope line above is left as the spike wrote it, this
> report being a dated record; `docs/prose-projection.md` is the live one.

Scope: formalise a secondary-grammar declaration; retain the experimental inline
scanner after review/fuzz; generate/load the inline blob; add cached
native/browser second-pass orchestration over contiguous `inline` slices; reject
dirty roots; prove constant rebasing and producer parity. Do not project or
change output.

Payoff: no visible paragraph gain, deliberately. It isolates the parser/data
risk. Exit criterion: the two producers agree on all 2,553 audited ranges,
scanner replay and lexer/table oracles stay green, malformed inline fixtures
refuse identically, and the web payload/performance decision explicitly accepts
43,110 B gzip.

Estimated engineering work: **1.5–3 days**, including the **0.5–1 day** scanner
hardening. The range mechanism is slice + rebase, not included ranges.

### A2.1 — protected syntax on ASCII text

Scope: admit code spans, inline links, and autolinks; protect each whole,
including internal spaces/delimiters; admit grammar-confirmed literal
punctuation; retain the ASCII-only policy. Select only gaps which also preserve
the block parse, coalescing across hazardous ones.

> **Contradicted, 19 September.** `docs/prose-projection.md` specifies the
> opposite mechanism for this slice -- refuse the hazardous paragraph, and
> defer coalescing to A2.2 -- and says so in a bolded heading. Both documents
> landed in the same thirteen commits. The sentence above is left as the spike
> wrote it, because this report is a dated record of what was recommended and
> not a live specification; the live one is `docs/prose-projection.md`, where
> the question is now recorded as open. Neither mechanism is chosen yet, and
> the measurement below does not choose between them: refusing the paragraph
> and coalescing its gap remove the same hazards from the output, so the
> hazard count prices both equally.

Payoff ceiling under the measured definitions: 839 construct-safe candidates, or
**836 with at least one useful candidate gap**, taking total eligibility from
536 to **1,372 / 27.1%**. Thirty-five paragraphs in this subset fail the
deliberately naive all-gap block diagnostic, so block-safe coalescing is already
required here.

> **Corrected 18 September**, against this report's own `E2-COVERAGE.json`
> rather than by remeasuring anything. The sentence above read *forty*. Forty is
> the count over the construct-safe set with the **ASCII filter dropped** —
> 1,099 paragraphs rather than 836 — and this slice keeps the ASCII policy, as
> its own scope line says. On the 836 the figure is **35**, on all three ways of
> counting the subset the section actually defines. It is the same mistake
> `docs/prose-projection.md` records twice about itself: a numerator quoted
> against a denominator from a different filter.

Exit criterion: source partition is total, six inline stress patterns preserve
inline structure, a whole-document block gate preserves block structure,
native/browser projections agree, and formatting is idempotent. Estimated
projection/gate work: **1–2 days after A2.0**.

### A2.2 — emphasis and strong emphasis, still ASCII

Scope: add emphasis/strong; delimiters attach to adjacent atoms rather than
becoming fill items; allow grammar-confirmed gaps inside emphasis; retain
protection for code/link ranges and retain the ASCII policy.

Payoff: another **791** useful-gap candidates under the measured policy,
reaching **2,163 / 42.7%** total. This is where global fill behavior and
delimiter-adjacency tests belong; keeping it separate makes failures
attributable.

Exit criterion: same gates as A2.1, plus nested/mixed emphasis, delimiter runs,
punctuation flanks, and reparse stability. Estimated work: **2–3 days**.

### A2.3 — Unicode text policy

Scope: admit non-ASCII atom content while continuing to recognise only ASCII
space/newline as breakable gaps. Do not claim Unicode line breaking; bytes
inside atoms stay opaque and exact. Add NBSP, combining-mark, astral,
invalid-boundary, and mixed-script cases.

Payoff: **900** additional safe-only candidates, bringing useful-gap coverage to
3,063; including the five safe-only/no-gap paragraphs as structurally eligible
gives the headline **3,068 / 60.6%**.

Exit criterion: both runtimes agree on UTF-8 byte ranges and displayed widths,
no non-ASCII byte can be split, and the semantic reparse gate remains
independent. Estimated work: **1–2 days**, mostly proof and tests rather than
parsing.

### A2.4 — deferred known constructs

Protect atomic backslash escapes/entities first (7 paragraphs), then decide
images/reference links (6) and strikethrough (4). Leave the four HTML paragraphs
refused until line-start HTML/comment reclassification has a specific rule and
gate. This slice buys little corpus coverage; it should not delay A2.1–A2.3.

The resulting price is **roughly 5.5–10 focused engineering days** for the
safe-set feature, of which the scanner is at most a day. That is an estimate
from measured code/data/test surfaces, not elapsed-time telemetry. A2 is
week-shaped, but not for the reason in the brief.

## 6. Risks, unknowns, and conclusion

The one issue most likely to make A2 harder than assumed is **gap qualification
across the block and inline grammars**, not the inline scanner and not included
ranges. Recognition is easy: 99.2% of the target paragraphs contain only the
requested construct families, and all six inline stress patterns preserve their
inline trees. Safe layout is harder: 138 construct-safe paragraphs change
standalone block shape when every apparent gap is naively allowed to flip. A2
must retain/coarsen atoms at hazardous boundaries and prove whole-document block
equivalence independently.

Measured conclusions:

- Scanner: fits unchanged, 462 B, green oracle; day-shaped.
- Tables: 43,110 B gzip, 2.18× the measured formatter runtime by themselves;
  this is the product/distribution price.
- Second pass: no true included-range work for A2; existing zero-copy slice +
  constant rebase works and agrees 2,553/2,553.
- Coverage: 2,532/2,553 construct-safe; only 21 outside scope, only four locally
  hard HTML cases; headline total 3,068/60.6% if Unicode atom text is included.

Remaining uncertainties:

- scanner replay has no dedicated malformed/delimiter fuzz corpus, so “no
  missing opcode” is stronger than the current coverage oracle, while bytecode
  correctness is only as broad as 8,631 observed calls;
- the secondary-grammar manifest/package schema is not designed here;
- performance needs a product threshold: the unoptimised per-slice browser path
  parsed and classified 856,716 bytes across 2,553 ranges in about **2.13 s** in
  one warm run (~0.84 ms/range); the largest files measured 80–300 ms for their
  candidate ranges. This is acceptable-on-save territory for ordinary files, not
  evidence for per-keystroke reparsing, and it may justify parser reuse/caching;
- construct-safe coverage is not formatter eligibility until total partition,
  block stability, native/browser projection parity, idempotence, and
  independent GFM-aware gate 3 pass;
- true included ranges return with list/blockquote containers because those are
  disjoint retained ranges with prefix ownership. That is a later container
  slice, not A2.

Recommendation: approve A2 as the four staged slices above, and make the 43 KB
payload plus Unicode scope explicit review decisions. Do not budget an
included-range parser, and do not budget a week for the scanner. Budget the week
for the projection's cross-grammar safety proof.

## Appendix A: command log

Run from the repository root. `.grammars/` and `/tmp` outputs are reproducible
scratch data.

```sh
# Source and basic fact checks
git rev-parse HEAD
wc -l harness/ts_lr.mjs harness/ts_scanner_vm.mjs
wc -c harness/scanners/markdown.program.js harness/scanners/markdown.svm
./harness/ts_grammars.py --language markdown --survey --json
wc -l .grammars/markdown/tree-sitter-markdown-inline/src/scanner.c
wc -c .grammars/markdown/tree-sitter-markdown-inline/src/scanner.c \
  .grammars/markdown/tree-sitter-markdown-inline/src/parser.c

# Scanner program and oracle. Trace output is temporary and not shipped.
node harness/ts_scanner_build.mjs markdown_inline
node harness/ts_scanner_build.mjs --check markdown_inline
./harness/ts_scanner_record.py markdown --grammar-symbol inline_language \
  --out /tmp/e2-markdown-inline-traces --keep --json
node harness/ts_scanner_replay.mjs markdown_inline \
  --trace-dir /tmp/e2-markdown-inline-traces --source-language markdown

# Inline and block blobs
./harness/ts_transcode.py \
  .grammars/markdown/tree-sitter-markdown-inline/src/parser.c \
  --scanner harness/scanners/markdown_inline.svm \
  -o /tmp/markdown_inline.blob.json
./harness/ts_transcode.py \
  .grammars/markdown/tree-sitter-markdown/src/parser.c \
  --scanner harness/scanners/markdown.svm \
  -o /tmp/markdown_block.blob.json
./harness/ts_transcode.py \
  .grammars/markdown/tree-sitter-markdown-inline/src/parser.c \
  -o /tmp/markdown_inline.no-scanner.blob.json
./harness/ts_verify_lex.py \
  "$PWD/.grammars/markdown/tree-sitter-markdown-inline/src/parser.c" \
  /tmp/markdown_inline.blob.json
./harness/ts_verify_blob.py \
  "$PWD/.grammars/markdown/tree-sitter-markdown-inline/src/parser.c" \
  /tmp/markdown_inline.blob.json

# Deterministic repository gzip metric
python3 - <<'PY'
import gzip
from pathlib import Path
for name in (
    "runtime-js/bundle.js",
    "/tmp/markdown_block.blob.json",
    "/tmp/markdown_inline.blob.json",
    "/tmp/markdown_inline.no-scanner.blob.json",
):
    data = Path(name).read_bytes()
    print(name, len(data), len(gzip.compress(data, 9)))
PY

# Coverage and the actual browser slice/rebase path.
# Both scripts live on `archive/spike/a2-price` only -- see Appendix B.
./harness/probe_a2_coverage.py \
  --commit f2819822fa033987e86db79143ab8ffecb900a35 \
  -o E2-COVERAGE.json
node harness/probe_a2_driver.mjs \
  /tmp/markdown_inline.blob.json E2-COVERAGE.json
```

The verifiers require absolute `parser.c` paths because their temporary C builds
include the path from another working directory. Commands shown through PEP
723/`uv` may need normal network/cache access on a fresh checkout.

Final regression status:

- direct `node --test harness/ts_lr.test.mjs`: PASS;
- all 14 packed scanner artifacts: current (including experimental inline);
- all 13 scanners with committed traces: replay PASS; experimental inline
  separately passes its temporary traces as reported above;
- `python3 harness/test_ts_transcode.py`: 25/26 tests pass. Its sole failure is
  the wrapper's `MIN_INTERPRETER_TESTS >= 19` text-count assertion: Node 24.19.0
  reports the directly green `ts_lr.test.mjs` file as one aggregate test (`pass
  1`) rather than its internal historical count. The direct suite exits zero;
  this failure is unrelated to the spike changes and is left visible rather than
  weakening the floor.

## Appendix B: generated/experimental files

**Read "tracked" below as "tracked on `archive/spike/a2-price`".** This report
was written on that branch and landed on `main` by itself; three of the files it
lists stayed behind, deliberately, and this list is marked accordingly. The
commands in Appendix A therefore do **not** run on a `main` checkout -- check
out the spike branch to reproduce them.

- `E2-REPORT.md` -> **landed on `main`** as `docs/a2-inline-price.md`, this
  file.
- `E2-COVERAGE.json` -- **spike branch only**: 2,553 auditable paragraph
  classifications at immutable commit `f281982`; 1.2 MB of generated
  measurement, not a corpus reference, and excluded from `main` for that
  reason. `docs/prose-projection.md` states the same policy where it cites
  these figures.
- `harness/probe_a2_coverage.py` -- **spike branch only**: regenerates
  classifications and six-pattern diagnostics; it never edits corpus files.
  **Do not port it forward.** It calls `prose.refusal(paragraph, source)` with
  two arguments and selects on the verdict `"inline token"`; on `main`,
  A2.1 made `refusal` take a third `secondary` argument and retired that
  verdict, so the script is pinned to the predicate it measured. Running a
  ported version at `HEAD` would measure a different program and report the
  difference as a change in the corpus.
- `harness/probe_a2_driver.mjs` -- **spike branch only**: browser/native
  classification/rebase parity and one-run timing probe.
- `harness/scanners/markdown_inline.program.js` and `.svm` -- **landed on
  `main`**: experimental full scanner port and generated artifact; **not wired
  into a manifest/package/web build**.
- `harness/ts_scanner_record.py` (tracked change): experimental
  `--grammar-symbol` override so one manifest's secondary grammar can be
  recorded.
- `harness/ts_scanner_replay.mjs` (tracked change): `--trace-dir` /
  `--source-language` decouple scanner, trace, and corpus names.
- `harness/ts_grammars.py` (tracked change): secondary selector recognises the
  binding's `inline_language` spelling as well as `language_inline`.
- `harness/ts_verify_lex.py` and `harness/ts_verify_blob.py` (tracked changes):
  link a sibling scanner when verifying a grammar with external symbols.
- `harness/ts_dump_tables.c` (tracked change): ABI-15 grammars with
  `MAX_RESERVED_WORD_SET_SIZE == 0` emit an empty table instead of referring to
  absent `ts_reserved_words`.
- `.grammars/markdown/` (gitignored): fetched 0.5.1 sdist sources.
- `/tmp/e2-markdown-inline-traces/`, `/tmp/markdown_{inline,block}*.blob.json`
  (untracked temporary): oracle traces and size/check artifacts.

The verifier/selection changes were required to make existing checks apply to
the second external-scanner grammar; they are measurement infrastructure, not A2
production integration. Every `(tracked change)` entry above **did** land on
`main`; the three files marked "spike branch only" did not, and nothing on
`main` should be read as able to regenerate them.

## Appendix C: raw classifications

`E2-COVERAGE.json` contains:

- the immutable commit and full bucket definitions;
- every target paragraph's file and block/inline byte ranges;
- its multi-label construct set and root-level literal tokens;
- dirty/unclassified status and `safe_only` verdict;
- ASCII policy and candidate-gap count;
- the exact failing pattern names for inline and standalone-block diagnostics;
- the aggregate first-match reasons, histogram, combinations, ceilings, and
  policy totals quoted here.

It intentionally omits paragraph text to avoid duplicating the repository; `git
show <commit>:<path>` plus recorded byte ranges recovers the exact bytes.
