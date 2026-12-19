"""`ts_check_all.py`'s handling of unported scanners and failed targets.

Two failures this guards against. A grammar whose scanner is deliberately
unported (Perl) used to fail the transcode step, and any transcode failure
skipped every tree comparison in the run, so one guest of markdown's took the
whole check down and exited 1 having compared nothing. And a guard that only
`gen.py` applied, skipping any scanner without a `.svm`, let a scanner that lost
its port vanish from the web build silently.
"""

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ts_check_all  # noqa: E402
import ts_grammars as tg  # noqa: E402

def run_main(*argv: str) -> tuple[int, str]:
    out = io.StringIO()
    with mock.patch.object(sys, "argv", ["ts_check_all.py", *argv]), \
            contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        code = ts_check_all.main()
    return code, out.getvalue()


class CheckAllTest(unittest.TestCase):
    """The real `main` and `transcode`, with no grammar fetched or compiled.

    `bootstrap()` would re-exec under uv, and `src_of` would download sources
    into the checkout, so both are replaced; `run` stands in for the
    transcoder and `check` for the tree comparison.
    """

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.src = self.tmp / "src"
        self.src.mkdir()
        self.checked = []
        self.src_errors = {}
        self.transcode_fails = set()

    def src_of(self, source_language, m, symbol=None):
        if source_language in self.src_errors:
            raise tg.GrammarError(self.src_errors[source_language])
        return self.src

    def main(self, *argv):
        def check(name, out, injections, secondaries):
            self.checked.append(name)
            return []

        def run(*cmd):
            out = Path(str(cmd[cmd.index("-o") + 1]))
            if out.name.removesuffix(".blob.json") in self.transcode_fails:
                return 1, "boom"
            out.write_text("{}")
            return 0, ""

        with mock.patch.object(ts_check_all.mf, "bootstrap", ts_check_all.mf.load_all), \
                mock.patch.object(ts_check_all.tg, "src_of", self.src_of), \
                mock.patch.object(ts_check_all, "run", run), \
                mock.patch.object(ts_check_all, "check", check):
            return run_main(*argv)

    def test_declared_unported_scanner_is_skipped_not_failed(self):
        # Perl's real manifest and the real scanner_plan: a scanner.c and no
        # perl.svm, with the manifest's declared reason.
        (self.src / "scanner.c").write_text("")
        code, text = self.main("--language", "perl")
        self.assertEqual(code, 0, text)
        self.assertIn("perl         skipped --", text)
        self.assertIn("0/1 languages byte-identical, 1 skipped (perl)", text)
        self.assertEqual(self.checked, [])

    def test_a_guest_that_cannot_resolve_its_sources_does_not_stop_the_host(self):
        # Round 2: src_of ran outside the per-target handler, so its
        # GrammarError unwound the run before any comparison.
        self.src_errors["json"] = "no such grammar symbol"
        code, text = self.main("--language", "markdown")
        self.assertEqual(code, 1, text)
        self.assertEqual(self.checked, ["markdown"])
        self.assertIn("json: cannot resolve sources: no such grammar symbol", text)

    def test_a_failed_guest_does_not_stop_the_hosts_comparison(self):
        def transcode(target, m, out):
            if target.name == "json":
                return "failed", "json: transcode failed"
            return "built", ""

        with mock.patch.object(ts_check_all, "transcode", transcode):
            code, text = self.main("--language", "markdown")
        self.assertEqual(code, 1, text)
        self.assertEqual(self.checked, ["markdown"])
        self.assertIn("json: transcode failed", text)

    def test_a_kept_blob_of_a_target_not_built_is_not_routed(self):
        # Round 2: injection routing lists the blobs on disk, so a --keep
        # directory holding an earlier run's blob routed to a guest this run
        # had failed. The built guest (javascript) is the control.
        keep = self.tmp / "keep"
        keep.mkdir()
        (keep / "json.blob.json").write_text("{}")
        self.transcode_fails.add("json")
        code, text = self.main("--language", "markdown", "--keep", str(keep))
        self.assertEqual(code, 1, text)
        blobs = json.loads((keep / "injections.json").read_text())["blobs"]
        self.assertNotIn("json", blobs)
        self.assertIn("javascript", blobs)
        self.assertFalse((keep / "json.blob.json").exists())


class LazySecondaryTest(unittest.TestCase):
    """The real `ts_check_trees.mjs` reads a secondary only for a host that needs it."""

    def test_a_missing_secondary_fails_only_its_host(self):
        # Round 2: every secondary was opened before the first input, so the
        # absence of markdown's inline table failed a JSON check that never
        # uses it. JSON is the unrelated language; markdown is the control
        # that still fails, naming the missing table.
        import subprocess
        import ts_secondaries

        repo = Path(__file__).resolve().parent.parent
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            for name in ("json", "markdown"):
                blob = repo / "web" / "data" / "blobs" / f"{name}.blob.json"
                (tmp / blob.name).write_bytes(blob.read_bytes())
            config = ts_secondaries.config(ts_check_all.mf.load_all())
            (tmp / "secondaries.json").write_text(json.dumps(config))
            self.assertIn("markdown_inline.blob.json", json.dumps(config))
            self.assertFalse((tmp / "markdown_inline.blob.json").exists())

            def check(name):
                return subprocess.run(
                    ["node", str(repo / "harness" / "ts_check_trees.mjs"),
                     str(tmp / f"{name}.blob.json"), name,
                     "--secondary", str(tmp / "secondaries.json")],
                    capture_output=True, text=True)

            unrelated = check("json")
            host = check("markdown")
        self.assertEqual(unrelated.returncode, 0, unrelated.stdout + unrelated.stderr)
        self.assertIn("byte-identical", unrelated.stdout)
        self.assertNotEqual(host.returncode, 0)
        self.assertIn("markdown_inline.blob.json", host.stdout + host.stderr)


class ScannerPlanTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.src = root / "src"
        self.src.mkdir()
        self.scanners = root / "scanners"
        self.scanners.mkdir()
        patch = mock.patch.object(tg, "SCANNERS", self.scanners)
        patch.start()
        self.addCleanup(patch.stop)

    def plan(self, reason=""):
        return tg.scanner_plan("x", SimpleNamespace(scanner_unported_reason=reason), self.src)

    def test_no_scanner(self):
        self.assertEqual(self.plan(), ("none", None))

    def test_ported(self):
        (self.src / "scanner.c").write_text("")
        (self.scanners / "x.svm").write_bytes(b"")
        self.assertEqual(self.plan(), ("ported", self.scanners / "x.svm"))

    def test_unported_without_declaration_fails(self):
        (self.src / "scanner.c").write_text("")
        with self.assertRaisesRegex(tg.ScannerPlanError, "no ported x.svm"):
            self.plan()

    def test_declared_unported_skips(self):
        (self.src / "scanner.c").write_text("")
        self.assertEqual(self.plan("not yet"), ("unported", "not yet"))

    def test_declaration_left_after_the_port_lands_fails(self):
        (self.src / "scanner.c").write_text("")
        (self.scanners / "x.svm").write_bytes(b"")
        with self.assertRaisesRegex(tg.ScannerPlanError, "x.svm exists"):
            self.plan("not yet")

    def test_external_tokens_without_a_scanner_source_fail(self):
        # Round 2: a cache missing scanner.c planned "none" and shipped a
        # scannerless table, even with the port present.
        (self.src / "parser.c").write_text("#define EXTERNAL_TOKEN_COUNT 5\n")
        (self.scanners / "x.svm").write_bytes(b"")
        with self.assertRaisesRegex(tg.ScannerPlanError, "declares 5 external tokens"):
            self.plan()

    def test_no_external_tokens_and_no_scanner_is_none(self):
        (self.src / "parser.c").write_text("#define EXTERNAL_TOKEN_COUNT 0\n")
        self.assertEqual(self.plan(), ("none", None))

    def test_a_tab_before_the_external_token_count_still_counts(self):
        # Round 3: the plan's reader wanted exactly one space, so a tab let
        # TOML through as "none" while the transcoder counted five tokens.
        (self.src / "parser.c").write_text("#define EXTERNAL_TOKEN_COUNT\t5\n")
        with self.assertRaisesRegex(tg.ScannerPlanError, "declares 5 external tokens"):
            self.plan()

    def test_declaration_without_a_scanner_fails(self):
        with self.assertRaisesRegex(tg.ScannerPlanError, "no external scanner"):
            self.plan("not yet")


if __name__ == "__main__":
    unittest.main()
