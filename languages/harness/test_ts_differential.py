"""`ts_differential.py`'s setup and its verdict on an empty comparison.

Two defects this guards against. The parser was built without
`gen_trees.pin_ctype()`, so a scanner's `isw*` calls answered by the
machine's locale and the reference tree could differ from the one
`gen_trees.py` freezes. And a run in which every input was skipped as
unclean printed "0/0 agree" and exited 0, a pass that compared nothing.
"""

import contextlib
import io
import locale
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ts_differential as td  # noqa: E402


def fake_tree_sitter(seen: list) -> ModuleType:
    """A `tree_sitter` whose Parser records the LC_CTYPE it was built under."""
    module = ModuleType("tree_sitter")
    module.Language = lambda handle: handle

    class Parser:
        def __init__(self, language):
            seen.append(locale.setlocale(locale.LC_CTYPE))

    module.Parser = Parser
    return module


class DifferentialTest(unittest.TestCase):
    def run_main(self, stdin: str, seen: list) -> tuple[int, str]:
        grammar = SimpleNamespace(language=lambda: object())
        argv = ["ts_differential.py", "--language", "x", "--module", "tree_sitter_x",
                "--blob", "x.blob.json"]
        err = io.StringIO()
        with mock.patch.dict(sys.modules, {"tree_sitter": fake_tree_sitter(seen)}), \
                mock.patch.object(td.importlib, "import_module", return_value=grammar), \
                mock.patch.object(sys, "argv", argv), \
                mock.patch.object(sys, "stdin", io.StringIO(stdin)), \
                contextlib.redirect_stdout(err), contextlib.redirect_stderr(err):
            return td.main(), err.getvalue()

    def test_the_parser_is_built_under_a_utf8_ctype(self):
        before = locale.setlocale(locale.LC_CTYPE)
        self.addCleanup(locale.setlocale, locale.LC_CTYPE, before)
        locale.setlocale(locale.LC_CTYPE, "C")
        seen = []
        self.run_main("", seen)
        self.assertEqual(len(seen), 1)
        self.assertIn("UTF-8", seen[0].upper().replace("UTF8", "UTF-8"))

    def test_every_input_skipped_is_a_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.x"
            path.write_text("x")
            done = SimpleNamespace(returncode=0, stdout="", stderr="")
            with mock.patch.object(td.subprocess, "run", return_value=done), \
                    mock.patch.object(td, "reference_doc", return_value=None):
                code, text = self.run_main(f"{path}\n", [])
        self.assertEqual(code, 1, text)
        self.assertIn("0/0 agree", text)
        self.assertIn("every input was skipped", text)

    def test_one_agreeing_input_passes(self):
        # The control: the same harness with one clean, agreeing file exits 0.
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.x"
            path.write_text("x")
            doc = {"language": "x", "source": "x", "root": {}}
            record = '{"path": "%s", "doc": {"language": "x", "source": "x", "root": {}}}' % path
            done = SimpleNamespace(returncode=0, stdout=record + "\n", stderr="")
            with mock.patch.object(td.subprocess, "run", return_value=done), \
                    mock.patch.object(td, "reference_doc", return_value=doc):
                code, text = self.run_main(f"{path}\n", [])
        self.assertEqual(code, 0, text)
        self.assertIn("1/1 agree", text)


if __name__ == "__main__":
    unittest.main()
