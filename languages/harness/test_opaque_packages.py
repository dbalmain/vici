"""Package discovery stops at an opaque language boundary.

Both formatter CLIs used to keep walking under an opaque node, so a nested
`unshipped` stamp made them refuse even though the evaluator never formats
that descendant. The browser collector is `treeLanguages` in `lang-js/src/lang.js`,
covered by `lang_parse.test.mjs`. This file is the two CLIs.
"""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# `[1]`, with the number stamped as an opaque SQL region that itself carries
# a language nobody ships. The JSON package emits the region's source bytes.
TREE = {
    "language": "json",
    "source": "[1]",
    "root": {
        "type": "document",
        "start": 0,
        "end": 3,
        "children": [
            {
                "type": "array",
                "start": 0,
                "end": 3,
                "children": [
                    {"type": "[", "start": 0, "end": 1, "text": "["},
                    {
                        "type": "number",
                        "language": "sql",
                        "opaque": True,
                        "start": 1,
                        "end": 2,
                        "children": [
                            {
                                "type": "literal",
                                "language": "unshipped",
                                "start": 1,
                                "end": 2,
                                "text": "1",
                            }
                        ],
                    },
                    {"type": "]", "start": 2, "end": 3, "text": "]"},
                ],
            }
        ],
    },
}

# `[1]` again, but `opaque` sits on the array with no `language` stamp. The
# evaluator only treats a stamped opaque node as a region, so it formats the
# array and the `python`-stamped number inside it. Discovery must collect it.
UNSTAMPED = {
    "language": "json",
    "source": "[1]",
    "root": {
        "type": "document",
        "start": 0,
        "end": 3,
        "children": [
            {
                "type": "array",
                "opaque": True,
                "start": 0,
                "end": 3,
                "children": [
                    {"type": "[", "start": 0, "end": 1, "text": "["},
                    {
                        "type": "number",
                        "language": "python",
                        "start": 1,
                        "end": 2,
                        "text": "1",
                    },
                    {"type": "]", "start": 2, "end": 3, "text": "]"},
                ],
            }
        ],
    },
}


def run_both(tree_json, languages):
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        packages = directory / "packages"
        packages.mkdir()
        for language in languages:
            (packages / f"{language}.json").write_text(
                (ROOT / "packages" / f"{language}.json").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
        tree = directory / "array.tree.json"
        tree.write_text(json.dumps(tree_json), encoding="utf-8")
        env = {**os.environ, "FMT_PACKAGES": str(packages)}
        return {
            name: subprocess.run(
                [str(ROOT / name), str(tree), "80"],
                cwd=ROOT,
                capture_output=True,
                text=True,
                env=env,
            )
            for name in ("fmt-rust", "fmt-js")
        }


class OpaquePackageDiscoveryTest(unittest.TestCase):
    def test_an_unstamped_opaque_node_is_not_a_boundary(self):
        for name, result in run_both(UNSTAMPED, ("json", "python")).items():
            with self.subTest(cli=name):
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, "[1]\n")

    def test_both_clis_ignore_a_language_nested_under_opaque(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            packages = directory / "packages"
            packages.mkdir()
            (packages / "json.json").write_text(
                (ROOT / "packages" / "json.json").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            tree = directory / "array.tree.json"
            tree.write_text(json.dumps(TREE), encoding="utf-8")
            env = {**os.environ, "FMT_PACKAGES": str(packages)}
            for name in ("fmt-rust", "fmt-js"):
                with self.subTest(cli=name):
                    result = subprocess.run(
                        [str(ROOT / name), str(tree), "80"],
                        cwd=ROOT,
                        capture_output=True,
                        text=True,
                        env=env,
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(result.stdout, "[1]\n")
                    self.assertNotIn("unshipped", result.stderr)
                    self.assertNotIn("sql", result.stderr)


if __name__ == "__main__":
    unittest.main()
