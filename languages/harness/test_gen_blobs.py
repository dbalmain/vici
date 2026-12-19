"""`web/gen.py`'s blob step: what it skips, what fails the build, what it deletes.

It used to skip every grammar whose scanner had no `.svm` and log a failed
transcode without failing, so a grammar could drop out of the web build with
`gen.py` exiting 0. The blob from an earlier run stayed on disk, and
`ts_injections.config` lists whatever blobs are on disk, so the page went on
routing fences to a stale table.
"""

import contextlib
import importlib.util
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("web_gen", ROOT / "web" / "gen.py")
gen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gen)


class BlobsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.src = root / "src"
        self.src.mkdir()
        (self.src / "scanner.c").write_text("")
        self.scanners = root / "scanners"
        self.scanners.mkdir()
        self.blob = root / "data" / "blobs" / "x.blob.json"
        self.blob.parent.mkdir(parents=True)
        self.blob.write_text("{}")  # left by an earlier run
        for patch in (
            mock.patch.object(gen, "DATA", root / "data"),
            mock.patch.object(gen.tg, "SCANNERS", self.scanners),
            mock.patch.object(gen.tg, "src_of", lambda *a: self.src),
            mock.patch.object(gen.mf, "grammar_targets", lambda manifests: {
                "x": SimpleNamespace(source_language="x", grammar_symbol="language")}),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def blobs(self, reason="", returncode=0):
        manifests = {"x": SimpleNamespace(scanner_unported_reason=reason)}
        done = subprocess.CompletedProcess([], returncode, "", "boom")
        with mock.patch.object(gen.subprocess, "run", return_value=done), \
                contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            return gen.blobs(manifests)

    def test_scanner_without_port_or_declaration_fails_and_drops_the_stale_blob(self):
        built, failures = self.blobs()
        self.assertEqual(built, set())
        self.assertEqual(len(failures), 1)
        self.assertIn("no ported x.svm", failures[0])
        self.assertFalse(self.blob.exists())

    def test_declared_unported_scanner_is_skipped_and_drops_the_stale_blob(self):
        built, failures = self.blobs(reason="not yet")
        self.assertEqual((built, failures), (set(), []))
        self.assertFalse(self.blob.exists())

    def test_failed_transcode_fails_and_drops_the_stale_blob(self):
        (self.scanners / "x.svm").write_bytes(b"")
        built, failures = self.blobs(returncode=1)
        self.assertEqual(built, set())
        self.assertEqual(len(failures), 1)
        self.assertIn("transcode failed", failures[0])
        self.assertFalse(self.blob.exists())

    def test_unresolvable_sources_fail_and_drop_the_stale_blob(self):
        # Round 2: src_of ran before the stale-blob cleanup, outside any handler.
        def src_of(*a):
            raise gen.tg.GrammarError("no such symbol")

        with mock.patch.object(gen.tg, "src_of", src_of):
            built, failures = self.blobs()
        self.assertEqual(built, set())
        self.assertEqual(failures, ["x: cannot resolve sources: no such symbol"])
        self.assertFalse(self.blob.exists())

    def test_ported_scanner_builds(self):
        (self.scanners / "x.svm").write_bytes(b"")
        built, failures = self.blobs()
        self.assertEqual((built, failures), ({"x"}, []))


class ReuseTest(unittest.TestCase):
    """`--skip-blobs` refuses an inventory missing a required table.

    It used to accept whatever the glob found: an empty blob directory gave
    "reusing 0", an index entry with `hasBlob: false`, and exit 0.
    """

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name) / "data"
        (self.data / "blobs").mkdir(parents=True)
        patch = mock.patch.object(gen, "DATA", self.data)
        patch.start()
        self.addCleanup(patch.stop)

    def reusable(self, reason=""):
        manifests = {"x": SimpleNamespace(scanner_unported_reason=reason)}
        targets = {"x": SimpleNamespace(source_language="x"),
                   "x_inline": SimpleNamespace(source_language="x")}
        with mock.patch.object(gen.mf, "grammar_targets", lambda m: targets):
            return gen.reusable(manifests)

    def test_a_missing_primary_or_secondary_is_reported(self):
        (self.data / "blobs" / "x.blob.json").write_text("{}")
        have, missing = self.reusable()
        self.assertEqual(have, {"x"})
        self.assertEqual(missing, ["x_inline: no x_inline.blob.json to reuse"])

    def test_a_declared_unported_grammar_is_not_required(self):
        self.assertEqual(self.reusable(reason="not yet"), (set(), []))

    def test_a_stale_blob_of_a_declared_unported_grammar_is_refused(self):
        # Round 3: it was accepted as present before the exemption was read,
        # then indexed and routed to.
        (self.data / "blobs" / "x.blob.json").write_text("{}")
        have, missing = self.reusable(reason="not yet")
        self.assertEqual(have, set())
        self.assertEqual(len(missing), 1)
        self.assertIn("x.blob.json is stale", missing[0])

    def test_main_refuses_a_stale_perl_blob(self):
        (self.data / "blobs" / "perl.blob.json").write_text("{}")
        out = io.StringIO()
        with mock.patch.object(gen, "vendor", lambda: None), \
                mock.patch.object(gen.mf, "bootstrap", gen.mf.load_all), \
                mock.patch.object(sys, "argv", ["gen.py", "--skip-blobs", "--language", "perl"]), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = gen.main()
        self.assertEqual(code, 1, out.getvalue())
        self.assertIn("perl.blob.json is stale", out.getvalue())
        self.assertFalse((self.data / "injections.json").exists())
        self.assertFalse((self.data / "languages.json").exists())

    def test_a_targeted_build_does_not_route_to_a_stale_unported_guest(self):
        # Round 4: --language julia validated only Julia, while the routing
        # table, built for every language, listed a stale perl.blob.json.
        # json.blob.json, a built guest, is the control.
        targets = gen.mf.grammar_targets(gen.mf.load_all())
        for name in ("julia", "perl", "json"):
            (self.data / "blobs" / f"{name}.blob.json").write_text("{}")
        self.assertEqual([n for n, t in targets.items() if t.source_language == "julia"],
                         ["julia"])
        config = gen.tj.config(gen.mf.load_all(), self.data / "blobs")
        self.assertIn("json", config["blobs"])
        self.assertNotIn("perl", config["blobs"])

    def test_main_refuses_to_publish_without_the_selected_table(self):
        out = io.StringIO()
        with mock.patch.object(gen, "vendor", lambda: None), \
                mock.patch.object(gen.mf, "bootstrap", gen.mf.load_all), \
                mock.patch.object(sys, "argv", ["gen.py", "--skip-blobs", "--language", "julia"]), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = gen.main()
        self.assertEqual(code, 1, out.getvalue())
        self.assertIn("julia: no julia.blob.json to reuse", out.getvalue())
        self.assertFalse((self.data / "languages.json").exists())
        self.assertFalse((self.data / "packages").exists())


if __name__ == "__main__":
    sys.exit(unittest.main())


class VendorTest(unittest.TestCase):
    """`vendor()` rebuilds `web/vendor/` from empty.

    Discriminating case: a `vici/` an older gen.py wrote. A consumer that still
    imports `web/vendor/vici/` builds against it without noticing, so it must
    not survive a run (an `exist_ok` mkdir would keep it).
    """

    def test_a_stale_vici_copy_does_not_survive(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        vendor = Path(tmp.name) / "vendor"
        (vendor / "vici").mkdir(parents=True)
        (vendor / "vici" / "index.js").write_text("// vici 0.1\n")
        # No module copies: `shutil.copy` out of `harness/` trips
        # check_test_writes' audit hook, and they are not what this tests.
        with mock.patch.object(gen, "VENDOR", vendor), mock.patch.object(gen, "VENDOR_MODULES", ()):
            gen.vendor()
        self.assertFalse((vendor / "vici").exists())
        self.assertTrue((vendor / "runtime.mjs").is_file())
