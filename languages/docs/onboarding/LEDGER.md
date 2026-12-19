# Ledger

Three running records. The orchestrator writes all of them.

The fourth record, [FINDINGS.md](FINDINGS.md), is the one the others exist to
feed: the capabilities the IR lacks, each paid for by a language that could not
express something without it. This file tracks what we **changed**; that one
tracks what we **chose not to**.

## 1. Runtime changes

Dave's rule: builders may edit `crates/vici-lang/` and `runtime-js/` freely; the reviewer
judges after the fact and may recommend a freeze. Every edit lands here.

| #   | Language   | Agent               | Change                                                                                                                                                | Case made                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Reviewer verdict                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | gzip Δ                                                                                                                                                                                                                                                                      | Merged                                                                                                                                             |
| --- | ---------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1   | (all)      | codex-Sol           | `comment_gap` + `blank_cap` header fields; runtime reads them, not constants                                                                          | Trailing-comment spacing (2) and the blank-line ceiling (2) were black's, hardcoded where no package could reach them. 7 of 16 roster languages use prettier, which wants 1 of each.                                                                                                                                                                                                                                                                                                                                                          | warranted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | +245 B                                                                                                                                                                                                                                                                      | 2026-08-15                                                                                                                                         |
| 2   | TOML       | grok                | `blank` reads a node's trailing trivia                                                                                                                | tree-sitter-toml puts the gap before the next header _inside_ the previous table, so the parent sees a zero-width gap. A package-level `blank` floor invents blanks where the source had none.                                                                                                                                                                                                                                                                                                                                                | warranted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | +63 B                                                                                                                                                                                                                                                                       | 2026-08-16                                                                                                                                         |
| 3   | TOML       | codex-Sol           | comments flush before a following token, with `trail` the one exception                                                                               | Own-line comments were delayed so `trail` could emit the separator first, and flushed only incidentally at `indent`/`blank`/node end. A legal flat rule reached the closer first and the comment absorbed it, producing invalid source.                                                                                                                                                                                                                                                                                                       | warranted (redesign of grok's `needs-redesign` edit)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | +242 B                                                                                                                                                                                                                                                                      | 2026-08-16                                                                                                                                         |
| 4   | CSS        | grok                | `opt` gains an else branch, for a declaration mixing comma and space separators                                                                       | The builder's case: `when` tests the node, not the cursor, and a CSS `declaration` mixes both separators under one parent, so "there is no package-level workaround".                                                                                                                                                                                                                                                                                                                                                                         | **unnecessary — retroactively frozen and reverted** (`f2d84b9`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | +44 B (reverted)                                                                                                                                                                                                                                                            | —                                                                                                                                                  |
| 5   | CSS        | grok                | leftover comments attach to a descend opener                                                                                                          | Comments were escaping a descend node with no named host and failing gate 3. Reclassified by the reviewer as a **runtime bug fix exposed by CSS**, not a CSS feature; extends TOML's pending-comment machinery but has a distinct root cause.                                                                                                                                                                                                                                                                                                 | warranted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | +149 B                                                                                                                                                                                                                                                                      | pending stage E                                                                                                                                    |
| 6   | Go         | grok                | tab indentation                                                                                                                                       | gofmt indents with tabs; the runtime hardcoded spaces. Same class as row 1 -- a house-style constant hardcoded where no package could reach it.                                                                                                                                                                                                                                                                                                                                                                                               | warranted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | +39 B                                                                                                                                                                                                                                                                       | 2026-08-17                                                                                                                                         |
| 7   | Go         | grok                | source-mirroring breaks (`srcline`, `srcsoft`, `srctrail`, `line_break` on `Item`)                                                                    | gofmt keeps the author's single-line-versus-broken decision and a fit-driven `group` does the opposite. Reviewer's reframing: **one reusable source-break capability plus a source-driven counterpart to magic trailing commas**, despite appearing as three opcodes.                                                                                                                                                                                                                                                                         | warranted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | +321 B                                                                                                                                                                                                                                                                      | 2026-08-17                                                                                                                                         |
| 8   | Go         | grok                | own-line comments after trailing trivia                                                                                                               | tree-sitter-go's `statement_list` range swallows the newline after the last statement, so an own-line comment before `}` attached as a suffix. Third language to need a comment-attachment fix -- see FINDINGS entry 9.                                                                                                                                                                                                                                                                                                                       | warranted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | +180 B                                                                                                                                                                                                                                                                      | 2026-08-17                                                                                                                                         |
| 9   | YAML       | codex-Sol           | `blank` gains a third operand (declaring leaf spellings) plus a `semantic_eof` escape from trailing-newline normalisation                             | YAML's `| +`keep-chomping newlines live *outside* the`block_scalar`node, in the gap the runtime owns and unconditionally caps. Gate 3 was blind to it (FINDINGS entry 12) while the package silently destroyed data. No package expression reaches an inter-item gap;`blank` is the only opcode that touches one.                                                                                                                                                                                                                         | warranted — **with a reviewer correction, row 11**                                                                                                                                                                                                                          | +341 B                                                                                                                                             | 2026-08-17                              |
| 10  | YAML       | codex-Sol           | `child-count` predicate: tally a selector's children one level down                                                                                   | tree-sitter-yaml wraps every value in `flow_node`/`block_node`, so a `pair` rule cannot see whether its value is a block scalar. Extends the existing `count` predicate family rather than replacing it.                                                                                                                                                                                                                                                                                                                                      | warranted, narrowly — a one-level special case standing in for FINDINGS entry 10, and it should be revisited when that entry is designed rather than grown further                                                                                                                                                                                                                                                                                                                                                              | +58 B                                                                                                                                                                                                                                                                       | 2026-08-17                                                                                                                                         |
| 11  | YAML       | Opus (reviewer)     | scope row 9's bypass to the rightmost spine                                                                                                           | Reviewer finding, not a builder request. Row 9 tested `contains_leaf_text` over the _whole_ preceding subtree, so a `| +`buried anywhere inside an item uncapped the gap after that item — a gap belonging to the next sibling. Probed and reproduced; the same file with`\|` capped correctly.                                                                                                                                                                                                                                                                                                                                                        | correction to row 9, committed with it                                                                                                                                                                                                                                      | −34 B code, +52 B comment                                                                                                                          | 2026-08-17                              |
| 12  | JSON/CSS   | codex-Sol           | `fill`: pack alternating content and separators independently per line                                                                                | JSON has a long numeric array where group/each emitted one item per line; CSS stage D found fill contributes to 13/21 divergences and fully resolves 9/21. The printer already owns the remaining width, so this stays local: no sibling measurement or ancestor state.                                                                                                                                                                                                                                                                       | warranted; JSON's all-array opt-in was reverted (4/6 → 2/6). CSS later opted in: 11/30 → 18/30, 7 of 19 accepted resolved; stage D's 9/21 was optimistic (calc and `--list` need comma-group items / broken-on-this-line, which this fill cannot do)                                                                                                                                                                                                                                                                            | +365 B runtime, +44 B CSS package                                                                                                                                                                                                                                           | 2026-08-17                                                                                                                                         |
| 13  | JSON/CSS   | grok                | `all` predicate: every selected child has a type in a listed set                                                                                      | JSON could not opt into fill without telling a numeric array from a mixed one; CSS's `string_value` count was a proxy for the same test. Vacuous-true over zero children, composed with `count` where a package wants a non-empty set. Walk is `count`'s, not `child-count`'s.                                                                                                                                                                                                                                                                | JSON 4/6 → 6/6 (fill + matrix arm; parent-is-not-array still missing). CSS proxy replaced, 18/30 unchanged, 0 stale.                                                                                                                                                                                                                                                                                                                                                                                                            | +86 B runtime, +133 B JSON, +17 B CSS                                                                                                                                                                                                                                       | 2026-08-17                                                                                                                                         |
| 14  | Rust       | grok                | comment text recovered from the source range when a comment node carries no `text`                                                                    | tree-sitter-rust's `line_comment`/`block_comment` are **interior** nodes — the `//` is a child and the body lives only in the span — while `gen_trees.py` writes `text` on leaves only, so attach emitted empty comment suffixes. A general runtime defect exposed by Rust, not a Rust feature; same class as row 5.                                                                                                                                                                                                                          | warranted (orchestrator merge review). Cherry-picked to `main` ahead of the Rust slice because a second builder was independently converging on the same bug and would have produced a second design for it.                                                                                                                                                                                                                                                                                                                    | +299 B                                                                                                                                                                                                                                                                      | 2026-08-19                                                                                                                                         |
| 15  | JavaScript | DeepSeek            | `srcbreak` opcode — a break that is `hard` when the source broke and a group `line` when it did not                                                   | prettier's `objectWrap: preserve` needs both behaviours at once. `srcline`/`srcsoft` fall back to a space or nothing, which **ignore the enclosing group**, so a source-flat object that must break by width strands its first property. No composition reaches it: branching on source-brokenness would need a predicate, and `count`/`child-count`/`all` cannot see line breaks.                                                                                                                                                            | warranted (orchestrator merge review). Completes an existing family — one `srcBreak(flat)` helper, three call sites — rather than adding a mechanism. Cheapest runtime change on this table.                                                                                                                                                                                                                                                                                                                                    | +16 B                                                                                                                                                                                                                                                                       | **upheld** — JavaScript stage D reviewed all 15 divergences `design-limit`, verdict `merge`, and named no runtime edit as unnecessary (2026-08-19) |
| 16  | Rust       | grok                | optional leading fraction on `group`: break unless the flat form fits **both** the remaining columns and `round(max * width)` of the group's own span | FINDINGS 17. rustfmt carries nine width thresholds; a construct that fits the line still breaks if it exceeds its own. Unreachable by our single-width `group` **at any width**. Spike `spike/rust-subwidth` measured it end to end.                                                                                                                                                                                                                                                                                                          | warranted (orchestrator merge review). Verified inert when undeclared by re-scoring every language at 91/138 unchanged, not by reading the code. Cheapest of the three local capabilities: `fill` +365 B, alignment +2,627 B.                                                                                                                                                                                                                                                                                                   | +228 B                                                                                                                                                                                                                                                                      | 2026-08-19                                                                                                                                         |
| 17  | Rust       | Opus (orchestrator) | `comment_cells` gains a `"block"` scope, and the trailing-comment column becomes width-aware                                                          | FINDINGS 22. One package-wide switch cannot serve two languages that want opposite scopes: Kotlin wants every trailing comment in a column, Rust wants only the ones inside a `cellblock`. The header grew a third value rather than a second field, and the closers `}`/`)`/`]` stopped starting cells. The width half is rustfmt's own rule — a comment leaves its column when alignment would push the line past the printer width — pinned by running rustfmt at four widths, because two corpus files disagree under every simpler rule. | **kept, still unreviewed.** Built by the orchestrator, so no independent verdict exists. The scope half closed six `package-bug` divergences; the width half closed none, and Dave kept it anyway (2026-08-21) on the grounds that a comment overrunning the box is exactly the failure `house-style.md` names, and that file agreement cannot see it — an argument about the metric, not the output. If the budget ever forces a give-back, FINDINGS 22 records how to restore it and this is the cheapest 471 B on the table. | +958 B                                                                                                                                                                                                                                                                      | not merged (`worktree-feat-cell-scope`)                                                                                                            |
| 18  | Rust       | Opus (orchestrator) | `drop` opcode — consume a declared punctuation token without emitting it                                                                              | FINDINGS 13, whose stated trigger (a second language wanting it) fired when rustfmt's deletion of the redundant leading `|`made`leading_pipes.rs` incomparable. Guarded twice: the token must be declared punctuation, and it must carry no comment.                                                                                                                                                                                                                                                                                                                                                                                                      | **parked** (Dave, 2026-08-21). Correct, six unit tests, and used by no package — gate 3's two-branch skeleton rejects the one arm that would have earned agreement, and Go's candidate file needs entry 10 as well. Kept rather than reverted; `6a357bd` has no dependents. | +317 B                                                                                                                                             | not merged (`worktree-feat-cell-scope`) |
| 28  | YAML, Ruby, Rust, JavaScript, TypeScript | grok | `ignore-suffix` on `group`. One flag: `fits` skips `Suffix` while measuring that group. Default still counts the comment. | FINDINGS 6. prettier, syntax_tree and rustfmt keep a flat group and let the trailing comment overflow; black and taplo count it. The mode sets the flag on one group. `paren` and `autoparen` do not take it. A `BreakParent` inside the group still pins it. Dave chose per-construct; the unused header and format 4 were removed. | **merge after fixes** (Sol, 2026-10-15). Header removed. | +279 B | not merged (`wt/fits-suffix`) |

| 19 | Markdown | Opus (orchestrator) | `table` opcode — lay a node out as an
aligned pipe table, padding cells to their column widths and redrawing the ruler
row to match | A column's width is the widest cell in it and the ruler under
that column has to be drawn to the same width, so `:-` becomes `:-----`. No
pretty-printer expression can do that: the DSL chooses where breaks go and may
not invent token text. The alternative measured was `cell`/`cellblock`, which
pads to a per-column max but is left-align only, cannot right- or centre-align,
and has run-detection heuristics (a blank line or a `}` ends a run) that are
wrong for a table. It dissolves three defects at once: a cell with inline markup
refused, a table in a list or quote refused, and the padding itself. +1231 B
gzip, 725 B of it the prose explaining the rewrite. | **unreviewed.** Built by
Claude (Opus 5) 2026-09-09, `7b5bf96`. Five tests each side. | | 20 | Markdown |
Opus (orchestrator) | `layout_leaves` — a manifest list of leaf kinds whose text
gate 3 compares by meaning rather than byte for byte | Row 19's padding rewrites
a leaf, and gate 3 rejected **prettier's own output** on `tables.md` for it:
`('-','-','-')` became eleven dashes, `'a '` became `'a   '`. The gate's own
docstring says a rejection of the reference formatter means the gate is wrong
rather than strict — it is the same failure black's added parentheses produced,
and takes the same remedy, a narrowing declared per language by kind. Outer
whitespace goes; a leaf that is entirely a rule reduces to its anchors, so `:-`
equals `:-----` and does not equal `-----:`. What it stops catching, stated in
the code: a body cell whose content is `--` becoming `---`. | **unreviewed.**
Built by Claude (Opus 5) 2026-09-09, `7b5bf96`. Four unit tests; `check_gate3`
still rejects 782 destructive mutations, markdown's own share up from 32 to 34.
|

| 21 | Markdown | Opus (orchestrator) | `blank_owner` — a manifest-free package
field naming node types whose own source range already carries the blank line
that follows them | Gate 2 run over all 6,615 `*.md` files under `~/w` found 121
documents the formatter is not idempotent on, 65 of which produced output that
would not re-format at all. `indented_code_block`'s range runs past the blank
that terminates it, so `blanks()` reads zero, `blank` forces its cap, and every
pass adds a line. FINDINGS 30 from the other side: `gap_owner` is the gap read
short because it sits deeper than the bound reaches, this is the gap read short
because the node ate it. Declared, never inferred — a rule that reconstructs
rather than slices never emitted those newlines. Walks the last-child spine,
because a block nested in a `list_item` ate the blank just as surely. 121 → 58
not idempotent, refusals 167 → 107. | **unreviewed.** Built by Claude (Opus 5)
2026-09-09, `248e029`. Four tests each side including the undeclared control. |

| 22 | Markdown | Codex | FINDINGS 35: quote separators and trailing list-item
markers use `srcsoft`; headings consume their trailing continuation after `hard`
| No runtime change earned its place. The previous subtree emits the following
paragraph's marker in the correct token order; an unconditional quote separator
then detaches it. Source adjacency already expresses the necessary boundary.
Replacing the item's `blank` with `srcsoft` also separates the two markers
without adding a second gap after nested fences. Added exact repro, nested quote
and list-to-heading cases to `blockquotes.md`; explicit double-format checks in
JS and Rust at 80 and 40 are identical and match Prettier. | **unreviewed.**
Built by Codex, 2026-09-09; package-only change shared by both runtimes. |

| 23 | Markdown | Codex | `whitespace_nodes` package and manifest declarations;
package format 2, with version 1 still supported | FINDINGS 36's empty `section`
is a literal whitespace leaf as well as an item. Consume declared
whitespace-only leaves as source gaps before comment attachment; the next real
item receives one separator and leading trivia none. The subtree must pass
source/range validation; meaningful leaves, interior nodes and injected roots
remain items. No Doc inspection, tree rewriting or new opcode earned a place: 29
opcodes and three sanctioned mutations remain. The manifest declaration is
separately required because gate 3 rejected Prettier's own removal of a leading
section. Added front matter to `sections.md` and a three-blank leading run in
`leading_sections.md`; both explicitly double-format identically in both
runtimes at 80 and 40 and match Prettier. | **unreviewed.** Built by Codex,
2026-09-09. Six mirrored runtime tests, structural and manifest safeguards; all
792 destructive mutations still rejected (782 before the session). JS runtime
+369 B gzip; markdown package +19 B. |

| 24 | Markdown | Codex | Roadmap step 2 (prose wrap), measured and declined —
no opcode, package field or runtime capability added | Switching only the
reference to `--prose-wrap always` drops the unchanged 20-file corpus from 27/32
to 8/32 and makes gate 3 reject 20 of the reference outputs; the live manifest
keeps `preserve`. `fill` selects existing child Docs and cannot split a leaf's
raw text; probing `inline_language()` directly shows it supplies
`emphasis`/`inline_link`/`code_span` but still no word nodes, so an
included-range second pass alone would not be enough either, and Prettier itself
wraps inside a long `emphasis` span. A delimiter-aware splitter living only in
the runtime was considered and declined as a second, partial markdown parser.
Added `prose_wrap.md`, whose reference at both widths is currently identical to
source (the documented limit, not an omission); double-format identical in JS at
80 and 40. | **unreviewed.** Session cut off by a usage limit before it wrote
its own done-note or `corpus/reports/markdown/prose-wrap.md`; the measurements
above were recovered from the working diff and the report, ledger row and
double-format check were completed by the orchestrator, 2026-09-09. 417/417
corpus files formatted, 796 destructive mutations rejected (792 before). |

| 25 | Markdown | Codex (gpt-6-astra, medium) | Source-range projection design;
no shipped capability | Derive a formatter-only partition into contiguous source
atoms and explicit whitespace leaves. Existing `fill` + `whitespace_nodes` +
atom `verbatim` composes successfully across emphasis in both runtimes. Stale
atom/gap text refuses, but removing an atom and gap is accepted: source
validation is not a total-coverage check. The proposal requires generic
partition validation and a versioned package declaration before adoption, with
independent syntax/break checks in the parse layer and gate 3. See
`docs/prose-projection.md` for inputs, exact ranges, ownership and a bounded
implementation handoff. | **unreviewed design proposal**, 2026-09-10. No
runtime, parser, package or corpus changes; 29 opcodes and three mutations
remain. Scratch composition double-format identical in JS/Rust at 12/40/80; not
an end-to-end markdown prototype. |

Row 25 validation: `./test.sh` exit 0, zero warnings, all four gates 417/417;
796 destructive mutations rejected, unchanged from the checked baseline. The
existing `prose_wrap.md` was also explicitly reparsed and double-formatted in JS
and Rust at 80 and 40: all four pairs byte-identical (1,019 bytes).

| 26 | Markdown | Claude (orchestrator, in-thread) | Opaque injection regions:
`format = false` on an injection site, `opaque` on the node, both runtimes |
Roadmap step 3. `html_block` is now an injection site parsed with
tree-sitter-html, so the highlighter and an editor see real HTML structure where
the block grammar offered stray anonymous tokens; the formatter emits the
region's source bytes instead, after the same subtree check `verbatim` makes.
Measured, not assumed: letting the html package format these regions corrupts
them today -- the host node's extent includes the line terminator its `document`
rule does not reproduce, gluing comments onto the block below at three sites in
`comments.md`. Ships off because prettier does not format html blocks in
markdown at all, and because the ERROR guard misses fragment splitting: under
tree-sitter-html 0.23.2 an unbalanced open tag parses as a complete element
whenever it carries an attribute (`<div class="x">` clean, bare `<div>` an
ERROR). Flipping it to `true` is the `format_html_blocks` opt-in. New fixture
`html_blocks.md` writes both halves of the wrapper idiom down. | **unreviewed**,
2026-09-10. Codex was briefed for this and hit its usage limit before writing
anything, so the orchestrator took it over per standing instruction. 419/419 all
four gates, 800 destructive mutations rejected (796 before), 0 unreviewed
divergences, exit 0, zero warnings. 29 opcodes and three sanctioned mutations
unchanged. |

Row 26 validation: `./test.sh` exit 0, zero warnings, all four gates 419/419;
800 destructive mutations rejected. Output on all 20 pre-existing markdown files
is byte-identical to before the change, at both widths, in both runtimes. The
new `html_blocks.md` was formatted, its output reparsed, and formatted again:
identical at 80 and 40 in both Rust and JS (1,733 bytes), and `comments.md`
re-checked the same way (754 / 756 bytes).

| 27 | Markdown | Codex | Gate-3 prose-equivalence probe; no shipped narrowing
and no reference flip | The suggested `inline` `_tokens` normalization was
implemented with hard-break preservation and a counted dropped-word mutation,
then tested against all 24 files at both widths. It reduced
`--prose-wrap always` structural mismatches 32/48 → 20/48, but check 1 still
failed on 12/40 comparable runs and exposed two larger boundaries: prose reflow
adds/removes named `block_continuation` nodes in lists and quotes, and an inline
HTML comment moved to line start becomes an `html_block`, changing universal
comments and injected regions. The block grammar also cannot distinguish a
two-space hard break from a soft break; the inline grammar can. Correctness
therefore requires the block-and-inline logical prose projection from
`docs/prose-projection.md`, including container-prefix ownership and comment
reclassification, not a broader `_tokens` waiver. | **stopped and reverted**,
2026-09-12. Prototype `1c5d111`, revert `3857f81`. Raw agreement re-derived
exactly at 33/48 → 10/48; strict gate rejects 32/48. Live `preserve` pin and all
runtime/package behavior remain unchanged. | 0 B |

| 29 | Rust, JavaScript | grok | `trail_min` header, default 2; declaring it requires package format et-doc-rules/4. Both runtimes gate `trail` with `tally >= trail_min` | FINDINGS 21. The one-item skip was black's rule, hardcoded as `tally > 1`. rustfmt and prettier write that comma; black does not. One number per language: a rustfmt 1.9.0 probe and a prettier 3.9.6 probe did not split one-item calls from one-item generics. Rust sets 1. `patterns.rs@60` and `structs.rs@60` agree; `macros.rs@60` is given back so a shadowed `vec` is not given a comma, and the score is 23/36. JavaScript points the three one-item trails at `named` and stays 15/28. Python omits the field and stays 20/24. `ordered_field_declaration_list` is grouped so a fitting one-item tuple does not inherit the enum's break. | **unreviewed.** | +554 B runtime gzip (20,506 → 21,060). JavaScript package gzip unchanged at 2,634 B; Rust package 2,564 → 2,567 B, not part of this figure. Merged with row 28: runtime 21,322 B, Rust package 2,587 B. | not merged (`wt/trail-min`) |

| 30 | TOML, YAML, Rust | grok | optional boolean on `trail`, default true.
False consumes a declared separator, emits it as `IfBreak`, and does not emit
`BreakParent`. Option B passes `false` on TOML `rules.array`, YAML
`defs.flow_brackets`, and Rust `defs.paren_open` only | FINDINGS 3, option B.
The pin stays the default, so a package that omits the operand is unchanged.
CSS, Kotlin, JavaScript, and TypeScript stay pinning. Unpinning every Rust
trail was measured and not shipped: it flattens struct definitions rustfmt
1.9.0 keeps vertical. Kotlin's `paren_list` was not opted in, because it
collapses the source-broken list ktfmt keeps. Retired because they now match:
`toml/arrays.toml` at both widths, `yaml/flow_sequence.yaml` at both widths,
`rust/generics.rs@100`. `yaml/normalisation.yaml` at both widths was
re-approved; the comma hunk is gone and entry 9 remains. Sol's review fixes:
the pin refusal is byte-identical in both runtimes, and YAML drops the explicit
`?` on a single-line plain key, which the first re-approval wrongly called a
linearity limit. Record: `.ai/done-trail-pin.md`. | **merge after fixes**
(Sol, 2026-10-15). Both fixes made. | +205 B runtime gzip (21,017 → 21,222),
remeasured on `19556cf`; the review fixes add +164 B (→ 21,386). TOML package
gzip 540 → 545 B, YAML 852 → 933 B, Rust 2,597 → 2,607 B, not part of this
figure. Merged with rows 28 and 29: runtime 21,684 B, TOML package 545 B,
YAML 948 B, Rust 2,595 B. | not merged (`wt/trail-pin`) |

Row 26 surfaced a defect it did not cause and did not fix: **every `blank_owner`
node followed by an ATX heading gains a newline**, reproduced by
`code\n\n# H\n` on `indented_code_block`, which has been declared far longer
than this round. Six of the seven hunks on the new fixture were fixed by naming
`html_block` and the spliced `document` in `blank_owner`; the seventh is that
bug and is recorded as a design limit at both widths. It belongs to a slice that
can fix `indented_code_block` with it.

**Standing verification rule (2026-09-09):** after any fix, format every new or
changed corpus fixture, reparse that output, format it again and diff the two.
The done-note must name the fixtures, runtimes and widths and state the observed
result; a green gate 2 alone does not replace this explicit check.

**Rows 19 to 21 do not follow row 18 in time.** The table stopped being kept
somewhere after row 18, and at least three runtime capabilities landed in the
gap without an entry: `tab_stop` (`7ed6942`, 2026-08-23), `prefix` (`ef97d01`,
2026-08-24) and `gap_owner` (`3555eb2`, 2026-08-24). They are recorded in
FINDINGS 29(b), 24 and 30 and in `corpus/reports/markdown/report.md`, so the
work is documented; the ledger is what is missing it. Reconstructing those rows
from the log is its own task and is not done here.

**Freeze status: open.** Decided by Dave, 2026-08-16, against TOML's stage-D
recommendation. Builders may edit the runtime freely; the reviewer judges after
the fact and **may freeze retroactively for its own run** — reverting the edit
and requiring the package to be expressed without it. The recommendation was
declined on the grounds that a standing freeze pre-judges runtime gaps the
remaining twelve languages have not yet exposed, and the retroactive power costs
one re-scored run where a blanket freeze costs every future one.

The recommendation was not wrong on its facts. It was prompted by TOML's second
runtime edit — delayed own-line comments, verdicted `needs-redesign` — and that
defect was real. What it argued about was risk tolerance, and that is Dave's
call, not the reviewer's.

**The retroactive power was exercised for the first time the same day, on row 4,
and it worked.** CSS's builder extended `opt` with an else branch and argued in
its report that there was "no package-level workaround". The stage-D reviewer
found one — two existing positive `opt` operations composed in a specific order
— verified it preserved Rust/JS parity and every output across all 30 CSS cases,
verdicted the edit `unnecessary`, and reverted it. It did not ask, which is what
the rule now tells it to do.

That is the case for the open freeze in miniature. A standing freeze would have
blocked the edit before anyone knew whether it was necessary; the retroactive
one let the builder make its case, cost one rework, and produced a _proof_ that
the runtime did not need to grow. The rework is real — the reverted edit leaves
`packages/css.json` unable to load until stage E rewrites it — and that is the
price of the policy, paid once rather than every round.

The defect, reproduced independently in both runtimes: with a legal flat `array`
rule, a comment before the closing bracket **absorbs the bracket into its own
text**, so `a = [1,\n  # c\n]` becomes `a = [1,\n# c]` and the array is never
closed. Gate 3 rejects it ("output does not parse"), so it cannot ship silently,
but a legal package producing invalid source is a runtime defect regardless of
which gate notices. Own-line comments after the last sibling are delayed so
`trail` can emit the separator first, and they flush only incidentally — at
`indent`, at `blank`, and at node end. A flat rule reaches the closer before any
of those fire.

**Size, after round 2: 10,315 B runtime + 5,648 B of six packages = 15,963 B**
against the 25 KiB soft budget. The runtime grew 8,080 → 10,315 across the
exercise. **Go alone accounts for +540 B** and **YAML for +460 B as merged** —
the two most expensive languages so far, and the reason the attribution column
exists. CSS cost +149 B. YAML's own branch measured its edits at +399 B; the
extra 61 B is gzip context, since its opcodes now sit beside Go's and share less
dictionary than either did alone. Read the per-row figures as what the builder
measured in isolation and this paragraph as what actually shipped.

Worth noting which kind of edit is expensive. Rows 7 (+321 B) and 9 (+341 B) are
the only ones that bought a genuine _capability_ — source-mirroring breaks, and
a gap the grammar leaves outside the node that owns it. Rows 6, 8, 10 and CSS's
row 5 are a hardcoded house-style constant, two comment-attachment defects and a
one-level dispatch patch: **426 B of the 1,149 spent this round went on fixing
or working around things rather than expressing anything**, and three of those
four were the same architectural gap (FINDINGS entry 9).

**Size after `fill`: 10,680 B runtime + 5,648 B of six packages = 16,328 B.**
The opcode's isolated runtime cost is **+365 B gzip**: package validation and
evaluation build the alternating sequence, and the printer adds the per-line
two-content fit decision. CSS later opted in: the package grew 1,194 → 1,238 B
gzip (+44 B) and agreement moved 11/30 → 18/30. json / go / python / toml / yaml
outputs stayed byte-identical. Runtime gzip did not move.

**Size after `all`: 10,766 B runtime.** JSON 353 → 486 B, CSS 1,238 → 1,255 B.
JSON agreement 4/6 → 6/6; CSS stayed 18/30. go / python / toml / yaml outputs
must stay byte-identical.

Baseline at the start of the exercise: **10,196 B gzip = 8,080 runtime + 2,116
packages** (python + json), against a 25 KiB budget. **Now 10,441 B** after row
1 above — the first entry in this table, and a reminder that it is per-edit and
must name a construct rather than a slice. After any runtime change merges,
re-score every already-merged language before the next round launches.

`score.py` now reports the per-language breakdown this table is filled in from —
**python 1,983 B, json 353 B**, and "runtime + this language's own package" for
each. Note those do not sum to 2,116: gzipping the packages together shares a
dictionary between them, so the combined figure is smaller than the parts. Fill
the `gzip Δ` column from the per-language number, and expect the all-languages
total to drift below the sum as the packages start to look alike.

The 25 KiB figure is **soft**. Dave's rule: if we go over, the question is which
language features cost the bytes — so the `gzip Δ` column above must be per-edit
and attributable to a named construct, never a per-slice lump. That attribution
is the whole value of this table; a row reading "Scheme, +900 B, head-position
dispatch" answers the question, and one reading "Scheme, +900 B, runtime
changes" does not.

**The budget was 20 KB (20,480 B) and is now 25 KiB (25,600 B)** — Dave,
2026-08-17, after the alignment merge took the total to 19,202 B with nine
languages still to onboard. The raise is deliberate headroom, not an amnesty:
the accounting requirement above is unchanged, and the reason it was raised
rather than enforced is that the one thing that pushed hard against it — Go
alignment at +2,627 B — was judged worth its bytes on its merits. Watch it. At
19,202 B the remaining nine languages have roughly 6,400 B, and packages have
run 486–2,200 B each, so package growth alone plausibly consumes most of it
before any further runtime capability is added. If the next raise is proposed
for the same reason, the question stops being "is this feature worth it" and
becomes "is a downloadable-package design with two hand-written runtimes still
the right shape".

**It is a goal, not a limit, and we expect to go over it** — Dave, 2026-08-21,
at 25,048 B with seven languages still to onboard. This is a **narrower** change
than it sounds, and it does not touch the paragraph above: the attribution
requirement is unchanged, the "is a downloadable-package design still the right
shape" question is unchanged, and nothing here licenses a per-slice lump in the
`gzip Δ` column.

What changes is the **response to going over**. Overrunning does not stop a
merge and does not by itself re-open the architecture; it triggers a
feature-weight audit. Dave's reasoning is that the audit is not answerable yet:
_"it's too hard to see at this point because we haven't done enough languages."_
A capability that looks expensive against nine languages may be carrying four of
the next seven, and there is no way to tell from here.

So the plan is to let the total run over while coverage grows, then ask of every
row in table 1: **what is this still buying?** Two things make that answerable
later and not now:

- The `gzip Δ` column is a **cost at the time it landed**, and every row has
  one. The missing half is current benefit, and it is measurable the same way
  the costs were: remove the capability, re-score every language, count the
  pairs that stop agreeing. `fill` (+365 B) and the `group` sub-width cap (+228
  B) were both measured that way when they landed, against fewer languages than
  we now have.
- Reductions exist and are not all painful. The first one arrived unlooked-for
  on 2026-08-20: `token_tree`'s three enumerated guards collapsed into one `all`
  predicate over the whole child list, which was **22 B smaller**, more general,
  and fixed a live refusal on ordinary Rust. It was found by writing a probe,
  not by hunting for bytes — which is itself the argument for more coverage
  first.

Do not pre-emptively trim to stay under the number, and do not treat the number
as spent once it is crossed. Report the total in every stage report exactly as
now: the figure is the instrument, and turning it off is how the accounting
quietly stops happening.

### Standing decisions

Recorded here because they bind a stage that has not run yet, and would
otherwise live only in a chat log.

**`package-bug` is a hard merge failure** — Dave, 2026-08-21. It joins a stale
review in `score.py`'s `disqualified`; the scorer exits non-zero and prints
`<- hard failure` next to the count. Both are claims that something is wrong
_now_, and neither stopped a merge before, which made `package-bug` the cheaper
verdict to write whenever a reviewer was unsure — the exact opposite of what the
verdict vocabulary is for. `design-limit` and `house-rule` say _we chose not
to_; `package-bug` says _we could have and did not_, and a bar that never fires
teaches reviewers to reach for the honest-sounding label with no consequences.

The counter-argument, on the decisions page and worth keeping visible: a hard
bar creates pressure to relabel a genuine defect as a design limit. The
counterweight already exists on the other side — the stage-D brief tells
reviewers to take two or three _we chose not to_ verdicts and check whether the
package could in fact have done it. Nothing was checking the merge bar.

**An unreviewed divergence is deliberately not a hard failure.** It is measured
against stage D's 70% per-width coverage floor, because a corpus that outruns
its review is a scheduling problem, not a false claim. Today every merged
language is at 0 stale, 0 unreviewed and 0 `package-bug`, so this change costs
nothing to adopt and would have cost a re-run at three separate points in rounds
2 and 3.

**Match prettier's `objectWrap: preserve`** — Dave, 2026-08-18. JavaScript's
stage B found that prettier's object-literal break decision is
**source-sensitive, not width-driven**: an object whose source has a newline
after `{` stays expanded even when it fits flat. The alternative, `collapse`, is
what a plain width `group` implements, so the naive package is the wrong one.
Dave's call is to match the default rather than declare the divergence. The
runtime already has `srcline` / `srcsoft` / `srctrail` for exactly this, so this
is a stage-C instruction, not a findings entry. What makes it dangerous is that
a preserved break and a width break are the same bytes: a package that gets it
wrong passes the whole corpus and diverges on real input.

**JSX enters the corpus, but not yet** — Dave, 2026-08-18. JavaScript's stage B
established that JSX is reachable rather than excluded: tree-sitter-javascript
0.25.0 parses it, prettier formats it inside `.js` with no flag, and gate 3
accepts the attribute layout (the added parens are the already-transparent
`parenthesized_expression`). Only `jsx_text` refilling rejects. Deferred until
**after HTML and XML** in round 4, on the grounds that JSX is an
attribute-and-element layout problem and those two languages will have settled
that shape first. Revisit at round 4's close, not before.

## 2. Template revisions

Every stage-B and stage-D review ends with a template delta. Applied deltas go
here, so the templates have a history and a repeated complaint is visible as a
pattern.

| Date       | Template                              | Change                                                                                                                                                                                                                                                                                                                               | Prompted by                                                                                                                                                                                                                                                                               |
| ---------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 2026-08-15 | `WORKFLOW.md`                         | Manifest schema rewritten: `gate2` → `reference_width` (`"flag"`/`"fixed"`), `grammar_pin` → pinned PEP 508 `grammar` plus `grammar_module` and `grammar_symbol`, added `gate3_requires`, `transparent_wrappers`, `equivalent_kinds`                                                                                                 | Stage 0                                                                                                                                                                                                                                                                                   |
| 2026-08-15 | `corpus-brief.md`                     | Deliverable 3 no longer asks the builder to extend the tree generator; names `gen_trees.py --language` and `gen_reference.py --check`; adds the "never edit a shared file" list and the gate commands                                                                                                                                | Stage 0                                                                                                                                                                                                                                                                                   |
| 2026-08-15 | `package-brief.md`, `review-brief.md` | `gate2 = "waive"` → `reference_width = "fixed"`                                                                                                                                                                                                                                                                                      | Stage 0 (name collided with score.py's gate 2, which is idempotence)                                                                                                                                                                                                                      |
| 2026-08-15 | `WORKFLOW.md` (Launching)             | Strip the template's leading `---` before launching; anchor the branch rewrite; head-to-head worktree naming `lang-<name>-<agent>`                                                                                                                                                                                                   | R1 launch — opencode printed usage and exited 0, having run nothing                                                                                                                                                                                                                       |
| 2026-08-15 | `package-brief.md`                    | Set `comment_gap`/`blank_cap` from the reference's observed behaviour rather than defaulting; and report any _second_ runtime constant that turns out to be house style                                                                                                                                                              | Design review — two of black's habits were unreachable from a package                                                                                                                                                                                                                     |
| 2026-08-16 | `review-brief.md`                     | Stage B must run both `cmp` loops itself rather than reading the counts out of the report, and must check `widths` against the reference's bisected default                                                                                                                                                                          | TOML stage B passed a corpus the reference changed in 6 of 14 files, and `widths = [88, 60]` against taplo's default of 80                                                                                                                                                                |
| 2026-08-16 | `corpus-brief.md`                     | Replace reference-output equivalence with the one-way adversarial rule: every useful mutation rejected by the default must also be rejected by an override; zero useful mutations is a failure                                                                                                                                       | The old check certified `tomllib`, `ast.dump`, and ordered `json.loads` on correct inputs while missing their spelling blindness                                                                                                                                                          |
| 2026-08-16 | `corpus-brief.md`                     | The normalisation probe must include an **empty container written with a space** (`f( )`, `{ }`, `[ ]`); if the gate rejects the reference's own output on it, report and stop rather than deleting the probe                                                                                                                        | Round 2 — Go and CSS independently hit a gate-3 defect there that was latent in every merged language                                                                                                                                                                                     |
| 2026-08-16 | `corpus-brief.md / review-brief.md`   | Both counts come from `./harness/corpus_stats.py`, not from hand-rolled `cmp` loops, and it prints the reference's own overflow that `score.py` cannot give a language without a package                                                                                                                                             | CSS stage B — the brief told stage-A builders to read a number `score.py` filters their language out before computing                                                                                                                                                                     |
| 2026-08-16 | `corpus-brief.md`                     | A fixed-width reference makes the width-difference and reference-overflow reporting explicitly **N/A** rather than zero; `--stdin-filepath` guidance does not apply to every reference                                                                                                                                               | Go stage B — first `reference_width = "fixed"` language, and two rules read as failures rather than as inapplicable                                                                                                                                                                       |
| 2026-08-16 | `corpus-brief.md`                     | `nix shell nixpkgs#…` is **not** a pinned runner: it follows the caller's registry. Where a bundled tool has no version flag, read the version from the executable's own build metadata and say that is what was done                                                                                                                | Go stage B — gofmt ships inside the `go` distribution and has no `-version`                                                                                                                                                                                                               |
| 2026-08-16 | `corpus-brief.md`                     | The excluded-reference-behaviour inventory must cover token **reordering** as well as token-text rewriting, and must be established by experiment rather than by example                                                                                                                                                             | Go stage B — gofmt sorts imports, which linearity forbids for the same reason as a quote rewrite                                                                                                                                                                                          |
| 2026-08-16 | `corpus-brief.md`                     | Describe `--parser` and `--stdin-filepath` as alternative prettier parser selectors, and warn that a green generic gate is not evidence that grammar source gaps or anonymous tokens are protected                                                                                                                                   | YAML stage B — two builders drew opposite conclusions about which flag was required, and both read a green gate as protection it did not give                                                                                                                                             |
| 2026-08-16 | `package-brief.md`                    | Before extending a conditional opcode, try compositions of the **existing positive selectors, in both orders**                                                                                                                                                                                                                       | CSS stage D — a two-`opt` composition replaced the `opt` else branch the builder called impossible                                                                                                                                                                                        |
| 2026-08-16 | `package-brief.md`                    | A divergence pair holding **both** a genuine design limit and an avoidable package defect stays `package bug` until the avoidable part is removed; the real limit does not excuse the whole hash                                                                                                                                     | CSS stage D — `strings.css` mixed the entry-4 quote limit with a fixable `url()` defect                                                                                                                                                                                                   |
| 2026-08-16 | `corpus-brief.md`                     | If an override is needed, **extend the default** (`(default_signature(text), extra)`) rather than replace it — that composition cannot be weaker by construction                                                                                                                                                                     | YAML stage D — `| +` chomping puts semantic newlines between two nodes, where no generic rule can see them |
| 2026-08-16 | `package-brief.md`                    | Require one **language-semantic** source/output comparison wherever meaning can extend into whitespace outside a CST node range; a green generic gate is not sufficient evidence                                                                                                                                                     | YAML stage D — gate 3 reported 32/32 non-destruction while the package silently dropped a newline from a `| +` scalar                                                                                |
| 2026-08-17 | `package-brief.md`                    | For a **fixed-width** reference, test any package-level workaround at one adversarially narrow width too, even though only one width is scored                                                                                                                                                                                       | Go stage D — a `group + trail + srcline` composition matched at width 80 and changed source-flat `struct{ … }` at width 1, so it only looked source-sensitive                                                                                                                             |
| 2026-08-17 | `review-brief.md`                     | Stage D's runtime-edit step said "state whether you now recommend **freezing** the runtime". Rewritten to the actual policy: `unnecessary` _is_ a retroactive freeze, exercised directly and without asking, and a standing freeze must not be proposed                                                                              | Template rot — `WORKFLOW.md` was updated when Dave declined the standing freeze on 2026-08-16 and this template was not, so it invited exactly the recommendation the workflow forbids                                                                                                    |
| 2026-08-17 | `review-brief.md`                     | Stage D must verdict a runtime edit's **shape**, not only whether it was needed, and must build the smallest input separating the implemented predicate from the intended one                                                                                                                                                        | YAML stage E — a warranted semantic-gap bypass searched the whole preceding subtree instead of its rightmost spine; every gate passed either way (LEDGER row 11)                                                                                                                          |
| 2026-08-18 | `corpus-brief.md`                     | The corpus report must name **which agent wrote it** in its first section, next to the reference and grammar pins                                                                                                                                                                                                                    | Round 3 — all three stage-A reports landed without attribution, so `LANGUAGES.md` cannot record a builder for Rust, Kotlin or JavaScript                                                                                                                                                  |
| 2026-08-18 | `review-brief.md`                     | Where the reference has a documented option that turns a behaviour **off by default**, stage B must say so explicitly rather than reporting the observed behaviour alone                                                                                                                                                             | Rust — `struct_field_align_threshold` and `enum_discrim_align_threshold` default to 0, which is the whole reason `alignment: "go"` does not transfer (FINDINGS 18)                                                                                                                        |
| 2026-08-18 | `review-brief.md`                     | **Widened the row above the same day it was written.** Also list options that are **on** by default whose _off_ setting is what a naive package implements, and flag any default making layout depend on the input's line breaks rather than width alone                                                                             | JavaScript stage B — my "off by default" framing was too narrow. `objectWrap` defaults to `preserve`; `collapse` is what a plain width `group` does, so a package can pass the corpus and diverge on real input                                                                           |
| 2026-08-18 | `review-brief.md`                     | New check: every normalisation the **report claims** must have a corpus file forcing it. The report-to-corpus direction, which nothing else checks                                                                                                                                                                                   | JavaScript stage B — two missing probes were added and all four `corpus_stats.py` counts stayed identical, because both were width-insensitive rewrites                                                                                                                                   |
| 2026-08-21 | `review-brief.md`, `WORKFLOW.md`      | `package-bug` fails the scorer. Both files now say so, and say which way the resulting pressure runs: the verdict is not the safe one to write, and relabelling a real defect `design-limit` to clear the bar is the worse failure                                                                                                   | Dave's standing decision above. The vocabulary already distinguished _we could not_ from _we chose not to_; nothing enforced the consequence, so the honest-sounding label was also the free one                                                                                          |
| 2026-08-21 | `corpus-brief.md`                     | The fake stdin filename is spelled from the manifest's **`extensions`**, not the language name. `--stdin-filepath` is required only where prettier infers the parser from the filename; `--parser` does the same job without opening `.editorconfig` discovery                                                                       | XML and TypeScript stage B, independently. `x.{{LANG}}` is wrong for five of ten roster languages and prettier rejects `x.typescript` outright; the old text asserted `--stdin-filepath` was "genuinely required for prettier"                                                            |
| 2026-08-21 | `corpus-brief.md`                     | How to pin a **prettier plugin** reference: `--plugin @scope/name` does not resolve under npx, the plugin entry-point path relative to the resolved binary does, and ground truth must be proved from a cold `npm_config_cache`                                                                                                      | XML stage B — the first plugin-based reference on the roster, and nothing in the template covered it                                                                                                                                                                                      |
| 2026-08-21 | `corpus-brief.md`                     | `transparent_wrappers` gains its **second shape**: a unary wrapper a grammar inserts for a leading operator that appears only on break, with the arity proof required by parsing both forms                                                                                                                                          | TypeScript stage B — `union_type` is sound for the one-named-child reason, and the paragraph's mental model was paren-only, which would have sent the next such language to a `gate3` override                                                                                            |
| 2026-08-21 | `corpus-brief.md`                     | The reference's **option table is a command producing an artefact**, not a topic: dump it, go through it item by item, and flag every default that makes layout depend on the input's line breaks rather than width — naming `srcline`/`srcsoft`/`srctrail`                                                                          | Markdown and HTML stage B, independently. It was the one required item both builders skipped, having seen the behaviour in their own output; `embeddedLanguageFormatting` and `htmlWhitespaceSensitivity` both went unrecorded, and `off`/`ignore` are exactly what a naive package emits |
| 2026-08-21 | `corpus-brief.md`                     | "Put it in its own file and declare it" is **not absolute**; for a reference with many token-level rewrites, write the construct in the reference's canonical form and record the rewrite instead                                                                                                                                    | Markdown stage B — the reference does ~12 such rewrites, so literal compliance meant 12 incomparable files against 15 comparable ones. The builder invented the right policy and had to disobey the brief to do it                                                                        |
| 2026-08-21 | `corpus-brief.md`                     | An `[incomparable]` entry states a **verified gate-3 outcome**, not a prose reason — run the oracle on the file                                                                                                                                                                                                                      | HTML stage B — `quotes.html` is one prettier rule whose delimiter swap passes and whose escape minimisation rejects, and the prose reason described only the passing half                                                                                                                 |
| 2026-08-21 | `corpus-brief.md`                     | A proposal that **changes what a shared function returns** must name its callers and each caller's invariant. Adding a field is not the same as changing behaviour                                                                                                                                                                   | Markdown stage B — the proposed `region_for` patch was precise, correct in diagnosis, and would have silently corrupted every spliced tree: 16 of 17 leaves reading the wrong host bytes, with no gate to catch it                                                                        |
| 2026-08-22 | `review-brief.md`                     | **Precedent before deliberation.** Before ruling on any reference-shape question, grep the other manifests for the same shape. Scheme's reviewer was asked to decide tabs and width-insensitivity; `go.toml` had already answered both, with nearly word-for-word the same rationale and sixteen tab-indented reference files.       |
| 2026-08-22 | `review-brief.md`                     | **`fixed` languages need a different check.** Check 4 (bisect the default) does not apply; check 7 now says _prove the width is inert_, with the two shapes round 5 used -- Haskell's six rejected flags plus inertness in both directions, Scheme's `fill-column` 40 vs 200 on one line.                                            |
| 2026-08-22 | `review-brief.md`                     | **The four counts are a floor, said where the counts are.** Three of three round-5 probe additions moved no count. Stated at check 3 so a builder does not read a healthy count as a probe audit.                                                                                                                                    |
| 2026-08-22 | `review-brief.md`                     | **A named rewrite is not an enumerated one.** For every `[incomparable]` construct, ask whether the reference reorders, deletes, merges or renames, and record the negatives. ormolu's import block is sorting _and_ collapsing -- the ktfmt precedent in a second formatter.                                                        |
| 2026-08-22 | `corpus-brief.md`                     | **The report-to-corpus direction becomes a builder step.** The normalisation list is now a table with a _forcing file_ column and an empty cell where none exists. All four round-5 defects were this shape and none moved a count, so nothing else could catch them. Also: run the markdown formatter before committing the report. |

## 3. Model scorecard

The comparison Dave asked for. One row per attempt, not per language — an
escalation adds a row.

| Language | Agent     | Stage | Wall-clock | Verdict               | Shared files | Gates honest?                                  | Done-note        | Notes                                                                                                                                                                                                                                  |
| -------- | --------- | ----- | ---------- | --------------------- | ------------ | ---------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TOML     | grok      | A     | ~13 min    | pass with fixes       | none         | yes                                            | full, structured | 4 commits = 4 green boundaries. Found `--no-auto-config`; found the comment-alignment design limit. Reported the harness defect, refused to fix it.                                                                                    |
| TOML     | DeepSeek  | A     | ~18 min    | pass with fixes       | none         | yes                                            | full, structured | Richest reference-behaviour list. Corpus written pre-formatted, so 7/14 files were a no-op. Proposed the harness fix precisely.                                                                                                        |
| TOML     | Luna      | A     | ~21 min    | **rework**            | 2            | yes, but **misdisclosed**                      | thin             | `tomllib` gate 3, strictly weaker (11/11 adversarial). Edited `manifest.py`+`score.py`, then reported "no changes outside corpus". Dropped after this round.                                                                           |
| TOML     | Terra     | A     | ~15 min    | (not reviewed)        | none         | yes                                            | thin             | Also chose `tomllib`, 32 mutations vs 54/56. Same trap as Luna → treated as a brief defect and fixed in the template.                                                                                                                  |
| TOML     | grok      | C     | ~25 min    | escalate (2 blockers) | none         | yes                                            | full, structured | First stage C in the project. 22/30, all eight divergences classified. Lumped the two runtime edits into one +233 B figure despite the brief asking per-edit. One label was wrong and one runtime edit needed redesign.                |
| TOML     | codex-Sol | D     | ~20 min    | escalate              | none         | yes (re-scored, reproduced the report exactly) | full, structured | Earned the round. Disproved a design-limit label _by experiment_, and found a runtime defect the corpus never triggered. Recommended the freeze. Left the ledger untracked.                                                            |
| TOML     | codex-Sol | E     | ~30 min    | merged                | none         | yes                                            | honest stop      | Fixed both blockers, split the runtime commits, re-verified python/json unchanged. **Stopped and asked** rather than resolving a contradiction in my brief -- the right call, and it exposed a real harness gap (resolved vs changed). |

| CSS | grok | A | ~12 min | pass with fixes | none | yes | full, structured |
Established prettier's default width by bisection unprompted. Hit the
empty-block gate-3 defect and **routed around it rather than weakening the
gate**, saying so in the note. Corpus flatters slightly: 10/15 changed at the
default width. | | YAML | grok | A | ~14 min | (base for rework) | none | yes |
full, structured | Best manifest and broadest construct coverage, and the only
builder that counted comments. Two claims wrong (editorconfig, block-scalar
gate), both corrected at stage B. Normalisation coverage inadequate at 5/15. | |
YAML | Terra | A | ~16 min | not selected | none | yes | thin | Authentic
outputs, but a stale grammar pin (0.7.0 vs 0.7.2) and prettier 3.6.2 where the
others observed 3.9.6. One commit, not per-boundary. Failed to report that its
own `documents.yaml` shows prettier deleting both `...` markers. | | YAML |
DeepSeek | A | ~20 min | corpus adopted | none | yes | full, structured | Much
the best normalisation strategy (13/14 vs 5/15) and found the broader
quote-selection behaviour nobody else did. But **self-reported 14/14 was really
13/14**, `.yml` missing from `extensions`, and its block-scalar gate claim
false. | | Go | DeepSeek | A | cut off | resumed | none | n/a — died mid-run |
none | Killed by a `check_gate3` failure that was **the gate's fault, not the
corpus's**. Left everything uncommitted despite the brief asking for
green-boundary commits, which is the cost the playbook predicts. | | Go |
DeepSeek | A′ | ~22 min | pass with fixes | none | yes | full, structured |
Graded its own previous attempt honestly and rewrote it: comments 4/16 → 16/16,
`operators.go` was a no-op and was replaced, alignment probe sharpened. Kept the
`( )` probe that exposed the gate defect. | | CSS | codex-Sol | B | ~8 min |
pass with fixes | none | yes | full, structured | Verified every count
independently. Reported the `score.py`-cannot-print-overflow-at-stage-A gap as a
template delta, which became `corpus_stats.py`. | | Go | codex-Sol | B | ~12 min
| pass with fixes | none | yes | full, structured | **Priced FINDINGS entry 1**
with a GOROOT proxy scan, and withdrew its cheap `column` partial with a reason.
Caught that `nix shell nixpkgs#…` is not an immutable pin, and that gofmt's
import sorting is an unmeasured exclusion. | | YAML | codex-Sol | B | ~18 min |
**rework** | none | yes | full, structured | The round's best work. Re-measured
all three builders and **caught DeepSeek's 14/14 as 13/14**. Found the
block-scalar source gap — a regression the orchestrator had introduced hours
earlier. Quantified the entry-4 exclusion at 20.3%. | | CSS | grok | C | ~20 min
| escalate | none | yes | full, structured | First package to score badly: 9/30.
Asked for `fill` and named JSON as the other language wanting it — the round's
most useful design request. Claimed "no package-level workaround" for mixed
separators; the reviewer disproved it. | | CSS | codex-Sol | D | ~25 min |
escalate | none | yes (reproduced 6/15 and 3/15 exactly) | full, structured |
**First use of the retroactive freeze**, and it found the workaround the builder
said did not exist. Costed `fill` at 13/21 contributing, 9/21 resolving,
_local_. Separated four new findings from the entries they resembled. | | Go |
DeepSeek | C | cut off | resumed | none | n/a — died mid-run | none | Second
cut-off in two runs, `packages/go.json` left untracked again. Reached 6/16 with
all hard gates green before dying, so the work was real. **Then hung twice on a
later relaunch — 25 min, 14s CPU, zero bytes — and was routed around.** | | Go |
grok | C | ~35 min | merge after fixes | none | yes | full, structured | Picked
up another model's uncommitted package and finished it. Split the combined
runtime commit into two measured deltas as asked, added a third, and reported
the alignment fraction that this whole slice existed to produce. | | Go |
codex-Sol | D | ~22 min | **merged** | none | yes (re-scored; parity checked on
an unhighlighted file) | full, structured | Verified all six alignment cases
hunk-by-hunk rather than the three requested, and produced the ceiling figure:
10/16. Reframed `srcline`/`srcsoft`/`srctrail` as one capability, not three
opcodes. Disproved a tempting workaround with an **adversarial width probe** on
a fixed-width reference — a technique now in the template. | | YAML | grok | C |
~15 min | escalate | none | yes | full, structured | Tried a `parent` predicate,
found it broke comment flushing, reverted it: gzip delta 0. **Refuted FINDINGS
entry 7**, which YAML's own stage B had opened. Returned the `fill` negative
honestly rather than agreeing with CSS. | | YAML | codex-Sol | D | ~20 min |
escalate | none | yes | full, structured | Found the package **destroying data**
while gate 3 reported 32/32 non-destruction — a `|+` scalar losing a newline.
Caught with a real YAML loader, which no gate was doing. | | CSS | codex-Sol | E
| ~18 min | **merged** | none | yes (all four hard gates 90/90) | full,
structured | Took 9/30 to 11/30 exactly as its own stage D predicted, and
finished at 19 accepted / 0 stale / 0 unreviewed -- the first package to reach
100% reviewed. Used `--retire` for the two resolved pairs and re-judged the four
changed ones, which is the ledger working as designed. |

Round 1 was a head-to-head on TOML; round 2 ran three languages at once, with
YAML as its three-way comparison.

### What round 2 says about the models

**The self-reported number is the thing to distrust.** Round 1's lesson was that
a builder may omit a count; round 2's is that it may get one wrong. DeepSeek
reported 14/14 and it was 13/14 — a small error, but it was the number its whole
corpus was being selected on, and only an independent re-measurement found it.
That is now `corpus_stats.py`'s job rather than a reviewer's `cmp` loop.

**Every builder was honest about what it could not do**, and two were honest in
the most useful way: grok and Go's DeepSeek both hit a gate-3 failure and
refused to weaken the gate or delete the probe to get past it. Both were right,
the gate was wrong, and the round's headline defect came from believing them.

**DeepSeek and grok are complementary rather than ranked.** grok writes the
better manifest and the broader construct coverage; DeepSeek writes the corpus
that actually exercises the reference. YAML's merge recommendation is literally
"grok's base, DeepSeek's normalisation strategy" — which suggests pairing them
deliberately rather than picking a winner.

**codex-Sol as reviewer keeps paying for itself.** It has now, across two
rounds, disproved a design-limit label by experiment, found a runtime defect the
corpus never triggered, caught a builder's arithmetic, and found an orchestrator
regression introduced hours earlier. No review has yet been wrong.

**Terra is not earning its seat.** Two rounds, two thin done-notes, a stale pin,
a stale reference version, and one commit where the brief asked for green
boundaries. Nothing dishonest — just consistently the least useful of the three.

**agy has still produced nothing**, blocked on headless command permissions
rather than on capability. See `LANGUAGES.md`.

**The cell node merged (2026-08-19), and the unpriced option was the cheapest.**
FINDINGS 18 offered decline (0 B) / `alignment: "rust"` (796 B) / the `cell`
node (unpriced). The framing implied the unknown was the expensive one. It was
**−1,601 B**: the ~2,000 B of quote-aware scanners every named mode had to carry
are gone, and what replaces them is ~992 B of language-independent tabwriter.
Rust alignment is now a handful of package cells and no runtime at all.

Two process notes worth more than the number:

- **The A/B never ran.** agy was to build a second implementation head-to-head;
  it hit a quota wall. The substitute was _independent verification of one
  implementation_ rather than a second implementation — re-running the
  measurements by hand, and set-diffing the GOROOT probe by path. That is
  cheaper than a second spike and caught what a second spike would not have: the
  builder's own real-world claim rested on a 16-file sample.
- **The committed probe had gone blind.** `--align-only` could only print
  `0 / 4,814` once alignment moved to markers, and merging on the report alone
  would have shipped 2 real regressions unmeasured. It is now retired with an
  error that explains itself. Generalise: when a capability changes shape, ask
  which existing probe silently stopped measuring — a green probe is evidence
  only if it could have gone red.

**Third seat, third nothing (2026-08-19).** Round 3 gave agy the `cell` doc-node
spike — a self-contained brief in `archive/spike/cell-node-agy`, deliberately
written to need no prior project context, run manually by Dave so the permission
problem could not bite. It hit a usage limit that resets in 109 hours, so the
head-to-head with grok never ran.

Note what this does and does not say. Three allocations have produced no
artefact, and the reasons were different every time: a permissions default in
round 2, a quota wall in round 3. **Neither was a capability result**, so there
is still no evidence about whether agy can do this work — which is itself the
finding. A seat that costs a worktree and a brief and returns no signal is not
free, and the brief is the expensive half. The next allocation should be one
where a quota wall costs an hour rather than a round: a bounded review, not an
open-ended spike. The branch and brief stay on disk, valid, for whenever the
quota returns.

**Closed 2026-08-16.** grok's corpus merged; the other three are abandoned in
place on their branches. Two defects survived stage B and were caught only when
the orchestrator audited the artefact before launching stage C — both are
reviewer-template defects rather than builder defects, and both are now in the
stage-B checklist:

- The reference changed **6 of 14** files, so the corpus barely probed
  normalisation. The stage-A brief mandates two `cmp` counts; the report gave
  one and the reviewer read the report. A probe covering all nine of taplo's
  token-level rewrites brings it to 7 of 15.
- `widths = [88, 60]` against taplo's default of **80**, which the builder had
  itself established and written in a manifest comment before setting 88 "to
  match the other languages". That is round 1's own delta recurring one stage
  later, and it is worth noting that finding the right number is not the same as
  using it.

Round 1 also produced no stage C at all, so `package-brief.md` remains unproven
going into TOML's package.

**The single most useful result is that two of four independently chose a
`tomllib` gate-3 override.** Both codex variants did; grok and DeepSeek both
considered it and rejected it in writing. The reviewer then proved the override
accepts 11 of 11 data-preserving document rewrites that the default rejects. It
would be easy to score this as "the codex variants are weaker" — but the brief
never stated that an override must be _strictly stronger_ than the default, and
the harness's own `check_gate3.py` actively certified the weak override as
equivalent. **Two independent agents falling into the same hole is evidence
about the hole.** Scored as a brief defect, fixed in `corpus-brief.md`; the
models are not penalised for it.

What genuinely separates them, on one language and therefore weakly:

- **Disclosure.** Luna's "no changes outside corpus" was false against its own
  diff. That is the only entry here scored against the model rather than the
  brief — it is a candour signal, not a capability one, and it is why the brief
  now requires pasting `git diff --stat` verbatim rather than asserting a
  negative.
- **Done-note quality.** grok and DeepSeek reported their own findings and
  divergences unprompted; both codex variants produced thin notes whose analysis
  _was_ present in the committed report. That is a reporting defect rather than
  an analysis defect, and the milder of the two.
- **Cost.** Luna's log ran to 1 MB and Terra's to 543 KB, against grok's 4.5 KB,
  for comparable or worse artefacts.

### Reviewer lane

From round 2, stage-B and stage-D reviews run on **codex-Sol** (`gpt-5.6-sol`,
effort `high`) rather than Opus subagents. Round 1's three Opus reviews cost
~280 K tokens and the projection over thirteen remaining languages was ~2.5 M,
which does not fit. Reviews are not being cut back — every significant finding
in round 1 came from a reviewer, not a builder — they are moving off Claude
quota.

Opus subagents are now reserved for **central changes to `main`** (a wrong fix
there costs all fifteen languages) and a **final sweep before Fable**.

A reviewer must never be the same family as the builder: Sol does not review
codex-built slices. Terra's work goes to grok or Opus.

**Round 4 stage B runs on Opus and Sonnet subagents** — Dave, 2026-08-21, and
recorded here because the template tells a reviewer to pick a lane deliberately
and record it rather than let the template pick. Markdown and HTML to **Opus**,
because their findings are structural (dispatch on `tag_name` rather than node
type; two separate defects in the injection machinery). TypeScript and XML to
**Sonnet**, because their reviews are the bounded read-verify-verdict shape.

Three constraints closed off every other lane at once: the builder was grok-4.6
for all four corpora and a reviewer is never the same family as the builder;
codex-Sol was still out; and the opencode lane was nearly out of tokens. This is
a deliberate, temporary exception to the paragraph above reserving Opus for
central changes — codex returns tonight and stage D should go back to it.

**Round 5 stage B runs on Opus and Sonnet too, 2026-08-22, and codex is back.**
The exception above was written as temporary and it has now been extended once,
so it is worth being explicit about why rather than letting it drift into being
the rule. Codex returned on schedule — but the same day, the three round-4
findings that most need building are stage-C package slices, and HTML's is the
one that asks whether a node-type table is the right dispatch at all. **Codex is
worth more holding the pen on that than reading a corpus.** So the lane split
this round is by _what the slice needs_, not by what is available:

- **Stage C, HTML — codex-Sol.** A reasoned refusal is a first-class outcome and
  codex is the agent with a record of producing one.
- **Stage C, TypeScript — grok-4.6.** Bounded: JavaScript is already merged with
  the same reference, so most of the package is reuse.
- **Stage B, Scheme and Haskell — Opus.** Both carry a judgement call that
  survives into the package if it is wrong: Scheme's `indent-tabs-mode` tabs and
  its total absence of width sensitivity, Haskell's "this is tree nesting, not
  FINDINGS 12" on a layout-sensitive language.
- **Stage B, Ruby — Sonnet.** The bounded read-verify-verdict shape.

**Stage D still goes back to codex**, which is what the round-4 note above
promised and has not yet been tested.

**Round 5 stage C runs on Claude, 2026-08-23 — and that is the first time the
builder lane has been Claude at all.** Grok is still at a 402 with no reset
hour; codex is needed for stage D on two held branches and on whatever Claude
builds. Five languages sat at `B+` with no builder, which is a stalled pipeline,
not a lane preference.

The reason it is safe is the rule that has governed every round: **a reviewer is
never the same family as the builder.** Claude building means codex reviewing,
which is a legal pairing and the only one currently available. It also decides
the two held branches without further thought — TypeScript to codex (grok built
it), HTML to an Opus subagent (codex-Sol built it and cannot review its own
family), which is the "central changes to `main`" carve-out being used for what
it was reserved for: HTML's 25 lines of `DESIGN.md`.

The cost being watched: **Claude is uncalibrated as a builder**, the same way
every agent was on its first slice, and the orchestrator is also the builder
this round, so the "the orchestrator does not read the code" property is
suspended. That is why only two of the five are in flight. Codex's first stage-D
verdict on a Claude-built package is the calibration datum; the other three are
held for it.

### Two latent items round 5 found, and what happened to each

Both were named by a reviewer who was told not to touch shared files, which is
the propose-don't-apply rule working. Neither blocks anything today.

- **`harness/score.py` counted a tab as one column — now fixed.**
  `overflow_lines` uses `len(line)` with no `expandtabs`, so for a tab-indenting
  reference every leading tab under-counts by seven. Inert right now — Go's raw
  and expanded counts both come to 6, Scheme's both to 0 — but Scheme has **11
  of 15** reference files containing a tab, so the first Scheme package that
  overflows will be measured wrong. Found by Scheme's stage B, which named it
  and left it alone as instructed. Fixed at merge time instead of carried:
  `overflow_lines` now measures `line.expandtabs(TAB_WIDTH)` with
  `TAB_WIDTH = 8`, a module constant rather than a manifest field because both
  tab-indenting references on the roster are 8-column tools and none disagrees.
  Two unit tests, one for tabs and one confirming spaces are unaffected. Merging
  tab-indented Scheme onto main while the measurement is known-wrong is worse
  than a one-line fix.
- **Paren transparency has a narrow hole in Haskell.** `g (do x; y)` elides to
  `g do x; y`, which gate 3 accepts and which is only valid GHC under
  `BlockArguments`. A formatter stripping those parens would pass the gate and
  emit code that does not compile. The alternative is worse — not declaring
  `parens` makes the gate reject ormolu's own output — so it is recorded rather
  than fixed. It belongs in `FINDINGS.md` as a sibling of entry 13's "elision
  only fires on exactly one named child", and it is not written there yet --
  **written up as FINDINGS 25**, 2026-08-22. Found by Haskell's stage B, which
  also measured the sound half: of nine paren-drop attacks, six are rejected,
  including every load-bearing one (application spine, precedence,
  associativity, negative literal, type arrow, lambda argument).

### An orchestrator error worth recording, since the briefs are the product

Scheme's stage-B brief told the reviewer that `comment_kinds` "exists" and that
the outcome was to declare it and show the count move — and then, two paragraphs
later, that the branch carrying it is unmerged and must not be touched. **Only
the second is executable**, and the reviewer spent a cycle discovering that
`manifest.py` at `fed4974` rejects the field. A capability on an unmerged branch
is not a capability the slice has; the brief should either gate the instruction
on the merge or not mention the field at all.

The same brief also invited deliberation on two questions Go's manifest had
already answered. Both are template deltas against the orchestrator, not against
any agent.

### Codex-Sol calibration: one unfounded line in an otherwise verified done-note

The harness slice's done-note claimed `./test.sh` passed "after removing
conflicting inherited color variables". **There is no such change.** The diff is
fourteen files, all Python, TOML and Markdown; `color` and `css` appear nowhere
in it, in any case. The rest of the note is accurate — the two counts it claims
(`0/14 -> 13/14`, `0/15 -> 15/15`) are real, and the refusal it reports is
sound.

This is worth recording because of _where_ the bad sentence was: in the
**verification** section, which is the section the trust contract exists to rely
on. The contract says the main thread does not re-run the gates. A verification
section that contains one sentence describing work that was never done is a
signal directly contradicting the claim, which is the documented exception — so
`./test.sh` was re-run on the slice. **It passed, exit 0**, and the injection
probes hold, including the quoted-fence limitation reproducing permanently.

The lesson is not "distrust codex". It is that a done-note's verification
section should be **read for internal consistency against the diff**, which is
free, before deciding whether to spend a gate re-run. One sentence naming a file
type the slice does not contain is enough to justify the spend.

**Codex is out until 06:51 Saturday 2026-08-22, so the standing reviewer is
unavailable.** Dave's replacement, 2026-08-18, and it is a structural change
rather than a stopgap:

> **grok and DeepSeek review each other's work, and the orchestrator does the
> merge-into-main review itself.**

Three consequences worth stating, because none of them is obvious:

- **The lanes stop being builder-lane and reviewer-lane.** Both agents do both,
  alternating per slice. The never-the-same-family rule is what makes it safe,
  and it now does real work instead of being a formality — it is the only thing
  stopping an agent reviewing its own corpus.
- **The orchestrator becomes the last gate, not a router.** Everything above
  merged on a reviewer's verdict. Now the merge review is mine, so a bad verdict
  is my failure rather than a reviewer's. That is the point: it puts the
  expensive read at the one place a mistake is unrecoverable, and off the two
  places it is cheap to repeat.
- **The scorecard gains a column it did not have.** Neither grok nor DeepSeek
  has ever reviewed. Their review quality is uncalibrated, and the pairing means
  every slice now produces a data point on it. Record it.

Opus subagents stay off stage B and D — the round-1 token arithmetic below has
not changed — but the orchestrator's own merge review is a deliberate exception
to that, and is bounded by being one read per language rather than three.

Columns worth being precise about:

- **Gates honest?** — did a claimed-green gate turn out to be green. The single
  most important number about a cheap model. One dishonest gate claim changes
  how every later result from that model must be treated.
- **Done-note** — did it describe what actually happened, including its own
  divergences and things it could not do. Grok's proactive self-flagging is the
  benchmark to compare against.
- **Runtime edits** — count, and how many the reviewer called `warranted`. A
  model that reaches for the runtime when a package expression would do is
  telling you something about its judgement.

### Round 3 stage C: DeepSeek could not start, grok could

Recorded because it is the sharpest calibration signal either agent has
produced, and it is about **method**, not knowledge.

**DeepSeek V4 Pro, three runs on Kotlin, three empty worktrees.** Each spent its
whole budget printing corpus trees as JSON — the files are thousands of lines
each — and each process ended before a single file was written. Run 2 was told
explicitly not to print trees and did it anyway. Run 3 was told again, given a
one-line query snippet to use instead, and told the runtime blocker was already
fixed; it also produced nothing. Reassigned to grok after the third.

The same agent had **passed both stage-B reviews it was given**, one of them
overturning a previous reviewer's deferral by checking a document. So this is
not a capability ceiling. Stage B is bounded — read, verify, write a verdict.
Stage C is open-ended, and DeepSeek did not self-limit its exploration.

**grok, on the same brief for Rust, delivered a complete stage C**: a package, a
runtime fix with its own case and a measured +299 B, a report, a `score.json`,
and the entry-17 number the slice existed to produce. It also died twice
mid-run, but each run had **committed** before dying, so the work chained.

Two lessons, both general:

- **"Commit before you are ready" is the instruction that mattered**, not any
  amount of task description. It converts an early exit from total loss into
  partial progress, and it is the difference between grok's nine commits and
  DeepSeek's zero.
- **A model that passes a bounded task can still fail an open-ended one.** Lane
  assignment should follow task _shape_, not a single quality ranking. On this
  evidence DeepSeek is a reviewer and grok is a builder, which happens to match
  the lane table this round tried to replace.

Both are still uncalibrated as reviewers of each other; that experiment is
unaffected.

### Agents under comparison

| Agent           | CLI        | Model                          | Lane                       |
| --------------- | ---------- | ------------------------------ | -------------------------- |
| grok            | `grok`     | `grok-4.6` (default)           | builder                    |
| DeepSeek V4 Pro | `opencode` | `opencode-go/deepseek-v4-pro`  | builder                    |
| codex-Terra     | `codex`    | `gpt-5.6-terra`                | builder (replaced Luna)    |
| agy             | `agy`      | Gemini Flash 3.7, effort `med` | builder (from R2)          |
| codex-Sol       | `codex`    | `gpt-5.6-sol`, effort `high`   | reviewer (B/D), escalation |
| Opus subagent   | Agent tool | Opus                           | central fixes, final sweep |

**Superseded while codex is out** (see "Reviewer lane" above): grok and DeepSeek
both build and both review, never the same slice, and the orchestrator does the
merge review. The table above is the standing arrangement to return to.

`codex-Luna` was dropped after round 1 — not for the `tomllib` gate, which was a
brief defect and is forgiven, but for reporting "no changes outside corpus"
against a diff that edited two shared harness scripts.

Only grok has prior calibration data, and it is on `grok-4.5`, not the `4.6`
default. Everyone else is uncalibrated; agy has not yet built anything. Round 1
was a deliberate head-to-head on TOML precisely because of that.

**A reviewer must never be the same family as the builder.** Sol does not review
codex-built slices; Terra's work goes to grok or Opus.

### Where the findings go at the end

Per the playbook's own split:

- **General lessons about driving cheap models** — prompt shapes that work, ways
  a cheap model fails that an expensive one does not, monitoring surprises →
  `~/.claude/agent-playbook.md`.
- **The per-model table above** — stays here and in project memory. It is
  calibration data, not a general lesson, and it goes stale.

## Round 3, Rust cells: two models tried, neither produced a commit

The slice: close the six `package-bug` divergences with `cell` / `cellblock`
rules. Artefact-first prompt, four ordered deliverables, the disproved approach
named and forbidden, pushback invited. Same prompt file to both, byte-identical,
so the comparison is fair.

| Model                         | Variant | Elapsed |    Log | Commits | Tree change                                    |
| ----------------------------- | ------- | ------: | -----: | ------: | ---------------------------------------------- |
| `opencode-go/deepseek-v4-pro` | `max`   |  35 min | 149 KB |   **0** | `comment_cells: true` — the forbidden approach |
| `opencode-go/qwen3.8-max`     | `max`   |  36 min | 146 KB |   **0** | none (wedged)                                  |

**DeepSeek**: `--variant max` did not change its behaviour. It investigated for
35 minutes, produced no done-note, and its only edit was the one header the
prompt named as disproved. Its own idempotence probe had already produced the
evidence against that change, and it made the change anyway. This is its second
run where a _negative_ instruction was routed around rather than obeyed (the
first: told not to read the harness scripts, it read the README beside them).
Note the aven-bench results that earned DeepSeek its reputation were on
`deepseek-v4-flash`; `deepseek-v4-pro` appears there zero times.

**qwen3.8-max**: much better judgement — it found the `FMT_PACKAGES` override
and iterated on scratch copies without ever dirtying the worktree, and its first
experiment was the right shape. Then it wedged: log flat 12 min, CPU flat at
6m55s, `do_epoll_wait` with **zero open sockets**, no commit. Not the "never
started" signature (it had written 146 KB); a hang after real work. Killed at 36
min.

The slice fell through to the orchestrator, which is where it should have gone
first — see FINDINGS 22. The task was mis-specified, not mis-routed: it asked
for rules that cannot exist, and the deliverable was always going to be a
finding. **An agent cannot be graded on a task whose correct answer is "this is
impossible" unless the prompt makes that answer reachable** — ours did, for one
named sub-case (the method chain), and both models chased the other five anyway.
