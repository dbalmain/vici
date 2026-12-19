"""Find and parse manifest-declared embedded language regions."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

import manifest as mf

# What counts as whitespace between an info string's words: CommonMark's
# "Unicode whitespace character" (the Zs general category, plus tab/LF/FF/CR)
# rather than Python's own `str.split()`, which additionally treats
# U+001C-U+001F and U+0085 as whitespace. `ts_inject.mjs`'s `WORD_RE` mirrors
# this, because JS's `\s` differs again -- it also treats U+FEFF as
# whitespace -- so an info string holding any of those characters would route
# to a different guest in only one runtime.
_WORD_RE = re.compile("[^\t\n\f\r \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+")


@dataclass(frozen=True)
class Region:
    content: Any
    source: bytes
    guest: mf.Manifest | None
    # False: the guest parse is spliced for readers, but the formatter is to
    # reproduce the host's bytes rather than lay the region out again.
    format: bool = True


def _direct(node, kind: str):
    return next((child for child in node.children if child.type == kind), None)


def region_for(
    node,
    source: bytes,
    host: mf.Manifest,
    aliases: dict[str, mf.Manifest],
) -> Region | None:
    """Return a declared content region, routed when its info string is known."""
    site = next((site for site in host.injections if site.node == node.type), None)
    if site is None:
        return None

    content = node if site.content is None else _direct(node, site.content)
    if content is None:
        return None
    info = _direct(node, site.info) if site.info is not None else None
    words = (
        _WORD_RE.findall(source[info.start_byte : info.end_byte].decode("utf-8"))
        if info is not None
        else []
    )
    guest = aliases.get(site.guest) if site.guest is not None else None
    if guest is None and words:
        guest = aliases.get(words[0])
    # A highlight-only guest is parsed for the highlighter and kept as the
    # host's bytes. Folding that into `format` is what makes `gen_trees`
    # stamp `opaque`; the site itself stays `format = true` because the
    # same fence still lays out every other guest.
    format_region = site.format and not (
        guest is not None and guest.highlight_only
    )
    return Region(
        content,
        source[content.start_byte : content.end_byte],
        guest,
        format_region,
    )


def parse(region: Region, parsers: dict[str, Any]):
    """Return a clean guest root, or None when the region must stay verbatim."""
    if region.guest is None:
        return None
    parser = parsers.get(region.guest.name)
    if parser is None:
        return None
    root = parser.parse(region.source).root_node
    stack = [root]
    while stack:
        node = stack.pop()
        if node.type == "ERROR" or node.is_missing:
            return None
        stack.extend(node.children)
    return root
