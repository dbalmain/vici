#!/bin/sh
# Runtime and harness unit suites, then the harness's own checks and scorers,
# then the tree-interface and manifest-driven injection probes.
#
# check_gate3.py runs before the scorer on purpose: it establishes that gate 3
# still accepts every reference formatter (incomparable files skip only that
# assertion) and still rejects destruction. A 30/30 from the scorer means
# nothing if the gate has quietly become a no-op.
#
# The reference formatters are run by harness/gen_reference.py, not from this
# script, and their output is committed. That part is hermetic. Two probes
# are not: probe_injection_parity.py and probe_secondary_grammar.py read
# gitignored parse tables under web/data/blobs/, written by ./web/gen.py,
# harness/jq_format.test.mjs reads the jq table, and
# harness/lang_format.test.mjs reads the go, json and python tables there plus
# web/data/injections.json and secondaries.json, written by the same script.
# One blob per grammar, over 40 MB raw in all -- not committed on purpose.
# Fail here, before the rest of the suite, if those tables are missing.
set -e
cd "$(dirname "$0")"
# A relative CARGO_TARGET_DIR is relative to the repo root everywhere in this
# repo (cargo, the lang-js suites, the probes), so make it absolute before
# anything runs from here.
case "${CARGO_TARGET_DIR:-}" in
  '' | /*) ;;
  *) CARGO_TARGET_DIR="$(cd .. && pwd)/$CARGO_TARGET_DIR"; export CARGO_TARGET_DIR ;;
esac
missing=0
for path in \
    web/data/blobs/markdown.blob.json \
    web/data/blobs/markdown_inline.blob.json \
    web/data/blobs/go.blob.json \
    web/data/blobs/json.blob.json \
    web/data/blobs/java.blob.json \
    web/data/blobs/jq.blob.json \
    web/data/blobs/csharp.blob.json \
    web/data/blobs/c.blob.json \
    web/data/blobs/cpp.blob.json \
    web/data/blobs/php.blob.json \
    web/data/blobs/powershell.blob.json \
    web/data/blobs/python.blob.json \
    web/data/injections.json \
    web/data/secondaries.json
do
    if [ ! -f "$path" ]; then
        if [ "$missing" -eq 0 ]; then
            echo "$0: missing generated parse table(s):" >&2
            missing=1
        fi
        echo "  $path" >&2
    fi
done
if [ "$missing" -eq 1 ]; then
    echo "run ./web/gen.py to write them (one blob per grammar, over 40 MB raw," >&2
    echo "so they are gitignored)." >&2
    echo "Required by harness/probe_injection_parity.py, harness/probe_secondary_grammar.py," >&2
    echo "harness/lang_format.test.mjs (which also reads the go, json and python tables and both configs)" >&2
    echo "and harness/jq_format.test.mjs." >&2
    exit 1
fi
if [ ! -d ../editor-js/node_modules/@dbalmain/vici ]; then
    echo "$0: ../editor-js/node_modules is missing; run pnpm install at the repo root" >&2
    exit 1
fi
./build.sh
cargo test -p vici-lang -p vici-lang-tools
cargo clippy -p vici-lang -p vici-lang-tools --all-targets -- -D warnings
# The language runtime's suites compare against the executables ./build.sh
# just wrote to the workspace target directory.
node --test ../lang-js/test/*.test.js
# The editor package's Node suites: host policy, the LSP client, and the
# check that `types/index.d.ts` matches the runtime exports (it imports the
# package, so the workspace must be installed). The browser suite
# (`editor-js/test/editor.browser.test.mjs`) needs Chromium and is run
# separately; see editor-js/README.md. Both live at the repo root.
node --test ../editor-js/test/*.test.js
# The markdown editor's pipe-table map, which has no imports.
node --test ../markdown-js/test/*.test.js
# Same discovery as `python3 -m unittest discover -s harness`, with writes
# into the checkout made fatal. See the module docstring for why a grep cannot
# do this job.
./harness/check_test_writes.py
./harness/check_gate3.py
./harness/score.py .
./harness/corpus_stats.py
./harness/score_highlight.py .
./harness/probe_tree_interface.py
./harness/probe_injection.py
./harness/probe_highlight_only_guest.py
./harness/probe_injection_parity.py
./harness/probe_secondary_grammar.py
./harness/probe_prose.py
# Doc-renderer differential fuzz. Fixed seed, well under 15s. Not parity_fuzz
# (malformed ranges); this one generates well-typed rules over toy trees.
./harness/doc_fuzz.py --fast
