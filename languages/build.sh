#!/bin/sh
# Builds both runtimes. Hermetic: no network, no package manager, no codegen.
# The JS runtime is already a single file; only Rust needs compiling.
set -e
cd "$(dirname "$0")"
# A relative CARGO_TARGET_DIR is relative to the repo root everywhere in this
# repo (cargo, the lang-js suites, the probes), so make it absolute before
# anything runs from here.
case "${CARGO_TARGET_DIR:-}" in
  '' | /*) ;;
  *) CARGO_TARGET_DIR="$(cd .. && pwd)/$CARGO_TARGET_DIR"; export CARGO_TARGET_DIR ;;
esac
cargo build --profile release-lang -p vici-lang-tools
