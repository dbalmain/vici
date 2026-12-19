"""The A2.3 prose projection's predicate and partition.

These run without tree-sitter, on hand-built documents, because `test.sh` runs
the harness suites with a plain `python3` that has no grammars installed --
the same constraint `test_gate3.py` works under.

Hand-built `inline` children and hand-built secondary records are a *model* of
what the producers emit, so these tests cannot prove the model right. That is
what `harness/probe_prose.py` is for: it drives the real block grammar and the
real inline grammar over every tracked markdown file in the repository and
keeps a fixture of near misses that must stay refused. Logic here, reality
there.

**Why the block-safety cases live here and not in the fixture.** A2.1 admits
the paragraphs A1 refused as `block acquisition`, so `prose-refused.md` can no
longer guard them -- it detects a change in eligibility, and they are eligible
either way. What has to be guarded is the *partition*: which gaps came back
breakable. `BilateralProtection` asserts that, and `MutationControl` proves
those assertions are live by restoring predecessor-only protection and
requiring them to fail.
"""

import json
import re
import unittest
from pathlib import Path

import gen_trees
import prose

INLINE_LANGUAGE = "markdown_inline"


def doc(
    text: str,
    *,
    tokens: tuple[str, ...] = (),
    inline: tuple[tuple[str, str], ...] = (),
    base: int = 0,
    secondary: bool = True,
) -> dict:
    """One top-level paragraph holding `text`, as a document.

    `tokens` are the anonymous children the *block* grammar would surface
    inside `inline`. `inline` is what the *secondary* inline grammar would
    return as the direct children of its root: `(kind, literal)` pairs, where
    an anonymous punctuation token spells itself and a named construct gives
    its source text. Both are located by searching `text`, which is enough for
    a fixture and wrong for anything else.

    The two are not the same list and must not be conflated. For
    ``alpha `beta` gamma`` the block grammar surfaces two backtick tokens while
    the inline grammar surfaces one `code_span` -- and A2.1 reads the second.
    """
    source = " " * base + text
    encoded = source.encode("utf-8")
    start = len((" " * base).encode("utf-8"))
    end = len(encoded)

    def locate(spellings):
        # Byte offsets, matching the real producers. `len(text)` is a scalar
        # count and would put a Latin-1 letter's following gap on the wrong
        # byte the moment A2.3 admits one.
        out, at = [], start
        for kind, literal in spellings:
            needle = literal.encode("utf-8")
            at = encoded.index(needle, at)
            out.append({"type": kind, "start": at, "end": at + len(needle)})
            at += len(needle)
        return out

    def secondary_nodes(spellings):
        out = locate(spellings)
        for child in out:
            count = prose._DELIMITER_COUNTS.get(child["type"])
            if count is None:
                continue
            half = count // 2
            child["children"] = [
                {
                    "type": prose._EMPHASIS_DELIMITER,
                    "start": offset,
                    "end": offset + 1,
                }
                for offset in (
                    *range(child["start"], child["start"] + half),
                    *range(child["end"] - half, child["end"]),
                )
            ]
        return out

    block_children = locate([(t, t) for t in tokens])
    for child in block_children:
        child["text"] = encoded[child["start"] : child["end"]].decode("utf-8")

    node = {"type": "inline", "start": start, "end": end}
    if block_children:
        node["children"] = block_children
    else:
        node["text"] = text

    out = {
        "language": "markdown",
        "source": source,
        "root": {
            "type": "document", "start": 0, "end": end,
            "children": [{
                "type": "paragraph", "start": start, "end": end,
                "children": [node],
            }],
        },
    }
    if secondary:
        out["secondary"] = [{
            "language": INLINE_LANGUAGE,
            "within": "inline",
            "start": start,
            "end": end,
            "outcome": "clean",
            "root": {
                "type": "inline", "start": start, "end": end,
                "children": secondary_nodes(inline),
            },
        }]
    return out


def paragraph(d: dict) -> dict:
    return d["root"]["children"][0]


def verdict(d: dict) -> str | None:
    return prose.refusal(
        paragraph(d), d["source"].encode(), prose.secondary_index(d)
    )


def atom_texts(d: dict) -> list[str]:
    """The projected run's logical atom text. The partition, observably."""
    run = paragraph(prose.project(d))["children"][0]
    return [
        "".join(
            "\n" if part["type"] == prose.CONTINUATION else part["text"]
            for part in child["children"]
        )
        for child in run["children"]
        if child["type"] == prose.ATOM
    ]


class Refusal(unittest.TestCase):
    """Which rule refuses, for one paragraph shape each."""

    CASES = (
        ("plain words", "alpha beta gamma", (), (), None),
        ("trailing period", "alpha beta gamma.", (".",), ((".", "."),), None),
        ("admitted punctuation", "alpha, beta; gamma?", (",", ";", "?"),
         ((",", ","), (";", ";"), ("?", "?")), None),
        ("newline gap", "alpha beta\ngamma delta", (), (), None),
        ("hyphen inside a word", "alpha well-known beta", ("-",),
         (("-", "-"),), None),
        ("one word", "alpha", (), (), "single atom"),

        # The three constructs A2.1 admits. Under A1 every one of these was
        # refused as `inline token`; that verdict no longer exists, because the
        # secondary CST answers the question instead of the block grammar's
        # loose punctuation.
        ("code span", "alpha `beta` gamma", ("`", "`"),
         (("code_span", "`beta`"),), None),
        ("inline link", "alpha [beta](c) delta", ("[", "]", "(", ")"),
         (("inline_link", "[beta](c)"),), None),
        ("uri autolink", "alpha <http://x.com/a> beta", ("<", ">"),
         (("uri_autolink", "<http://x.com/a>"),), None),

        # A2.2 descends through emphasis: delimiters are opaque but the whole
        # construct is not, so interior gaps can remain layout.
        ("emphasis", "alpha *beta* gamma", ("*", "*"),
         (("emphasis", "*beta*"),), None),
        ("strong emphasis", "alpha **beta** gamma", ("*", "*", "*", "*"),
         (("strong_emphasis", "**beta**"),), None),
        ("image is A2.4", "alpha ![beta](c) delta", (),
         (("image", "![beta](c)"),), "inline construct"),
        ("shortcut link is A2.4", "alpha [beta] gamma", ("[", "]"),
         (("shortcut_link", "[beta]"),), "inline construct"),
        ("reference link is A2.4", "alpha [b][c] gamma", (),
         (("full_reference_link", "[b][c]"),), "inline construct"),
        ("backslash escape is A2.4", "alpha b\\*eta gamma", (),
         (("backslash_escape", "\\*"),), "inline construct"),

        # `~` and `+` are not tokenised by the block grammar inside `inline`,
        # so the byte check is the only thing standing between a strikethrough
        # and an accepted paragraph. That is the case the whitelist exists for.
        ("strikethrough", "alpha ~~beta~~ gamma", (), (), "byte"),
        ("plus", "alpha +beta gamma", (), (), "byte"),
        ("double space", "alpha  beta", (), (), "whitespace run"),
        ("blank line", "alpha\n\nbeta", (), (), "whitespace run"),
        ("tab", "alpha\tbeta", (), (), "byte"),
        ("leading space", " alpha beta", (), (), "edge whitespace"),
        ("trailing newline", "alpha beta\n", (), (), "edge whitespace"),
        ("latin-1 letter is atom content", "alpha béta gamma", (), (), None),
        ("a tilde beside a latin-1 letter still refuses",
         "alpha béta ~ gamma delta", (), (), "byte"),

        # A1 refused all of these as `block acquisition`. A2.1 coalesces them
        # instead; `BilateralProtection` below asserts the resulting partition.
        ("list marker coalesces", "alpha - beta gamma", ("-",),
         (("-", "-"),), None),
        ("thematic break coalesces", "alpha --- beta gamma",
         ("-", "-", "-"), (("-", "-"), ("-", "-"), ("-", "-")), None),
        ("ordered list coalesces", "in version 1. Then it changed", (".",),
         ((".", "."),), None),
        ("delimiter row coalesces", "alpha :- beta gamma", (":", "-"),
         ((":", ":"), ("-", "-")), None),

        # ...but not when it is the last atom, where it makes the preceding
        # line a table header. See `_DELIMITER_ROW`.
        ("trailing delimiter row", "alpha beta gamma\n:-", (":", "-"),
         ((":", ":"), ("-", "-")), "delimiter row"),
        ("trailing right-aligned row", "alpha beta gamma\n-:", ("-", ":"),
         (("-", "-"), (":", ":")), "delimiter row"),
        ("trailing centre-aligned row", "alpha beta gamma\n:-:",
         (":", "-", ":"), ((":", ":"), ("-", "-"), (":", ":")),
         "delimiter row"),

        # A fence opener at a line start the output can produce. The atom is
        # emitted verbatim, so the newline inside the code span survives and
        # puts ```` at a line start; the source line continued with a backtick
        # that stopped it being a fence, and reflow can end the line before it.
        # This is the shape found live in corpus/reports/markdown/report.md.
        ("fence opener after a newline inside a code span",
         "a ```` ```json\n```` fence in `x` y",
         (), (("code_span", "```` ```json\n````"), ("code_span", "`x`")),
         "fence opener"),
        # Bare backticks outside a construct never reach the fence rule: the
        # byte whitelist refuses them first. Asserted so the ordering is a
        # decision rather than an accident.
        ("bare backticks are refused by the byte check first",
         "```json is nice y", (), (), "byte"),
        # An indented fence opener. CommonMark allows up to three spaces, but
        # the pinned grammar corrupts at four or more too -- as an
        # `indented_code_block` rather than a fence -- so the rule allows any
        # indent. Each of these was measured through the real parser and both
        # runtimes; see `prose.py`'s `_FENCE`.
        ("fence opener indented one space",
         "a ```` ```json\n ```` fence in `x` y", (),
         (("code_span", "```` ```json\n ````"), ("code_span", "`x`")),
         "fence opener"),
        ("fence opener indented three spaces, CommonMark's limit",
         "a ```` ```json\n   ```` fence in `x` y", (),
         (("code_span", "```` ```json\n   ````"), ("code_span", "`x`")),
         "fence opener"),
        ("fence opener indented four spaces, past the limit",
         "a ```` ```json\n    ```` fence in `x` y", (),
         (("code_span", "```` ```json\n    ````"), ("code_span", "`x`")),
         "fence opener"),
        # The discriminator. An indented embedded line start that is *not* a
        # backtick run stays eligible -- the hazard is the run, not the indent.
        # If this ever refuses, `_FENCE` has widened into a whitespace rule.
        ("an indented embedded line start that is not a fence",
         "alpha ``beta gamma\n    delta`` epsilon zeta", (),
         (("code_span", "``beta gamma\n    delta``"),), None),

        # A code span that *is* the first atom and spells a fence opener is
        # refused, conservatively. Its info string holds backticks, so it
        # would not in fact fence -- but `_FENCE` does not model info-string
        # validity, and over-refusing costs reach where under-refusing costs
        # someone's text.
        ("a fence-spelled code span as the first atom",
         "```x``` beta gamma", (), (("code_span", "```x```"),),
         "fence opener"),
        # A backtick run that is too short to fence is not refused: the rule
        # must not cost every paragraph holding a code span.
        ("a two-backtick span is not a fence", "a ``json`` b `x` y", (),
         (("code_span", "``json``"), ("code_span", "`x`")), None),

        # Not delimiter rows: the fix must not cost every paragraph with a
        # colon in it.
        ("colon then a word", "alpha :-beta gamma", (":", "-"),
         ((":", ":"), ("-", "-")), None),
        ("a time of day", "alpha 10:30 beta gamma", (":",),
         ((":", ":"),), None),

        # A line-start definition marker protects the candidate term's lines.
        # A colon glued to a word is ordinary prose.
        ("definition marker preserves the whole paragraph", "Term\n: definition text",
         (":",), ((":", ":"),), "definition list"),
        ("colon glued to a word is not a marker", "alpha :beta gamma",
         (":",), ((":", ":"),), None),
    )

    def test_cases(self):
        for name, text, tokens, inline, want in self.CASES:
            with self.subTest(name):
                self.assertEqual(verdict(doc(text, tokens=tokens, inline=inline)), want)

    def test_a_paragraph_with_a_non_continuation_sibling_is_refused(self):
        d = doc("alpha beta")
        paragraph(d)["children"].append(
            {"type": "other", "start": 10, "end": 10, "text": ""}
        )
        self.assertEqual(verdict(d), "paragraph shape")

    def test_a_missing_secondary_record_is_a_producer_bug_not_a_dirty_parse(self):
        """A2.0 made the outcome table total, so absence means something."""
        self.assertEqual(
            verdict(doc("alpha beta", secondary=False)), "no inline parse"
        )

    def test_a_dirty_secondary_record_refuses_that_paragraph_only(self):
        d = doc("alpha beta")
        d["secondary"][0]["outcome"] = "dirty"
        del d["secondary"][0]["root"]
        self.assertEqual(verdict(d), "dirty inline parse")

    def test_a_record_for_another_host_kind_does_not_answer_for_inline(self):
        d = doc("alpha beta")
        d["secondary"][0]["within"] = "fenced_code_block"
        self.assertEqual(verdict(d), "no inline parse")


class Definitions(unittest.TestCase):
    """The bare-`:` clause of `_ACQUIRES` and what it must not reach.

    `BILATERAL` holds the cases that fire. These are the neighbours that must
    not: a colon is common in prose, and a clause that matched `:beta` or
    `10:30` would cost every such paragraph its wrap points for nothing.
    """

    def test_a_colon_inside_a_word_still_wraps_on_both_sides(self):
        for text, want in (
            ("alpha :beta gamma", ["alpha", ":beta", "gamma"]),
            ("alpha beta: gamma", ["alpha", "beta:", "gamma"]),
            ("alpha 10:30 gamma", ["alpha", "10:30", "gamma"]),
        ):
            with self.subTest(text):
                d = doc(text, inline=())
                self.assertIsNone(verdict(d))
                self.assertEqual(atom_texts(d), want)

    def test_a_term_with_one_word_still_stays_verbatim(self):
        self.assertEqual(verdict(doc("Term\n: definition")), "definition list")


class FenceAndDelimiterRow(unittest.TestCase):
    """The two hazards gap protection cannot repair, and their discriminators.

    Both were found during A2.1 rather than derived: the delimiter row by
    running the refusal fixture under the new predicate, the fence opener by
    `probe_prose.py`'s phase A on a real corpus file. Each gets a case that
    fires and a neighbouring case that must not, because a rule that refuses
    everything would pass a one-sided test.
    """

    def test_a_delimiter_row_is_only_terminal_when_it_is_the_last_atom(self):
        last = doc("alpha beta gamma\n:-", inline=())
        self.assertEqual(verdict(last), "delimiter row")
        middle = doc("alpha :- beta gamma", inline=())
        self.assertIsNone(verdict(middle))
        self.assertEqual(
            atom_texts(middle), ["alpha :- beta", "gamma"]
        )

    def test_a_trailing_word_that_merely_starts_with_a_dash_is_not_a_row(self):
        """The discriminating case: `-beta` is not a delimiter row spelling."""
        d = doc("alpha beta gamma\n-beta", inline=())
        self.assertIsNone(verdict(d))

    def test_the_fence_rule_reaches_a_line_start_only_reflow_creates(self):
        """The live shape, and the reason a reparse of the *source* is blind.

        The source line is ``` ```` fence in `x` ```, which is not a fence
        because its info string holds a backtick. Nothing about the source says
        this paragraph is dangerous; only the truncated output does.
        """
        text = "a ```` ```json\n```` fence in `x` y"
        d = doc(text, inline=(("code_span", "```` ```json\n````"),
                              ("code_span", "`x`")))
        self.assertEqual(verdict(d), "fence opener")

    def test_a_fence_opener_after_a_breakable_gap_cannot_arise(self):
        """`_fence_hazard` skips that position; `_ACQUIRES` is why it may.

        If this ever stops holding, the skip in `_fence_hazard` is unsound, so
        the assertion is on the mechanism rather than on the verdict.
        """
        self.assertTrue(prose._ACQUIRES.match("```json"))
        self.assertTrue(prose._ACQUIRES.match("~~~json"))


class ProtectedWhole(unittest.TestCase):
    """An admitted construct never has a gap inside it made breakable."""

    def test_a_space_inside_a_code_span_is_not_a_gap(self):
        d = doc("alpha `co de` beta", tokens=("`", "`"),
                inline=(("code_span", "`co de`"),))
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha", "`co de`", "beta"])

    def test_a_newline_inside_a_code_span_is_not_a_gap(self):
        d = doc("alpha `co\nde` beta", tokens=("`", "`"),
                inline=(("code_span", "`co\nde`"),))
        self.assertEqual(atom_texts(d), ["alpha", "`co\nde`", "beta"])

    def test_a_double_space_inside_a_code_span_is_not_a_whitespace_run(self):
        """Outside a construct it would be; inside, it never becomes a gap."""
        d = doc("alpha `co  de` beta", tokens=("`", "`"),
                inline=(("code_span", "`co  de`"),))
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha", "`co  de`", "beta"])

    def test_a_link_with_spaces_stays_one_atom(self):
        d = doc("see [text here](http://x.com/a) ok",
                inline=(("inline_link", "[text here](http://x.com/a)"),))
        self.assertEqual(
            atom_texts(d), ["see", "[text here](http://x.com/a)", "ok"]
        )

    def test_a_character_the_whitelist_refuses_is_fine_inside_a_construct(self):
        """`~` and `*` refuse outside; inside one atom they are just bytes."""
        d = doc("alpha `a~b*c` beta", tokens=("`", "`"),
                inline=(("code_span", "`a~b*c`"),))
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha", "`a~b*c`", "beta"])

    def test_the_same_character_outside_a_construct_still_refuses(self):
        """The discriminating case for the one above: only position differs."""
        d = doc("alpha a~b*c beta", inline=())
        self.assertEqual(verdict(d), "byte")


class EmphasisDelimiters(unittest.TestCase):
    """Delimiters stay adjacent to content while interior gaps stay layout."""

    def test_emphasis_is_not_protected_whole(self):
        d = doc(
            "alpha *beta gamma delta* omega",
            inline=(("emphasis", "*beta gamma delta*"),),
        )
        self.assertIsNone(verdict(d))
        self.assertEqual(
            atom_texts(d), ["alpha", "*beta", "gamma", "delta*", "omega"]
        )

    def test_underscore_delimiters_have_the_same_shape(self):
        d = doc(
            "alpha _beta gamma delta_ omega",
            inline=(("emphasis", "_beta gamma delta_"),),
        )
        self.assertEqual(
            atom_texts(d), ["alpha", "_beta", "gamma", "delta_", "omega"]
        )

    def test_strong_delimiter_runs_stay_with_their_adjacent_words(self):
        d = doc(
            "alpha **beta gamma delta** omega",
            inline=(("strong_emphasis", "**beta gamma delta**"),),
        )
        self.assertEqual(
            atom_texts(d), ["alpha", "**beta", "gamma", "delta**", "omega"]
        )

    def test_an_unpaired_delimiter_still_refuses(self):
        d = doc("alpha beta * gamma delta", inline=(("*", "*"),))
        self.assertEqual(verdict(d), "inline construct")

    def test_a_malformed_emphasis_node_does_not_gain_admission(self):
        d = doc("alpha *beta gamma* delta", inline=(("emphasis", "*beta gamma*"),))
        d["secondary"][0]["root"]["children"][0]["children"].pop()
        self.assertEqual(verdict(d), "inline construct")


# The block-safety cases the design was derived from. Each names the source,
# and the atoms `partition` must emit -- which is the whole claim, since an
# atom is emitted verbatim and only a *gap* can become a line break.
#
# `W` is over-width at 80 so that `fill` is forced to break the separator
# after the first item; that is the mechanism the counterexample turns on.
W = "x" * 88
CODE = f"`{W}`"
LINK = f"[{W}](http://x.com/a)"

BILATERAL = (
    # 1. A hazardous FIRST atom has no predecessor and fails on its own:
    #    `---` and an over-width word format as a thematic break plus a
    #    paragraph. The right-gap half of the rule repairs it.
    ("first atom, three atoms", f"--- {W} beta", (),
     [f"--- {W}", "beta"]),
    ("first atom, nothing left to break", f"--- {W}", (),
     "single atom"),

    # 2. An over-width protected code span, a source newline, and `--`.
    #    Predecessor-only binding yields "`x...x`\n--" + " " + "beta", whose
    #    first physical line is over width, so `fill` breaks the following
    #    separator, isolates `--` and completes a setext h2.
    ("over-width code span then newline and --",
     f"{CODE}\n-- beta gamma", (("code_span", CODE),),
     [f"{CODE}\n-- beta", "gamma"]),

    # 3. The same with a protected link and `:-`.
    ("over-width link then newline and :-",
     f"{LINK}\n:- beta gamma", (("inline_link", LINK),),
     [f"{LINK}\n:- beta", "gamma"]),

    # 4. Both spellings, not just one.
    ("over-width code span then newline and -:",
     f"{CODE}\n-: beta gamma", (("code_span", CODE),),
     [f"{CODE}\n-: beta", "gamma"]),
    ("over-width link then newline and -:",
     f"{LINK}\n-: beta gamma", (("inline_link", LINK),),
     [f"{LINK}\n-: beta", "gamma"]),

    # 5. Adjacent hazards cascade into ONE connected component. Pairwise
    #    merging would produce {alpha,--} and {--,:-} with no definition of
    #    what they mean together; removing from one gap set unions them.
    ("adjacent hazards cascade", "alpha -- :- beta gamma", (),
     ["alpha -- :- beta", "gamma"]),
    ("three adjacent hazards cascade", "alpha -- :- -: beta gamma", (),
     ["alpha -- :- -: beta", "gamma"]),

    # 6. A mid-line ` : ` binds to its neighbours, so reflow cannot break
    #    before it and make the line above a term. The rest still wraps.
    ("mid-line colon binds to its neighbours", "alpha beta : gamma delta", (),
     ["alpha", "beta : gamma", "delta"]),
)


def bilateral_case(name, text, inline, want):
    """Drive the real predicate and the real partition for one case.

    A free function, not a method, so `MutationControl` can re-run the exact
    same assertions against a mutated product rather than a restatement of
    them.
    """
    d = doc(text, inline=inline)
    got = verdict(d)
    if want == "single atom":
        if got != "single atom":
            raise AssertionError(f"{name}: expected refusal, got {got!r}")
        return
    if got is not None:
        raise AssertionError(f"{name}: expected eligible, refused {got!r}")
    atoms = atom_texts(d)
    if atoms != want:
        raise AssertionError(f"{name}: atoms {atoms!r} != {want!r}")


class BilateralProtection(unittest.TestCase):
    """Both gaps around a hazardous atom, not just the preceding one."""

    def test_cases(self):
        for name, text, inline, want in BILATERAL:
            with self.subTest(name):
                bilateral_case(name, text, inline, want)

    def test_a_hazardous_atom_is_never_alone_on_a_line(self):
        """The property behind every case above, stated directly.

        An atom is emitted verbatim, so the only way a marker reaches a line
        start with nothing after it is a breakable gap on each side of it.
        """
        for name, text, inline, want in BILATERAL:
            if want == "single atom":
                continue
            with self.subTest(name):
                for atom in atom_texts(doc(text, inline=inline)):
                    for line in atom.split("\n"):
                        if prose._ACQUIRES.match(line):
                            self.assertNotEqual(
                                line.strip(), line.split(" ")[0],
                                f"{name}: {line!r} is a bare marker line",
                            )


class MutationControl(unittest.TestCase):
    """Restore predecessor-only protection; cases 2-5 must fail.

    Without this the suite cannot tell bilateral protection from a no-op: every
    assertion above would still pass if `_block_safe` dropped only the *left*
    gap, for any case whose hazard happens to sit mid-paragraph.

    It replaces the **product** function and re-runs the **real** assertions,
    rather than re-deriving what the answer ought to be. And it names which
    cases must fail, so a control that starts accepting any failure -- or that
    stops reaching the cases at all -- fails here itself.
    """

    # Every case in `BILATERAL` discriminates, which is what makes the table a
    # regression suite rather than a collection. Named individually rather than
    # derived from `BILATERAL`, so a case added without a thought about whether
    # it discriminates fails here instead of being absorbed silently.
    # Name -> the fragment its failure message must contain. Pinning the
    # message, not just the fact of an `AssertionError`, is the standing check
    # "a positive control must fail for the reason it names" applied literally:
    # a case that started failing because the fixture stopped building, or
    # because the verdict changed rather than the partition, would otherwise
    # still be counted as the control working.
    MUST_FAIL = {
        "over-width code span then newline and --": "atoms",
        "over-width link then newline and :-": "atoms",
        "over-width code span then newline and -:": "atoms",
        "over-width link then newline and -:": "atoms",
        "adjacent hazards cascade": "atoms",
        "three adjacent hazards cascade": "atoms",
        "first atom, three atoms": "atoms",
        "mid-line colon binds to its neighbours": "atoms",
        # This one fails differently, and the difference is the point:
        # predecessor-only binding has no left gap to drop for atom 0, so `---`
        # keeps a breakable gap after it, the paragraph stops being a single
        # atom, and the verdict changes rather than the partition.
        "first atom, nothing left to break": "expected refusal",
    }

    @staticmethod
    def _left_only(start, end, source, candidates, continuations):
        """The design that was wrong: bind a hazard to its predecessor only."""
        drop = set()
        edges = [start, *[gap_end for _, gap_end in candidates]]
        stops = [*[gap_start for gap_start, _ in candidates], end]
        for index, (first, last) in enumerate(zip(edges, stops)):
            if not prose._hazardous(
                prose._logical_text(source, first, last, continuations)
            ):
                continue
            if index > 0:
                drop.add(candidates[index - 1])
        return [gap for gap in candidates if gap not in drop]

    def test_left_only_protection_fails_the_cases_it_should(self):
        real = prose._block_safe
        failed = {}
        prose._block_safe = self._left_only
        try:
            for name, text, inline, want in BILATERAL:
                try:
                    bilateral_case(name, text, inline, want)
                except AssertionError as why:
                    failed[name] = str(why)
        finally:
            prose._block_safe = real
        self.assertEqual(
            set(failed), set(self.MUST_FAIL),
            "predecessor-only protection must fail exactly the cases "
            "bilateral protection exists for",
        )
        for name, fragment in self.MUST_FAIL.items():
            with self.subTest(name):
                self.assertIn(
                    fragment, failed[name],
                    f"{name} failed, but not for the reason the control names",
                )

    def test_the_real_implementation_passes_all_of_them(self):
        """The other half of the control: the mutation was what failed."""
        for name, text, inline, want in BILATERAL:
            bilateral_case(name, text, inline, want)


class Partition(unittest.TestCase):
    def covers(self, node, source: bytes):
        """The invariant `source_partitions` enforces at format time."""
        at = node["start"]
        for child in node["children"]:
            self.assertEqual(child["start"], at, "abutting")
            self.assertLess(child["start"], child["end"], "non-empty")
            at = child["end"]
        self.assertEqual(at, node["end"], "total")

    def test_atoms_and_gaps_alternate_and_cover_the_range(self):
        out = prose.project(doc("alpha beta\ngamma"))
        run = paragraph(out)["children"][0]
        self.assertEqual(run["type"], prose.RUN)
        kinds = [child["type"] for child in run["children"]]
        self.assertEqual(
            kinds, [prose.ATOM, prose.GAP, prose.ATOM, prose.GAP, prose.ATOM]
        )
        self.covers(run, out["source"].encode())

    def test_a_coalesced_run_still_covers_its_range(self):
        """The invariant has to hold for the wider atoms too, not just A1's."""
        d = doc("alpha -- :- beta gamma")
        out = prose.project(d)
        self.covers(paragraph(out)["children"][0], out["source"].encode())

    def test_a_gap_keeps_the_byte_it_replaced(self):
        out = prose.project(doc("alpha beta\ngamma"))
        gaps = [
            child
            for child in paragraph(out)["children"][0]["children"]
            if child["type"] == prose.GAP
        ]
        self.assertEqual([gap["text"] for gap in gaps], [" ", "\n"])

    def test_an_atom_is_a_source_partition(self):
        """An atom can own continuation syntax without becoming breakable."""
        atom = prose.project(doc("alpha beta"))["root"]["children"][0][
            "children"
        ][0]["children"][0]
        self.assertEqual(
            atom,
            {
                "type": prose.ATOM,
                "start": 0,
                "end": 5,
                "children": [
                    {"type": prose.SEGMENT, "start": 0, "end": 5, "text": "alpha"}
                ],
            },
        )

    def test_an_atom_text_is_exactly_its_source_range(self):
        """`eval.rs:1148` refuses a leaf whose text disagrees with the source,
        so a coalesced atom's bytes are provably its source bytes."""
        d = doc("alpha -- :- beta gamma")
        out = prose.project(d)
        source = out["source"].encode()
        for atom in paragraph(out)["children"][0]["children"][::2]:
            self.covers(atom, source)
            for child in atom["children"]:
                self.assertEqual(
                    child["text"], source[child["start"] : child["end"]].decode()
                )

    def test_offsets_are_absolute_not_paragraph_relative(self):
        out = prose.project(doc("alpha beta", base=17))
        run = paragraph(out)["children"][0]
        self.assertEqual((run["start"], run["end"]), (17, 27))
        self.assertEqual(run["children"][0]["start"], 17)


class NonAsciiAtoms(unittest.TestCase):
    r"""A2.3: non-ASCII is atom content; the gaps stay ASCII space and newline.

    Each case is the one a plausible-but-wrong walk would get wrong: a
    character-index walk puts the gap after `é` on the wrong byte; treating
    Zs/Cf/Zl as gaps splits a no-break; Unicode `\d` coalesces `١.`.
    """

    def test_a_gap_after_a_multibyte_character_is_at_its_byte_offset(self):
        d = doc("é beta gamma")
        self.assertIsNone(verdict(d))
        gap = next(
            child
            for child in paragraph(prose.project(d))["children"][0]["children"]
            if child["type"] == prose.GAP
        )
        self.assertEqual(gap["start"], len("é".encode("utf-8")))
        self.assertEqual(gap["text"], " ")
        self.assertEqual(atom_texts(d), ["é", "beta", "gamma"])

    def test_nbsp_is_content_not_a_gap(self):
        d = doc("alpha beta\u00a0gamma delta")
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha", "beta\u00a0gamma", "delta"])

    def test_a_line_separator_is_not_a_markdown_line_ending(self):
        d = doc("alpha\u2028beta gamma delta")
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha\u2028beta", "gamma", "delta"])

    def test_zwsp_is_not_a_gap(self):
        d = doc("alpha\u200bbeta gamma delta")
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha\u200bbeta", "gamma", "delta"])

    def test_a_combining_mark_stays_on_its_base(self):
        d = doc("alpha cafe\u0301 beta gamma")
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha", "cafe\u0301", "beta", "gamma"])

    def test_arabic_indic_digits_do_not_acquire_a_list(self):
        r"""Python `\d` matches `١`; the pinned grammar does not. Coalescing
        here would be the producer split A2.3 makes live."""
        d = doc("alpha ١. beta gamma")
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha", "١.", "beta", "gamma"])
        self.assertIsNone(prose._ACQUIRES.match("١."))
        self.assertIsNotNone(prose._ACQUIRES.match("1."))

    def test_a_fullwidth_asterisk_is_not_a_list_marker(self):
        d = doc("alpha ＊ beta gamma delta")
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha", "＊", "beta", "gamma", "delta"])

    def test_a_non_bmp_scalar_is_one_atom(self):
        d = doc("alpha 𝄞 beta gamma")
        self.assertIsNone(verdict(d))
        self.assertEqual(atom_texts(d), ["alpha", "𝄞", "beta", "gamma"])


class Project(unittest.TestCase):
    def test_an_ineligible_paragraph_keeps_its_inline_child(self):
        out = prose.project(doc("alpha"))
        self.assertEqual(paragraph(out)["children"][0]["type"], "inline")

    def test_the_input_document_is_not_mutated(self):
        """The syntax tree has to survive for highlighting; see `project`."""
        d = doc("alpha beta")
        before = json.dumps(d, sort_keys=True)
        out = prose.project(d)
        self.assertEqual(json.dumps(d, sort_keys=True), before)
        self.assertEqual(paragraph(out)["children"][0]["type"], prose.RUN)

    def test_a_paragraph_inside_a_block_quote_is_offered(self):
        d = doc("alpha beta")
        para = paragraph(d)
        d["root"]["children"] = [
            {"type": "block_quote", "start": para["start"], "end": para["end"],
             "children": [para]}
        ]
        out = prose.project(d)
        self.assertEqual(
            out["root"]["children"][0]["children"][0]["children"][0]["type"],
            prose.RUN,
        )

    def test_an_injected_region_is_never_offered(self):
        """A guest language owns its own subtree; markdown's policy stops here."""
        d = doc("alpha beta")
        para = paragraph(d)
        d["root"]["children"] = [
            {"type": "fence", "start": para["start"], "end": para["end"],
             "language": "markdown", "children": [para]}
        ]
        out = prose.project(d)
        self.assertEqual(
            out["root"]["children"][0]["children"][0]["children"][0]["type"],
            "inline",
        )

    def test_the_field_of_the_replaced_inline_survives(self):
        d = doc("alpha beta")
        paragraph(d)["children"][0]["field"] = "body"
        self.assertEqual(
            paragraph(prose.project(d))["children"][0]["field"], "body"
        )

    def test_refusal_and_project_cannot_disagree(self):
        """Both route through `analyse`; this is the property that buys."""
        for name, text, tokens, inline, want in Refusal.CASES:
            with self.subTest(name):
                d = doc(text, tokens=tokens, inline=inline)
                children = paragraph(prose.project(d)).get("children", [])
                projected = children[0]["type"] if children else None
                self.assertEqual(
                    projected == prose.RUN, verdict(d) is None, name
                )


class FrozenSelector(unittest.TestCase):
    """`prose.legacy_inline_token` is a frozen A1 predicate.

    It replaced `prose.refusal(...) == "inline token"`, which A2.1 retires, and
    the probe's pinned 2,553 is read through it. A total is weak evidence for a
    selector -- two different selections can have the same size -- so the
    behaviour is pinned directly here, and the probe additionally pins a digest
    of the selected ranges rather than only their count.
    """

    def setUp(self):
        self.holds = prose.legacy_inline_token

    def shape(self, kinds):
        node = {"type": "inline", "start": 0, "end": 10}
        if kinds is not None:
            node["children"] = [
                {"type": kind, "start": i, "end": i + 1}
                for i, kind in enumerate(kinds)
            ]
        return {"type": "paragraph", "start": 0, "end": 10, "children": [node]}

    def test_the_old_condition_character_for_character(self):
        cases = (
            ("no children at all", None, False),
            ("only safe punctuation", (",", ";", "."), False),
            ("one child outside the set", ("`",), True),
            ("safe punctuation and one outside", (",", "*"), True),
            ("a named child", ("emphasis",), True),
            ("empty child list", (), False),
        )
        for name, kinds, want in cases:
            with self.subTest(name):
                self.assertEqual(self.holds(self.shape(kinds)), want)

    def test_a_paragraph_that_is_not_one_inline_child_is_not_selected(self):
        self.assertFalse(self.holds({"type": "paragraph", "children": []}))
        self.assertFalse(self.holds({
            "type": "paragraph",
            "children": [{"type": "inline", "start": 0, "end": 1},
                         {"type": "inline", "start": 1, "end": 2}],
        }))

    def test_it_does_not_consult_the_a21_predicate(self):
        """The whole point of freezing it: A2.2 must not move this count."""
        import ast
        source = Path(__file__).resolve().parent / "prose.py"
        tree = ast.parse(source.read_text())
        found = next(
            node for node in tree.body
            if isinstance(node, ast.FunctionDef)
            and node.name == "legacy_inline_token"
        )
        # The docstring names the predicate it was decoupled *from*, so match
        # on calls in the parsed body rather than on the source text.
        called = {
            node.func.id
            for node in ast.walk(found)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
        }
        self.assertNotIn("refusal", called)
        self.assertNotIn("analyse", called)
        self.assertEqual(called, {"any", "len"})


class Mirror(unittest.TestCase):
    """`prose.mjs` is a mirror, and a mirror can be checked without Node."""

    def setUp(self):
        self.js = (
            Path(__file__).resolve().parents[2] / "lang-js" / "src" / "prose.mjs"
        ).read_text()

    def test_the_construct_set_matches(self):
        found = re.search(r"CONSTRUCTS = new Set\(\[(.*?)\]\)", self.js, re.S)
        self.assertIsNotNone(found, "CONSTRUCTS not found in prose.mjs")
        self.assertEqual(
            set(re.findall(r'"([^"]+)"', found.group(1))), set(prose.CONSTRUCTS)
        )

    def test_the_emphasis_set_matches(self):
        found = re.search(r"EMPHASIS = new Set\(\[(.*?)\]\)", self.js, re.S)
        self.assertIsNotNone(found, "EMPHASIS not found in prose.mjs")
        self.assertEqual(
            set(re.findall(r'"([^"]+)"', found.group(1))), set(prose.EMPHASIS)
        )

    def test_every_refusal_reason_is_spelled_in_both(self):
        """Refusal text is part of the contract; `contains` has hidden a live
        parity split here before. See REVIEW.md, 2026-09-12."""
        reasons = {
            want
            for _, _, _, _, want in Refusal.CASES
            if want is not None
        } | {"no inline parse", "dirty inline parse", "paragraph shape"}
        for reason in sorted(reasons):
            with self.subTest(reason):
                self.assertIn(f'"{reason}"', self.js)


class Package(unittest.TestCase):
    """The shipped package that consumes this projection."""

    def setUp(self):
        root = Path(__file__).resolve().parent.parent
        self.out = json.loads((root / "packages" / "markdown.json").read_text())

    def test_the_shipped_package_opts_in(self):
        self.assertEqual(self.out["format"], "et-doc-rules/3")
        self.assertEqual(
            self.out["source_partitions"],
            [prose.RUN, prose.ATOM, prose.CONTAINER_INLINE],
        )

    def test_partitions_and_whitespace_nodes_stay_disjoint(self):
        """Both runtimes refuse a package whose two lists overlap."""
        self.assertEqual(
            set(self.out["source_partitions"]) & set(self.out["whitespace_nodes"]),
            set(),
        )

    def test_the_shipped_whitespace_nodes_survive(self):
        self.assertIn("section", self.out["whitespace_nodes"])
        self.assertNotIn(prose.GAP, self.out["whitespace_nodes"])
        self.assertEqual(
            self.out["rules"][prose.RUN][2][1],
            ["discard", f"t:{prose.GAP}"],
        )

    def test_an_unprojected_paragraph_still_reaches_verbatim(self):
        branch = self.out["rules"]["paragraph"]
        self.assertEqual(branch[0], "when")
        self.assertEqual(branch[3][0], "when")
        self.assertEqual(branch[3][3], ["verbatim"])


class FormatterView(unittest.TestCase):
    """Tree production is switched by package capability, not language name."""

    def test_a_package_without_partitions_keeps_the_syntax_view(self):
        syntax = doc("alpha beta")
        self.assertIs(gen_trees.formatter_view(syntax, {}), syntax)

    def test_a_package_with_partitions_projects_a_copy(self):
        syntax = doc("alpha beta")
        formatted = gen_trees.formatter_view(
            syntax, {"source_partitions": [prose.RUN]}
        )
        self.assertIsNot(formatted, syntax)
        self.assertEqual(
            formatted["root"]["children"][0]["children"][0]["type"], prose.RUN
        )
        self.assertEqual(
            syntax["root"]["children"][0]["children"][0]["type"], "inline"
        )


if __name__ == "__main__":
    unittest.main()
