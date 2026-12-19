# Plan: bring edit-tools into vici

Status: draft, under review (round 2). Work style: Bulk (one writer, then a
detail series and a design series).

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
  interface, and redesigning any API beyond the one change step 3 needs (the
  language adapter takes its data location from the host). This move changes
  where code lives and how it is built, not what it does.

## Target layout

| Path                     | What                                                                              | From (edit-tools)                                                                                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/vici` and others | unchanged                                                                         |                                                                                                                                                                   |
| `crates/vici-lang`       | Rust parser, formatter and highlighter                                            | `rust/src/{tree,doc,pkg,attach,hl_pkg,eval,align,hl_eval}.rs`, `rust/src/ts/`, and the shared `Refusal`                                                           |
| `crates/vici-lang-tools` | the `docfmt` and `hl-rust` executables, scoring and benchmarks; `publish = false` | `rust/src/main.rs`, `rust/src/bin/`                                                                                                                               |
| `js/`                    | the core, `@dbalmain/vici`; unchanged                                             |                                                                                                                                                                   |
| `editor-js/`             | the editor                                                                        | `editor-js/`                                                                                                                                                      |
| `lang-js/`               | JS parser, formatter, highlighter, and the browser adapter                        | `harness/ts_{lr,doc,inject,secondary,scanner_vm,scanner_pack}.mjs`, `harness/prose.mjs`, `runtime-js/{bundle,highlight}.js`, the runtime half of `web/js/lang.js` |
| `markdown-js/`           | the markdown editor                                                               | `web/js/{markdown,table}.js`, `web/js/table.test.js`                                                                                                              |
| `languages/`             | the pipeline: grammars, rules, corpus, scoring, review pages and their docs       | everything else, including `reference/rust` (the reference formatter stays a standalone crate)                                                                    |

`languages/` keeps edit-tools' internal layout (`harness/`, `packages/`,
`corpus/`, `web/`, `docs/`, `test.sh`), so the pipeline's relative paths between
those directories stay valid. Only its references to the code that moves out
change. Its `.gitignore` moves with it, and its anchored patterns (`/web/data/`)
stay relative to `languages/`; so does `harness/wasm/.gitignore`.

### Allowed imports

The table covers production code: each package's `src/` and its declared
dependencies.

| Package                       | May import           |
| ----------------------------- | -------------------- |
| `js/` (core)                  | nothing in the repo  |
| `editor-js/`                  | core                 |
| `lang-js/`                    | nothing in the repo  |
| `markdown-js/`                | core, editor, lang   |
| `languages/`                  | anything             |
| `vici`                        | no crate in the repo |
| `vici-lang`                   | no crate in the repo |
| `vici-lang-tools`             | `vici-lang`          |
| `vici-harness`, `vici-oracle` | `vici` (as today)    |

Tests may also use these integration edges, and no others: the editor's browser
suite loads `markdown-js` and the `languages/web/` pages, and `lang-js`'s tests
read fixtures under `languages/`.

A test reads every static import, re-export, literal dynamic import and
`require` in production code, every `package.json` dependency and every Cargo
path dependency, and fails on an edge not in the tables. The editor never
imports the parser: a host joins them, as today. `markdown-js` reaching into the
editor's internals stays as it is for now; the internals it uses are listed in
its README, and the test cannot see them.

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

The four JS packages share one version, and a `v*` tag publishes all four. The
`vici` crate keeps its own version, as today; the release workflow's existing
crate path is unchanged.

Inside the repo the JS packages depend on each other with `workspace:*`, and
`pnpm pack` rewrites that to the exact version in each tarball. The workspace
lists its members explicitly (`js`, `editor-js`, `lang-js`, `markdown-js`), so
`js/`'s harness and WASM packages keep their own installs.

Publishing order is core, lang, editor, markdown. Before any publish, the
workflow checks that all four manifests carry the tag's version, packs all four
and installs the tarballs together in an empty project, and on a rerun skips
each package whose exact version is already on npm, so a half-finished release
can be finished by running it again.

**Registry bootstrap.** npm attaches a trusted publisher only to a package that
exists. Before the first tag, each new name gets one maintainer-published
placeholder version (or npm's staged bootstrap), and then a trusted publisher.
This is Dave's login.

Projects install from npm. A git pin of one package directory cannot resolve its
sibling packages at the same commit. To try a branch in a project, check out the
branch, `pnpm pack` the packages it needs, and install those tarballs together;
the README gives the commands.

## Tests and generated data

Every suite that passes in edit-tools today must pass after each step, with the
same counts, except where a step records an intended change (step 5's Rust
tests, which run twice today because each binary includes the same sources).
Counts are taken the way `harness/node_suite.py` already checks them: passed
assertions, with no skipped cases.

| Suite                          | Today                                                     | After                                                |
| ------------------------------ | --------------------------------------------------------- | ---------------------------------------------------- |
| vici Rust and JS, and the fuzz | `cargo test --workspace`, `npm test` in `js/`             | unchanged, with pnpm                                 |
| editor, Node                   | 50 tests                                                  | in `editor-js/`                                      |
| editor, browser                | 149 tests; needs Chromium and generated data              | in `editor-js/`, serving the repo root               |
| lang runtime, Node             | `runtime-js/*.test.js`; runs the release Rust executables | in `lang-js/`, after building `docfmt` and `hl-rust` |
| markdown table                 | `web/js/table.test.js`                                    | in `markdown-js/`                                    |
| pipeline                       | `./test.sh`                                               | `languages/test.sh`                                  |
| Rust runtime and tools         | `cargo test` in `rust/`; some tests run Node              | in the vici workspace; CI installs Node              |
| repo layout and prose routes   | `harness/test_repo_layout.py`                             | updated in every step to the new layout              |

The generated parse tables (about 130 MB) stay out of git, written by
`languages/web/gen.py`. The pipeline suite and the browser suite need them, as
today. CI runs the suites that need neither generated data nor Chromium; the
fresh-checkout commands for the others (harness install, `gen.py`, a generated
language with a discrepancy for the language page) go in `languages/README.md`.

The Rust crates keep edition 2021 and edit-tools' lints when they join the
workspace, with `rustfmt` applied first so they pass vici's existing
`cargo fmt --all --check`. Adopting edition 2024 and pedantic Clippy is its own
later change.

## Steps

Each step is one commit or a few, with every suite above green at its end and
its counts in the commit message. Each move updates its callers, its tests, the
layout gate and the docs that name its paths in the same step.

1. **Copy.** The edit-tools tree at a named commit, as tracked by git, into
   `languages/`, plus `exclude = ["languages/rust", "languages/reference/rust"]`
   in the root `Cargo.toml` so both crates keep building standalone. Every suite
   runs from `languages/` exactly as it did in edit-tools.
2. **The editor joins the workspace, and the core switches to pnpm.**
   - `languages/editor-js/` moves to `editor-js/` and is renamed
     `@dbalmain/vici-editor` (no longer private; repository metadata points
     here). It depends on core with `workspace:*`.
   - The demo server and the browser suite serve the repo root, so pages under
     `languages/web/` and the editor under `editor-js/` are both reachable; the
     shared allow-list, the server's tests, the pages' import maps, `app.css`'s
     import of `editor.css`, the demo modules' imports, the browser fixture and
     the typed self-import test all change together.
   - `js/` moves to pnpm: a pinned pnpm, a root lockfile, frozen installs, and
     CI, `release.yml` and `scripts/versions.mjs` switched in the same commit,
     keeping the check, tests, Rust-oracle fuzz and declaration generation.
3. **The language runtime moves out to `lang-js/`.**
   - The seven parser and prose modules move as they are; they import only one
     another.
   - The formatter and highlighter are CommonJS today, which the browser gets
     through `gen.py`'s copy into `web/vendor/`. They become ES modules, and the
     Node command-line tools (`fmt-js`, `hl-js`) import them.
   - `lang.js` splits. Its runtime half (parse, format, highlight, the language
     registry) moves to `lang-js/` and imports the modules beside it, so
     `web/vendor/` is no longer needed for code. It takes the base URL of the
     generated data from the host instead of assuming `../data/`. Its review
     half (loading formatter review cases and divergences) stays with the review
     pages.
   - `gen.py` stops copying code and keeps writing data. `languages/test.sh`,
     both adapter test hooks, the fetch-fixture mapping and the markdown page's
     dynamic import change in the same step.
4. **The markdown editor moves out to `markdown-js/`,** with `table.test.js`.
   The markdown page, the browser fixture, the served paths and `test.sh` point
   at it.
5. **Rust.** First, in place under `languages/rust/`, split `docfmt` into a
   library and executables and apply `rustfmt`. Then move them into
   `crates/vici-lang` and `crates/vici-lang-tools`, remove the first `exclude`
   entry, keep the binary names `docfmt` and `hl-rust`, carry the size-optimised
   release profile into the workspace manifest, and point every caller
   (`build.sh`, `test.sh`, `fmt-rust`, the scorers, the probes, the JS parity
   suites, `ts_check_trees`'s corpus root) at the workspace's `target/`. Tests
   that read pipeline fixtures get their paths rebased.
6. **The import test, and CI** for the editor, lang and markdown Node suites and
   the Rust parity tests, building `docfmt` and `hl-rust` first.
7. **Release.** After the registry bootstrap, tag; the workflow packs, installs
   the tarballs together, and publishes in order.
8. **Docs.** The root README introduces the parts; a new architecture document,
   organised by layer (buffer, history, commands, keymap, editor and plugins,
   language), replaces edit-tools' `editor-architecture.md`. Paths and commands
   are already updated by the step that moved them.
9. **Dependents** move to the npm packages, and edit-tools gets a final commit
   pointing here and is archived.

Steps 1 to 6 need nothing outside the repo. Step 7 needs the registry bootstrap;
step 9 needs step 7.

## Risks

- **Paths.** About 100 pipeline files name the runtime files that move in
  step 3. Step 1 exists so that step 3's diff is only those path changes and the
  adapter split, checked by the pipeline suite.
- **Test counts.** A moved suite that silently collects nothing still passes.
  Each step's commit message records every suite's count.
- **The release workflow.** It changes in step 2 and first runs for real in
  step 7. The pack-and-install check runs in CI on every push, not only on a
  tag, so it is exercised long before.
- **Size.** If the corpus passes about 50 MB compressed, revisit a separate repo
  for it.
