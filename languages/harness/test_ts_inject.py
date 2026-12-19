"""Gate for a second injection pass over an already-wrapped guest.

The suite itself is `harness/ts_inject.test.mjs`. It parses a JSON fence
with the real table interpreter and calls `inject` twice.
"""

import unittest

import node_suite


class InjectSecondPassTest(unittest.TestCase):
    def test_a_second_injection_pass_keeps_the_wrapped_guest(self):
        node_suite.assert_passed(self, "ts_inject.test.mjs", 1)


if __name__ == "__main__":
    unittest.main()
