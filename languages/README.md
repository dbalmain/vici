# editor-tools

A syntax highlighter and code formatter that run natively in both Rust and
JavaScript, sharing a downloadable, data-only language package format.

This tree is part of the [vici](../README.md) repository, a headless vi editing
core with the same design constraint: two idiomatic implementations kept honest
by differential fuzzing, rather than one implementation behind FFI. It was the
edit-tools repository, copied here whole; paths below are relative to this
directory.

The runtimes have moved to the repo root: the Rust one is
`crates/vici-lang/` (its executables in `crates/vici-lang-tools/`), and the
JavaScript one is [`lang-js/`](../lang-js/README.md). What stays here is the
pipeline that feeds them: grammars, packages, the corpus, the scorers and the
review pages. The [browser editor](../editor-js/README.md) built on vici sits
at the root too, and the pages in `web/` use it.

**The formatter works**, with rules for 17 languages besides jq. Both runtimes produce byte-identical
output across the scored corpus, and a language's layout rules are one JSON file rather
than code in either runtime. jq's is in a style of our own: it ships
no formatter to score against, so `harness/jq_format.test.mjs` checks it instead.
The highlighter runs in both runtimes too, and has rules for 40 languages.

```sh
./build.sh          # compiles the Rust runtime; the JS runtime needs no build
./test.sh           # both unit suites, then the harness's gates and scorer
./fmt-rust corpus/trees/python__calls.tree.json 88
./fmt-js   corpus/trees/python__calls.tree.json 88
```

## Tests

Install the Markdown renderers used by the definition-list regression tests
with `npm ci --prefix harness`, then run `./test.sh`.

Two probes, `harness/lang_format.test.mjs` and `harness/jq_format.test.mjs`
read gitignored parse tables under `web/data/blobs/` and the injection configs
beside them, written by `./web/gen.py` (42 grammars, about 130 MB raw, so they
are not committed). The script fails at the start if they are missing rather
than ten minutes later inside a probe. It also needs the editor package's
dependencies: run `pnpm install` once at the repo root.

The browser regression suite is separate from `./test.sh`. It needs Chromium
on `PATH` (or `CHROMIUM` set to its executable), the browser assets built
by `./build.sh` then `./web/gen.py`, and `pnpm install` run at the repo root. Run it from the
root with
`node --test --test-isolation=none editor-js/test/editor.browser.test.mjs`.
It checks that Shift+Comma types a literal `<` and that browser text commits
keep their indentation and undo with the rest of the insert session.
It opens both shipped pages to check Escape recovery and requires a generated
discrepancy for the language page. It also checks paste handling and cut and drop cancellation.

- [DESIGN.md](DESIGN.md) — how the formatter works, what it cannot do, and the
  measured scores. Start here.
- [editor-js/README.md](../editor-js/README.md) — the browser editor as a package
  other projects install: its API, extension points and CSS variables.
- [docs/editor-architecture.md](docs/editor-architecture.md) — the parts of the
  browser editor, their APIs and how they connect, with diagrams.
- [docs/house-style.md](docs/house-style.md) — what we optimise for when we
  differ from the canonical formatter, and why some divergences are the design
  working rather than defects.
- [docs/roadmap.md](docs/roadmap.md) — what is in flight, what is deferred, and
  the trigger that reopens each deferral.
- [docs/injection.md](docs/injection.md) — one document, several languages
  (JavaScript inside a markdown fence).
- [docs/design.md](docs/design.md) — the original design, the landscape
  research, and the formatter design space.
- [docs/competition.md](docs/competition.md) — protocol for the model
  competition that selected the formatting model.
- [docs/onboarding/](docs/onboarding/) — the workflow for adding a language, and
  the running record of how each model performed at it.
