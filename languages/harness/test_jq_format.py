"""Gate for the jq formatter, `packages/jq.json`, which has no reference to score.

The suite itself is `harness/jq_format.test.mjs`. It needs the jq parse table
under `web/data/`, which `./test.sh` checks for up front.
"""

import unittest

import node_suite


class JqFormatTest(unittest.TestCase):
    def test_jq_format(self):
        node_suite.assert_passed(self, "jq_format.test.mjs", 43)


if __name__ == "__main__":
    unittest.main()
