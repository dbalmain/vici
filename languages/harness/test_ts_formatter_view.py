"""Gate for the tree checker's view decision, `harness/ts_formatter_view.mjs`.

The suite is `harness/ts_formatter_view.test.mjs`. This file also checks that
the module's `highlight_only` answer, which it gets by running `manifest.parse`
in a Python subprocess, agrees with `manifest.py` on every real manifest: the
bridge (paths, output, exit status) is the part that can still go wrong.
"""

import json
import subprocess
import unittest
from pathlib import Path

import manifest as mf
import node_suite

HARNESS = Path(__file__).resolve().parent


class FormatterViewTest(unittest.TestCase):
    def test_formatter_view_suite_passes(self):
        node_suite.assert_passed(self, "ts_formatter_view.test.mjs", 13)

    def test_highlight_only_agrees_with_manifest_py(self):
        manifests = mf.load_all()
        script = (
            "import { highlightOnly } from "
            f"{json.dumps((HARNESS / 'ts_formatter_view.mjs').as_uri())};"
            "const out = {};"
            "for (const p of JSON.parse(process.argv[1])) {"
            "  out[p] = highlightOnly(p);"
            "}"
            "console.log(JSON.stringify(out));"
        )
        paths = [str(m.path) for m in manifests.values()]
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script, json.dumps(paths)],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        got = json.loads(result.stdout)
        want = {str(m.path): m.highlight_only for m in manifests.values()}
        self.assertEqual(got, want)
        # Both values must occur, or the comparison cannot tell a reader that
        # always answers one way from a correct one.
        self.assertEqual(set(want.values()), {True, False})


if __name__ == "__main__":
    unittest.main()
