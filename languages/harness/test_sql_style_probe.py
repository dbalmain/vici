"""Exit status of the SQL style probe.

Style misses are printed and must not fail the process. A corpus refusal,
a runtime disagreement, or a gate-3 failure must. The checks call main()
with the formatter and the signature stubbed at the boundary those two
cross; the counting is the probe's.
"""

import io
import json
import unittest
from contextlib import redirect_stdout
from unittest import mock

import sql_style_probe as probe


def _run(format_tree, signature):
    buf = io.StringIO()
    with (
        mock.patch.object(probe.mf, "bootstrap", return_value={"sql": object()}),
        mock.patch.object(probe.mf, "parser_for", return_value=object()),
        mock.patch.object(
            probe.gen_trees, "parse_doc", return_value=({"type": "tree"}, [])
        ),
        mock.patch.object(probe, "fold_keywords", side_effect=lambda text, _parser: text),
        mock.patch.object(probe, "format_tree", side_effect=format_tree),
        mock.patch.object(probe.gate3, "generic_signature", side_effect=signature),
        redirect_stdout(buf),
    ):
        code = probe.main()
    return code, buf.getvalue()


def _stem(tree) -> str:
    # write_tree names the file "<id>.tree.json", so Path.stem keeps ".tree".
    return tree.name.split(".", 1)[0]


def _agree(_tree, _packages):
    return "select 1;\n", "select 1;\n", "", ""


def _same_signature(*_args, **_kwargs):
    return ("sql", ("same",), (), ())


class ProbeExitTest(unittest.TestCase):
    def test_the_default_gallery_is_inside_the_checkout(self):
        gallery = probe.DEFAULT_GALLERY
        self.assertTrue(gallery.is_file(), gallery)
        self.assertTrue(gallery.resolve().is_relative_to(probe.ROOT.resolve()))
        self.assertNotIn(".ai", gallery.parts)
        loaded = json.loads(gallery.read_text(encoding="utf-8"))
        self.assertIn("one-line", {sample["id"] for sample in loaded["samples"]})

    def test_a_corpus_gate3_failure_fails_the_probe(self):
        def signature(*_args, **_kwargs):
            return None

        code, output = _run(_agree, signature)
        self.assertEqual(code, 1)
        self.assertIn("case_expr.sql: gate3 FAIL", output)
        self.assertIn("windows.sql: gate3 FAIL", output)
        self.assertNotIn("RUNTIME", output)

    def test_a_corpus_runtime_disagreement_fails_the_probe(self):
        def format_tree(tree, _packages):
            if _stem(tree) == "literals":
                return "rust\n", "js\n", "", ""
            return _agree(tree, _packages)

        code, output = _run(format_tree, _same_signature)
        self.assertEqual(code, 1)
        self.assertIn("literals.sql: RUNTIME", output)
        self.assertIn("case_expr.sql: gate3 ok", output)

    def test_a_corpus_refusal_fails_the_probe(self):
        def format_tree(tree, _packages):
            if _stem(tree) == "ddl":
                return None, "select 1;\n", "no package", ""
            return _agree(tree, _packages)

        code, output = _run(format_tree, _same_signature)
        self.assertEqual(code, 1)
        self.assertIn("ddl.sql: RUNTIME", output)
        self.assertIn("rust=no package", output)

    def test_a_style_miss_stays_informational(self):
        code, output = _run(_agree, _same_signature)
        self.assertEqual(code, 0)
        self.assertIn("corpus failures: 0", output)
        self.assertIn("### one-line", output)
        self.assertNotIn("gate3 FAIL", output)
        self.assertNotIn("RUNTIME", output)

    def test_select_distinct_stays_on_the_select_line(self):
        # keyword_distinct sits between keyword_select and the list.
        # Both runtimes used to refuse it. Case stays as written.
        tree = probe.ROOT / "corpus" / "trees" / "sql__distinct.tree.json"
        rust, js, rust_err, js_err = probe.format_tree(tree, probe.ROOT / "packages")
        self.assertEqual(rust_err, "")
        self.assertEqual(js_err, "")
        self.assertEqual(rust, "select distinct x\nfrom t;\n")
        self.assertEqual(js, rust)


if __name__ == "__main__":
    unittest.main()
