"""A relative CARGO_TARGET_DIR names the same directory for every caller.

`build.sh` builds into it relative to the repo root. A caller that read it
against its own working directory (`languages/`, where the docs run
`./fmt-rust`) would find a different, possibly stale, binary.
"""

import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from cargo_target import REPO, target_dir

LANGUAGES = REPO / "languages"


class TargetDirTests(unittest.TestCase):
    def test_unset_is_the_root_target(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("CARGO_TARGET_DIR", None)
            self.assertEqual(target_dir(), REPO / "target")

    def test_relative_is_against_the_root_from_any_directory(self):
        with tempfile.TemporaryDirectory() as elsewhere:
            cwd = os.getcwd()
            os.chdir(elsewhere)
            self.addCleanup(os.chdir, cwd)
            with mock.patch.dict(os.environ, {"CARGO_TARGET_DIR": "out-lang"}):
                self.assertEqual(target_dir(), REPO / "out-lang")

    def test_absolute_is_kept(self):
        with mock.patch.dict(os.environ, {"CARGO_TARGET_DIR": "/srv/cargo"}):
            self.assertEqual(target_dir(), Path("/srv/cargo"))


class FmtRustTests(unittest.TestCase):
    """`./fmt-rust` from `languages/` runs the docfmt the build wrote."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.target = Path(tmp.name)
        stub = self.target / "release-lang" / "docfmt"
        stub.parent.mkdir()
        stub.write_text("#!/bin/sh\necho stub docfmt\n")
        stub.chmod(stub.stat().st_mode | stat.S_IXUSR)

    def run_fmt(self, value: str) -> str:
        env = {**os.environ, "CARGO_TARGET_DIR": value}
        done = subprocess.run(
            ["./fmt-rust"], cwd=LANGUAGES, env=env, capture_output=True, text=True
        )
        return done.stdout.strip() or done.stderr.strip()

    def test_a_relative_target_is_the_roots(self):
        # The same directory spelled relative to the root; from languages/ it
        # would name somewhere else.
        relative = os.path.relpath(self.target, REPO)
        self.assertEqual(self.run_fmt(relative), "stub docfmt")

    def test_an_absolute_target_is_used_as_is(self):
        self.assertEqual(self.run_fmt(str(self.target)), "stub docfmt")


if __name__ == "__main__":
    unittest.main()
