"""`injection.region_for` and `ts_inject.mjs`'s routing must agree on which
characters separate an info string's words.

Python's `str.split()` and JS's `/\\s+/` each have whitespace characters the
other lacks (see `injection.py`'s `_WORD_RE` comment), so an info string
holding one of those characters used to route to a different guest -- or no
guest at all -- in only one runtime. Each case here drives the real function on
each side (`injection.region_for` directly; `ts_inject.mjs`'s `pendingGuests`
through `probe_injection_words.mjs`, a thin synthetic-doc harness with no
grammar table involved) and requires them to agree.
"""

from __future__ import annotations

import base64
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

import injection
import manifest

HARNESS = Path(__file__).resolve().parent

JSON_ALIAS = SimpleNamespace(name="json", highlight_only=False)
HOST = SimpleNamespace(
    injections=[
        manifest.Injection(node="fence", info="info", content=None, guest=None)
    ]
)


def python_guest(info: bytes) -> str | None:
    source = b"```" + info + b"\n"
    info_node = SimpleNamespace(
        type="info", start_byte=3, end_byte=3 + len(info), children=[]
    )
    node = SimpleNamespace(
        type="fence", start_byte=0, end_byte=len(source), children=[info_node]
    )
    region = injection.region_for(node, source, HOST, {"json": JSON_ALIAS})
    return None if region is None or region.guest is None else region.guest.name


def js_guest(info: bytes) -> str | None:
    encoded = base64.b64encode(info).decode("ascii")
    out = subprocess.run(
        ["node", str(HARNESS / "probe_injection_words.mjs"), encoded],
        capture_output=True,
        text=True,
        check=True,
    )
    return None if out.stdout == "null" else out.stdout


class InjectionWhitespaceParityTests(unittest.TestCase):
    def check(self, info: bytes, want: str | None):
        self.assertEqual(python_guest(info), want, "python")
        self.assertEqual(js_guest(info), want, "javascript")

    def test_plain_json_is_a_positive_control(self):
        self.check(b"json", "json")

    def test_leading_bom_is_not_a_word_separator(self):
        # Reported repro: JS used to decode this with the BOM stripped (or, once
        # `ignoreBOM` alone is applied, split it off as whitespace), finding
        # "json"; Python's `str.split()` never treated U+FEFF as whitespace, so
        # it glued the BOM onto "json" as one unmatched word and found no guest.
        self.check("\ufeffjson".encode("utf-8"), None)

    def test_x1c_is_not_whitespace_in_either_runtime(self):
        # Python's `str.isspace()` treats U+001C as whitespace; JS's `\s` never
        # did. Old Python: "\x1cjson".split() == ["json"] -> guest "json".
        self.check("\x1cjson".encode("utf-8"), None)

    def test_x85_is_not_whitespace_in_either_runtime(self):
        # Same shape as U+001C: U+0085 (NEL) is whitespace to Python only.
        self.check("\x85json".encode("utf-8"), None)

    def test_nbsp_is_whitespace_in_both_runtimes(self):
        # U+00A0 is Unicode Zs, so both `str.isspace()` and JS's `\s` already
        # agreed on it; this is the "whitespace still works" control.
        self.check(" json".encode("utf-8"), "json")


if __name__ == "__main__":
    unittest.main()
