# Plan: bring edit-tools into vici

Status: under review (round 6); steps 1 to 6 are done. Work style: Bulk (one
writer, then a detail series and a design series).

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
  A sparse partial clone that leaves out `languages/corpus/` is documented for
  anyone not working on languages; there,
  `cargo test -p vici -p vici-harness -p vici-oracle` replaces `--workspace`,
  because three `vici-lang` test modules read the corpus.
- **A plain copy, not an imported history.** One commit adds the tree and names
  the edit-tools commit it came from. The old history stays readable in the
  archived edit-tools repo. edit-tools' working notes under `.ai/` stay there
  too (gitignored, but 45 were force-tracked), as does a compiled binary tracked
  by mistake (`spike/scanner-vm/locale/host_ctype`).
- **No compatibility.** Paths, package names and APIs change freely; the
  projects that depend on these packages are fixed afterwards.
- **Out of scope here:** the keymap split, an undo tree, the language-service
  interface, and redesigning any API beyond the one change step 4 needs (the
  language adapter takes its data location from the host). This move changes
  where code lives and how it is built, not what it does.

## Target layout

| Path                     | What                                                                                                     | From (edit-tools)                                                                                                                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/vici` and others | unchanged                                                                                                |                                                                                                                                                                                                   |
| `crates/vici-lang`       | Rust parser, formatter and highlighter                                                                   | `rust/src/{tree,doc,pkg,attach,hl_pkg,eval,align,hl_eval}.rs`, `rust/src/ts/`, and the shared `Refusal`                                                                                           |
| `crates/vici-lang-tools` | five executables: `docfmt`, `hl-rust`, `ts_check_trees`, `align_pass`, `bench_format`; `publish = false` | `rust/src/main.rs`, `rust/src/bin/`                                                                                                                                                               |
| `js/`                    | the core, `@dbalmain/vici`; unchanged                                                                    |                                                                                                                                                                                                   |
| `editor-js/`             | the editor                                                                                               | `editor-js/`                                                                                                                                                                                      |
| `lang-js/`               | JS parser, formatter, highlighter, and the browser adapter                                               | `harness/ts_{lr,doc,inject,secondary,scanner_vm,scanner_pack}.mjs`, `harness/prose.mjs`, `runtime-js/{bundle,highlight}.js` and their tests and `fixtures/`, the runtime half of `web/js/lang.js` |
| `markdown-js/`           | the markdown editor                                                                                      | `web/js/{markdown,table}.js`, `web/js/table.test.js`, the `.md-*` rules from `web/css/app.css` as `markdown.css`                                                                                  |
| `languages/`             | the pipeline: grammars, rules, corpus, scoring, review pages and their docs                              | everything else, including `reference/rust` (the reference formatter stays a standalone crate)                                                                                                    |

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
| `markdown-js/`                | editor, lang         |
| `languages/`                  | anything             |
| `vici`                        | no crate in the repo |
| `vici-lang`                   | no crate in the repo |
| `vici-lang-tools`             | `vici-lang`          |
| `vici-harness`, `vici-oracle` | `vici` (as today)    |

Tests may also use these integration edges, and no others:

- the editor's browser suite loads `markdown-js` and the `languages/web/` pages,
  and its fixture imports `lang-js` to point the adapter at the generated data;
- the editor's Node suite imports the toy language server in
  `languages/web/js/lsp-demo-worker.js`;
- `lang-js`'s tests run the `docfmt` and `hl-rust` executables and read fixtures
  under `languages/`;
- `vici-lang`'s tests run Node against `lang-js/` and read `languages/`'
  packages, fixtures and corpus;
- core's tests read `crates/vici/tests/` and run `vici-oracle` (as today).

A test reads every static import, re-export, literal dynamic import and
`require` in production code, every `package.json` dependency and every Cargo
path dependency, and fails on an edge not in the tables. The editor never
imports the parser: a host joins them, as today. Test files are read the same
way against `TEST_EDGES` in `scripts/imports.mjs`; code the browser suite runs
inside its fixture page resolves against that page. `markdown-js` reaching into
the editor's internals stays as it is for now; the internals it uses are listed
in its README, and the test cannot see them.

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
`vici` crate keeps its own version, as today, and the existing tag rule stands:
crate, packages and tag share major.minor, and the tag equals the crate's
version or the packages'. Each registry publishes only when the tag names its
version, so a crate-only patch tag cannot publish a JS package that happens to
be missing from npm. A manual run (no tag) tries both, and each side skips what
is already published.

Every published package carries `"license": "MIT OR Apache-2.0"` and both
license files, as core does.

Inside the repo the JS packages depend on each other with `workspace:*`, and
`pnpm pack` rewrites that to the exact version in each tarball. The workspace
lists its members explicitly (`js`, `editor-js`, `lang-js`, `markdown-js`), so
`languages/`' harness and WASM packages keep their own installs.

Publishing order is core, lang, editor, markdown. Before any publish, the
workflow checks that the four manifests carry one version, `pnpm pack`s all
four, and installs those tarballs together in an empty project. It then runs
`npm publish <tarball> --access public` on each, so what was tested is
byte-for-byte what is uploaded and npm's own OIDC trusted publishing is used. On
a rerun it skips each package whose exact version is already on npm, so a
half-finished release can be finished by running it again.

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
same counts, except where a step records an intended change: step 3's Rust
tests, which run more than once today because three targets compile the same
sources (`align.rs` is in three), and step 4's removal of `gen.py`'s vendor-copy
test. The commit records each count change per suite. Counts are taken the way
`harness/node_suite.py` already checks them: passed assertions, with no skipped
cases.

| Suite                          | Today                                                     | After                                                |
| ------------------------------ | --------------------------------------------------------- | ---------------------------------------------------- |
| vici Rust and JS, and the fuzz | `cargo test --workspace`, `npm test` in `js/`             | unchanged, with pnpm                                 |
| editor, Node                   | 50 tests                                                  | in `editor-js/`                                      |
| editor, browser                | 149 tests; needs Chromium and generated data              | in `editor-js/`, serving the repo root               |
| lang runtime, Node             | `runtime-js/*.test.js`; runs the release Rust executables | in `lang-js/`, after building `docfmt` and `hl-rust` |
| markdown table                 | `web/js/table.test.js`                                    | in `markdown-js/`                                    |
| pipeline                       | `./test.sh`                                               | `languages/test.sh`                                  |
| Rust runtime and tools         | `cargo test` in `rust/`; some tests run Node              | in the vici workspace; CI installs Node              |
| repo layout and prose routes   | `harness/test_repo_layout.py`                             | re-rooted in step 2; see below                       |

The generated parse tables (about 130 MB) stay out of git, written by
`languages/web/gen.py`. The pipeline suite and the browser suite need them, as
today. CI runs the suites that need neither generated data nor Chromium; the
fresh-checkout commands for the others (harness install, `gen.py`, a generated
language with a discrepancy for the language page) go in `languages/README.md`.

**The layout gate** (`languages/harness/test_repo_layout.py`, re-rooted in step
2):

- Files are listed with `git ls-files` from the repository root. The root's
  top-level directories are checked against a set read from tracked files, so
  `target/` and `node_modules/` do not count; `languages/`' own set is still
  checked against the directory, as before.
- Every tracked Markdown file is scanned, except plans (which name paths they
  will create). Prose under `languages/` is checked for paths starting with
  `languages/`' own directories (the legacy prefixes stay eligible) plus the
  root directories that code moved out to, listed in `MOVED_OUT` and grown by
  each step. A path resolves against one base: the root if it starts with a
  `MOVED_OUT` entry, `languages/` otherwise, so a `languages/` page naming
  `docs/x.md` cannot pass on the root's `docs/`. Prose elsewhere is checked for
  the root's directories, relative to the root.
- Corpus case ids, branch references and document-scoped exceptions are kept,
  with exceptions keyed by root-relative document paths.
- Negative controls: a missing path under `languages/`, a missing path under a
  moved-out root, and a root page whose path exists only under `languages/`.
- Prose that names a moved file is rewritten to the root path
  (`lang-js/src/bundle.js`) in the step that moves it.

Node 24 is required throughout, as in CI today. The extensionless `fmt-js` and
`hl-js` scripts rely on Node's ES-module syntax detection.

The Rust crates keep edition 2021 and edit-tools' lints when they join the
workspace, with `rustfmt` applied first so they pass vici's existing
`cargo fmt --all --check`. Adopting edition 2024 and pedantic Clippy is its own
later change.

## Steps

Each step is one commit or a few, with every suite above green at its end and
its counts in the commit message. Each move updates its callers, its tests, the
layout gate and the docs that name its paths in the same step.

1. **Copy** (done). The edit-tools tree at 93026ca, as tracked by git, into
   `languages/`, less `.ai/` and `host_ctype`, plus
   `exclude = ["languages/rust", "languages/reference/rust"]` in the root
   `Cargo.toml`. Two follow-ups the copy needed: the layout gate's exceptions
   for `.ai/` documents became exceptions for the documents that cite them, and
   `probe_secondary_grammar.py`, which read its audit set from edit-tools'
   history, reads it from a fixture tarball (re-pinned from 3,747 ranges to
   3,595, the notes' 152 having been checked out first).
2. **The editor joins the workspace, the core switches to pnpm, and the gates
   start.**
   - `languages/editor-js/` moves to `editor-js/`, renamed
     `@dbalmain/vici-editor`, public, versioned with core, with license files.
     It depends on core with `workspace:*`. Its own lockfile goes.
   - The demo server and the browser suite serve the repo root. The shared
     allow-list, the server's tests, `serve.sh`'s `node_modules` check, the
     pages' import maps, `app.css`'s import of `editor.css`, the demo modules'
     imports, the browser fixture, the ten `web/` paths inside
     `editor.browser.test.mjs`, `lsp-client.test.js`'s import of the toy server,
     `languages/test.sh`'s editor checks and the typed self-import test all
     change together.
   - `js/` moves to pnpm: a pinned pnpm, a root lockfile (`js/package-lock.json`
     goes), frozen installs, `prepack` calling `pnpm run`, `node_modules/` in
     the root `.gitignore`, and CI, `release.yml` and `scripts/versions.mjs`
     switched in the same commit.
   - The layout gate is re-rooted, and the import test starts with the editor
     and core rows. CI gains the editor's Node suite and a pack-and-install
     check (`scripts/pack-check.sh`), whose tarballs the release publishes.
3. **Rust,** before the JS runtime, so the runtime's tests point at the
   executables' final location once.
   - In place under `languages/rust/`: split `docfmt` into a library and
     executables, and apply `rustfmt`.
   - Move them into `crates/vici-lang` and `crates/vici-lang-tools` and remove
     the first `exclude` entry. `docfmt` gets an explicit `[[bin]]`, since the
     crate name changes. The size-optimised settings become a named profile,
     `release-lang` (inherits `release`; `opt-level = "z"`, LTO, strip), so the
     core crates keep the default release profile they are benchmarked with.
   - Every caller points at `target/release-lang/`: `build.sh`, `test.sh`,
     `fmt-rust`, the probes and the JS parity suites (which run the executables;
     whatever runs them builds with `--profile release-lang` first, as
     `test.sh` does through `build.sh` and as CI must before the `lang-js`
     suite). `score_highlight.py` takes a submission directory: it keeps a
     submission-relative lookup for other submissions and uses the workspace
     artifact only for the in-tree one (keeping `CARGO_TARGET_DIR`), failing
     if it is missing. (`score.py` runs the submission's `fmt-rust`, which
     needed no change.) `ts_check_trees` uses its root both to
     find the corpus and to stamp `source_file` before comparing frozen bytes,
     so both stay relative to `languages/`. `docfmt`'s and `bench_format`'s
     fallback `packages/` lookup, which walks four directories up from the
     executable, finds `languages/packages/` from the workspace root instead and
     fails loud if it is absent. `reason_rot.py` reads
     `crates/vici-lang/src/pkg.rs`.
   - Rust tests that read pipeline fixtures, packages or the corpus, and the
     four that run Node against `runtime-js/bundle.js`, get their paths rebased.
     CI's cargo job installs Node in this step. The import table gains the two
     crates, since its check fails on an unlisted one. The layout gate keeps a
     `RETIRED` set (`rust/`, then `runtime-js/`), so prose naming a moved path
     still fails until it is rewritten, and `MOVED_OUT` takes the two crate
     paths, not `crates/`, which `languages/` prose uses for other projects.
4. **The language runtime moves out to `lang-js/`.**
   - The seven parser and prose modules move as they are; they import only one
     another. The formatter, highlighter and their tests become ES modules
     (`require` and `__dirname` go); `runtime-js/fixtures/` moves to
     `lang-js/test/fixtures/`, outside the package's `files`.
   - Every importer changes with them: the Node command-line tools (`fmt-js`,
     `hl-js`), the harness scripts and tests (`lang_format.test.mjs`'s default
     import becomes named imports and its `registerHooks` shim goes;
     `lang_parse.test.mjs`'s stubs are keyed by the adapter's new specifiers
     and parent URL; `highlight_rows.test.mjs`, `ts_doc_bom.test.mjs` and
     `probe_highlight_only_guest.py` drop `createRequire`; `test_prose.py`
     stops reading `prose.mjs` beside itself), `spike/scanner-vm/{vm,pack}.js`, and the four Rust tests
     that run Node against the formatter. `score.py` measures the moved bundle
     for the in-tree submission and fails rather than scoring zero bytes if it
     is missing, and `test_score.py`'s size test follows it. The package lists
     gain `lang-js` (`pnpm-workspace.yaml`, `versions.mjs`, `pack-check.sh`,
     the release loop, in the order `js lang-js editor-js`), and
     `test_web_serve.py` checks `/lang-js/src/` is served and
     `/lang-js/package.json` is not. The benchmark drivers (`bench_format_js.mjs`,
     `bench_secondary_cost`'s modules) import the moved sources, and
     `bench_secondary_cost.py`'s check that `gen.py` copied the parser goes.
     `test.sh` runs the two runtime suites in `lang-js/test/` from
     `languages/`, with package and corpus reads rebased to `languages/`. A
     relative `CARGO_TARGET_DIR` means the repo root everywhere: `build.sh` and
     `test.sh` make it absolute before running anything, and the suites'
     resolver reads it that way when run on their own.
   - `lang.js` splits. Its runtime half (parse, format, highlight, the language
     registry) moves to `lang-js/` and imports the modules beside it, so
     `web/vendor/` is no longer needed for code. Its review half (formatter
     review cases and divergences) stays with the review pages.
   - The data location: `lang-js` exports `setDataUrl(url)`, a one-time setting
     per loaded module. Repeating it with the same normalised URL is accepted; a
     different URL throws (the tests' `resetAssets()` clears the caches but
     not the URL), since the grammar and package caches are process-wide
     and a second URL would mix assets mid-parse. Loading a language before it
     is set throws an error naming the call, checked before the highlighter's
     fetch-error handler, which would otherwise swallow it. `MarkdownEditor`'s
     constructor does not change, and every host resolves the same adapter
     module. Hosts that call it: the review pages' `web/js/lang.js`, at import,
     which the dashboard, language and markdown pages load; the browser
     fixture; and the `lang_format`/`lang_parse` tests. A host that sets its
     own directory must not also load that wrapper, which would throw. The README says that
     two editors sharing the adapter share one data directory, and how an npm
     consumer generates and serves it. A per-instance adapter belongs to the
     language-service interface, later.
   - `gen.py` stops copying code and keeps writing data, and `test_gen_blobs`'
     vendor test goes with it. `serve.sh` stops requiring `web/vendor/`. The
     allow-list serves `lang-js/src/`; the browser suite's two assertions on
     URLs ending in `/lang.js` change in the same step (the markdown page's
     import changes in step 5). There is no fetch-fixture mapping to change:
     the browser suite serves the real `web/data/`. CI gains `lang-js`.
5. **The markdown editor moves out to `markdown-js/`,** with `table.test.js`.
   It imports the editor and the language adapter by package name
   (`@dbalmain/vici-editor`, `@dbalmain/vici-lang`), not by relative sibling
   paths, which pass in the checkout and fail from the tarballs; the demo pages
   and the browser fixture map those names.
   `markdown.css` takes its `.md-*` rules and the two surface rules on the
   editor (`.md .vici-code` for wrapping, `.md .vici-view` for measure and
   padding), using `--editor-*` variables with fallbacks as `editor.css` does;
   the README documents the `.md` host class. `.md-page` and the header layout
   stay with the demo. The markdown page, the browser fixture, the served paths
   and `test.sh` point at it. CI gains its Node suite.
6. **The import test is complete** for module and manifest edges: every row
   above, and the test edges that are imports. The other listed edges (fixture
   reads, executables run as subprocesses, browser-page imports) are exercised
   by the suites that use them, named beside each edge.
7. **Release.** After the registry bootstrap, tag; the workflow packs, installs
   the tarballs together, and publishes in order. Before tagging, run the
   markdown README's branch recipe in an empty project and load the editor
   from `node_modules` in a browser: a fenced block must highlight. Done once
   at 9eaee45's successor (10 highlighted spans in a JSON fence; 0 with the
   data directory missing), which also found that a bare `pnpm add` of the
   tarballs goes to the registry for the sibling packages.
8. **Docs.** The root README introduces the parts; a new architecture document,
   organised by layer (buffer, history, commands, keymap, editor and plugins,
   language), replaces edit-tools' `editor-architecture.md` and its four
   diagrams. Paths and commands are already updated by the step that moved them.
9. **Dependents** move to the npm packages, and edit-tools gets a final commit
   pointing here and is archived.

Steps 1 to 6 need nothing outside the repo. Step 7 needs the registry bootstrap;
step 9 needs step 7.

## Risks

- **Paths.** About 100 pipeline files name the runtime files that move in
  step 4. Step 1 exists so that step 4's diff is only those path changes and the
  adapter split, checked by the pipeline suite.
- **Test counts.** A moved suite that silently collects nothing still passes.
  Each step's commit message records every suite's count.
- **The release workflow.** It changes in step 2 and first runs for real in
  step 7. The pack-and-install check runs in CI on every push, not only on a
  tag, so it is exercised long before.
- **Size.** If the corpus passes about 50 MB compressed, revisit a separate repo
  for it.

## Left for after the move

- **Types for `lang-js` and `markdown-js`.** Neither ships declarations, so a
  strict TypeScript host gets `TS7016` on import. The core and the editor do,
  and check them against their runtime exports; the same check should come
  with these. Not done in the move because the adapter's surface is still
  changing (the language-service interface replaces part of it).
- **The Rust parity tests `require()` the formatter**, which is now an ES
  module. Node 24 allows that (`require(esm)`); they could import it instead.

### From the design review (Astra, 2026-12-20)

These are design changes, not to-dos, and they decide what the declarations
for `lang-js` and `markdown-js` should say, so they come before those.

- **The keymap split replaces the input interpreter, not the tries.** Today
  the mode lives in the core `Editor`, `Pending` uses it to pick a grammar,
  and the editor aliases keys, stops macro recording on `q`, computes visual
  ranges and records dot-repeat. A VS Code-style keymap that only supplied
  different tries would still run all of that. First step: one headless case
  (type `x` at the end of `ab`, Ctrl+Z, redo) through an injected, per-editor
  handler with a small editing surface (caret, selection, replace a range,
  undo group, undo and redo), with the Vim interpreter as the default
  handler and the existing Vim scripts as its contract in JS and Rust. The
  DOM editor takes the handler as a constructor option and lets it claim
  keys and committed text.
- **Completion reads the undo journal's representation.** It identifies an
  insert session by `changeKeys` identity, walks `doc.open` and keeps array
  indices, and only opens in mode `"insert"`. Give it a typing-group identity
  and edit notifications instead, and let the binding say when it is
  available.
- **Markdown needs an extension contract.** Table navigation checks `ex`,
  `leaderPending` and the mode before Tab may move a cell, and the renderer
  works around `draw()` running in the base constructor. Let the binding
  invoke `moveCell`, and give renderers a typed mount and draw lifecycle. Do
  not publish the README's list of internals as API.
- **A language service per asset URL.** (Built 2026-12-28 as `LanguageService`,
  except for the shared tree per revision.) Replace the module-level
  `setDataUrl` with a service the host constructs and passes to any number
  of editors; keep parse results per document, so highlighting, formatting
  and the LSP share one tree per revision.
