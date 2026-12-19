"""Gate 3, non-destruction: the output parses and means what the input meant.

Two layers, and the split is the whole point.

**Universal, every language, no opt-out.** The reparse must contain no `ERROR`
and no `MISSING` node, and the sequence of named extras plus manifest-declared
comment node kinds must be unchanged. Most grammars put comments in extras; the
declaration covers grammars that do not. The old JSON checker compared
`json.loads` output, which cannot see a comment at all, so dropping every
comment in a JSON file passed gate 3. That hole is closed here.

**Structural, per language.** Either the generic default below, or an override
the language's manifest names. An override is a file of its own so a builder
never edits a shared one. `check_gate3.py` requires its accepted equivalence
class to be a subset of the default's: an override may reject more, never less.

At a manifest-declared injection site, the host signature masks the opaque
content node and records a recursive signature from the guest manifest and
parser. The host's extras walk stops at that boundary, so comments are checked
by the grammar that owns them. An unknown, unlabelled, unparseable, or
highlight-only region is recorded as exact bytes: that is the conservative
match for the verbatim path.
A highlight-only guest still parses — the highlighter needs the tree — but it
has no `gate3` module, and the formatter emits the host's bytes unchanged.

## Why the generic default is not just "the named-node tree must match"

Measured, not guessed. Black -- a correct formatter, and therefore the oracle --
**inserts parentheses when it wraps a long expression**, and the raw named-node
comparison rejects it on 7 of the 26 python corpus runs, every one of them a
`parenthesized_expression` appearing in the output that was not in the input.
This project's own contract sanctions the same move ("a balanced parenthesis pair
around one layout region when its group breaks"), so a gate that rejects it is
not strict, it is wrong.

The obvious repair -- "elide any node that is parentheses around a single child"
-- is unsound for a whole tier of the roster. In Scheme parentheses *are* the
structure: `(f)` is a list containing `f`, and eliding it would let a formatter
turn a call into a bare symbol and still pass. So paren transparency cannot be a
universal heuristic. It is declared per language, by node kind:

    transparent_wrappers = ["parenthesized_expression"]

Empty by default, which is the strict end. A language that declares nothing gets
a gate that will reject its own correct output the first time the formatter wraps
something -- loudly, at build time, with the node kind named. That is the right
failure direction: over-strict is a message, under-strict is corrupted source.

The same move sometimes *renames* a node rather than wrapping it: in Python,
parenthesising an assignment target turns `pattern_list` into `tuple_pattern`.
That is the last black case the wrapper rule does not cover, and it is declared
the same way:

    equivalent_kinds = [["pattern_list", "tuple_pattern"]]

With both declared, the generic default accepts black on 26/26 python runs.

## The fourth narrowing: prose, and why it is keyed per language

`prose_nodes` names node kinds whose text is a run of words separated by
whitespace the formatter may re-break. Inside one, an ASCII whitespace run
compares equal to any other -- except two-or-more spaces before a newline, which
is a Markdown hard break and stays one.

Measured, like the others. Prettier reflows HTML prose by inserting newlines
into `text` leaves; `corpus/src/html/prose.html` is listed `incomparable` for
exactly that, and the raw comparison rejects the reference's own correct output.
The narrowing accepts it: raw signatures differ, canonicalised signatures agree.
On markdown, `harness/probe_prose_equivalence.py` re-wrapped 186 paragraphs
across 139 files and every one of the 183 rejections was this and nothing
structural.

**The declaration carries the whole correctness argument, because the transform
cannot tell layout from content.** In a YAML literal block scalar the newlines
*are* the value, so the same canonicalisation would let a formatter collapse
`alpha\ngamma` to `alpha gamma` -- the regression `_tokens` below records from
its own first version, and the one failure this gate exists to prevent. So the
permission is per-language and empty by default, and
`harness/test_gate3_prose.py` keeps the YAML case as a live counterexample
rather than a comment.

The field names kinds in the **reparsed grammar**, not in the projection: gate 3
reparses the formatter's output text and never sees the synthetic `prose_run`
that `harness/prose.py` builds. Markdown would name `inline`, HTML `text`. No
shipped language declares one today, so all sixteen keep a byte-identical gate
and the narrowing has no reachable call site until a package opts in.

Comments are **not** reachable this way. `_extras` compares each comment's exact
text in document order, has no opt-out, and never consults this field -- so
reflowing a comment body needs a change to that layer whatever is declared here.
`manifest.parse` rejects a kind that appears in both.
Python's former `ast.dump` override agreed on all of those correct outputs, but
the adversarial arm in `check_gate3.py` then proved it weaker on quote and number
respellings. The generic default is selected; agreement on correct input was not
evidence of override strength.
"""

from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path
from typing import Any

LANG_DIR = Path(__file__).resolve().parent / "languages"
sys.path.insert(0, str(LANG_DIR.parent))
import injection  # noqa: E402
import manifest as _mf  # noqa: E402

_overrides: dict[str, Any] = {}


class Gate3Error(_mf.ManifestError):
    """Subclasses ManifestError: every way to reach it is a bad `gate3` field,
    and `manifest.cli` should report it as the one-line message it is."""


# --------------------------------------------------------------------------
# universal layer


def _reparse(text: str, parser):
    source = text.encode("utf-8")
    root = parser.parse(source).root_node
    stack = [root]
    while stack:
        n = stack.pop()
        if n.type == "ERROR" or n.is_missing:
            return None, source
        stack.extend(n.children)
    return root, source


def _extras(
    node,
    source: bytes,
    manifest,
    aliases: dict[str, _mf.Manifest],
    out: list[str],
) -> list[str]:
    """Named extras and declared comment node kinds, in document order.

    Verified on tree-sitter-python 0.25.0 and tree-sitter-json 0.24.8: `comment`
    is a named node with `is_extra` set in both. Whitespace extras are anonymous
    and never appear as nodes. Grammars whose comments are ordinary named nodes
    declare their kinds in the manifest.

    Order is compared, not just the multiset. The multiset is what the workflow
    doc specified; the ordered sequence is strictly stronger, and black passes it
    on every corpus file at both widths, so there is no reason to accept the
    weaker one. A formatter that reorders two comments has moved a comment past
    the code it documents, which is destruction by any reading.
    """
    region = injection.region_for(node, source, manifest, aliases)
    if region is not None and region.content == node:
        return out
    for child in node.children:
        if child.is_extra or child.type in manifest.comment_kinds:
            if child.is_named or child.type in manifest.comment_kinds:
                out.append(source[child.start_byte:child.end_byte].decode().strip())
        elif region is not None and child == region.content:
            # A routed guest contributes its own extras through its recursive
            # signature. An unroutable region is protected byte-for-byte.
            continue
        else:
            _extras(child, source, manifest, aliases, out)
    return out


# --------------------------------------------------------------------------
# the generic structural default


RULE = re.compile(r"^:?-+:?$")


def _layout(node, source: bytes) -> str:
    """A declared layout leaf, reduced to what it means.

    Outer whitespace goes, because a pipe table's cells are padded to a column
    width the author did not choose. A cell that is entirely a rule -- dashes,
    optionally anchored by a colon -- reduces further, to its anchors alone,
    because the ruler's *length* is that same column width drawn out and `:-`
    has to become `:-----` for the table to line up at all.

    This is the third declared narrowing of the generic default, and it is
    there for the same reason as the first two: the gate rejected the reference
    formatter's own correct output (`check_gate3.py` fails on prettier's
    padding of `corpus/src/markdown/tables.md`), and the doc above says that
    means the gate is wrong rather than strict.

    What it stops catching, stated plainly: a body cell whose content is
    `--` becoming `---`. Nothing else -- a cell's text, a ruler's colons, the
    number of cells and the number of rows are all still compared exactly.
    """
    text = source[node.start_byte:node.end_byte].decode().strip()
    if RULE.match(text):
        return f"{':' if text.startswith(':') else ''}-{':' if text.endswith(':') else ''}"
    return text


# An ASCII whitespace run inside prose. Non-ASCII whitespace is deliberately
# outside the class: a no-break space is content the author chose, not a break
# opportunity. `harness/prose.py` reaches the same answer from the other side:
# a gap there is exactly one ASCII space or one ASCII newline, so a no-break
# space is never a gap whether the paragraph is refused for containing one (as
# A2.1 and A2.2 do) or admitted with it held inside an atom (A2.3). **The two
# files must not diverge on this**, and the shared reason is the part to keep --
# not the mechanism either one happens to use to honour it.
_PROSE_GAP = re.compile(r"[ \t\n\r\f]+")
# Two or more spaces before a newline is a Markdown hard break. It survives as a
# break rather than collapsing, because flattening one joins two lines the author
# separated -- which is destruction, and is one of the controls in
# `harness/probe_prose_equivalence.py`.
_HARD_BREAK = re.compile(r" {2,}\r?\n")


def _prose(text: str) -> str:
    """`text` with every ASCII whitespace run reduced to what it *means*.

    A run becomes one space, except a run containing hard breaks, which becomes
    that many newlines. Comparing two texts through this accepts any re-wrap
    that keeps every word in order and every hard break, and rejects everything
    else -- a deleted word, a reordered one, a flattened break.

    **Only declared `prose_nodes` reach this**, and the declaration is what
    carries the correctness argument. The transform itself cannot tell layout
    from content: in a YAML literal block scalar the newlines *are* the value,
    so applying it there would let `alpha\ngamma` compare equal to
    `alpha gamma`. That is the one failure gate 3 exists to prevent, which is
    why the permission is per-language and empty by default.
    """
    out: list[str] = []
    at = 0
    for match in _PROSE_GAP.finditer(text):
        out.append(text[at:match.start()])
        run = match.group()
        hard = len(_HARD_BREAK.findall(run))
        out.append("\n" * hard if hard else " ")
        at = match.end()
    out.append(text[at:])
    return "".join(out).strip(" ")


def _logical_prose(node, source: bytes, prefix_kinds: frozenset[str]) -> str:
    """A prose node's bytes with declared container prefixes removed."""
    ranges = []

    def collect(current):
        for child in current.children:
            if child.type in prefix_kinds:
                ranges.append((child.start_byte, child.end_byte))
            else:
                collect(child)

    collect(node)
    parts = []
    at = node.start_byte
    for first, last in sorted(ranges):
        parts.append(source[at:first])
        at = last
    parts.append(source[at:node.end_byte])
    return _prose(b"".join(parts).decode())


def _tokens(node, source: bytes, ignored=()) -> str | tuple[str, ...]:
    """The spelling of a node that has no named children, with the whitespace
    *between* its tokens dropped.

    A true leaf -- no children at all -- is its own text, and that text is
    significant down to the byte: a formatter may not respell `1_000` as `1000`
    or `"x"` as `'x'`.

    A node whose children are all anonymous is different. `parameter_list` in an
    empty Go signature holds `(` and `)` and nothing else, so its source span is
    `( )` or `()` depending only on how the author spaced it -- and the space
    between two punctuation tokens is layout, which is the formatter's to
    decide. Comparing the raw span rejected gofmt's own output, and the same
    rejection reproduces on `{ }` in JSON, `[ ]` in TOML, and `( )`, `[ ]`,
    `def f( )` in Python. Every language, latent since the default was written,
    and found only because Go's stage-A corpus was the first to write an empty
    container with a space in it.

    Dropping the gap is safe because gate 3 **reparses** the output. Whitespace
    that carries meaning is whitespace that separates tokens, and deleting it
    merges them: `not in` -> `notin` reparses as one identifier and the tree
    differs. So the token boundary is protected by the reparse, and pinning the
    span on top of it buys no strictness -- only a false rejection of correct
    layout.

    **Only whitespace gaps may be dropped, and that distinction is the whole
    correctness argument.** The first version of this function returned just the
    child token texts, which silently discarded any source the grammar did not
    tokenise at all. YAML's `block_scalar` is exactly that shape: one anonymous
    `|` child, with the entire body an untokenised gap. Its signature became
    `("|",)` and `d: |\\n  hello` compared equal to `d: |\\n  goodbye` -- a
    formatter could rewrite the contents of a block scalar and gate 3 would not
    notice. That is the destructive direction, which is the one failure this
    gate exists to prevent, and it was a regression against the raw-span
    comparison it replaced.

    So a gap is dropped only when it is *entirely* whitespace. A gap holding
    anything else is content the grammar declined to tokenise, and it is kept
    verbatim -- including its own indentation, which for a block scalar is part
    of the content rather than layout. That is also why the reference reindenting
    a block scalar is unmatchable rather than merely inconvenient.
    """
    if not node.children:
        return source[node.start_byte:node.end_byte].decode()

    parts: list[str] = []
    cursor = node.start_byte
    for child in node.children:
        if child in ignored:
            continue
        gap = source[cursor:child.start_byte].decode()
        if gap.strip():
            parts.append(gap)
        parts.append(source[child.start_byte:child.end_byte].decode())
        cursor = child.end_byte
    tail = source[cursor:node.end_byte].decode()
    if tail.strip():
        parts.append(tail)
    return tuple(parts) if parts else ""


def _whitespace_node(node, source: bytes, manifest, aliases) -> bool:
    """Only declared, genuinely leaf-shaped whitespace is gap trivia.

    Prettier removes Markdown's leading empty section altogether. Comparing
    named-child counts rejected its own output on leading_sections.md. This
    declaration admits that removal without admitting loss of a meaningful
    section, a comment, anonymous syntax inside a node, or an injected region.
    It is independent of the formatter package and empty by default.
    """
    return (
        node.type in manifest.whitespace_nodes
        and not node.children
        and not node.is_extra
        and node.type not in manifest.comment_kinds
        and not source[node.start_byte:node.end_byte].strip(b" \t\n\r\f")
        and injection.region_for(node, source, manifest, aliases) is None
    )


def _significant_gap(gap: bytes, manifest) -> bool:
    """Is this untokenised source worth comparing?

    Whitespace is layout and always drops. A gap that holds nothing but
    declared `optional_tokens` drops for the same reason an anonymous
    separator child does -- a grammar may leave a separator untokenised
    (Kotlin's `;` between two top-level declarations is a gap, not a child),
    and the declaration must not depend on which of the two shapes the
    grammar happened to choose. Anything else is content the grammar declined
    to tokenise and is compared byte-for-byte.
    """
    text = gap.strip()
    if not text:
        return False
    for sep in manifest.optional_tokens:
        text = text.replace(sep.encode(), b"")
    return bool(text.strip())


def _generic(
    node,
    source: bytes,
    manifest,
    aliases: dict[str, _mf.Manifest],
    wrappers: frozenset[str],
    canon: dict[str, str],
    layout: frozenset[str] = frozenset(),
):
    while node.type in wrappers:
        inner = [c for c in node.children if c.is_named and not c.is_extra]
        if len(inner) != 1:
            break
        node = inner[0]
    kind = canon.get(node.type, node.type)
    region = injection.region_for(node, source, manifest, aliases)
    if region is not None and region.content == node:
        return ("injection_region", "")
    kids = [c for c in node.children if c.is_named and not c.is_extra]
    ignored = [
        child for child in node.children
        if not (region is not None and child == region.content)
        and _whitespace_node(child, source, manifest, aliases)
    ]
    kids = [child for child in kids if child not in ignored]
    if node.type in manifest.prose_nodes:
        # Before the `kids` test, and before `layout`, because a prose node is
        # prose whatever the grammar hangs under it. Markdown's `inline` has
        # named children once a secondary grammar has run over it, so a
        # `not kids` test alone would route a link-bearing paragraph into the
        # recurse branch and compare its gaps exactly -- which is the rejection
        # this narrowing exists to lift.
        return (
            kind,
            _logical_prose(node, source, manifest.prose_prefix_nodes),
        )
    if node.type in layout:
        # A declared layout leaf is layout whatever its children are. Checking
        # this before `kids` matters now that anonymous children are visible:
        # `pipe_table_delimiter_cell` holds anonymous `-` tokens, so a `kids`
        # test alone would route it into the recurse branch and compare the
        # ruler dashes that `_layout` exists to reduce.
        return (kind, _layout(node, source))
    if not kids:
        return (kind, _tokens(node, source, ignored))
    parts: list = []
    cursor = node.start_byte
    for child in node.children:
        gap = source[cursor:child.start_byte]
        if _significant_gap(gap, manifest):
            parts.append(gap.strip().decode())
        cursor = child.end_byte
        if child.is_extra or child in ignored:
            continue
        if region is not None and child == region.content:
            parts.append(("injection_region", ""))
        elif child.is_named:
            parts.append(
                _generic(child, source, manifest, aliases, wrappers, canon, layout)
            )
        else:
            text = source[child.start_byte:child.end_byte].decode()
            if text not in manifest.optional_tokens:
                parts.append(manifest.token_canon.get(text, text))
    tail = source[cursor:node.end_byte]
    if _significant_gap(tail, manifest):
        parts.append(tail.strip().decode())
    return (kind, tuple(parts))


def _canon_map(manifest) -> dict[str, str]:
    out: dict[str, str] = {}
    for group in manifest.equivalent_kinds:
        rep = min(group)
        for kind in group:
            out[kind] = rep
    return out


def generic_part_from_root(
    root,
    source: bytes,
    manifest,
    aliases: dict[str, _mf.Manifest] | None = None,
):
    """The generic default's structural component for an already parsed tree.

    Stronger language overrides compose with this value instead of replacing
    it. Their accepted equivalence class is therefore a subset of the default's
    by construction, including on cases no adversarial mutation happens to
    exercise.
    """
    if aliases is None:
        aliases = _mf.injection_map({manifest.name: manifest})
    return _generic(
        root,
        source,
        manifest,
        aliases,
        manifest.transparent_wrappers,
        _canon_map(manifest),
        manifest.layout_leaves,
    )


# --------------------------------------------------------------------------
# per-language overrides


def _override(name: str):
    if name in _overrides:
        return _overrides[name]
    path = LANG_DIR / f"{name}_gate3.py"
    if not path.is_file():
        raise Gate3Error(
            f'gate3 = "{name}" but there is no {path.relative_to(LANG_DIR.parent)}. '
            f'Use gate3 = "default", or add that file with a '
            f"`signature(text) -> object | None` function."
        )
    spec = importlib.util.spec_from_file_location(f"_gate3_{name}", path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    if not hasattr(mod, "signature"):
        raise Gate3Error(f"{path.name}: must define `signature(text) -> object | None`")
    _overrides[name] = mod
    return mod


# --------------------------------------------------------------------------
# the gate


def _region_signatures(
    node,
    source: bytes,
    manifest,
    aliases: dict[str, _mf.Manifest],
    parsers: dict,
    out: list[tuple],
) -> tuple:
    region = injection.region_for(node, source, manifest, aliases)
    if region is not None and region.content == node:
        out.append(_region_signature(region, aliases, parsers))
        return tuple(out)
    for child in node.children:
        if region is not None and child == region.content:
            out.append(_region_signature(region, aliases, parsers))
        else:
            _region_signatures(child, source, manifest, aliases, parsers, out)
    return tuple(out)


def _region_signature(
    region,
    aliases: dict[str, _mf.Manifest],
    parsers: dict,
) -> tuple:
    guest = region.guest
    # Before the parse. A clean highlight-only tree must not reach
    # `_signature_from_root`: `gate3` is empty, and `_override` would look
    # for `languages/_gate3.py`. Both `signature` and `generic_signature`
    # come through here.
    if guest is not None and guest.highlight_only:
        return ("verbatim", region.source)
    root = injection.parse(region, parsers)
    if root is None:
        return ("verbatim", region.source)
    assert guest is not None
    guest_text = region.source.decode("utf-8")
    guest_signature = _signature_from_root(
        guest_text,
        root,
        region.source,
        guest,
        aliases,
        parsers,
    )
    if guest_signature is None:
        return ("verbatim", region.source)
    return ("parsed", guest.name, guest_signature)


def _signature_from_root(
    text: str,
    root,
    source: bytes,
    manifest,
    aliases: dict[str, _mf.Manifest],
    parsers: dict,
    *,
    generic: bool = False,
) -> tuple | None:
    extras = tuple(_extras(root, source, manifest, aliases, []))

    if generic or manifest.gate3 == "default":
        structural = generic_part_from_root(root, source, manifest, aliases)
    else:
        structural = _override(manifest.gate3).signature(text)
        if structural is None:
            return None
    regions = _region_signatures(root, source, manifest, aliases, parsers, [])
    return (manifest.name, structural, extras, regions)


def signature(
    text: str,
    manifest,
    parser,
    manifests: dict[str, _mf.Manifest] | None = None,
    parsers: dict | None = None,
) -> tuple | None:
    """A recursive meaning-preserving signature, or None if `text` does not parse.

    `manifests` and `parsers` enable manifest-routed embedded regions. Comparing
    two signatures for equality *is* gate 3.
    """
    root, source = _reparse(text, parser)
    if root is None:
        return None
    manifests = manifests or {manifest.name: manifest}
    parsers = {**(parsers or {}), manifest.name: parser}
    aliases = _mf.injection_map(manifests)
    return _signature_from_root(text, root, source, manifest, aliases, parsers)


def generic_signature(
    text: str,
    manifest,
    parser,
    manifests: dict[str, _mf.Manifest] | None = None,
    parsers: dict | None = None,
) -> tuple | None:
    """The generic default, regardless of what the manifest selects.

    Used by `check_gate3.py` to hold the default honest against the languages
    that have a stronger checker to compare it with.
    """
    root, source = _reparse(text, parser)
    if root is None:
        return None
    manifests = manifests or {manifest.name: manifest}
    parsers = {**(parsers or {}), manifest.name: parser}
    aliases = _mf.injection_map(manifests)
    return _signature_from_root(
        text,
        root,
        source,
        manifest,
        aliases,
        parsers,
        generic=True,
    )


def describe(before: tuple | None, after: tuple | None, manifest) -> str:
    if after is None:
        return "output does not parse"
    if before is None:
        return "input does not parse"
    if before[2] != after[2]:
        lost = [c for c in before[2] if c not in after[2]]
        gained = [c for c in after[2] if c not in before[2]]
        if lost:
            return f"comments lost: {lost[:3]}"
        if gained:
            return f"comments invented: {gained[:3]}"
        return "comments reordered"
    if before[3] != after[3]:
        return _describe_regions(before[3], after[3])
    if manifest.gate3 != "default":
        mod = _override(manifest.gate3)
        if hasattr(mod, "describe"):
            return mod.describe(before[1], after[1])
        return "parse tree differs"
    return _describe_generic(before[1], after[1])


def _describe_regions(before: tuple, after: tuple) -> str:
    if len(before) != len(after):
        return f"{len(before)} embedded regions became {len(after)}"
    for i, (old, new) in enumerate(zip(before, after), 1):
        if old == new:
            continue
        if old[0] != new[0]:
            return f"embedded region {i}: {old[0]} content became {new[0]} content"
        if old[0] == "parsed":
            if old[1] != new[1]:
                return f"embedded region {i}: language {old[1]!r} became {new[1]!r}"
            return f"embedded region {i} ({old[1]}): meaning or comments differ"
        return f"embedded region {i}: verbatim bytes differ"
    return "embedded regions differ"


def _is_spelling(value) -> bool:
    """`_tokens` returns a str or a tuple of str; a node's children are a tuple
    of `(kind, ...)` pairs. Both are tuples, so the elements decide."""
    if isinstance(value, str):
        return True
    return isinstance(value, tuple) and all(isinstance(v, str) for v in value)


def _describe_generic(a, b, path: str = "root") -> str:
    if a == b:
        return "identical"
    if isinstance(a, tuple) and isinstance(b, tuple) and len(a) == 2 == len(b):
        if a[0] != b[0]:
            return f"{path}: node kind {a[0]!r} became {b[0]!r}"
        ca, cb = a[1], b[1]
        if _is_spelling(ca) or _is_spelling(cb):
            return f"{path}/{a[0]}: leaf text {ca!r:.60} became {cb!r:.60}"
        if len(ca) != len(cb):
            return (f"{path}/{a[0]}: {len(ca)} named children became {len(cb)}"
                    f" ({[c[0] for c in ca][:6]} vs {[c[0] for c in cb][:6]})")
        for i, (x, y) in enumerate(zip(ca, cb)):
            if x != y:
                return _describe_generic(x, y, f"{path}/{a[0]}[{i}]")
    return f"{path}: tree differs"
