"""The A2.3 prose projection: a paragraph's words, as a source-backed partition.

`docs/prose-projection.md` is the design. This harness view turns an
eligible markdown paragraph's `inline` node into a `prose_run` whose children
alternate source-partitioned `prose_atom` and `prose_gap` nodes, so that the
existing `fill` opcode can repack the words. In a container, one logical gap
may cover a newline plus its continuation prefix; a straddling atom instead
keeps that prefix inside its own unbreakable partition.
Nothing here parses. It rewrites the document `gen_trees.py` and `ts_doc.mjs`
already produce, exactly as `ts_inject.mjs` splices injections after conversion
rather than during -- a node's type, its children's types and its byte range are
all this needs, and none of the parser's internals are.

`harness/prose.mjs` is the mirror. The two must agree byte for byte on the same
input document; `harness/probe_prose.py` is the gate that says so.

# What A2.1 and A2.2 added to A1

A1 had no inline grammar, so it could not be told whether a `*` opened emphasis
or was a literal asterisk, and it admitted only paragraphs in which **no
character can begin an inline construct whose meaning a gap flip could change**.

A2.0 built a secondary inline CST beside the block tree. A2.1 reads it, and
that changes the shape of the answer in two places:

- **`code_span`, `inline_link`, `uri_autolink` and complete HTML comments
  are admitted, each protected whole.** The construct's whole source range
  lands inside one atom, so no gap inside it is ever layout and its interior
  bytes are emitted verbatim. A double space inside a code span is therefore not
  a "whitespace run", and a `~` inside one is not a refused byte -- neither ever
  becomes a gap. Every other named node the inline grammar produces still
  refuses the paragraph, except the emphasis shapes described below. Comments
  share the `html_tag` kind with raw tags, so only complete `<!--…-->` ranges
  qualify. Their preceding gap stays exact: a line-start comment would interrupt
  the paragraph as an HTML block. Their following gap remains layout; a comment
  ending a line opens no block.
- **Block safety moved from `refusal()` into the partition.** A1 refused a
  paragraph when any atom could open a block. A2.1 instead marks the gaps on
  **both** sides of such an atom non-breakable, so the atom cannot reach a line
  start alone. `_ACQUIRES` is still the classifier; what changed is what is done
  with its verdict.
- **A2.2 admits `emphasis` and `strong_emphasis` by descending.** Code spans
  and links remain protected whole, but only emphasis delimiter leaves are
  protected. Interior gaps remain candidates, so one fill can wrap through
  nested emphasis while every delimiter stays attached to its content-side
  atom.

Refusal did not go away: `_DELIMITER_ROW` and `_FENCE` below are the two hazards
gap protection provably cannot repair, and each carries the case that found it.

# Why the bytes outside a protected range are still a whitelist

The whitelist governs every byte **outside** a protected range, for the same
reason it governed every byte under A1: nothing out there has been parsed. It
has to be a whitelist rather than a blacklist, because an incomplete blacklist
does not merely refuse too much -- it *accepts* the case nobody thought of, and
accepting wrongly is how a formatter loses someone's text.

It is deliberately weaker than "admits no unparsed inline syntax", which this
comment once claimed and which is false: a GFM extended autolink is inline
syntax, and an eligible paragraph may hold one. It holds no space, so it lies
inside a single atom and no gap flip reaches into it. `harness/probe_prose.py`
carries that argument and the searches behind it.

# What reflow is allowed to do, and the argument for each admitted character

The only prose edit this projection enables is replacing one logical gap -- a
space or line boundary, including any owned container prefix -- with the other.
No content byte outside a gap moves,
no byte is inserted, and no atom is ever split. So the question for each
admitted character is narrow: **can flipping an adjacent gap between a space
and a newline change how this character is read?**

    ,  ;  ?      No markdown role, block or inline.
    .            Ordered-list marker only as `1.` at a line start, which
                 `_ACQUIRES` refuses. A GFM autolink literal (`www.x.com`)
                 contains no space, so it lies inside one atom and cannot be
                 split; its left flank must be whitespace, and a space and a
                 newline are both whitespace, so flipping does not change it.
    '  "         Link-title delimiters, but only inside a `(...)` destination
                 that follows a `]`. A bare `]` out here is refused, and one
                 inside an `inline_link` is inside the atom.
    !            Image marker, but only as `![`. An `image` is a named node the
                 inline grammar reports, and it refuses the paragraph.
    (  )         Link destination delimiters, but only after a `]`. Same.
    -            List marker, setext underline and thematic break, all only at
                 a line start; `_ACQUIRES` refuses a word that starts with one.
    :  /         Reference-definition and autolink punctuation. Both need a
                 `[` or an unbroken scheme inside a single atom. A leading `:`
                 also spells a GFM table delimiter row, which needs no pipe when
                 the table has one column -- see `_ACQUIRES`, which refuses it.

Everything else -- an unpaired asterisk or underscore, pipe, hash, tilde,
ampersand, backslash, plus, equals -- refuses the paragraph when it appears
outside a protected range. Grammar-confirmed emphasis delimiters are
protected leaves, not members of this whitelist. Backtick, bracket and
angle are no longer in that list at the *construct* level: they are admitted
when the inline grammar says they open a `code_span`, `inline_link`,
`uri_autolink` or a complete HTML comment, and refused when it does not.

A2.3 admits every non-ASCII scalar as atom content. The gaps stay ASCII
space and newline; nothing else is a wrap opportunity, including NBSP,
ideographic space, ZWSP, U+2028/2029, combining marks and bidi controls.
Lookalikes of markdown syntax (fullwidth `＊`, em dash, Arabic-Indic `١.`)
are not markers in the pinned grammar, so they do not refuse and they do
not fire `_ACQUIRES`. The partition cannot split a grapheme cluster unless
the source already had an ASCII gap inside it.

The argument above is reasoning, not evidence, and one character in it was
wrong: `:` also spells a GFM table delimiter row. The evidence is
`harness/probe_prose.py`, and specifically its refusal fixture -- see
`_ACQUIRES` for why a reflow-and-reparse sweep could not have found that one.
"""

from __future__ import annotations

import copy
import re

# The run, the content atom, and the layout between two atoms. Both the run and
# atom are source partitions. A gap is consumed explicitly rather than declared
# attachment whitespace, because a container gap can contain `>` syntax.
RUN = "prose_run"
ATOM = "prose_atom"
GAP = "prose_gap"
SEGMENT = "prose_segment"
CONTINUATION = "prose_continuation"
CONTAINER_INLINE = "container_inline"
BLANK = "container_blank"

# An atom is an interior source partition. The wrapper was unnecessary for
# top-level prose, but becomes load-bearing when a protected construct crosses
# a continuation: exact `prose_segment` leaves and owned continuation ranges
# must still form one fill item.

ALNUM = frozenset(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
)
SAFE_PUNCTUATION = frozenset(",;.'\"!?()-:/")
SAFE = ALNUM | SAFE_PUNCTUATION

# A gap is exactly one of these. Two spaces before a newline is a hard break and
# a blank line ends the paragraph, so a run of length two is never a gap; a tab
# or a carriage return is not one either, because its width is not this layer's
# to decide.
GAPS = (" ", "\n")

# An atom that would start a block construct if reflow moved it to a line start.
# Most of these characters are already refused by `SAFE`; `-`, `[0-9]+[.)]` and
# the GFM delimiter row are not, and they are why this check exists rather than
# being folded into the byte whitelist. `[0-9]` is ASCII digits only: CommonMark
# and the pinned grammar agree that `١.` is not an ordered-list marker, and
# Python's `\d` matches Unicode `Nd`. That split was unreachable until A2.3.
#
# `:-+:?` is a **GFM one-column table delimiter row**, and it is the one entry
# here found by a counterexample rather than by enumeration. GFM requires a pipe
# only *between* cells, so a single-column delimiter row may be written with no
# pipe at all -- `a :- b` is a paragraph, and moving `:-` onto its own line
# makes it a table with header `a` and body `b`. Confirmed against prettier
# 3.9.6 and micromark+GFM. `|` is not admitted, so the familiar `| --- |`
# spelling never arises, and `-:` and `---` are caught by the leading `-`. Only
# the colon-leading spelling slipped through, because the argument for admitting
# `:` reasoned about CommonMark inlines and reference definitions and never
# considered a GFM *block*.
#
# The general shape, worth naming because the next one will look like it: a
# **GFM-only block construct whose opener is an admitted character that is
# neither `-` nor a digit.** Tables are the only such construct today -- task
# lists and footnotes both need `[`, which is refused -- but nothing here would
# have caught a second one either.
#
# The pinned block grammar does not parse a pipeless table, so a reparse cannot
# see this class at all and `probe_prose.py`'s phase A is blind to it. The guard
# is the entry in `harness/fixtures/prose-refused.md`, not the sweep.
#
# Most of this pattern is unreachable and kept as documentation. `+ > # = | ~`
# and the two fence spellings are not admitted characters, so an atom can never
# begin with one and the `byte` check refuses the paragraph first. `*` used to
# be in the pattern too, but A2.2 makes it reachable as an emphasis delimiter:
# attachment to the following non-whitespace content is what prevents `*word`
# from becoming a list item or thematic break, and coalescing its following gap
# would wrongly prevent a wrap after the first emphasized word. Only three
# clauses can actually fire on an admitted atom: the leading `-`, the ordered
# marker, and the colon-leading delimiter row (now also the bare definition
# marker, below). Exhaustively: over every
# two-character atom the whitelist admits (5,476 of them, 5,381 admitted),
# rendered through micromark+GFM in six gap patterns at three positions,
# **exactly three change meaning** -- `--`, `-:` and `:-`, all three refused
# here. A 295,934-case sweep over delimiter-row spellings found none this
# pattern misses, and 5,329 two-atom openers found no hit at all. Those three
# searches are grok's, from the round-2 review; the fixture is what locks them
# in, since none of them runs in `test.sh`.
#
# A **bare `:`** is the second construct of that shape, and the general shape
# above is what found it. It is not GFM but the definition-list extension
# (markdown-it-deflist, PHP Markdown Extra, Pandoc, StackEdit): a line that
# starts with `:` and a space, after up to three spaces, makes the line above
# it a term. `Term\n: definition` is a CommonMark paragraph, so before this
# clause reflow joined it into `Term : definition`, which no longer parses as
# a definition, and could equally break `a : b` before the colon and make one.
# The clause is the whole atom `:` and nothing longer, because the marker needs
# whitespace after it: `:beta` and `10:30` still wrap freely. Bilateral
# protection binds a mid-line ` : ` to its neighbours. Source line-start
# markers need the term's line structure as well, so the projection keeps
# their paragraphs verbatim, including a preceding candidate term across a
# blank gap. The renderer also accepts `~`, already refused by the whitelist.
_ACQUIRES = re.compile(r"^(?:[-+>#=|~]|[0-9]+[.)]|```|~~~|:(?:-+:?)?\Z)")

# The inline constructs A2.1 admits, each **protected whole**: the construct's
# whole source range becomes part of one atom, so no gap inside it is ever
# layout and its interior bytes are emitted verbatim.
#
# `<` and `[` are deliberately **not** added to `_ACQUIRES`, though an atom may
# now begin with either. The argument is the classification itself: the only
# `[`-initial block is a link reference definition, which needs `]:` -- and a
# range the inline grammar called an `inline_link` is, by construction, not
# that. HTML also starts with `<`, including a `<!--` comment opener, but a
# `uri_autolink` is disjoint from HTML-block syntax. Checked against the pinned
# block grammar: neither link construct changes the block tree at a line start.
# Complete comments are admitted separately from other `html_tag` ranges. A
# comment opener is protected on its left only in `_block_safe`: unlike a
# setext marker, it interrupts a paragraph regardless of its trailing words.
#
# Everything else the inline grammar names -- `image`, `shortcut_link`,
# `full_reference_link`, `backslash_escape` (A2.4) -- refuses the paragraph.
# All four occur in this corpus's secondary trees, so this is live refusal and
# not a hypothetical.
CONSTRUCTS = frozenset({"code_span", "inline_link", "uri_autolink"})

_DEFINITION_MARKER = re.compile(r"(?:^|(?<=\n))[ \t]*[:~](?=[ \t\r\n]|$)")

# Emphasis is admitted by descending rather than by joining `CONSTRUCTS`.
# Its delimiter leaves are opaque bytes, while gaps in the implicit text
# between them remain candidates. That makes `*alpha beta*` two atoms --
# `*alpha` and `beta*` -- instead of one protected span or three fill items.
EMPHASIS = frozenset({"emphasis", "strong_emphasis"})
_DELIMITER_COUNTS = {"emphasis": 2, "strong_emphasis": 4}
_EMPHASIS_DELIMITER = "emphasis_delimiter"

# A **last** atom spelling a GFM one-column delimiter row refuses the whole
# paragraph. Bilateral protection cannot repair this one, and the reason is
# worth stating because it is the boundary of the whole mechanism.
#
# Protecting the gaps either side of a hazardous atom works because it keeps
# that atom's *line context* byte-identical to the source's, and the source
# parsed as a paragraph. A delimiter row does not depend on its own line. It
# turns the **preceding line** into a table header -- and the preceding line's
# content is decided by gaps further left, which are still breakable. So
# `alpha beta gamma\n:-` is a one-column table whose header is the whole first
# line, and reflowing it to `alpha beta\ngamma\n:-` is a table whose header is
# `gamma`. Bilateral protection keeps the `\n:-` and changes the header anyway.
#
# It leaks here and nowhere else because the pinned block grammar **cannot see
# it**: tree-sitter-markdown 0.5.1 does not parse a pipeless table, so this
# input arrives as an ordinary paragraph. Every construct the grammar *does*
# model is ruled out by the precondition instead -- `alpha\n---` is already a
# setext heading in the source and so is never offered as a paragraph.
#
# `-+` with no colon is included, though a bare `---` would have been a setext
# heading and never reached here. Refusing a paragraph whose last atom is all
# dashes costs almost nothing and does not depend on that argument holding.
_DELIMITER_ROW = re.compile(r"^:?-+:?\Z")

# A fence opener at a line start the output can produce. This is the second
# hazard gap protection cannot repair, and it was found by `probe_prose.py`'s
# phase A rather than by argument -- the argument was wrong.
#
# The reasoning that failed: an atom is emitted verbatim, so a line start
# *inside* one was a line start in the source too, and the source parsed as a
# paragraph; therefore the line's prefix is safe. The prefix is. The line is
# not, because **a fence opener's validity depends on the rest of its line**: a
# backtick fence's info string may not contain a backtick. Truncating a line
# can therefore turn a non-opener into an opener, which is the opposite
# direction from every other block construct.
#
# Live, in `corpus/reports/markdown/report.md`: a code span delimited by four
# backticks spans a source newline, so one atom holds
#
#     a ```` ```json\n```` fence
#
# whose second line began, in the source, ```` fence in `comments.md` -- the
# backtick in the info string is what stopped it being a fence. Reflow ends the
# line after `fence`, and it becomes one. Phase A saw 543 nodes become 592.
#
# Every other opener truncation can create -- a setext underline, a thematic
# break, a delimiter row -- needs the line to be *only* the marker, and
# bilateral protection keeps a trailing word on it. The ones that are dangerous
# *with* trailing content -- `#`, `>`, a list marker -- would have made the
# source something other than a paragraph, so they never reach here. The fence
# is the one that is neither, so it is refused rather than protected.
#
# **Leading whitespace is allowed before the run, and the bound is not three.**
# CommonMark permits a fence opener after up to three spaces, which alone would
# argue for `^ {0,3}`. Measured against the pinned grammar, four or more spaces
# corrupts too, by a different route: the same paragraph indented four spaces
# reflows into an `indented_code_block` rather than into a fence. So the refusal
# is on the **backtick or tilde run at an indented line start**, at any indent.
#
# Indentation on its own is *not* the hazard, and the discriminating case says
# so: `a ``qq\n    ww`` rr ss tt uu` has an embedded line start with four
# spaces, is admitted, and holds under all six of phase A's reflow patterns. It
# is the run that matters and not the indent, which is why this is not `^[ \t]`.
#
# Measured indent by indent through the real parser and both runtimes, widths
# 10..60: 0 was already refused; 1, 2 and 3 became `fenced_code_block`; 4, 5
# and 6 became `indented_code_block`. Found by review, not by this corpus -- no
# tracked file holds the shape, which is why phase A stayed green over it.
_FENCE = re.compile(r"^[ \t]*(?:```|~~~)")

# A paragraph inside one of these owns a per-line continuation prefix -- a `> `,
# a list indent -- that reflow would have to re-emit on every new line it
# creates. `docs/prose-projection.md` defers that to a later slice, so A1 takes
# only paragraphs that start at column zero.
CONTAINERS = frozenset({"fenced_code_block", "html_block"})


def _continuations(inline: dict, source: bytes) -> list[tuple[int, int, int]]:
    """Logical hard breaks as `(newline, prefix start, prefix end)`.

    The range remains source-backed. Only its interpretation changes: the
    newline is content/layout, while the following `block_continuation` bytes
    are syntax owned by the enclosing container.
    """
    out = []
    for child in inline.get("children", []):
        if child["type"] != "block_continuation":
            continue
        newline = child["start"] - 1
        if newline < inline["start"] or source[newline : newline + 1] != b"\n":
            # A continuation that is not attached to a source line boundary
            # cannot be removed without inventing a logical position for it.
            continue
        out.append((newline, child["start"], child["end"]))
    return out


def _logical_text(
    source: bytes, first: int, last: int, continuations: list[tuple[int, int, int]]
) -> str:
    """Source text with owned continuation prefixes removed, not the newline."""
    parts = []
    at = first
    for _, prefix_start, prefix_end in continuations:
        if prefix_end <= first or prefix_start >= last:
            continue
        parts.append(source[at:max(at, prefix_start)])
        at = max(at, prefix_end)
    parts.append(source[at:last])
    return b"".join(parts).decode("utf-8")


def legacy_inline_token(paragraph: dict) -> bool:
    """A1's retired `inline token` test, frozen. **Not part of A2.1's predicate.**

    Nothing in this module calls it and nothing should. It exists for
    `harness/probe_secondary_grammar.py`, whose audited range set is a fixed
    sample of 2,553 interesting inline ranges pinned at a fixed commit. That
    probe used to select them with `prose.refusal(...) == "inline token"`,
    which coupled a frozen sample to a predicate that moves on every rung of
    A2 -- so the sample silently re-measured itself, and at A2.1 the verdict
    ceased to exist at all.

    It lives here rather than in the probe only because the probe imports
    tree-sitter at module scope and the harness suites run under a plain
    `python3` that has none, so a test could not otherwise drive the real
    function. The dependency is on this *name*, never on A2.1's policy.

    Character for character the old condition: the paragraph shape check, then
    any `inline` child whose type is outside the safe punctuation set. Nothing
    could preempt it, because it ran first.
    """
    children = paragraph.get("children", [])
    if len(children) != 1 or children[0]["type"] != "inline":
        return False
    return any(
        child["type"] not in SAFE_PUNCTUATION
        for child in children[0].get("children", [])
    )


def secondary_index(doc: dict) -> dict[tuple[int, int], dict]:
    """`doc["secondary"]`'s inline records, keyed by the host range they cover.

    A2.0 made that table **total**: one record per matching host range, clean or
    dirty. So a missing key is a producer bug and not an ordinary dirty parse,
    and the two get different refusals below. Only `within == "inline"` records
    are indexed; a future secondary grammar over some other host node must not
    silently answer for a paragraph.
    """
    return {
        (entry["start"], entry["end"]): entry
        for entry in doc.get("secondary", [])
        if entry.get("within") == "inline"
    }


def _protected(
    inline: dict,
    record: dict | None,
    source: bytes,
    owned: list[tuple[int, int]] = [],
) -> tuple[list[tuple[int, int]] | None, str | None]:
    """Opaque construct and delimiter ranges, or the reason for refusal.

    The inline CST is the oracle A1 did not have. A1 asked the *block* grammar
    which punctuation appeared under `inline` and refused anything it could not
    name; that question is subsumed here by a grammar that actually parses the
    inline layer, so a named node is classified rather than guessed at.

    Code spans, links and complete HTML comments stop the walk and stay
    protected whole. Emphasis does the opposite: descend through it, protect
    only its delimiter leaves, and leave its implicit interior text visible to
    the ordinary gap scan. Nested emphasis and protected constructs inside
    emphasis therefore compose without a second partitioning mechanism.
    """
    if record is None:
        return None, "no inline parse"
    if record.get("outcome") != "clean":
        return None, "dirty inline parse"
    out: list[tuple[int, int]] = []

    def admit(child: dict, in_emphasis: bool = False) -> bool:
        if any(
            first <= child["start"] and child["end"] <= last
            for first, last in owned
        ):
            return True
        kind = child["type"]
        if kind in CONSTRUCTS or (
            kind == "html_tag"
            and source[child["start"] : child["end"]].startswith(b"<!--")
            and source[child["start"] : child["end"]].endswith(b"-->")
        ):
            out.append((child["start"], child["end"]))
            return True
        if kind in EMPHASIS:
            children = child.get("children", [])
            delimiters = [
                nested for nested in children
                if nested["type"] == _EMPHASIS_DELIMITER
            ]
            if len(delimiters) != _DELIMITER_COUNTS[kind]:
                return False
            return all(admit(nested, True) for nested in children)
        if in_emphasis and kind == _EMPHASIS_DELIMITER:
            out.append((child["start"], child["end"]))
            return True
        return kind in SAFE_PUNCTUATION

    for child in record["root"].get("children", []):
        if not admit(child):
            # A named node A2.2 does not admit -- `image`, `shortcut_link`,
            # `full_reference_link`, `backslash_escape` -- or an anonymous
            # token spelling a character the whitelist refuses.
            return None, "inline construct"
    return out, None


def _inside(ranges: list[tuple[int, int]], at: int) -> bool:
    return any(start <= at < end for start, end in ranges)


def _hazardous(text: str) -> bool:
    """Could this atom open a block if reflow put it at a line start?

    `_ACQUIRES` over the atom's own text, which is lexical and reads no CST --
    so the block policy needs no secondary tree even though the inline policy
    is built from one. Applied to the atom stream **before** any merging: the
    pattern is either prefix-matching (a merged atom keeps its leftmost
    constituent's prefix) or `\\Z`-anchored (merging can only stop it matching),
    so a hazard found here cannot be created by the merge it triggers. That is
    what makes one pass enough.
    """
    return _ACQUIRES.match(text) is not None


def analyse(
    paragraph: dict, source: bytes, secondary: dict[tuple[int, int], dict]
) -> tuple[str | None, list[tuple[int, int]]]:
    """The verdict for this paragraph, and its breakable gap offsets.

    One function, because `refusal()` and `project()` must not be able to
    disagree about which gaps are breakable. It is **pure** -- dicts, bytes and
    a table in, a verdict and a list of offsets out -- so a test can drive the
    real decision instead of restating it.
    """
    children = paragraph.get("children", [])
    if (
        not children
        or children[0]["type"] != "inline"
        or any(child["type"] != "block_continuation" for child in children[1:])
    ):
        return "paragraph shape", []
    inline = children[0]
    start, end = inline["start"], inline["end"]
    continuations = _continuations(inline, source)

    owned = [(prefix_start, prefix_end) for _, prefix_start, prefix_end in continuations]
    ranges, why = _protected(inline, secondary.get((start, end)), source, owned)
    if ranges is None:
        return why, []

    try:
        text = _logical_text(source, start, end, continuations)
    except UnicodeDecodeError:
        # Invalid UTF-8, not ordinary non-ASCII. Producers encode a Python
        # str, so this is unreachable on the live path; it stays so a hand
        # of raw bytes cannot be silently walked as Latin-1.
        return "non-ascii", []

    if _DEFINITION_MARKER.search(text):
        return "definition list", []

    # A leading or trailing gap byte would make `partition` emit a zero-width
    # atom, which both runtimes refuse as `source_partitions ... has a
    # zero-width child`. Refusing the paragraph turns a format-time refusal
    # into an ineligibility. Only ASCII space and newline are gaps; a
    # leading NBSP is content.
    if not text or text[0] in GAPS or text[-1] in GAPS:
        return "edge whitespace", []

    # Outside a protected range the A1 whitelist still governs *ASCII*, for
    # exactly the A1 reason: nothing out here has been parsed, so a character
    # that could open an inline construct makes the gap question unanswerable.
    # Non-ASCII is atom content: the pinned grammar's markers are ASCII, and
    # a gap flip cannot split a grapheme because the only gaps are ASCII
    # space and newline. Inside a protected range, any byte is fine -- the
    # construct is one atom and is emitted verbatim. That is also why a
    # double space inside a code span is not a "whitespace run": it never
    # becomes a gap.
    #
    # The walk is over scalars, tracking UTF-8 byte offsets. Indexing the
    # decoded string by byte offset is how a Latin-1 letter would put a gap
    # on the wrong byte and how a non-BMP scalar would disagree with JS.
    candidates: list[tuple[int, int]] = []
    prefix_ranges = [(prefix_start, prefix_end) for _, prefix_start, prefix_end in continuations]
    continuation_at = {newline: prefix_end for newline, _, prefix_end in continuations}
    byte_at = start
    absorbed_until = start
    for char in text:
        size = len(char.encode("utf-8"))
        while _inside(prefix_ranges, byte_at):
            prefix_end = next(last for first, last in prefix_ranges if first <= byte_at < last)
            byte_at = prefix_end
        if byte_at < absorbed_until:
            byte_at += size
            continue
        if not _inside(ranges, byte_at):
            if char in GAPS:
                gap_end = byte_at + size
                if char == "\n" and byte_at in continuation_at:
                    gap_end = continuation_at[byte_at]
                    while gap_end < end and source[gap_end : gap_end + 1] == b" ":
                        gap_end += 1
                    absorbed_until = gap_end
                candidates.append((byte_at, gap_end))
            elif ord(char) < 128 and char not in SAFE:
                return "byte", []
        byte_at += size

    # `partition` splits on these, so two abutting ones -- or one abutting a
    # protected range's edge in a way that leaves nothing between -- would emit
    # a zero-width atom. Check the invariant the runtime checks, rather than a
    # lexical proxy for it. The distance is in *bytes*, so an NBSP between
    # two spaces is an atom, not a whitespace run.
    if any(left[1] == right[0] for left, right in zip(candidates, candidates[1:])):
        return "whitespace run", []

    # The one hazard bilateral protection cannot repair; see `_DELIMITER_ROW`.
    if candidates and _DELIMITER_ROW.match(
        _logical_text(source, candidates[-1][1], end, continuations)
    ):
        return "delimiter row", []

    breakable = _block_safe(start, end, source, candidates, continuations)
    if _fence_hazard(start, end, source, breakable, continuations):
        return "fence opener", []
    if not breakable:
        # Every gap is protected, so the run would hold a single atom and
        # reflow to its own source. See the done-note: this is reachable in a
        # way it was not under A1, where the check was lexical.
        return "single atom", []
    return None, breakable


def _block_safe(
    start: int,
    end: int,
    source: bytes,
    candidates: list[tuple[int, int]],
    continuations: list[tuple[int, int, int]] = [],
) -> list[tuple[int, int]]:
    """`candidates`, less gaps whose removal could acquire a block.

    A complete HTML comment binds only its preceding gap: a line-start `<!--`
    interrupts a paragraph regardless of what follows `-->`. Ending its line
    after `-->` opens nothing, so its following gap may still wrap or join.
    Other block hazards need bilateral protection.

    **Bilateral, not predecessor-only, for markers whose trailing text matters.**
    Binding a hazardous atom only to the gap *before* it does
    not move the atom off a line start -- when that gap was a source newline it
    *keeps* it there -- and if the resulting item is over-width, `fill` must
    break the separator after it, isolating the marker on its own line and
    completing the construct. Measured at width 80 through both runtimes: an
    over-width code span, a source newline and `--` yields a setext h2 plus a
    paragraph where the source had one paragraph. Protecting the following gap
    too leaves the marker line its trailing word, which no setext underline or
    thematic break may have.

    A hazardous **first** atom has no preceding gap and fails on its own --
    `---` and an over-width word format as a thematic break plus a paragraph.
    The right-gap half of the same rule repairs it, so there is no first-atom
    exception: the rule is "both flanking gaps, where they exist".

    Removing gaps from one **set** is what unions the merges into connected
    components. Adjacent hazards (`alpha -- :- beta`) drop three gaps between
    them and coalesce into one atom; pairwise merging would have produced two
    overlapping pairs and no definition of what they mean together.
    """
    drop: set[tuple[int, int]] = set()
    edges = [start, *[gap_end for _, gap_end in candidates]]
    stops = [*[gap_start for gap_start, _ in candidates], end]
    for index, (first, last) in enumerate(zip(edges, stops)):
        atom = _logical_text(source, first, last, continuations)
        if atom.startswith("<!--"):
            if index > 0:
                drop.add(candidates[index - 1])
            continue
        if not _hazardous(atom):
            continue
        if index > 0:
            drop.add(candidates[index - 1])
        if index < len(candidates):
            drop.add(candidates[index])
    return [gap for gap in candidates if gap not in drop]


def _fence_hazard(
    start: int,
    end: int,
    source: bytes,
    breakable: list[tuple[int, int]],
    continuations: list[tuple[int, int, int]] = [],
) -> bool:
    """Can any line start the output produces begin a fence? See `_FENCE`.

    The line starts an output can have are exactly: the first atom's first
    line; every line inside an atom that follows an embedded newline; and an
    atom that follows a breakable gap the formatter chose to break.

    The third needs no check here, and that is worth stating rather than
    leaving as an omission. A final atom after a breakable gap begins with a
    provisional atom `_ACQUIRES` did **not** match -- if it had, `_block_safe`
    would have dropped the gap before it and the two would be one atom -- and
    ```` and `~~~` are both `_ACQUIRES` alternatives. So such an atom cannot
    begin a fence.

    The text checked is the atom-internal line, which is the **shortest** the
    output can make it. That is the conservative direction for a fence: adding
    more of the line can only introduce a backtick and stop it being one.
    """
    edges = [start, *[gap_end for _, gap_end in breakable]]
    stops = [*[gap_start for gap_start, _ in breakable], end]
    for index, (first, last) in enumerate(zip(edges, stops)):
        lines = _logical_text(source, first, last, continuations).split("\n")
        for offset, line in enumerate(lines):
            if offset == 0 and index > 0:
                continue
            if _FENCE.match(line):
                return True
    return False


def refusal(
    paragraph: dict, source: bytes, secondary: dict[tuple[int, int], dict]
) -> str | None:
    """Why this paragraph is not eligible, or `None` if it is.

    A reason rather than a bool so that a sweep can report *which* rule does the
    refusing. The counts that justify the admitted character set were read off
    this function, and a change to the set that moves them should be visible the
    same way.
    """
    return analyse(paragraph, source, secondary)[0]


def partition(
    inline: dict, source: bytes, breakable: list[tuple[int, int]]
) -> list[dict]:
    """The alternating atom/gap children covering `inline`'s whole range.

    The atoms are the maximal source spans **between the breakable gaps**, so
    every gap not proved safe stays exact text inside an atom. The polarity is
    the point: under a `protected_gaps` argument a hazard nobody classified
    would become layout by default, and under this one it stays text.

    Abutting and non-empty by construction, which is what `source_partitions`
    checks at format time. The two facts are kept separate deliberately: this
    builds the partition, the runtime proves it, and a bug here is meant to
    surface as a refusal rather than as a silent hole.
    """

    def atom(first: int, last: int) -> dict:
        children = []
        at = first
        for newline, _, prefix_end in _continuations(inline, source):
            if newline < first or prefix_end > last:
                continue
            if at < newline:
                children.append({
                    "type": SEGMENT,
                    "start": at,
                    "end": newline,
                    "text": source[at:newline].decode("utf-8"),
                })
            children.append({
                "type": CONTINUATION,
                "start": newline,
                "end": prefix_end,
                "text": source[newline:prefix_end].decode("utf-8"),
            })
            at = prefix_end
        if at < last:
            children.append({
                "type": SEGMENT,
                "start": at,
                "end": last,
                "text": source[at:last].decode("utf-8"),
            })
        return {"type": ATOM, "start": first, "end": last, "children": children}

    out: list[dict] = []
    at = inline["start"]
    for gap_start, gap_end in breakable:
        out.append(atom(at, gap_start))
        out.append(
            {
                "type": GAP,
                "start": gap_start,
                "end": gap_end,
                "text": source[gap_start:gap_end].decode("utf-8"),
            }
        )
        at = gap_end
    out.append(atom(at, inline["end"]))
    return out


def _definition_groups(children: list[dict], source: bytes) -> list[tuple[int, int]]:
    """Inclusive sibling spans whose source lines must survive reflow.

    A line-start marker can reinterpret a whole preceding paragraph. Across
    paragraphs its blank gap also matters: collapsing two blanks to one would
    create a list. Keep both paragraphs and any container prefixes between them
    in one verbatim block. A paragraph with its own term is kept on its own.
    """
    groups: list[tuple[int, int]] = []
    previous = None
    for index, child in enumerate(children):
        if child["type"] == "block_continuation":
            continue
        if child["type"] != "paragraph":
            previous = None
            continue
        parts = child.get("children", [])
        if parts and parts[0]["type"] == "inline":
            inline = parts[0]
            start, end = inline["start"], inline["end"]
            raw = source[start:end]
            if b":" in raw or b"~" in raw:
                text = _logical_text(source, start, end, _continuations(inline, source))
                marker = _DEFINITION_MARKER.search(text)
                if marker:
                    first = previous if marker.start() == 0 and previous is not None else index
                    if groups and groups[-1][1] == first:
                        first, _ = groups.pop()
                    groups.append((first, index))
        previous = index
    return groups


def reasons(doc: dict) -> list[tuple[int, str]]:
    """Every paragraph the walk reaches, in document order, with its verdict.

    `project` compares documents, which says nothing about the paragraphs it
    refused -- and it refuses about nine in ten. Two implementations that
    disagreed about *why* a paragraph is ineligible would still produce
    identical documents, so the agreement check would be vacuous exactly where
    the logic is densest. This exposes the verdict itself, so
    `probe_prose.py`'s producer comparison has something to compare on a
    document with no eligible paragraph at all.

    Document order, not the traversal order `project` happens to use, so the
    two implementations cannot agree by accident of stack discipline.
    """
    source = doc["source"].encode("utf-8")
    secondary = secondary_index(doc)
    out: list[tuple[int, str]] = []

    def walk(node: dict, definition: bool = False) -> None:
        if node["type"] in CONTAINERS or "language" in node:
            return
        if node["type"] == "paragraph":
            verdict = "definition list" if definition else refusal(node, source, secondary)
            out.append((node["start"], verdict or "eligible"))
            return
        children = node.get("children", [])
        definitions = {
            index
            for first, last in _definition_groups(children, source)
            for index in range(first, last + 1)
        }
        for index, child in enumerate(children):
            walk(child, index in definitions)

    walk(doc["root"])
    return out


def project(doc: dict) -> dict:
    """A copy of `doc` with every eligible paragraph projected. `doc` is untouched.

    A copy rather than an in-place rewrite, because the projection **replaces**
    a paragraph's `inline` child and `docs/prose-projection.md` requires the
    syntax tree to survive for highlighting and syntax-aware editing. A pass
    that mutated the shared document would, the moment it was wired into the
    browser's one `parse()`, discard exactly the inline CST A2 exists to buy.
    Returning a separate formatter view makes that impossible rather than
    merely discouraged.

    Block quotes and list items are traversed: their formatter rules own the
    prefixes represented by `block_continuation` ranges. Fences, HTML blocks
    and injected language regions remain opaque boundaries.
    """
    doc = copy.deepcopy(doc)
    source = doc["source"].encode("utf-8")
    secondary = secondary_index(doc)
    stack = [(doc["root"], False)]
    while stack:
        node, in_list_item = stack.pop()
        if node["type"] in CONTAINERS or "language" in node:
            continue
        verdict, breakable = (
            analyse(node, source, secondary)
            if node["type"] == "paragraph"
            else ("not a paragraph", [])
        )
        if node["type"] == "paragraph" and in_list_item:
            for child in node.get("children", [])[1:]:
                if (
                    child["type"] == "block_continuation"
                    and child.get("text", "").startswith(">")
                    and child["text"].rstrip() == child["text"]
                ):
                    child["type"] = BLANK
        if verdict is None:
            inline = node["children"][0]
            # Key order is `type, start, end, field, children`, the order
            # `convert()` inserts them in. Both producers write documents that
            # are compared as bytes elsewhere in the tree corpus; a projection
            # that reordered keys would be the one node shape that could not be.
            run = {"type": RUN, "start": inline["start"], "end": inline["end"]}
            if "field" in inline:
                run["field"] = inline["field"]
            run["children"] = partition(inline, source, breakable)
            node["children"] = [run, *node["children"][1:]]
            continue
        if node["type"] == "paragraph" and node.get("children"):
            inline = node["children"][0]
            owns_prefix = _continuations(inline, source) or any(
                child["type"] in {"block_continuation", BLANK}
                for child in node["children"][1:]
            )
            if inline["type"] == "inline" and owns_prefix:
                atom = partition(inline, source, [])[0]
                logical = {
                    "type": CONTAINER_INLINE,
                    "start": inline["start"],
                    "end": inline["end"],
                }
                if "field" in inline:
                    logical["field"] = inline["field"]
                logical["children"] = atom["children"]
                node["children"] = [logical, *node["children"][1:]]
                continue
        child_in_list_item = in_list_item or node["type"] == "list_item"
        children = node.get("children", [])
        for first, last in reversed(_definition_groups(children, source)):
            # A quoted list can put a blank quote line inside the paragraph
            # and the next line's prefix in a sibling token. Keep that prefix
            # with the verbatim text so the separator cannot spend the blank.
            while last + 1 < len(children) and children[last + 1]["type"] == "block_continuation":
                last += 1
            children[first : last + 1] = [{
                "type": "paragraph",
                "start": children[first]["start"],
                "end": children[last]["end"],
            }]
        stack.extend((child, child_in_list_item) for child in children)
    return doc
