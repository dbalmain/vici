# Plan: bring edit-tools into vici

Status: draft, under review. Work style: Bulk (one writer, then a detail series
and a design series).

## Why

vici is the editing core, and the browser editor that edit-tools ships is built
on it. Today a vici change reaches a project through three steps: a vici
release, an edit-tools commit that takes it, then a new pin in the project. The
editor also uses vici's internals (its undo journal), so the two already change
together.

edit-tools' other half, the parser, formatter and highlighter with their rules,
corpus and pipeline, changes with itself: since 2026-09-01, 52 of the 63 commits
that touched that runtime code also touched rules, corpus or pipeline, and 131
of 142 corpus commits touched other files. So everything moves, as one repo,
rather than splitting the runtime from its pipeline. The corpus compresses to
about 4.6 MB and everything else to about 2.2 MB, so vici's clone grows by about
7 MB.

## Decisions already made

- **Everything moves into vici, the corpus included and in-tree.** No submodule.
  A sparse partial clone that leaves out the corpus is documented for anyone not
  working on languages.
- **A plain copy, not an imported history.** One commit adds the tree and names
  the edit-tools commit it came from. The old history stays readable in the
  archived edit-tools repo.
- **No compatibility.** Paths, package names and APIs change freely; the
  projects that depend on these packages are fixed afterwards.
- **Out of scope here:** the keymap split, an undo tree, the language-service
  interface, and redesigning any API. This move changes where code lives and how
  it is built, not what it does.

## Target layout

| Path                     | What                                                                        | From (edit-tools)                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/vici` and others | unchanged                                                                   |                                                                                                                                               |
| `crates/vici-lang`       | Rust parser, formatter and highlighter runtimes                             | `rust/src/{tree,doc,pkg,attach,hl_pkg}.rs`, `rust/src/ts/`                                                                                    |
| `crates/vici-lang-tools` | Rust scoring and benchmark tools; `publish = false`                         | `rust/src/{eval,hl_eval,align,main}.rs`, `rust/src/bin/`                                                                                      |
| `js/`                    | the core, `@dbalmain/vici`; unchanged                                       |                                                                                                                                               |
| `editor-js/`             | the editor                                                                  | `editor-js/`                                                                                                                                  |
| `lang-js/`               | JS parser, formatter, highlighter, and the browser adapter                  | `harness/ts_{lr,doc,inject,secondary,scanner_vm,scanner_pack}.mjs`, `harness/prose.mjs`, `runtime-js/{bundle,highlight}.js`, `web/js/lang.js` |
| `markdown-js/`           | the markdown editor                                                         | `web/js/{markdown,table}.js`                                                                                                                  |
| `languages/`             | the pipeline: grammars, rules, corpus, scoring, review pages and their docs | everything else                                                                                                                               |

`languages/` keeps edit-tools' internal layout (`harness/`, `packages/`,
`corpus/`, `web/`, `docs/`, `test.sh`), so the pipeline's many relative paths
between those directories stay valid. Only its references to the code that moves
out change. Its `.gitignore` moves with it, and its anchored patterns
(`/web/data/`) stay relative to `languages/`.

### Allowed imports

| Package        | May import                                                |
| -------------- | --------------------------------------------------------- |
| `js/` (core)   | nothing in the repo                                       |
| `editor-js/`   | core                                                      |
| `lang-js/`     | nothing in the repo                                       |
| `markdown-js/` | core, editor, lang                                        |
| `languages/`   | anything                                                  |
| `vici-lang`    | no crate in the repo; `vici` does not depend on it either |

A test reads every import (JS) and every path dependency (Cargo) and fails on an
edge not in this table. The editor never imports the parser: a host joins them,
as today. `markdown-js` reaching into the editor's internals stays as it is for
now; the list of internals it uses is kept in its README, and the test cannot
see it.

The parser's tree is already a written contract, `et-cst/1`
(`languages/docs/cst-contract.md`), with a conformance suite and a
non-tree-sitter JSON parser that passes it. A later language-service interface
for the editor builds on that contract; this move does not change it.

## Packages and releases

| Package            | Name                      | Published                 |
| ------------------ | ------------------------- | ------------------------- |
| `js/`              | `@dbalmain/vici`          | npm, as now               |
| `editor-js/`       | `@dbalmain/vici-editor`   | npm, new                  |
| `lang-js/`         | `@dbalmain/vici-lang`     | npm, new                  |
| `markdown-js/`     | `@dbalmain/vici-markdown` | npm, new                  |
| `crates/vici-lang` | `vici-lang`               | not yet; no Rust consumer |

The JS packages share one version and one release: a `v*` tag publishes all
four. Within the repo they depend on each other through a pnpm workspace, so a
change and the package that uses it are tested together. Projects install from
npm. A git pin of one package directory cannot resolve its sibling packages at
the same commit, which is the mismatch an editor pin has with vici today, so git
pins are only for trying a branch.

`js/` moves from npm to pnpm so that one workspace covers all four:
`package-lock.json` goes, and CI and the release workflow change to match.

## Tests and generated data

Every suite that passes in edit-tools today must pass after each step, with the
same test counts:

| Suite                          | Today                                         | After                                        |
| ------------------------------ | --------------------------------------------- | -------------------------------------------- |
| vici Rust and JS, and the fuzz | `cargo test --workspace`, `npm test` in `js/` | unchanged, with pnpm                         |
| editor, Node                   | 50 tests                                      | in `editor-js/`                              |
| editor, browser                | 149 tests; needs Chromium and generated data  | in `editor-js/`, reading `languages/web/`    |
| lang runtime, Node             | `runtime-js/*.test.js`                        | in `lang-js/`, reading `languages/` fixtures |
| pipeline                       | `./test.sh`                                   | `languages/test.sh`                          |
| Rust runtime and tools         | `cargo test` in `rust/`                       | in the vici workspace                        |

The generated parse tables (about 130 MB) stay out of git, written by
`languages/web/gen.py`. The pipeline suite and the browser suite need them, as
today. CI runs the suites that need no generated data; the pipeline suite stays
local, since it needs tree-sitter and the grammar checkouts.

The Rust crates keep edition 2021 and edit-tools' lints when they join the
workspace. Adopting the workspace's edition 2024 and pedantic Clippy is its own
later change, because it would bury the move under unrelated fixes.

## Steps

Each step is one commit (or a few), with every suite above green at its end.

1. **Copy.** The edit-tools tree at a named commit, as tracked by git, into
   `languages/`. Nothing else changes, so every suite runs from `languages/`
   exactly as it did in edit-tools.
2. **The editor joins the workspace.** `languages/editor-js/` moves to
   `editor-js/` and depends on the workspace's core. `js/` switches to pnpm. The
   browser suite reads pages and data from `languages/web/`.
3. **The language runtime moves out.** The files listed under `lang-js/` move;
   the pipeline, the review pages and `gen.py`'s copy step point at the new
   paths.
4. **The markdown editor moves out** to `markdown-js/`; the markdown page
   imports it from there.
5. **Rust.** `languages/rust/` splits into the two crates and joins the
   workspace.
6. **The import test**, and CI for the editor, lang and markdown suites.
7. **Release** all four JS packages at one version. This needs a trusted
   publisher on npmjs.com for each of the three new names before the first tag.
8. **Docs.** The root README introduces the parts; a new architecture document,
   organised by layer (buffer, history, commands, keymap, editor and plugins,
   language), replaces edit-tools' `editor-architecture.md`; edit-tools' other
   docs stay under `languages/docs/`.
9. **Dependents** move to the npm packages, and edit-tools gets a final commit
   pointing here and is archived.

## Risks

- **Paths.** About 100 pipeline files name the runtime files that move in
  step 3. Step 1 exists so that step 3's diff is only those path changes,
  checked by the pipeline suite.
- **Test counts.** A moved suite that silently collects nothing still passes.
  Each step's commit message records every suite's count.
- **pnpm and the release workflow.** The core's publish path changes in step 2,
  before any release exercises it. Step 7 is the first real test; a dry-run pack
  of each package checks the file lists before the tag.
- **Size.** If the corpus passes about 50 MB compressed, revisit a separate repo
  for it.

## Questions for review

- Is the table of allowed imports right, and is anything missing from it?
- Does keeping `languages/` intact in step 1, and moving pieces out after, make
  the later steps easier to review, or would moving everything at once be
  clearer?
- Is there a step whose suites cannot be green at its end?
