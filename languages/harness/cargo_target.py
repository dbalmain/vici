"""Where cargo puts the in-tree executables.

A relative `CARGO_TARGET_DIR` is relative to the repo root everywhere in this
repo, whatever directory a script runs from: `build.sh` and `test.sh` make it
absolute against the root before building, so every lookup must read it the
same way or it finds a different (or stale) binary.
"""

import os
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def target_dir() -> Path:
    """The cargo target directory: `CARGO_TARGET_DIR` against the repo root."""
    # An absolute value replaces REPO under `/`; a relative one is joined to it.
    return REPO / (os.environ.get("CARGO_TARGET_DIR") or "target")
