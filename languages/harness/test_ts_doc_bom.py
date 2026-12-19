"""Gate for the U+FEFF parity JavaScript unit suite.

The suite itself is `harness/ts_doc_bom.test.mjs`.
"""

import unittest

import node_suite


class TsDocBomSuiteTest(unittest.TestCase):
    def test_bom_suite_passes(self):
        node_suite.assert_passed(self, "ts_doc_bom.test.mjs", 2)


if __name__ == "__main__":
    unittest.main()
