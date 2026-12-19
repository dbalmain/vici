#!/bin/sh
# Serve the repo root on http://localhost:8017; the apps are under /web/.
#
# The apps are static -- this is a file server, not a backend. It exists
# because ES modules and `fetch` need an origin, not because anything here
# needs a process: any static host that serves the prefixes in
# `serve-allow.txt` will do as well. A bare `python3 -m http.server` at the
# root works too, but serves the whole checkout.
#
# It serves the root rather than `web/` because the pages import the editor
# package from `../editor-js/`, and vici from `../editor-js/node_modules/`
# through an import map; a server rooted at `web/` could not reach either.
# `serve.py` answers only the prefixes in `serve-allow.txt`, so `.git/`,
# `.ai/` and the rest of the checkout stay unserved.
set -e
cd "$(dirname "$0")"
if [ ! -d data ] || [ ! -d vendor ]; then
  echo "web/data or web/vendor is missing -- run ./web/gen.py first" >&2
  exit 1
fi
if [ ! -d ../editor-js/node_modules/@dbalmain/vici ]; then
  echo "editor-js/node_modules is missing -- run: (cd editor-js && pnpm install)" >&2
  exit 1
fi
exec python3 serve.py "${1:-8017}"
