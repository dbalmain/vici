#!/usr/bin/env python3
"""Serve the demo pages from the repo root, answering only allowlisted paths.

The pages import the packages at the repo root (`js/`, `editor-js/`,
`lang-js/`, `markdown-js/`) through an import map, so the server is rooted at
the repo, two levels above this directory. A plain `python3 -m http.server` there would also serve `.git/`,
`.ai/` and `.claude/`; this one answers the prefixes in `serve-allow.txt` and
nothing else, lists no directories, and refuses a `Host` other than
localhost, so a page on another origin cannot reach it by DNS rebinding.

Usage: serve.py [port]   (default 8017)
"""

import http.server
import posixpath
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

WEB = Path(__file__).resolve().parent
ROOT = WEB.parent.parent
ALLOWED = tuple(
    line.strip()
    for line in (WEB / "serve-allow.txt").read_text().splitlines()
    if line.strip() and not line.startswith("#")
)
HOSTS = {"localhost", "127.0.0.1"}


def allowed(path: str) -> bool:
    """Whether a request path, once normalised, falls under an allowed prefix."""
    clean = posixpath.normpath(unquote(urlsplit(path).path))
    if clean in {prefix.rstrip("/") for prefix in ALLOWED}:
        clean += "/"
    return clean.startswith(ALLOWED)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_head(self):
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        if host not in HOSTS:
            self.send_error(403, "unexpected Host")
            return None
        if not allowed(self.path):
            self.send_error(404)
            return None
        return super().send_head()

    def list_directory(self, path):
        self.send_error(404)
        return None


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8017
    print(f"http://localhost:{port}/languages/web/", flush=True)
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
