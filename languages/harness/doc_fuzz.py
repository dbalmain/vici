#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# ///
"""Differential fuzzer for the two Doc runtimes.

    ./harness/doc_fuzz.py --fast
    ./harness/doc_fuzz.py --cases N --seed S
    ./harness/doc_fuzz.py --seconds 600 --seed S

Generates seeded (package, tree, source) triples, runs `fmt-rust` and `fmt-js`
on each, and classifies the pair the way `parity_fuzz.py` does. This is not
that fuzzer: `parity_fuzz.py` hand-writes malformed byte ranges. This one
builds well-typed rules over trees whose leaves really cover the source.

`fmt-rust` / `fmt-js` take one tree and one width and load
`$FMT_PACKAGES/<language>.json`. There is no batch interface, so each case is
its own invocation. Cases run in parallel.

Both runtimes refusing is agreement, and it is also a generator fault when it
is common: the run exits 2 if that fraction exceeds the budget. A timeout or
a failure to exec is not agreement and not a refusal: nothing was emitted, and
the run exits 1. A BREAK is shrunk and written under `harness/fixtures/doc_fuzz/`.
Replaying a saved fixture must reproduce that fingerprint and those outputs.
A generated case whose origin is already recorded is known only when shrink
reaches the same fingerprint. `--fast` stays green for those, and fails if a
saved failure changed or a new fingerprint appears.

Exit 0 when every break is already a fixture (or there are none). Exit 1 on a
new break, a fixture whose failure changed, an execution failure, or an
ordinary run that emitted nothing. Exit 2 on a generator fault. `--cases`
must be a positive count; `--fast` ignores that flag and keeps its own budget.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

ROOT = Path(__file__).resolve().parent.parent
RUST = ROOT / "fmt-rust"
JS = ROOT / "fmt-js"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "doc_fuzz"

FAST_SEED = 1
# 200 cases is about 1.5s on this machine (two CLIs, eight workers). The
# budget is 15s; the extra cases are coverage, not slack.
FAST_CASES = 200
TIMEOUT_S = 10
REFUSE_BUDGET = 0.20
WIDTH_LO = 10
WIDTH_HI = 40

# Punctuation the package lists in `tokens`. `tok` matches `text`, not type,
# and `named` skips whatever this set contains. Keep the two in step.
TOKENS = ["(", ")", ",", "+", "*", "=", ":", ";"]
TOKEN_SET = set(TOKENS)

WORDS = ["a", "bb", "ccc", "dddd", "eeeee", "ffffff", "ident", "value", "x", "é", "🙂"]
COMMENTS = ["# c", "# note", "# trail", "// x"]
MARKS = ["> ", "  ", "- "]

# Interior kinds a parent consumes as one named child. Collapsing one of
# these to a leaf keeps the parent's cursor contract. Tokens, comments, gap
# trivia and the fixed-position leaves (mark, note, skip, ";") do not.
COLLAPSE = {"list", "row", "chain", "pipe", "block", "stmt", "part", "raw", "wrap", "skipper"}

THEMES = (
    ("nested", 5),
    ("fill_comments", 3),
    ("forced", 3),
    ("trail", 3),
    ("blanks", 2),
    ("flatten", 2),
    ("mixed", 2),
)


@dataclass
class Run:
    rc: int
    stdout: bytes
    stderr: str
    error: str = ""


@dataclass
class Case:
    width: int
    package: dict
    tree: dict
    theme: str = ""
    opcodes: frozenset[str] = field(default_factory=frozenset)

    def origin(self) -> str:
        blob = json.dumps(
            {"w": self.width, "p": self.package, "t": self.tree},
            sort_keys=True,
            ensure_ascii=False,
        )
        return hashlib.sha256(blob.encode()).hexdigest()[:16]


@dataclass
class Result:
    case: Case
    rust: Run
    js: Run
    klass: str


def classify(rust: Run, js: Run) -> str:
    """Formatter outcomes. An invocation error is EXEC, never agreement.

    parity_fuzz.py still treats a shared error string as MATCH. That is wrong
    here: this summary counts every non-refusal as emitted output, so a pair
    of timeouts would be a green run that formatted nothing.
    """
    if rust.error or js.error:
        return "EXEC"
    r_ok, j_ok = rust.rc == 0, js.rc == 0
    if r_ok and j_ok:
        return "MATCH" if rust.stdout == js.stdout else "BREAK"
    if r_ok != j_ok:
        return "BREAK"
    if rust.rc != js.rc:
        return "SOFT"
    if rust.stderr == js.stderr:
        return "MATCH"
    return "COSMETIC"


def both_refused(rust: Run, js: Run) -> bool:
    if rust.error or js.error:
        return False
    return rust.rc != 0 and js.rc != 0


def invoke(exe: Path, tree: Path, width: int, packages: Path) -> Run:
    env = os.environ.copy()
    env["FMT_PACKAGES"] = str(packages)
    try:
        proc = subprocess.run(
            [str(exe), str(tree), str(width)],
            capture_output=True,
            timeout=TIMEOUT_S,
            env=env,
        )
    except subprocess.TimeoutExpired:
        return Run(rc=-1, stdout=b"", stderr="", error=f"timeout after {TIMEOUT_S}s")
    except OSError as exc:
        return Run(rc=-1, stdout=b"", stderr="", error=f"could not execute: {exc}")
    return Run(
        rc=proc.returncode,
        stdout=proc.stdout,
        stderr=proc.stderr.decode("utf-8", "replace").strip(),
    )


def invoke_pair(tree: Path, width: int, packages: Path) -> tuple[Run, Run]:
    return invoke(RUST, tree, width, packages), invoke(JS, tree, width, packages)


def fingerprint(rust: Run, js: Run) -> str:
    h = hashlib.sha256()
    for run in (rust, js):
        h.update(str(run.rc).encode())
        h.update(b"\0")
        h.update(run.stdout)
        h.update(b"\0")
        h.update(run.stderr.encode())
        h.update(b"\0")
        h.update(run.error.encode())
        h.update(b"\0")
    return h.hexdigest()[:12]


def symptom(rust: Run, js: Run) -> str:
    """Coarse cluster so a soak does not shrink a thousand copies of one bug."""
    def side(run: Run) -> str:
        if run.error:
            return run.error
        if run.rc != 0:
            return f"rc={run.rc}:{run.stderr[:160]}"
        return f"ok:{len(run.stdout)}:{run.stdout[:48]!r}"

    window = b""
    if rust.stdout != js.stdout:
        n = min(len(rust.stdout), len(js.stdout))
        i = next((k for k in range(n) if rust.stdout[k] != js.stdout[k]), n)
        window = rust.stdout[i : i + 24] + b"|" + js.stdout[i : i + 24]
    return side(rust) + "||" + side(js) + "||" + repr(window)


# --------------------------------------------------------------------------
# trees


class Buf:
    def __init__(self) -> None:
        self.parts: list[str] = []
        self.n = 0

    def add(self, text: str) -> tuple[int, int]:
        start = self.n
        self.parts.append(text)
        self.n += len(text.encode("utf-8"))
        return start, self.n

    def source(self) -> str:
        return "".join(self.parts)


def leaf(buf: Buf, kind: str, text: str, field: str | None = None) -> dict:
    start, end = buf.add(text)
    node: dict[str, Any] = {"type": kind, "start": start, "end": end, "text": text}
    if field:
        node["field"] = field
    return node


def interior(
    kind: str,
    children: list[dict],
    start: int,
    end: int,
    field: str | None = None,
) -> dict:
    if children:
        start = min(start, children[0]["start"])
        end = max(end, children[-1]["end"])
    node: dict[str, Any] = {
        "type": kind,
        "start": start,
        "end": end,
        "children": children,
    }
    if field:
        node["field"] = field
    return node


def source_slice(source: str, start: int, end: int) -> str:
    return source.encode("utf-8")[start:end].decode("utf-8")


def validate_tree(source: str, root: dict, partitions: set[str]) -> None:
    raw = source.encode("utf-8")

    def walk(node: dict, parent: dict | None) -> None:
        start, end = node["start"], node["end"]
        if not isinstance(start, int) or not isinstance(end, int):
            raise ValueError(f"{node['type']}: offsets must be ints")
        if start > end or end > len(raw):
            raise ValueError(f"{node['type']}: range {start}..{end} outside 0..{len(raw)}")
        if parent is not None and (start < parent["start"] or end > parent["end"]):
            raise ValueError(f"{node['type']}: outside parent {parent['type']}")
        text = node.get("text")
        kids = node.get("children")
        if text is not None and kids is not None:
            raise ValueError(f"{node['type']}: leaf and interior")
        if text is not None:
            if text.encode("utf-8") != raw[start:end]:
                raise ValueError(f"{node['type']}: text does not match source")
            return
        prev = start
        for child in kids or []:
            if child["start"] < prev:
                raise ValueError(f"{node['type']}: children out of order")
            walk(child, node)
            prev = child["end"]
        if node["type"] in partitions:
            check_partition(node)

    def check_partition(node: dict) -> None:
        kids = node.get("children") or []
        if not kids:
            if node["start"] != node["end"]:
                raise ValueError(f"part {node['type']}: empty children, non-empty range")
            return
        expect = node["start"]
        for i, child in enumerate(kids):
            if child["start"] >= child["end"]:
                raise ValueError(f"part {node['type']}: zero-width child")
            if child["start"] != expect:
                where = "leading" if i == 0 else "interior"
                raise ValueError(f"part {node['type']}: {where} gap")
            expect = child["end"]
        if expect != node["end"]:
            raise ValueError(f"part {node['type']}: trailing gap")

    walk(root, None)


def interior_types(node: dict) -> set[str]:
    found: set[str] = set()

    def walk(n: dict) -> None:
        if "text" in n:
            return
        found.add(n["type"])
        for child in n.get("children", []):
            walk(child)

    walk(node)
    return found


# --------------------------------------------------------------------------
# generator


class Gen:
    """One case. Rules and trees are built together so every child is consumed.

    A rule is fixed per node type. Builders only emit the child pattern that
    rule accepts: brackets around an `each`/`fill`, a left spine for
    `flatten`, an optional leaf in front of `opt`/`drop`/`prefix`. Comments
    are real children; the runtime attaches them and the rule never sees
    them. `srcgap` is never paired with a comment in the same gap, because
    the gap read includes the comment's bytes.
    """

    def __init__(self, rng: random.Random) -> None:
        self.rng = rng
        self.buf = Buf()
        self.theme = rng.choices(
            [name for name, _ in THEMES],
            weights=[w for _, w in THEMES],
            k=1,
        )[0]
        self.version = rng.choice([1, 2, 3, 4])
        self.use_ws = self.version >= 2 and rng.random() < 0.45
        self.use_part = self.version >= 3 and rng.random() < 0.5
        self.trail_min = (
            rng.choice([0, 1, 2, 3]) if self.version >= 4 and rng.random() < 0.75 else None
        )
        self.indent = rng.choice([1, 2, 2, 4])
        self.comment_gap = rng.choice([0, 1, 1, 2])
        self.blank_cap = rng.choice([0, 1, 1, 2])
        self.autoparen = rng.random() < 0.35
        self.tab_indent = False
        self.tab_stop = 0
        self.comment_cells: bool | str = False
        roll = rng.random()
        if roll < 0.10:
            self.tab_indent = True
        elif roll < 0.18:
            self.tab_stop = rng.choice([4, 8])
        elif roll < 0.36:
            self.comment_cells = rng.choice([True, "block"])
        self.descend = (
            [rng.choice(["list", "block", "row"])] if rng.random() < 0.30 else []
        )
        self.gap_owner: dict[str, list[str]] = {}
        if rng.random() < 0.25:
            self.gap_owner = {"row": ["list"], "list": ["row"]}
        self.blank_owner = ["list", "raw"] if rng.random() < 0.25 else []
        # Its own stream, so adding the field left every seed's other draws alone.
        extra = random.Random(str(rng.getstate()))
        self.comment_before = (
            extra.sample(["+", "*", ",", "=", "id", "list", "row"], 3)
            if extra.random() < 0.40
            else []
        )
        self.part_kinds: set[str] = set()
        self.rules: dict[str, Any] = {}
        self.defs: dict[str, Any] = {}
        self.policies: dict[str, dict[str, Any]] = {}
        hi = 24 if self.theme in ("nested", "forced", "fill_comments") else WIDTH_HI
        self.width = rng.randint(WIDTH_LO, hi)

    def case(self) -> Case:
        root = self.build_root()
        source = self.buf.source()
        package = self.package()
        partitions = set(package.get("source_partitions") or [])
        validate_tree(source, root, partitions)
        missing = interior_types(root) - set(self.rules)
        if missing:
            raise ValueError(f"no rule for {sorted(missing)}")
        tree = {"language": "toy", "source": source, "root": root}
        ops: set[str] = set()
        walk_ops(self.rules, ops)
        walk_ops(self.defs, ops)
        # Set, not consulted. A header key here did not necessarily change a decision.
        for key in (
            "comment_gap",
            "blank_cap",
            "trail_min",
            "comment_cells",
            "tab_indent",
            "tab_stop",
            "gap_owner",
            "blank_owner",
            "comment_before",
            "whitespace_nodes",
            "source_partitions",
            "descend",
            "optional_parens",
            "precedence",
        ):
            if key in package:
                ops.add("header:" + key)
        return Case(
            width=self.width,
            package=package,
            tree=tree,
            theme=self.theme,
            opcodes=frozenset(ops),
        )

    def package(self) -> dict:
        pkg: dict[str, Any] = {
            "format": f"et-doc-rules/{self.version}",
            "indent": self.indent,
            "comment_gap": self.comment_gap,
            "blank_cap": self.blank_cap,
            "tokens": list(TOKENS),
            "comments": ["comment"],
            "rules": self.rules,
        }
        if self.defs:
            pkg["defs"] = self.defs
        if self.tab_indent:
            pkg["tab_indent"] = True
        if self.tab_stop:
            pkg["tab_stop"] = self.tab_stop
        if self.comment_cells is True:
            pkg["comment_cells"] = True
        elif self.comment_cells == "block":
            pkg["comment_cells"] = "block"
        if self.descend:
            pkg["descend"] = self.descend
        if self.gap_owner:
            pkg["gap_owner"] = self.gap_owner
        if self.blank_owner:
            pkg["blank_owner"] = self.blank_owner
        if self.comment_before:
            pkg["comment_before"] = self.comment_before
        if self.use_ws:
            pkg["whitespace_nodes"] = ["gap"]
        elif self.version >= 2 and self.rng.random() < 0.15:
            pkg["whitespace_nodes"] = []
        if self.part_kinds:
            pkg["source_partitions"] = sorted(self.part_kinds)
        elif self.version >= 3 and self.rng.random() < 0.12:
            pkg["source_partitions"] = []
        if self.autoparen:
            pkg["optional_parens"] = ["list", "chain", "row", "wrap"]
        if "chain" in self.rules or "pipe" in self.rules:
            # Smaller binds tighter, matching Package::tightness.
            pkg["precedence"] = {"+": 5, "*": 4}
        if self.trail_min is not None:
            pkg["trail_min"] = self.trail_min
        return pkg

    # -- expressions -------------------------------------------------------

    def _group_opts(self, fraction: float, ignore: float) -> list[Any]:
        opts: list[Any] = []
        if self.rng.random() < fraction:
            opts.append(self.rng.choice([0.25, 0.5, 0.75, 1]))
        if self.rng.random() < ignore:
            opts.append("ignore-suffix")
        if len(opts) == 2 and self.rng.random() < 0.5:
            opts.reverse()
        return opts

    def _break(self, *, hard: bool, blanks: bool) -> list[Any]:
        choices: list[list[Any]] = [
            ["line"],
            ["soft"],
            ["sp"],
            ["srcline"],
            ["srcsoft"],
            ["srcbreak"],
        ]
        if hard:
            choices.append(["hard"])
            choices.append(["hard"])
        if blanks or self.rng.random() < 0.28:
            spec: list[Any] = ["blank", self.rng.choice([0, 1, 2])]
            if self.rng.random() < 0.55:
                spec.append(["word", "list"])
                if self.rng.random() < 0.4:
                    spec.append(["|+", "a"])
            choices.append(spec)
        return self.rng.choice(choices)

    def _predicate(self) -> list[Any]:
        kind = self.rng.choice(
            ["source-multiline", "count", "all", "text", "multiline", "child-count"]
        )
        if kind == "source-multiline":
            return ["source-multiline"]
        if kind == "count":
            sel = self.rng.choice(["named", "t:word", "t:note"])
            return ["count", sel, self.rng.choice([0, 1, 2])]
        if kind == "all":
            return ["all", "named", ["word", "list", "row"]]
        if kind == "text":
            return ["text", ["t:word"], ["a", "bb", "ident"]]
        if kind == "multiline":
            return ["multiline", ["t:word"]]
        return ["child-count", "named", "named", self.rng.choice([0, 1, 2])]

    def ensure(self, kind: str) -> None:
        if kind not in self.rules:
            self.rules[kind] = getattr(self, f"rule_{kind}")()

    def rule_list(self) -> list[Any]:
        comments = self.theme in ("fill_comments", "trail", "nested", "mixed")
        if self.theme == "forced":
            comments = self.rng.random() < 0.4
        elif not comments:
            comments = self.rng.random() < 0.35
        hard = self.theme == "forced" or self.rng.random() < 0.22
        br = self._break(hard=hard, blanks=self.theme == "blanks")
        sep = ["seq", ["tok", ","], br]
        walker = (
            "fill"
            if self.theme in ("fill_comments", "nested") or self.rng.random() < 0.4
            else "each"
        )
        each = [walker, "named", sep]
        parts: list[Any] = [each]
        trail = self.rng.random() < 0.82
        if trail:
            if self.rng.random() < 0.72:
                arm: list[Any] = ["trail", ",", "named"]
                # The pin is the divergence e0b4e8d fixed. Keep both values.
                if self.rng.random() < 0.6:
                    arm.append(self.rng.choice([True, False]))
                parts.append(arm)
            else:
                parts.append(["srctrail", ","])
        core: list[Any] = parts
        if self.theme in ("nested", "forced") or self.rng.random() < 0.6:
            core = [["group", *self._group_opts(0.75, 0.4), *parts]]
        lead = ["hard"] if hard else ["soft"]
        indented = ["indent", lead, *core]
        outer = self._group_opts(0.5, 0.28)
        closer = ["hard"] if hard and self.rng.random() < 0.45 else ["soft"]
        self.policies["list"] = {"comments": comments, "trail": trail}
        if self.rng.random() < 0.22:
            self.defs["listbody"] = [
                "group",
                *outer,
                ["tok", ["$", 0]],
                indented,
                closer,
                ["tok", ["$", 1]],
            ]
            return ["use", "listbody", "(", ")"]
        return ["group", *outer, ["tok", "("], indented, closer, ["tok", ")"]]

    def rule_row(self) -> list[Any]:
        srcgap = (
            self.theme not in ("fill_comments", "trail", "blanks")
            and self.rng.random() < 0.28
        )
        comments = not srcgap
        blanks = self.theme == "blanks"
        if srcgap:
            sep: list[Any] = ["srcgap"]
        elif blanks:
            sep = ["blank", self.rng.choice([1, 2]), ["word", "list", "row"]]
        else:
            sep = self._break(hard=self.theme == "forced", blanks=False)
        if self.comment_cells and not srcgap and self.rng.random() < 0.8:
            sep = ["seq", sep, ["cell"]]
        walker = (
            "fill"
            if self.theme in ("fill_comments", "nested") or self.rng.random() < 0.4
            else "each"
        )
        body: list[Any] = [walker, "named", sep]
        if self.comment_cells and self.rng.random() < 0.85:
            body = ["cellblock", body]
        rule: list[Any] = ["group", *self._group_opts(0.45, 0.25), body]
        if blanks:
            n = sep[1] if sep[0] == "blank" else 1
            rule = ["seq", rule, ["blank", n]]
        self.policies["row"] = {
            "comments": comments,
            "ws": self.use_ws and not srcgap and self.rng.random() < 0.6,
        }
        return rule

    def rule_chain(self) -> list[Any]:
        br = self._break(hard=False, blanks=False)
        # Fielded spine: the separator consumes `operator` and nothing else.
        sep = ["seq", ["child", "f:operator"], br]
        return ["group", *self._group_opts(0.4, 0.2), ["flatten", "chain", sep]]

    def rule_pipe(self) -> list[Any]:
        br = self._break(hard=False, blanks=False)
        sep = ["seq", ["tok", "+"], br]
        return ["group", ["flatten", "pipe", sep]]

    def rule_block(self) -> list[Any]:
        mode = self.rng.choice([None, "source", "spaces", "marker"])
        body: list[Any] = ["group", ["child", "named"], ["line"]]
        if self.theme == "forced" and self.rng.random() < 0.7:
            body = ["seq", ["child", "named"], ["hard"]]
        if mode is None:
            return ["prefix", "t:mark", body]
        return ["prefix", "t:mark", mode, body]

    def rule_stmt(self) -> list[Any]:
        take = ["autoparen", "named"] if self.autoparen else ["child", "named"]
        then_arm: list[Any] = ["group", *self._group_opts(0.5, 0.3), take]
        else_arm: list[Any] = ["seq", ["child", "named"] if not self.autoparen else ["autoparen", "named"]]
        if self.theme == "forced":
            then_arm = ["seq", then_arm, ["hard"]]
        note: list[Any] = ["opt", "t:note", ["child", "t:note"]]
        # Its own stream, so adding the opcode left every seed's other draws alone.
        if random.Random(str(self.rng.getstate())).random() < 0.5:
            note = ["repeat", note]
        return [
            "seq",
            ["when", self._predicate(), then_arm, else_arm],
            note,
            ["drop", ";"],
        ]

    def rule_part(self) -> list[Any]:
        return ["each", "named", ["line"]]

    def rule_raw(self) -> list[Any]:
        return ["verbatim"]

    def rule_wrap(self) -> list[Any]:
        # No source parens: `paren` adds them, or adds them only when broken.
        body = ["each", "named", self._break(hard=self.theme == "forced", blanks=False)]
        which = self.rng.choice([True, False, None])
        if which is None:
            return ["paren", body]
        return ["paren", which, body]

    def rule_skipper(self) -> list[Any]:
        return ["seq", ["discard", "t:skip"], ["child", "named"]]

    # -- trees -------------------------------------------------------------

    def build_root(self) -> dict:
        depth = 3 if self.theme in ("nested", "forced", "flatten") else 2
        kind = self.pick_kind(depth)
        if kind == "word":
            kind = "chain" if self.theme == "flatten" else "row" if self.theme == "blanks" else "list"
        return self.build_kind(kind, depth, None)

    def pick_kind(self, depth: int) -> str:
        table = {
            "nested": ["list", "list", "row", "wrap", "word"],
            "fill_comments": ["row", "list", "row", "word"],
            "forced": ["list", "list", "wrap", "word"],
            "trail": ["list", "list", "stmt", "word"],
            "blanks": ["row", "row", "list", "word"],
            "flatten": ["chain", "chain", "pipe", "word"],
            "mixed": [
                "list",
                "row",
                "block",
                "chain",
                "pipe",
                "stmt",
                "wrap",
                "raw",
                "skipper",
                "word",
                "word",
            ],
        }
        bag = list(table[self.theme])
        if self.use_part and self.theme in ("mixed", "nested"):
            bag.append("part")
        if depth <= 1:
            bag = [k for k in bag if k != "skipper"] or ["word"]
        return self.rng.choice(bag)

    def build_kind(self, kind: str, depth: int, field: str | None) -> dict:
        if kind == "word":
            return self.build_word(field)
        node = getattr(self, f"build_{kind}")(depth)
        if field:
            node = {**node, "field": field}
        return node

    def build_named(self, depth: int) -> dict:
        if depth <= 0:
            return self.build_word(None)
        return self.build_kind(self.pick_kind(depth), depth, None)

    def build_word(self, field: str | None) -> dict:
        if self.theme == "blanks" and self.rng.random() < 0.12:
            text = "|+"
        else:
            text = self.rng.choice(WORDS)
            if self.rng.random() < 0.12:
                text = text + text
        return leaf(self.buf, "word", text, field)

    def comment_text(self) -> str:
        return self.rng.choice(COMMENTS)

    def comment_p(self) -> float:
        if self.theme == "fill_comments":
            return 0.72
        if self.theme == "trail":
            return 0.55
        if self.theme in ("forced", "flatten"):
            return 0.18
        return 0.28

    def maybe_suffix(self) -> dict | None:
        if self.rng.random() > self.comment_p():
            return None
        self.buf.add(" ")
        return leaf(self.buf, "comment", self.comment_text())

    def maybe_lead(self) -> dict | None:
        if self.rng.random() > self.comment_p() * 0.65:
            return None
        self.buf.add("\n")
        node = leaf(self.buf, "comment", self.comment_text())
        self.buf.add("\n")
        return node

    def gap(self, blank: bool = False) -> None:
        if blank:
            self.buf.add(self.rng.choice(["\n", "\n\n", "\n\n\n"]))
        else:
            self.buf.add(self.rng.choice([" ", " ", "\n", ""]))

    def build_list(self, depth: int) -> dict:
        self.ensure("list")
        policy = self.policies["list"]
        start = self.buf.n
        children = [leaf(self.buf, "(", "(")]
        many = self.theme in ("nested", "forced", "fill_comments", "trail")
        n = self.rng.randint(2, 5) if many else self.rng.randint(0, 4)
        for i in range(n):
            if i:
                self.gap(blank=self.theme == "blanks")
                children.append(leaf(self.buf, ",", ","))
            self.gap(blank=self.theme == "blanks")
            if policy["comments"]:
                lead = self.maybe_lead()
                if lead:
                    children.append(lead)
            children.append(self.build_named(depth - 1))
            if policy["comments"]:
                suf = self.maybe_suffix()
                if suf:
                    children.append(suf)
        if n and policy["trail"] and self.rng.random() < 0.5:
            self.gap()
            children.append(leaf(self.buf, ",", ","))
        if policy["comments"] and self.rng.random() < 0.45:
            self.buf.add("\n")
            children.append(leaf(self.buf, "comment", self.comment_text()))
        self.gap()
        children.append(leaf(self.buf, ")", ")"))
        if self.rng.random() < 0.18:
            self.buf.add(self.rng.choice(["\n", "\n\n"]))
        return interior("list", children, start, self.buf.n)

    def build_row(self, depth: int) -> dict:
        self.ensure("row")
        policy = self.policies["row"]
        start = self.buf.n
        n = self.rng.randint(2, 6) if self.theme == "blanks" else self.rng.randint(1, 5)
        children: list[dict] = []
        for i in range(n):
            if i:
                if policy["ws"] and self.rng.random() < 0.55:
                    gap = self.rng.choice([" ", "\n", "\n\n"])
                    children.append(leaf(self.buf, "gap", gap))
                else:
                    self.gap(blank=self.theme == "blanks")
            if policy["comments"]:
                lead = self.maybe_lead()
                if lead:
                    children.append(lead)
            children.append(self.build_named(depth - 1))
            if policy["comments"]:
                suf = self.maybe_suffix()
                if suf:
                    children.append(suf)
        if self.theme == "blanks" and self.rng.random() < 0.55:
            self.buf.add("\n\n")
        return interior("row", children, start, self.buf.n)

    def _spine(self, depth: int, kind: str, op_text: str | None) -> dict:
        """Left-nested binary node. `op_text` None means a fielded `+`/`*`."""
        self.ensure(kind)
        start = self.buf.n
        nested = depth > 0 and self.rng.random() < 0.85
        left = self._spine(depth - 1, kind, op_text) if nested else self.build_word(None)
        if kind == "chain":
            left = {**left, "field": "left"}
        children = [left]
        # Same-line suffix on the left operand. A newline here would be a
        # leading comment on a skipped spine node, which flatten refuses.
        if self.rng.random() < 0.34:
            self.buf.add(" ")
            children.append(leaf(self.buf, "comment", self.comment_text()))
        self.gap()
        if kind == "chain":
            op = op_text or ("*" if self.rng.random() < 0.28 else "+")
            children.append(leaf(self.buf, op, op, field="operator"))
        else:
            children.append(leaf(self.buf, "+", "+"))
        self.gap()
        right = self.build_word("right" if kind == "chain" else None)
        children.append(right)
        if self.rng.random() < 0.25:
            self.buf.add(" ")
            children.append(leaf(self.buf, "comment", self.comment_text()))
        return interior(kind, children, start, self.buf.n)

    def build_chain(self, depth: int) -> dict:
        return self._spine(min(depth, 3), "chain", None)

    def build_pipe(self, depth: int) -> dict:
        return self._spine(min(depth, 3), "pipe", "+")

    def build_block(self, depth: int) -> dict:
        self.ensure("block")
        start = self.buf.n
        children: list[dict] = []
        # Absent mark is the zero-match prefix. Present mark is one line,
        # no comment: prefix refuses a decorated marker.
        if self.rng.random() < 0.85:
            children.append(leaf(self.buf, "mark", self.rng.choice(MARKS)))
            self.buf.add("\n")
        children.append(self.build_named(depth - 1))
        return interior("block", children, start, self.buf.n)

    def _word_with_newline(self) -> dict:
        text = self.rng.choice(WORDS) + "\n" + self.rng.choice(WORDS)
        return leaf(self.buf, "word", text, None)

    def build_stmt(self, depth: int) -> dict:
        self.ensure("stmt")
        start = self.buf.n
        # `multiline` on `t:word` is true only when that child's text contains
        # a newline. build_word never emits one, so without this the true arm
        # cannot run. The other branch keeps the single-line word reachable.
        multiline = _tree_contains(self.rules["stmt"], ["multiline", ["t:word"]])
        if multiline and self.rng.random() < 0.65:
            children = [self._word_with_newline()]
        else:
            children = [self.build_named(depth - 1)]
        if self.rng.random() < 0.55:
            self.gap()
            children.append(leaf(self.buf, "note", self.rng.choice(["int", "str", "T"])))
            # A run for `repeat` to take, again from its own stream.
            if "repeat" in _ops(self.rules["stmt"]):
                own = random.Random(str(self.rng.getstate()))
                for _ in range(own.randint(0, 3)):
                    self.gap()
                    children.append(leaf(self.buf, "note", own.choice(["int", "str", "T"])))
        if self.rng.random() < 0.45:
            self.gap()
            children.append(leaf(self.buf, ";", ";"))
        return interior("stmt", children, start, self.buf.n)

    def build_part(self, depth: int) -> dict:
        self.ensure("part")
        self.part_kinds.add("part")
        start = self.buf.n
        children = [self.build_word(None) for _ in range(self.rng.randint(2, 4))]
        return interior("part", children, start, self.buf.n)

    def build_raw(self, depth: int) -> dict:
        self.ensure("raw")
        start = self.buf.n
        children = []
        for i in range(self.rng.randint(1, 3)):
            if i:
                self.buf.add(" ")
            children.append(self.build_word(None))
        return interior("raw", children, start, self.buf.n)

    def build_wrap(self, depth: int) -> dict:
        self.ensure("wrap")
        start = self.buf.n
        n = self.rng.randint(1, 4)
        children = []
        for i in range(n):
            if i:
                self.gap()
            children.append(self.build_named(max(depth - 1, 0)))
        return interior("wrap", children, start, self.buf.n)

    def build_skipper(self, depth: int) -> dict:
        self.ensure("skipper")
        start = self.buf.n
        children = [leaf(self.buf, "skip", "skip")]
        self.gap()
        children.append(self.build_named(depth - 1))
        return interior("skipper", children, start, self.buf.n)


OPCODES = {
    "seq",
    "group",
    "indent",
    "prefix",
    "line",
    "soft",
    "hard",
    "sp",
    "blank",
    "srcgap",
    "srcline",
    "srcsoft",
    "srcbreak",
    "child",
    "each",
    "fill",
    "tok",
    "opt",
    "repeat",
    "verbatim",
    "flatten",
    "drop",
    "srctrail",
    "table",
    "trail",
    "paren",
    "autoparen",
    "cell",
    "cellblock",
    "when",
    "discard",
    "use",
}


def _tree_contains(value: Any, needle: list) -> bool:
    if value == needle:
        return True
    if isinstance(value, list):
        return any(_tree_contains(part, needle) for part in value)
    if isinstance(value, dict):
        return any(_tree_contains(part, needle) for part in value.values())
    return False


def _ops(value: Any) -> set[str]:
    into: set[str] = set()
    walk_ops(value, into)
    return into


def walk_ops(value: Any, into: set[str]) -> None:
    """Opcode and predicate names present in the syntax, not ones that ran.

    Both arms of `when` are walked. A caller that treats this set as coverage
    is counting source text, including the arm the predicate did not select.
    """
    if isinstance(value, dict):
        for item in value.values():
            walk_ops(item, into)
        return
    if not isinstance(value, list) or not value:
        return
    if isinstance(value[0], str) and value[0] in OPCODES:
        into.add(value[0])
        if value[0] == "when" and len(value) > 1 and isinstance(value[1], list) and value[1]:
            head = value[1][0]
            if isinstance(head, str):
                into.add("pred:" + head)
    for part in value[1:] if isinstance(value[0], str) else value:
        walk_ops(part, into)


def generate_case(rng: random.Random) -> Case:
    return Gen(rng).case()


# --------------------------------------------------------------------------
# shrink


def case_size(case: Case) -> int:
    return len(json.dumps(case.package, ensure_ascii=False)) + len(
        json.dumps(case.tree, ensure_ascii=False)
    )


def clone_case(case: Case) -> Case:
    return Case(
        width=case.width,
        package=json.loads(json.dumps(case.package)),
        tree=json.loads(json.dumps(case.tree)),
        theme=case.theme,
        opcodes=case.opcodes,
    )


def _drop_child(parent: dict, index: int) -> None:
    del parent["children"][index]


def mutations(case: Case) -> Iterator[Case]:
    """Smaller cases. Invalid ones are harmless: shrink keeps only BREAKs."""
    budget = 36
    root = case.tree["root"]

    # Comments and trivia are not part of any rule's cursor. Paths are taken
    # from this tree; each candidate is a fresh clone, so indexes stay valid.
    paths = list(_paths(root))
    yielded = 0
    for path, kind in paths:
        if kind not in ("comment", "gap", "note", "mark", ";"):
            continue
        nxt = clone_case(case)
        parent, index = _at(nxt.tree["root"], path)
        _drop_child(parent, index)
        yield nxt
        yielded += 1
        if yielded >= budget:
            return

    # Collapse a named interior to the source bytes it covers.
    source = case.tree["source"]
    collapsed = 0
    for path, kind in sorted(paths, key=lambda item: -len(item[0])):
        if kind not in COLLAPSE:
            continue
        if not path:
            continue
        nxt = clone_case(case)
        parent, index = _at(nxt.tree["root"], path)
        node = parent["children"][index]
        text = source_slice(source, node["start"], node["end"])
        repl: dict[str, Any] = {
            "type": "word",
            "start": node["start"],
            "end": node["end"],
            "text": text,
        }
        if "field" in node:
            repl["field"] = node["field"]
        parent["children"][index] = repl
        _drop_unused_rules(nxt)
        yield nxt
        collapsed += 1
        yielded += 1
        if collapsed >= 10 or yielded >= budget:
            break

    for nxt in _simpler_rules(case):
        if yielded >= budget:
            return
        yield nxt
        yielded += 1

    for nxt in _slimmer_header(case):
        if yielded >= budget:
            return
        yield nxt
        yielded += 1


def _paths(node: dict, prefix: tuple[int, ...] = ()) -> Iterator[tuple[tuple[int, ...], str]]:
    yield prefix, node["type"]
    for i, child in enumerate(node.get("children") or []):
        yield from _paths(child, prefix + (i,))


def _at(root: dict, path: tuple[int, ...]) -> tuple[dict, int]:
    if not path:
        raise ValueError("empty path")
    node = root
    for index in path[:-1]:
        node = node["children"][index]
    return node, path[-1]


def _drop_unused_rules(case: Case) -> None:
    used = interior_types(case.tree["root"])
    case.package["rules"] = {
        name: body for name, body in case.package["rules"].items() if name in used
    }
    if not _uses_any(case.package["rules"]):
        case.package.pop("defs", None)


def _uses_any(value: Any) -> bool:
    if isinstance(value, list) and value and value[0] == "use":
        return True
    if isinstance(value, list):
        return any(_uses_any(part) for part in value)
    if isinstance(value, dict):
        return any(_uses_any(part) for part in value.values())
    return False


def _subst(body: Any, args: list[Any]) -> Any:
    if isinstance(body, list) and body and body[0] == "$":
        return args[body[1]]
    if isinstance(body, list):
        return [_subst(part, args) if isinstance(part, list) else part for part in body]
    return body


def _inline(expr: Any, defs: dict) -> Any:
    if not isinstance(expr, list) or not expr:
        return expr
    if expr[0] == "use":
        name, *args = expr[1:]
        return _inline(_subst(defs[name], args), defs)
    return [_inline(part, defs) if isinstance(part, list) else part for part in expr]


def _local_alts(expr: Any) -> Iterator[Any]:
    if not isinstance(expr, list) or not expr or not isinstance(expr[0], str):
        return
    op = expr[0]
    if op == "group":
        i = 1
        while i < len(expr) and (
            isinstance(expr[i], (int, float)) or expr[i] == "ignore-suffix"
        ):
            i += 1
        body = expr[i:]
        yield ["seq", *body]
        if i > 1:
            yield ["group", *body]
    elif op == "fill":
        yield ["each", *expr[1:]]
    elif op == "repeat":
        yield expr[1]
    elif op == "when" and len(expr) == 4:
        yield expr[2]
        yield expr[3]
    elif op in ("indent", "cellblock", "seq") and len(expr) > 1:
        yield ["seq", *expr[1:]]
    elif op == "prefix":
        i = 2
        if i < len(expr) and expr[i] in ("source", "spaces", "marker"):
            i = 3
        yield ["seq", *expr[i:]]
    elif op == "paren":
        i = 2 if len(expr) > 1 and isinstance(expr[1], bool) else 1
        yield ["seq", *expr[i:]]
    elif op in ("hard", "soft", "line", "srcline", "srcsoft", "srcbreak", "blank", "srcgap"):
        yield ["sp"]
    elif op == "trail" and len(expr) == 4:
        yield ["trail", expr[1], expr[2]]
    elif op == "cell":
        yield ["seq"]
    elif op == "use":
        return


def _walk_simpler(expr: Any, budget: list[int]) -> Iterator[Any]:
    if budget[0] <= 0 or not isinstance(expr, list):
        return
    for alt in _local_alts(expr):
        if budget[0] <= 0:
            return
        budget[0] -= 1
        yield alt
    for i, part in enumerate(expr):
        if not isinstance(part, list):
            continue
        for alt in _walk_simpler(part, budget):
            nxt = list(expr)
            nxt[i] = alt
            yield nxt


def _simpler_rules(case: Case) -> Iterator[Case]:
    defs = case.package.get("defs") or {}
    if defs and _uses_any(case.package["rules"]):
        nxt = clone_case(case)
        nxt.package["rules"] = {
            name: _inline(body, nxt.package.get("defs") or {})
            for name, body in nxt.package["rules"].items()
        }
        nxt.package.pop("defs", None)
        yield nxt
    names = list(case.package["rules"])
    for name in names:
        budget = [4]
        for alt in _walk_simpler(case.package["rules"][name], budget):
            nxt = clone_case(case)
            nxt.package["rules"][name] = alt
            if not _uses_any(nxt.package["rules"]):
                nxt.package.pop("defs", None)
            yield nxt
        # The whole rule as the node's own source. Often refuses; sometimes
        # the divergence is in the printer and survives.
        nxt = clone_case(case)
        nxt.package["rules"][name] = ["verbatim"]
        if not _uses_any(nxt.package["rules"]):
            nxt.package.pop("defs", None)
        yield nxt


def _slimmer_header(case: Case) -> Iterator[Case]:
    pkg = case.package
    optional = [
        "gap_owner",
        "blank_owner",
        "comment_before",
        "descend",
        "optional_parens",
        "comment_cells",
        "tab_indent",
        "tab_stop",
        "precedence",
        "whitespace_nodes",
        "source_partitions",
        "trail_min",
    ]
    for key in optional:
        if key not in pkg:
            continue
        nxt = clone_case(case)
        nxt.package.pop(key, None)
        yield nxt
    for key, default in (("comment_gap", 1), ("blank_cap", 1), ("indent", 2)):
        if pkg.get(key) != default:
            nxt = clone_case(case)
            nxt.package[key] = default
            yield nxt


def shrink(case: Case, cache: dict[str, tuple[Run, Run]]) -> tuple[Case, Run, Run]:
    rust, js = run_cached(case, cache)
    if classify(rust, js) != "BREAK":
        return case, rust, js
    best = case
    best_pair = (rust, js)
    for _ in range(16):
        improved = False
        for cand in mutations(best):
            try:
                validate_tree(
                    cand.tree["source"],
                    cand.tree["root"],
                    set(cand.package.get("source_partitions") or []),
                )
            except ValueError:
                continue
            cr, cj = run_cached(cand, cache)
            if classify(cr, cj) != "BREAK":
                continue
            if case_size(cand) < case_size(best):
                best = cand
                best_pair = (cr, cj)
                improved = True
                break
        if not improved:
            break
    return best, best_pair[0], best_pair[1]


# --------------------------------------------------------------------------
# running


def run_cached(case: Case, cache: dict[str, tuple[Run, Run]]) -> tuple[Run, Run]:
    key = case.origin()
    hit = cache.get(key)
    if hit is not None:
        return hit
    with tempfile.TemporaryDirectory(prefix="doc-fuzz-one-") as tmp:
        root = Path(tmp)
        packages = root / "packages"
        packages.mkdir()
        (packages / "toy.json").write_text(
            json.dumps(case.package, ensure_ascii=False), encoding="utf-8"
        )
        tree = root / "tree.json"
        tree.write_text(json.dumps(case.tree, ensure_ascii=False), encoding="utf-8")
        pair = invoke_pair(tree, case.width, packages)
    cache[key] = pair
    return pair


def run_cases(cases: list[Case], jobs: int) -> list[tuple[Run, Run]]:
    if not cases:
        return []
    with tempfile.TemporaryDirectory(prefix="doc-fuzz-") as tmp:
        root = Path(tmp)
        packages = root / "packages"
        trees = root / "trees"
        packages.mkdir()
        trees.mkdir()
        paths: list[Path] = []
        for i, case in enumerate(cases):
            lang = f"t{i:04d}"
            tree = {**case.tree, "language": lang}
            path = trees / f"{lang}.json"
            path.write_text(json.dumps(tree, ensure_ascii=False), encoding="utf-8")
            (packages / f"{lang}.json").write_text(
                json.dumps(case.package, ensure_ascii=False), encoding="utf-8"
            )
            paths.append(path)

        def one(index: int) -> tuple[Run, Run]:
            return invoke_pair(paths[index], cases[index].width, packages)

        workers = max(1, min(jobs, len(cases)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            return list(pool.map(one, range(len(cases))))


def load_fixtures() -> dict[str, dict]:
    found: dict[str, dict] = {}
    if not FIXTURES.is_dir():
        return found
    for path in sorted(FIXTURES.glob("*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        data["_path"] = str(path)
        found[data["fingerprint"]] = data
    return found


def known_origins(fixtures: dict[str, dict]) -> set[str]:
    out: set[str] = set()
    for data in fixtures.values():
        out.update(data.get("origins") or [])
    return out


def write_fixture(case: Case, rust: Run, js: Run, origin: str, previous: dict | None) -> Path:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    fp = fingerprint(rust, js)
    origins = list(previous.get("origins") or []) if previous else []
    if origin not in origins and len(origins) < 8:
        origins.append(origin)
    payload = {
        "fingerprint": fp,
        "origins": origins,
        "theme": case.theme,
        "width": case.width,
        "package": case.package,
        "tree": case.tree,
        "rust": {
            "rc": rust.rc,
            "stdout": rust.stdout.decode("utf-8", "replace"),
            "stderr": rust.stderr,
        },
        "js": {
            "rc": js.rc,
            "stdout": js.stdout.decode("utf-8", "replace"),
            "stderr": js.stderr,
        },
    }
    path = FIXTURES / f"{fp}.json"
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def fixture_case(data: dict) -> Case:
    return Case(width=data["width"], package=data["package"], tree=data["tree"], theme=data.get("theme", ""))


def _side_matches(run: Run, spec: dict) -> bool:
    return (
        run.rc == spec["rc"]
        and run.error == spec.get("error", "")
        and run.stderr == spec["stderr"]
        and run.stdout.decode("utf-8", "replace") == spec["stdout"]
    )


def same_recorded_failure(data: dict, rust: Run, js: Run) -> bool:
    """True only when the live pair is still this reviewed break."""
    if classify(rust, js) != "BREAK":
        return False
    if fingerprint(rust, js) != data["fingerprint"]:
        return False
    return _side_matches(rust, data["rust"]) and _side_matches(js, data["js"])


def check_fixtures(jobs: int) -> tuple[int, list[str]]:
    """Re-run saved breaks. A different failure, or none, is rot."""
    notes: list[str] = []
    fixtures = load_fixtures()
    if not fixtures:
        return 0, notes
    cases = [fixture_case(data) for data in fixtures.values()]
    pairs = run_cases(cases, jobs)
    bad = 0
    for data, (rust, js) in zip(fixtures.values(), pairs, strict=True):
        if same_recorded_failure(data, rust, js):
            continue
        bad += 1
        notes.append(
            f"fixture {data['fingerprint']} is {classify(rust, js)} "
            f"fp={fingerprint(rust, js)} ({data['_path']})"
        )
    return bad, notes


def format_generated(names: set[str]) -> str:
    """Syntax and header keys present in the cases. Not an execution trace.

    Predicate names include unselected `when` arms. A header name means the
    key was set on the package, not that it changed a layout decision.
    """
    ops = sorted(name for name in names if not name.startswith(("pred:", "header:")))
    preds = sorted(name.removeprefix("pred:") for name in names if name.startswith("pred:"))
    headers = sorted(name.removeprefix("header:") for name in names if name.startswith("header:"))
    lines = []
    if ops:
        lines.append("generated: " + " ".join(ops))
    if preds:
        lines.append("predicates: " + " ".join(preds))
    if headers:
        lines.append("headers: " + " ".join(headers))
    return "\n".join(lines)


def decode_out(raw: bytes) -> str:
    text = raw.decode("utf-8", "replace")
    if len(text) > 240:
        return text[:240] + "…"
    return text


def format_break(case: Case, rust: Run, js: Run, path: Path | None) -> str:
    lines = [
        f"  theme={case.theme} width={case.width} fixture={path or '(not written)'}",
        f"  rust rc={rust.rc} {decode_out(rust.stdout)!r} {rust.stderr}",
        f"  js   rc={js.rc} {decode_out(js.stdout)!r} {js.stderr}",
    ]
    if rust.stdout != js.stdout:
        n = min(len(rust.stdout), len(js.stdout))
        i = next((k for k in range(n) if rust.stdout[k] != js.stdout[k]), n)
        lo = max(0, i - 12)
        lines.append(
            f"  byte {i}: {rust.stdout[lo : i + 24]!r} | {js.stdout[lo : i + 24]!r}"
        )
    return "\n".join(lines)


def generate_many(seed: int, count: int) -> list[Case]:
    rng = random.Random(seed)
    cases = []
    for _ in range(count):
        # Independent sub-seed so a batch boundary does not change case i.
        cases.append(generate_case(random.Random(rng.randrange(2**32))))
    return cases


def main() -> int:
    parser = argparse.ArgumentParser(description="Differential fuzzer for the Doc runtimes.")
    parser.add_argument("--fast", action="store_true", help="fixed seed, bounded case count")
    parser.add_argument("--cases", type=int, default=None)
    parser.add_argument("--seed", type=int, default=FAST_SEED)
    parser.add_argument("--seconds", type=float, default=None, help="soak wall clock")
    parser.add_argument("--jobs", type=int, default=8)
    parser.add_argument("--no-record", action="store_true", help="do not write fixtures")
    parser.add_argument("--fixtures-only", action="store_true")
    parser.add_argument("--validate-only", action="store_true", help="generate and check trees, no CLIs")
    parser.add_argument("--dump", type=int, default=None, help="print one generated case and exit")
    args = parser.parse_args()

    if args.dump is not None:
        case = generate_many(args.seed, args.dump + 1)[args.dump]
        json.dump(
            {"width": case.width, "theme": case.theme, "package": case.package, "tree": case.tree},
            sys.stdout,
            ensure_ascii=False,
            indent=2,
        )
        print()
        return 0

    if args.fixtures_only:
        bad, notes = check_fixtures(args.jobs)
        for note in notes:
            print(note)
        return 1 if bad else 0

    if args.fast:
        count: int | None = FAST_CASES
        seed = FAST_SEED
        seconds = None
    else:
        count = args.cases
        seed = args.seed
        seconds = args.seconds
        if count is not None and count <= 0:
            parser.error("--cases must be a positive integer")
        if count is None and seconds is None:
            parser.error("pass --fast, --cases N, or --seconds S")

    if args.validate_only:
        cases = generate_many(seed, count or 20)
        ops: set[str] = set()
        for case in cases:
            ops |= case.opcodes
        print(f"validated {len(cases)} cases")
        text = format_generated(ops)
        if text:
            print(text)
        return 0

    if not RUST.exists() or not JS.exists():
        print("fmt-rust and fmt-js must both exist (./build.sh)", file=sys.stderr)
        return 2

    started = time.monotonic()
    fixtures = load_fixtures()
    origins = known_origins(fixtures)
    cache: dict[str, tuple[Run, Run]] = {}
    seen_symptom: dict[str, int] = {}

    totals = {"BREAK": 0, "SOFT": 0, "COSMETIC": 0, "MATCH": 0, "EXEC": 0}
    refused = 0
    ran = 0
    new_breaks: list[str] = []
    known = 0
    # A symptom seen twice may stop shrinking. Those cases are not known
    # unless the unshrunk fingerprint is already a fixture.
    unchecked = 0
    opcodes: set[str] = set()
    themes: dict[str, int] = {}
    refuse_samples: list[str] = []

    initial_fps = set(fixtures)
    reported: set[str] = set()

    def consume(batch: list[Case]) -> None:
        nonlocal refused, ran, known, unchecked
        pairs = run_cases(batch, args.jobs)
        for case, (rust, js) in zip(batch, pairs):
            ran += 1
            opcodes.update(case.opcodes)
            themes[case.theme] = themes.get(case.theme, 0) + 1
            klass = classify(rust, js)
            totals[klass] += 1
            if both_refused(rust, js):
                refused += 1
                if len(refuse_samples) < 6:
                    refuse_samples.append(rust.stderr or js.stderr or rust.error)
            if klass != "BREAK":
                continue
            origin = case.origin()
            sig = symptom(rust, js)
            seen_symptom[sig] = seen_symptom.get(sig, 0) + 1
            # Cap only an origin we have never recorded. Stopping the shrink
            # is a budget. The unshrunk fingerprint is the same function a
            # shrink would record, so a hit is that fixture. Anything else
            # was not checked and must not be counted as known.
            if origin not in origins and seen_symptom[sig] > 2:
                fp = fingerprint(rust, js)
                if fp in initial_fps or fp in reported:
                    known += 1
                else:
                    unchecked += 1
                continue
            shrunk, sr, sj = shrink(case, cache)
            fp = fingerprint(sr, sj)
            path = None
            previous = fixtures.get(fp)
            have = list(previous.get("origins") or []) if previous else []
            # Rewriting a fixture whose origin and fingerprint are already
            # the ones on disk would dirty the tree on every --fast run.
            if not args.no_record and not (origin in have and fp in initial_fps):
                path = write_fixture(shrunk, sr, sj, origin, previous)
                if origin not in have and len(have) < 8:
                    have.append(origin)
                fixtures[fp] = {"fingerprint": fp, "origins": have, "_path": str(path)}
            origins.add(origin)
            if fp in initial_fps or fp in reported:
                known += 1
                continue
            reported.add(fp)
            new_breaks.append(format_break(shrunk, sr, sj, path))

    if seconds is None:
        assert count is not None
        consume(generate_many(seed, count))
    else:
        rng = random.Random(seed)
        batch_n = 24
        while time.monotonic() - started < seconds:
            batch = []
            for _ in range(batch_n):
                batch.append(generate_case(random.Random(rng.randrange(2**32))))
            consume(batch)
            elapsed = time.monotonic() - started
            print(
                f"  … {ran} cases in {elapsed:.0f}s, "
                f"{totals['BREAK']} BREAK ({len(new_breaks)} new, {known} known, "
                f"{unchecked} unchecked), "
                f"{totals['EXEC']} EXEC, {refused} refuse",
                flush=True,
            )

    fixture_bad, fixture_notes = check_fixtures(args.jobs)
    elapsed = time.monotonic() - started
    refuse_rate = refused / ran if ran else 0.0
    emitted = ran - refused - totals["EXEC"]
    if refuse_rate > REFUSE_BUDGET and ran >= 20:
        status = "FAULT"
    elif totals["EXEC"] or new_breaks or fixture_bad or unchecked:
        status = "FAIL"
    elif not args.fast and emitted == 0:
        # A 200-case `--fast` refusal pile already trips REFUSE_BUDGET.
        # An ordinary run below that floor used to pass at 100% refusals.
        status = "FAIL"
    elif known:
        status = "KNOWN"
    else:
        status = "PASS"

    print(
        f"[{status}] doc-fuzz  "
        f"{len(new_breaks)} new BREAK  {known} known BREAK  {unchecked} UNCHECKED  "
        f"{totals['SOFT']} SOFT  {totals['COSMETIC']} COSMETIC  "
        f"{totals['MATCH']} MATCH  {totals['EXEC']} EXEC  "
        f"({ran} cases, {emitted} emitted, {refused} refuse = {refuse_rate:.0%}, "
        f"{elapsed:.1f}s, seed {FAST_SEED if args.fast else seed})"
    )
    generated = format_generated(opcodes)
    if generated:
        print(generated)
    if themes:
        print("themes: " + " ".join(f"{k}={v}" for k, v in sorted(themes.items())))
    for note in fixture_notes:
        print(note)
    if refuse_samples and refuse_rate > 0.05:
        print("refuse sample:")
        for sample in refuse_samples:
            print(f"  {sample}")
    if new_breaks:
        print("BREAK")
        for block in new_breaks:
            print(block)

    if status == "FAULT":
        return 2
    if status == "FAIL":
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
