"""Gate for context rows the corpus goldens do not reach.

The suite itself is `harness/highlight_rows.test.mjs`. It parses snippets with
the generated parse tables under `web/data/blobs/`, which `./test.sh` checks
for up front, and paints them with the shipped packages.
"""

import re
import unittest
from pathlib import Path

import node_suite

ROOT = Path(__file__).resolve().parent.parent


class HighlightRowsTest(unittest.TestCase):
    def test_highlight_rows(self):
        node_suite.assert_passed(self, "highlight_rows.test.mjs", 12)

    def test_preflight_lists_every_blob_the_suite_opens(self):
        # Without this a checkout missing one of them clears test.sh's
        # preflight and fails later with a bare ENOENT from Node.
        suite = (ROOT / "harness" / "highlight_rows.test.mjs").read_text(encoding="utf-8")
        opened = set(re.findall(r'scopesOf\("(\w+)"', suite))
        preflight = (ROOT / "test.sh").read_text(encoding="utf-8")
        self.assertTrue(opened)
        for language in sorted(opened):
            self.assertIn(f"web/data/blobs/{language}.blob.json", preflight)


if __name__ == "__main__":
    unittest.main()
