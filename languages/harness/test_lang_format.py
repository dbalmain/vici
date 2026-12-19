"""Gate for `formatText(..., { injections: false })` in the adapter, `lang-js/src/lang.js`.

The suite itself is `harness/lang_format.test.mjs`. It drives the real parse
layer, projection and runtime, so it needs the generated parse tables and
injection config under `web/data/`, which `./test.sh` checks for up front.
"""

import unittest

import node_suite


class LangFormatInjectionsTest(unittest.TestCase):
    def test_lang_format_injections_off(self):
        node_suite.assert_passed(self, "lang_format.test.mjs", 33)


if __name__ == "__main__":
    unittest.main()
