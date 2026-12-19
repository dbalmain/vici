#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter==0.26.0"]
# ///
"""Hold gate 3 honest. Three checks, in increasing order of what they catch.

    ./harness/check_gate3.py [--language NAME] [--verbose]

**1. The reference formatter must pass.** Every language's reference is a
correct formatter, so whatever it does to the corpus must pass gate 3. Anything
it does that the gate rejects is a bug in the gate, not in the formatter. This
generalises the old "black is the oracle" check to every language, and reads the
committed `corpus/reference/` output so it needs nothing installed.

Files listed in the manifest's `incomparable` table skip only this assertion:
the reference is known to rewrite them in a way linearity forbids (quote
respelling, import sorting, `.5` → `0.5`). They still have to parse, still
feed the override and destruction arms, and still count for gates 0–3.

**2. An override must never be weaker than the generic default.** Agreement on
reference output is retained as a sanity check, but correct input is not an
adversarial test: every sound checker should accept it. Each reference output is
also changed by syntax-agnostic mutation families. Mutants that still parse and
that the generic default rejects form the oracle. A selected override must reject
every one too. It may reject more; it may never accept less.

The mutations replace a named leaf from another leaf of the same kind, respell
numbers and strings, swap same-kind siblings, and duplicate a subtree. Three
further families work on the *anonymous* tokens a grammar does not name --
respelling one into a lexically similar sibling from a fixed table (`+` -> `-`),
swapping one for another seen in the same slot of the same parent kind, and
dropping one. Without those three the generator shares the blind spot the
signature had until it started comparing anonymous tokens: `a + b` -> `a - b`
changed nothing anywhere, and no count moved. They are candidate generators, not
language semantics: a candidate counts only when the language parser accepts it
and the generic signature changes. The useful count is reported per language.
Zero useful mutations for a selected override is a failure, because it has
tested no adversarial input at all.

YAML has one additional positive control for the semantic newline run after a
`|+` or `>+` block scalar. It removes one kept line ending, requires the generic
signature to stay unchanged, and requires the YAML override to reject the
result specifically as a keep-chomping difference. The generic adversarial
families cannot prove this half of the composed override is live.

A sixth family reaches the untokenised *gaps* -- source between a node's
children that the grammar declined to tokenise, which is neither a named node
nor an anonymous token and so is invisible to every other family. An earlier
version of this paragraph claimed the corpus held none, measured at zero. That
measurement was wrong: the probe globbed `corpus/reference/<lang>/` and the
directory is flat, so it swept nothing and reported the empty result as a
finding. The true count is 2,219 across ten languages -- Markdown prose, the
digits of a CSS number before its named `unit`, TOML and YAML string interiors,
the body of a Rust line comment.

**3. The gate must still reject destruction.** A gate that accepts everything
passes checks 1 and 2 perfectly. So each language's reference output is mutated
in three ways a real formatter bug would produce -- a comment dropped, a named
token dropped, an anonymous token respelled -- and the gate must reject all
three. The respelling is the one a named-nodes-only signature cannot see, so it
is what stops that blind spot from being reintroduced silently. Without this,
gate 3 could rot into a no-op and every other check here would keep saying
PASS.

The injection fixture adds the adversarial shape the single-language mutations
cannot cover: valid guest-only reformatting must pass, while changed guest
meaning, guest parse failure, lost guest extras, and any change to an unroutable
verbatim region must fail. A nested Markdown-in-Markdown fence proves the check
recurses rather than special-casing one host/guest pair.

Every selected language must produce at least one destructive mutation. A zero
total means this arm tested no claim for that language and is a failure.

Run after changing anything in `gate3.py` or a `*_gate3.py` override.
"""

import argparse
import re
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate3  # noqa: E402
import manifest as mf  # noqa: E402
import package_status  # noqa: E402
from mutate import mutated  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "corpus" / "src"
REFERENCE = ROOT / "corpus" / "reference"
INJECTION = ROOT / "harness" / "fixtures" / "injection"


def cases(m: mf.Manifest):
    """(label, source_text, formatted_text, incomparable) per file per width."""
    src_dir = SRC / m.name
    if not src_dir.is_dir():
        return
    for path in sorted(p for ext in m.extensions for p in src_dir.glob(f"*{ext}")):
        source = path.read_text()
        incomparable = path.name in m.incomparable
        for width in m.widths:
            label = f"{m.name}__{path.stem}@{width}"
            ref = REFERENCE / f"{m.name}__{path.stem}@{width}.txt"
            if not ref.is_file():
                yield (label, source, None, incomparable)
                continue
            yield (label, source, ref.read_text(), incomparable)


def drop_a_comment(text: str, parser, comment_kinds: tuple[str, ...]) -> str | None:
    """Remove one comment. A formatter that did this has destroyed something."""
    root = parser.parse(text.encode()).root_node
    stack, found = [root], None
    while stack:
        n = stack.pop()
        if (n.is_extra and n.is_named) or n.type in comment_kinds:
            found = n
            break
        stack.extend(reversed(n.children))
    if found is None:
        return None
    b = text.encode()
    return (b[: found.start_byte] + b[found.end_byte :]).decode()


def drop_a_token(text: str, parser) -> str | None:
    """Remove the last named leaf. Usually an ERROR, sometimes silently valid."""
    root = parser.parse(text.encode()).root_node
    last = None
    stack = [root]
    while stack:
        n = stack.pop()
        if not n.children and n.is_named and not n.is_extra:
            last = n
        stack.extend(n.children)
    if last is None or last.start_byte == last.end_byte:
        return None
    b = text.encode()
    return (b[: last.start_byte] + b[last.end_byte :]).decode()


# Anonymous tokens that mean different things and are spelled alike. Every group
# is a pair a real formatter bug could produce and a reader would not notice --
# the point of the family is that the members are interchangeable *lexically*
# and never semantically, so a gate that accepts the swap has stopped looking at
# the token. Language-independent by construction: a group applies wherever the
# grammar happens to spell an operator that way, and simply never fires where it
# does not.
_TOKEN_GROUPS = (
    ("+", "-"),
    ("*", "/"),
    ("%", "*"),
    ("<", ">"),
    ("<=", ">="),
    ("==", "!="),
    ("===", "!=="),
    ("&&", "||"),
    ("&", "|"),
    ("and", "or"),
    ("<<", ">>"),
    ("+=", "-="),
    ("++", "--"),
    ("is", "is not"),
    ("in", "not in"),
)
_TOKEN_RESPELL: dict[str, tuple[str, ...]] = {}
for _group in _TOKEN_GROUPS:
    for _token in _group:
        _TOKEN_RESPELL[_token] = _TOKEN_RESPELL.get(_token, ()) + tuple(
            other for other in _group if other != _token
        )


def damage_a_gap(text: str, parser) -> str | None:
    """Change one byte of source the grammar declined to tokenise.

    A gap is neither a named node nor an anonymous token, so it is invisible to
    every other mutation here, and it is not a rare shape: 2,219 of them survive
    a valid parse across the committed reference corpus -- Markdown prose, the
    digits of a CSS number before its named `unit`, YAML block-scalar bodies,
    the body of a Rust line comment. `_generic` compares them; without this the
    only proof of that was reading the code.
    """
    source = text.encode()
    stack = [parser.parse(source).root_node]
    while stack:
        node = stack.pop()
        stack.extend(reversed(node.children))
        if not node.children:
            continue
        cursor = node.start_byte
        for child in list(node.children) + [None]:
            end = child.start_byte if child is not None else node.end_byte
            for offset in range(cursor, end):
                byte = source[offset : offset + 1]
                if not byte.isalnum():
                    continue
                swapped = byte.swapcase() if byte.isalpha() else b"9"
                if swapped == byte:
                    swapped = b"0" if byte == b"9" else b"9"
                changed = (
                    source[:offset] + swapped + source[offset + 1 :]
                ).decode()
                if not parser.parse(changed.encode()).root_node.has_error:
                    return changed
            if child is None:
                break
            cursor = child.end_byte
    return None


def respell_a_token(text: str, parser, manifest) -> str | None:
    """Respell one anonymous token -- `+` into `-`, `and` into `or`.

    A formatter that did this has changed what the document means while leaving
    every named node in place, which is precisely what a signature comparing
    named children only cannot see. The mutant must reparse without an error, or
    the gate would reject it for being unparseable and the check would pass
    having tested nothing.

    Tokens the manifest has declared free are skipped, both spellings of the
    pair. Declaring `,` optional or `'` equivalent to `"` is a statement that
    the gate deliberately does not compare them, so choosing one here would
    manufacture a failure out of a declaration rather than out of a defect.
    Markdown already meets a group -- it declares `|` optional, and `("&", "|")`
    is one -- so this is live, not defensive.

    The guard has a cost, and it is the reason a declaration audit cannot live
    here: an unsound declaration silently suppresses the one probe that would
    have exercised it. Proving a declaration is no wider than its evidence needs
    a check that does not consult the declaration it is testing.
    """
    source = text.encode()
    canon = manifest.token_canon
    stack = [parser.parse(source).root_node]
    while stack:
        node = stack.pop()
        stack.extend(reversed(node.children))
        if node.is_named or node.is_extra:
            continue
        old = source[node.start_byte : node.end_byte].decode()
        if old in manifest.optional_tokens:
            continue
        for replacement in _TOKEN_RESPELL.get(old, ()):
            if replacement in manifest.optional_tokens:
                continue
            if canon.get(old, old) == canon.get(replacement, replacement):
                continue
            changed = (
                source[: node.start_byte]
                + replacement.encode()
                + source[node.end_byte :]
            ).decode()
            if not parser.parse(changed.encode()).root_node.has_error:
                return changed
    return None


def yaml_keep_chomping_mutant(text: str, parser) -> str | None:
    """Remove one semantic line ending the generic signature cannot see."""
    source = text.encode()
    stack = [parser.parse(source).root_node]
    while stack:
        node = stack.pop()
        stack.extend(reversed(node.children))
        if node.type != "block_scalar" or not any(
            child.type in {"|", ">"}
            and b"+" in source[child.start_byte : child.end_byte]
            for child in node.children
        ):
            continue
        layout = re.match(rb"[ \t\r\n]*", source[node.end_byte :]).group()
        endings = list(re.finditer(rb"\r\n|\r|\n", layout))
        if not endings:
            continue
        ending = endings[-1]
        start = node.end_byte + ending.start()
        end = node.end_byte + ending.end()
        return (source[:start] + source[end:]).decode()
    return None


# --------------------------------------------------------------------------
# well-formed document mutations for the adversarial arm of check 2

_MAX_CANDIDATES_PER_FAMILY = 32
_MAX_USEFUL_PER_FAMILY_PER_CASE = 4
_NUMBER = re.compile(
    r"^[+-]?(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|"
    r"[0-9][0-9_]*(?:\.[0-9][0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?)$"
)
_INTEGER = re.compile(r"^[+-]?[0-9][0-9_]*$")
_RADIX = re.compile(r"^[+-]?0[xXoObB][0-9a-fA-F_]+$")
_QUOTES = ('"""', "'''", '"', "'", "`")

@dataclass(frozen=True)
class Mutation:
    family: str
    change: str
    text: str


def _clip(text: str, span: int = 36) -> str:
    one_line = " ".join(text.split())
    if len(one_line) > span:
        one_line = one_line[:span] + "..."
    return repr(one_line)


def _splice(source: bytes, edits: list[tuple[int, int, str]]) -> str:
    """Apply non-overlapping byte-range replacements."""
    out: list[bytes] = []
    at = 0
    for start, end, replacement in sorted(edits):
        out.append(source[at:start])
        out.append(replacement.encode())
        at = end
    out.append(source[at:])
    return b"".join(out).decode()


def _named_children(node) -> list:
    return [child for child in node.children if child.is_named and not child.is_extra]


def _number_spellings(text: str) -> list[str]:
    """Mechanically plausible spellings of the same numeric value."""
    if not _NUMBER.fullmatch(text):
        return []
    out: list[str] = []
    if "_" in text:
        out.append(text.replace("_", ""))
    if _INTEGER.fullmatch(text):
        out.extend((text + ".0", text + "e0"))
        digits = text.lstrip("+-")
        if "_" not in text and len(digits) > 3:
            sign = text[: len(text) - len(digits)]
            groups = []
            while digits:
                groups.append(digits[-3:])
                digits = digits[:-3]
            out.append(sign + "_".join(reversed(groups)))
    if _RADIX.fullmatch(text):
        try:
            out.append(str(int(text.replace("_", ""), 0)))
        except ValueError:
            pass
        out.append(text[:2] + text[2:].swapcase())
    if "." in text:
        mantissa, marker, exponent = text.partition("e")
        if not marker:
            mantissa, marker, exponent = text.partition("E")
        out.append(mantissa + "0" + marker + exponent)
    return list(dict.fromkeys(candidate for candidate in out if candidate != text))


def _string_spellings(text: str) -> list[str]:
    """Delimiter and escape changes, offered to every quote-shaped node."""
    quote = next(
        (
            delimiter
            for delimiter in _QUOTES
            if len(text) >= 2 * len(delimiter)
            and text.startswith(delimiter)
            and text.endswith(delimiter)
        ),
        None,
    )
    if quote is None:
        return []
    body = text[len(quote) : -len(quote)]
    out = []
    if "\\" not in body:
        for delimiter in _QUOTES:
            if delimiter == quote or delimiter in body:
                continue
            if "\n" in body and len(delimiter) == 1:
                continue
            out.append(delimiter + body + delimiter)
    for i, char in enumerate(body):
        if char.isascii() and char.isalnum():
            escaped = body[:i] + f"\\u{ord(char):04x}" + body[i + 1 :]
            out.append(quote + escaped + quote)
            break
    return out


def adversarial_mutations(text: str, parser):
    """Yield bounded, language-independent document mutation candidates."""
    source = text.encode()
    root = parser.parse(source).root_node
    nodes = []
    stack = [root]
    while stack:
        node = stack.pop()
        stack.extend(reversed(node.children))
        if node.is_named and not node.is_extra and node.start_byte < node.end_byte:
            nodes.append(node)

    candidates: list[Mutation] = []
    counts: Counter[str] = Counter()

    def add(family: str, change: str, changed: str) -> None:
        if changed == text or counts[family] >= _MAX_CANDIDATES_PER_FAMILY:
            return
        candidates.append(Mutation(family, change, changed))
        counts[family] += 1

    leaves_by_kind: dict[str, list] = {}
    for node in nodes:
        if not _named_children(node):
            leaves_by_kind.setdefault(node.type, []).append(node)
    for leaves in leaves_by_kind.values():
        texts = [source[node.start_byte : node.end_byte].decode() for node in leaves]
        for node, old in zip(leaves, texts):
            replacement = next((other for other in texts if other != old), None)
            if replacement is None:
                continue
            add(
                "leaf-rewrite",
                f"{node.type} {_clip(old)} -> {_clip(replacement)}",
                _splice(source, [(node.start_byte, node.end_byte, replacement)]),
            )

    # Untokenised gaps. Neither a named node nor an anonymous token, so no other
    # family here can reach one, and the signature compares them.
    for node in nodes:
        if not node.children:
            continue
        cursor = node.start_byte
        for child in list(node.children) + [None]:
            end = child.start_byte if child is not None else node.end_byte
            gap = source[cursor:end]
            stripped = gap.strip()
            # Only a single-byte ASCII position may be spliced: a gap is raw
            # source, and cutting a multi-byte character in half produces a
            # candidate that is not text at all.
            at = next(
                (
                    i
                    for i, byte in enumerate(gap)
                    if chr(byte).isalnum() and byte < 0x80
                ),
                None,
            )
            if stripped and at is not None:
                offset = cursor + at
                where = f"{node.type} gap {_clip(stripped.decode(errors='replace'))}"
                add(
                    "gap-shorten",
                    where,
                    _splice(source, [(offset, offset + 1, "")]),
                )
                add(
                    "gap-rewrite",
                    f"{where} first character",
                    _splice(
                        source,
                        [(offset, offset + 1, "Q" if gap[at] != ord("Q") else "Z")],
                    ),
                )
            if child is None:
                break
            cursor = child.end_byte

    # Anonymous tokens, by the slot they occupy under a parent kind. Grouping by
    # slot rather than by parent alone is what keeps the swaps plausible: the
    # operator of a binary expression is always the same child index, so `+` is
    # offered `-` and never the `(` of a call three kinds away.
    anonymous_by_slot: dict[tuple[str, int], list] = {}
    for node in nodes:
        for index, child in enumerate(node.children):
            if child.is_named or child.is_extra:
                continue
            if child.start_byte >= child.end_byte:
                continue
            anonymous_by_slot.setdefault((node.type, index), []).append(child)

    for (kind, index), tokens in anonymous_by_slot.items():
        spellings = [
            source[token.start_byte : token.end_byte].decode() for token in tokens
        ]
        for token, old in zip(tokens, spellings):
            span = (token.start_byte, token.end_byte)
            for replacement in _TOKEN_RESPELL.get(old, ()):
                add(
                    "token-respell",
                    f"{kind} {_clip(old)} -> {_clip(replacement)}",
                    _splice(source, [(*span, replacement)]),
                )
            other = next(
                (spelling for spelling in spellings if spelling != old), None
            )
            if other is not None:
                add(
                    "token-swap",
                    f"{kind}[{index}] {_clip(old)} -> {_clip(other)}",
                    _splice(source, [(*span, other)]),
                )
            add(
                "token-drop",
                f"{kind} drop {_clip(old)}",
                _splice(source, [(*span, "")]),
            )

    for node in nodes:
        old = source[node.start_byte : node.end_byte].decode()
        for replacement in _number_spellings(old):
            add(
                "number-respell",
                f"{_clip(old)} -> {_clip(replacement)}",
                _splice(source, [(node.start_byte, node.end_byte, replacement)]),
            )
        for replacement in _string_spellings(old):
            add(
                "string-respell",
                f"{_clip(old)} -> {_clip(replacement)}",
                _splice(source, [(node.start_byte, node.end_byte, replacement)]),
            )

        siblings = _named_children(node)
        for left, right in zip(siblings, siblings[1:]):
            if left.type != right.type or left.end_byte > right.start_byte:
                continue
            left_text = source[left.start_byte : left.end_byte].decode()
            right_text = source[right.start_byte : right.end_byte].decode()
            if left_text == right_text:
                continue
            add(
                "sibling-swap",
                f"{left.type} {_clip(left_text)} <-> {_clip(right_text)}",
                _splice(
                    source,
                    [
                        (left.start_byte, left.end_byte, right_text),
                        (right.start_byte, right.end_byte, left_text),
                    ],
                ),
            )
            gap = source[left.end_byte : right.start_byte].decode()
            add(
                "subtree-duplicate",
                f"duplicate {left.type} {_clip(left_text)}",
                _splice(source, [(right.start_byte, right.start_byte, left_text + gap)]),
            )

    yield from candidates


def _adversarial_verdict(
    mutation: Mutation,
    generic_reference,
    selected_reference,
    manifest: mf.Manifest,
    parser,
    manifests: dict[str, mf.Manifest],
    parsers: dict,
) -> tuple[bool, bool]:
    generic_changed = gate3.generic_signature(
        mutation.text, manifest, parser, manifests, parsers
    )
    useful = generic_changed is not None and generic_changed != generic_reference
    if not useful:
        return False, False
    selected_changed = gate3.signature(
        mutation.text, manifest, parser, manifests, parsers
    )
    return True, selected_changed != selected_reference


def check_injection_mutations(
    markdown, manifests, parsers, failures: list[str]
) -> int:
    """Markdown-shaped changes the host grammar cannot judge on its own."""
    source = (INJECTION / "regions.md").read_text()
    body = '{"outer":{"items":[1,2]}}'
    parser = parsers[markdown.name]
    before = gate3.signature(source, markdown, parser, manifests, parsers)
    cases = (
        (
            "legitimate guest reformat",
            body,
            '{ "outer": { "items": [1, 2] } }',
            True,
        ),
        ("non-JSON fence body", body, "TOTAL GARBAGE, NOT JSON AT ALL", False),
        ("renamed JSON key", body, '{"renamed":{"items":[1,2]}}', False),
        ("altered JSON value", body, '{"outer":{"items":[1,3]}}', False),
        ("changed no-info fence", "no language", "changed no-info body", False),
        ("changed unknown fence", "leave unknown", "changed unknown body", False),
        (
            "changed malformed guest fence",
            '{"broken": [1,}',
            '{"still-broken": [2,}',
            False,
        ),
    )
    for label, original, replacement, should_pass in cases:
        changed = mutated(source, original, replacement, 1)
        passed = (
            gate3.signature(changed, markdown, parser, manifests, parsers) == before
        )
        if passed != should_pass:
            verdict = "rejects" if should_pass else "ACCEPTS"
            failures.append(f"markdown injection: gate {verdict} {label}")

    commented = "```python\nx=1  # keep me\n```\n"
    comment_sig = gate3.signature(
        commented, markdown, parser, manifests, parsers
    )
    for label, changed, should_pass in (
        ("guest comment-preserving reformat", "```python\nx = 1 # keep me\n```\n", True),
        ("dropped guest comment", "```python\nx = 1\n```\n", False),
    ):
        passed = (
            gate3.signature(changed, markdown, parser, manifests, parsers)
            == comment_sig
        )
        if passed != should_pass:
            verdict = "rejects" if should_pass else "ACCEPTS"
            failures.append(f"markdown injection: gate {verdict} {label}")

    nested = "````markdown\n```json\n{\"a\":1}\n```\n````\n"
    nested_sig = gate3.signature(nested, markdown, parser, manifests, parsers)
    for label, replacement, should_pass in (
        ("nested guest reformat", '{ "a": 1 }', True),
        ("nested guest meaning change", '{"a":2}', False),
    ):
        changed = mutated(nested, '{"a":1}', replacement)
        passed = (
            gate3.signature(changed, markdown, parser, manifests, parsers)
            == nested_sig
        )
        if passed != should_pass:
            verdict = "rejects" if should_pass else "ACCEPTS"
            failures.append(f"markdown injection: gate {verdict} {label}")

    return len(cases) + 4


def adversarial_state(
    name: str, gate3_arm: str, pending: dict[str, str]
) -> str:
    """What the adversarial line says about a language, beside its counts.

    A function rather than two lines inside `main` so the pending branch can be
    tested: `main` runs the whole gate, and the only way to reach this branch
    through it would be to make a real language pending.

    The oracle *is* the generic default, so for a language that selects it
    there is nothing to compare and the count proves nothing. Say that rather
    than print a reassuring number: a check that reports activity while testing
    nothing is the shape of defect this arm exists to fix.

    `pending` comes from `package_status.awaiting_package`, the same answer the
    scorer uses. Labelling only a *directly* missing package here made this
    line and `score.py` disagree about a host whose guest is pending.
    """
    state = (
        f"{gate3_arm} override"
        if gate3_arm != "default"
        else "generic default -- arm inert, nothing to compare against"
    )
    if name in pending:
        state += f"; not scored ({pending[name]})"
    return state


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--language")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args()

    known = mf.load_all()
    markdown = mf.parse(INJECTION / "markdown.toml")
    bootstrapped = mf.bootstrap({**known, markdown.name: markdown})
    manifests = mf.selected(known, args.language)
    # One source of truth with the scorer. A host whose guest has no
    # package is pending too, and labelling only the directly-missing
    # case here made this line and `score.py` disagree about the same
    # language. The audit still runs either way -- gate 3 checks the
    # reference, which exists whether or not a package does.
    pending = package_status.awaiting_package(
        package_status.roster_on_disk(ROOT), manifests, known
    )
    highlight_only = {n: m for n, m in manifests.items() if m.highlight_only}
    manifests = mf.formattable(manifests)
    for name, m in sorted(highlight_only.items()):
        print(f"  {name}: highlight-only, gate 3 skipped ({m.highlight_only_reason})")
    parsers = mf.parsers(bootstrapped)
    failures: list[str] = []
    checked = disagreements = destructive = uncompared = 0
    destructive_counts: dict[str, Counter[str]] = {
        name: Counter() for name in manifests
    }
    useful_counts: dict[str, Counter[str]] = {
        name: Counter() for name in manifests
    }
    seen_mutations: dict[str, set[tuple[str, str]]] = {
        name: set() for name in manifests
    }
    keep_chomping_counts: Counter[str] = Counter()
    seen_keep_chomping: set[tuple[str, str]] = set()
    blind: dict[tuple[str, str], list] = {}

    for name, m in manifests.items():
        parser = parsers[m.name]
        overridden = m.gate3 != "default"

        for label, source, formatted, incomparable in cases(m):
            if formatted is None:
                uncompared += 1
                failures.append(
                    f"{label}: no committed reference output "
                    f"-- run harness/gen_reference.py"
                )
                continue

            # --- 1. the reference formatter must pass the gate
            before = gate3.signature(source, m, parser, bootstrapped, parsers)
            after = gate3.signature(formatted, m, parser, bootstrapped, parsers)
            checked += 1
            if before is None:
                failures.append(f"{label}: the *source* does not pass its own gate")
            elif after is None:
                failures.append(f"{label}: reference output does not parse")
            elif before != after and not incomparable:
                failures.append(f"{label}: {gate3.describe(before, after, m)}")
            elif before != after and args.verbose:
                print(f"  incomparable (reference rewrite skipped) {label}")

            # --- 2. the generic default must reach the same verdict
            if overridden:
                g_before = gate3.generic_signature(
                    source, m, parser, bootstrapped, parsers
                )
                g_after = gate3.generic_signature(
                    formatted, m, parser, bootstrapped, parsers
                )
                strong_ok = before is not None and before == after
                generic_ok = g_before is not None and g_before == g_after
                if strong_ok != generic_ok:
                    disagreements += 1
                    verdict = "accepts" if generic_ok else "rejects"
                    failures.append(
                        f"{label}: generic default {verdict} but {m.gate3} override "
                        f"does not -- "
                        + gate3.describe(g_before, g_after, _as_generic(m))
                    )
                elif args.verbose:
                    print(f"  agree ({'pass' if strong_ok else 'fail'}) {label}")

            # --- 2b. an override may narrow, but never widen, the default
            if after is not None:
                generic_reference = gate3.generic_signature(
                    formatted, m, parser, bootstrapped, parsers
                )
                per_case: Counter[str] = Counter()
                for mutation in adversarial_mutations(formatted, parser):
                    if per_case[mutation.family] >= _MAX_USEFUL_PER_FAMILY_PER_CASE:
                        continue
                    identity = (formatted, mutation.text)
                    if identity in seen_mutations[name]:
                        continue
                    useful, rejected = _adversarial_verdict(
                        mutation,
                        generic_reference,
                        after,
                        m,
                        parser,
                        bootstrapped,
                        parsers,
                    )
                    if not useful:
                        continue
                    seen_mutations[name].add(identity)
                    per_case[mutation.family] += 1
                    useful_counts[name][mutation.family] += 1
                    if overridden and not rejected:
                        entry = blind.setdefault((name, mutation.family), [0, []])
                        entry[0] += 1
                        if len(entry[1]) < 3:
                            entry[1].append(f"{label}: {mutation.change}")
                    elif args.verbose and overridden:
                        print(
                            f"  override rejects ({mutation.family}) "
                            f"{label}: {mutation.change}"
                        )

                if m.gate3 == "yaml":
                    broken = yaml_keep_chomping_mutant(formatted, parser)
                    identity = (formatted, broken) if broken is not None else None
                    if identity is not None and identity not in seen_keep_chomping:
                        seen_keep_chomping.add(identity)
                        generic_broken = gate3.generic_signature(
                            broken, m, parser, bootstrapped, parsers
                        )
                        if generic_broken != generic_reference:
                            failures.append(
                                f"{label}: keep-chomping control changed the "
                                "generic signature -- mutant NOT ISOLATED"
                            )
                        else:
                            keep_chomping_counts[name] += 1
                            strong_broken = gate3.signature(
                                broken, m, parser, bootstrapped, parsers
                            )
                            if strong_broken == after:
                                failures.append(
                                    f"{label}: gate ACCEPTS keep-chomping-only "
                                    "mutation"
                                )
                            else:
                                reason = gate3.describe(after, strong_broken, m)
                                if reason != (
                                    "keep-chomping trailing newline run differs"
                                ):
                                    failures.append(
                                        f"{label}: keep-chomping control rejected "
                                        f"for the wrong reason: {reason}"
                                    )

            # --- 3. the gate must still reject destruction
            for what, broken in (
                (
                    "a dropped comment",
                    drop_a_comment(formatted, parser, m.comment_kinds),
                ),
                ("a dropped token", drop_a_token(formatted, parser)),
                ("a respelled token", respell_a_token(formatted, parser, m)),
                ("a damaged gap", damage_a_gap(formatted, parser)),
            ):
                if broken is None or broken == formatted:
                    continue
                destructive += 1
                destructive_counts[name][what] += 1
                if (
                    gate3.signature(broken, m, parser, bootstrapped, parsers)
                    == after
                ):
                    failures.append(f"{label}: gate ACCEPTS {what}")

    injection_cases = check_injection_mutations(
        markdown, bootstrapped, parsers, failures
    )

    for name, m in manifests.items():
        destructive_for_language = destructive_counts[name]
        print(
            f"  destructive {name}: "
            f"dropped-comment={destructive_for_language['a dropped comment']}, "
            f"dropped-token={destructive_for_language['a dropped token']}, "
            f"respelled-token={destructive_for_language['a respelled token']}, "
            f"damaged-gap={destructive_for_language['a damaged gap']}"
        )
        if sum(destructive_for_language.values()) == 0:
            failures.append(
                f"{name}: ZERO destructive mutations -- gate 3 NOT TESTED"
            )
        if m.gate3 == "yaml":
            keep_count = keep_chomping_counts[name]
            print(
                f"  keep-chomping {name}: {keep_count} isolated mutation(s) checked"
            )
            if keep_count == 0:
                failures.append(
                    f"{name}: ZERO isolated keep-chomping mutations -- "
                    "yaml override NOT TESTED"
                )
        counts = useful_counts[name]
        total = sum(counts.values())
        families = ", ".join(
            f"{family}={count}" for family, count in sorted(counts.items())
        ) or "none"
        print(f"  adversarial {name}: {total} useful mutation(s) "
              f"({families}); {adversarial_state(name, m.gate3, pending)}")
        if m.gate3 != "default":
            missed = sum(
                value[0]
                for (language, _family), value in blind.items()
                if language == name
            )
            missed_families = ", ".join(
                family
                for (language, family) in sorted(blind)
                if language == name
            ) or "none found"
            print(f"    {m.gate3} override blind spots: {missed}/{total} "
                  f"useful mutation(s) accepted ({missed_families})")
            if total == 0:
                failures.append(
                    f"{name}: ZERO useful mutations -- {m.gate3} override NOT TESTED"
                )

    for (name, family), (count, examples) in sorted(blind.items()):
        override = manifests[name].gate3
        detail = "; ".join(examples)
        failures.append(
            f"{name}: {override} override ACCEPTS {count} {family} mutation(s) "
            f"the generic default rejects -- WEAKER; {detail}"
        )

    for f in failures:
        print(f"  FAIL {f}")

    adversarial = sum(sum(counts.values()) for counts in useful_counts.values())
    skipped = f"; {len(highlight_only)} highlight-only skipped" if highlight_only else ""
    print(f"\n{checked} reference outputs checked across "
          f"{len(manifests)} language(s){skipped}; "
          f"{destructive} destructive mutations rejected; "
          f"{adversarial} useful adversarial mutations checked; "
          f"{disagreements} generic/override disagreement(s); "
          f"{injection_cases} injection cases checked")
    if failures:
        print(f"{len(failures)} problem(s) -- the gate is wrong, "
              f"or the reference corpus is stale")
        return 1
    if uncompared:
        return 1
    print("gate 3 accepts valid formatting and rejects every oracle mutation")
    return 0


def _as_generic(m: mf.Manifest) -> mf.Manifest:
    """Same manifest with the override switched off, for `describe`."""
    return mf.Manifest(**{**m.__dict__, "gate3": "default"})


if __name__ == "__main__":
    mf.cli(main)
