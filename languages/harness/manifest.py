"""Language manifests: `harness/languages/<lang>.toml`.

One file per language, so onboarding a language is **adding a file** and never
editing a shared one. Fifteen languages are built in fifteen parallel worktrees;
anything they all have to edit is a merge conflict every round.

That rule has a second half people miss. The harness scripts are PEP 723
`uv run --script` files whose grammar dependencies used to live in an inline
`dependencies = [...]` block -- which is *also* a shared file, and conflicts just
as badly as a shared dict. So the scripts declare only `tree-sitter` inline and
call `bootstrap()`, which reads the manifests, notices a grammar module it cannot
import, and re-execs itself under `uv run --with <pinned requirement>`. Adding a
grammar is then a line in the new language's own manifest.

A grammar no Python package ships leaves out `grammar_module` and pins a full
commit, and `ts_grammars.compiled_language` builds its `parser.c`.

A language with no reference formatter to score against sets `highlight_only` and
`highlight_only_reason`, and omits the reference-formatter fields. The
formatter scorer, gate 3, and the reference corpus skip it. Filling those
fields with a command nobody ran is the failure that flag exists to prevent.

Not a module in a package: harness scripts are standalone `uv` scripts, so they
`sys.path.insert` this directory and import it by name.
"""

from __future__ import annotations

import importlib
import importlib.metadata
import importlib.util
import os
import re
import subprocess
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
LANG_DIR = Path(__file__).resolve().parent / "languages"

# Set on the re-exec so a grammar that fails to install reports a real error
# instead of forking forever.
_BOOTSTRAPPED = "EDITOR_TOOLS_GRAMMARS_READY"

_REQUIRED = ("name", "extensions", "grammar", "grammar_module", "reference",
             "reference_version", "widths", "reference_width", "gate3",
             "injection_aliases")
# Present only on a formatted language. A highlight-only manifest that set
# any of these would be describing a reference formatter it does not have,
# and a loader that ignored the keys would hide the typo.
_FORMATTER_FIELDS = ("reference", "reference_version", "widths", "reference_width",
                     "gate3", "gate3_requires", "incomparable", "corpus_thresholds")
_KNOWN = set(_REQUIRED) | set(_FORMATTER_FIELDS) | {
    "grammar_symbol", "highlight_only", "highlight_only_reason",
    "scanner_unported_reason",
    "transparent_wrappers", "equivalent_kinds",
    "comment_kinds", "layout_leaves", "whitespace_nodes", "optional_tokens", "equivalent_tokens",
    "prose_nodes", "prose_prefix_nodes",
    "injections",
    "secondary_grammars"}


# A grammar nobody has packaged for Python is compiled here from its pinned
# source instead. A tag can move, so only a full commit is accepted.
COMPILED_PIN = re.compile(r"[A-Za-z0-9._-]+\s*@\s*git\+[^\s@]+@[0-9a-f]{40}")


class ManifestError(Exception):
    """A manifest is malformed. Always names the file and the field."""


@dataclass(frozen=True)
class Injection:
    node: str
    info: str | None = None
    content: str | None = None
    guest: str | None = None
    # False: splice the guest parse for readers, but leave the formatter the
    # host's original bytes. See docs/injection.md, "Structure without layout".
    format: bool = True


@dataclass(frozen=True)
class SecondaryGrammar:
    """A separately loadable grammar over contiguous nodes in the host CST."""

    name: str
    grammar_symbol: str
    within: str


@dataclass(frozen=True)
class GrammarTarget:
    """One loadable grammar artifact, primary or secondary."""

    name: str
    source_language: str
    grammar_symbol: str
    within: str | None = None


@dataclass(frozen=True)
class CorpusThreshold:
    """A corpus floor narrowed by a stated property of the reference."""

    minimum_files: int | None
    reason: str


@dataclass(frozen=True)
class Manifest:
    name: str
    extensions: tuple[str, ...]
    grammar: str            # PEP 508 requirement, pin included
    grammar_module: str     # importable module name; "" compiles the pinned source
    grammar_symbol: str     # callable on that module returning the Language
    injection_aliases: tuple[str, ...]  # info-string names for this language
    injections: tuple[Injection, ...]   # host node shapes containing regions
    secondary_grammars: tuple[SecondaryGrammar, ...]  # parallel CSTs, not splices
    reference: str          # shell command, source on stdin, result on stdout
    reference_version: str  # the version string actually observed
    widths: tuple[int, ...]
    reference_width: str    # "flag" (honours {width}) | "fixed" (one output)
    gate3: str              # "default", or <name> -> languages/<name>_gate3.py
    gate3_requires: tuple[str, ...]
    transparent_wrappers: frozenset[str]
    equivalent_kinds: tuple[frozenset[str], ...]
    incomparable: dict[str, str]  # corpus filename -> why the reference rewrite is not scored
    path: Path
    comment_kinds: tuple[str, ...] = ()  # non-extra node kinds that hold comments
    layout_leaves: frozenset[str] = frozenset()  # leaf kinds whose text is layout
    whitespace_nodes: frozenset[str] = frozenset()  # whitespace-only leaves that are gaps
    # Anonymous tokens a reference may add or drop, and anonymous spellings that
    # mean the same. Both are keyed on **spelling alone**, with no parent kind,
    # slot or cardinality, and both are holes in gate 3 for that language.
    #
    # The justification first written here -- that reparsing still catches a
    # load-bearing separator, because dropping one either fails to parse or
    # changes the named tree -- is true in most positions and FALSE in general.
    # Measured counterexamples, all accepted by gate 3 today:
    #
    #     javascript/typescript  [1, 2]        vs  [1, , 2]     array hole
    #     rust                   g!(a, b)      vs  g!(a,, b)    macro arm
    #     python                 x = ",\n"     vs  x = "\n"     string content
    #
    # None is a regression: the gate accepted all three before anonymous tokens
    # were compared at all. They are the part of FINDINGS.md entry 5 this
    # mechanism does not close, and entry 5 named the reason in advance --
    # it asked for *named transformation classes* (trailing separator, wrapper,
    # explicit-key canonicalisation), not a per-language spelling list.
    optional_tokens: frozenset[str] = frozenset()
    equivalent_tokens: tuple[frozenset[str], ...] = ()
    # Node kinds whose text is prose: a run of words separated by whitespace
    # the formatter may re-break. Inside one, gate 3 compares an ASCII
    # whitespace run to any other ASCII whitespace run -- except two-or-more
    # spaces before a newline, which is a Markdown hard break and stays one.
    #
    # Empty by default, which is the strict end, and **declared against the
    # reparsed grammar** rather than against the projection: gate 3 reparses
    # the formatter's output text, so it never sees a synthetic `prose_run`.
    # Markdown names `inline`; HTML would name `text`.
    #
    # The narrowing is only sound where a newline in that node's text is
    # *layout*. It is content in a YAML literal block scalar, where the line
    # breaks are the value -- so declaring `block_scalar` here would let a
    # formatter collapse `alpha\ngamma` to `alpha gamma` and gate 3 would not
    # notice. `harness/test_gate3_prose.py` keeps that case as a live
    # counterexample rather than a comment.
    prose_nodes: frozenset[str] = frozenset()
    # Syntax leaves removed before a prose node's logical whitespace is
    # compared. Markdown continuation markers are the first use: the enclosing
    # quote/list owns them, so they are neither prose content nor whitespace.
    prose_prefix_nodes: frozenset[str] = frozenset()
    corpus_thresholds: dict[str, CorpusThreshold] = field(default_factory=dict)
    # Grammar, corpus, and trees, and no reference formatter. The formatter
    # fields above are empty and `reference_command` refuses. The reason is
    # required so a skip is a decision someone can read, not a missing key.
    highlight_only: bool = False
    highlight_only_reason: str = ""
    # Set when the grammar has an external scanner that is deliberately not
    # ported to the scanner VM yet. The web build and `ts_check_all.py` skip
    # such a grammar and say so; any other grammar whose scanner has no `.svm`
    # is a failure. See `ts_grammars.scanner_plan`.
    scanner_unported_reason: str = ""

    @property
    def token_canon(self) -> dict[str, str]:
        """Anonymous token spelling -> the group's representative."""
        out: dict[str, str] = {}
        for group in self.equivalent_tokens:
            rep = min(group)
            for tok in group:
                out[tok] = rep
        return out

    @property
    def waives_width(self) -> bool:
        return self.reference_width == "fixed"

    def reference_command(self, width: int) -> str:
        if self.highlight_only:
            raise ManifestError(
                f"{self.path.name}: highlight-only language has no reference "
                f"formatter ({self.highlight_only_reason})"
            )
        return self.reference.replace("{width}", str(width))


def _need(raw: dict[str, Any], key: str, kind: type, path: Path) -> Any:
    if key not in raw:
        raise ManifestError(f"{path.name}: missing required field `{key}`")
    val = raw[key]
    if not isinstance(val, kind):
        raise ManifestError(
            f"{path.name}: `{key}` must be {kind.__name__}, got {type(val).__name__}"
        )
    return val


def _injection_aliases(raw: dict[str, Any], path: Path) -> tuple[str, ...]:
    aliases = tuple(_need(raw, "injection_aliases", list, path))
    for i, alias in enumerate(aliases):
        if not isinstance(alias, str) or not alias or any(c.isspace() for c in alias):
            raise ManifestError(
                f"{path.name}: `injection_aliases[{i}]` must be a non-empty "
                "string containing no whitespace"
            )
    if len(set(aliases)) != len(aliases):
        raise ManifestError(f"{path.name}: `injection_aliases` contains duplicates")
    return aliases


def _injections(raw: dict[str, Any], path: Path) -> tuple[Injection, ...]:
    """Host node shapes that contain a region of another language.

    Two declarations for the same `node` are rejected, because the readers
    disagree about what that would mean: `injection.region_for` takes the
    **first** match and formats through it, while
    `manifest.formatted_guests` accumulates **all** of them and so treats every
    one as a capability edge. A manifest that declared two would score a host
    as depending on a guest it can never route to. No shipped manifest does;
    this is the schema saying so rather than the two readers drifting until one
    of them is wrong in production.
    """
    out = []
    fields = {"node", "info", "content", "guest", "format"}
    entries = raw.get("injections", [])
    if not isinstance(entries, list):
        raise ManifestError(f"{path.name}: `injections` must be a list")
    for i, entry in enumerate(entries):
        name = f"injections[{i}]"
        if not isinstance(entry, dict):
            raise ManifestError(f"{path.name}: `{name}` must be a table")
        unknown = set(entry) - fields
        if unknown:
            raise ManifestError(
                f"{path.name}: `{name}` has unknown field(s) {sorted(unknown)}"
            )
        if "node" not in entry:
            raise ManifestError(
                f"{path.name}: `{name}` missing required field(s) ['node']"
            )
        if "format" in entry and not isinstance(entry["format"], bool):
            raise ManifestError(f"{path.name}: `{name}.format` must be a boolean")
        for field in sorted(set(entry) - {"format"}):
            value = entry[field]
            if not isinstance(value, str) or not value:
                raise ManifestError(
                    f"{path.name}: `{name}.{field}` must be a non-empty string"
                )
        routes = [field for field in ("info", "guest") if field in entry]
        if len(routes) != 1:
            raise ManifestError(
                f"{path.name}: `{name}` must declare exactly one of `info` or `guest`"
            )
        if any(existing.node == entry["node"] for existing in out):
            raise ManifestError(
                f"{path.name}: `{name}.node` {entry['node']!r} is already "
                "declared; one injection per host node"
            )
        out.append(
            Injection(
                node=entry["node"],
                info=entry.get("info"),
                content=entry.get("content"),
                guest=entry.get("guest"),
                format=entry.get("format", True),
            )
        )
    return tuple(out)


def _secondary_grammars(
    raw: dict[str, Any], path: Path
) -> tuple[SecondaryGrammar, ...]:
    entries = raw.get("secondary_grammars", [])
    if not isinstance(entries, list):
        raise ManifestError(f"{path.name}: `secondary_grammars` must be a list")
    fields = {"name", "grammar_symbol", "within"}
    out = []
    for i, entry in enumerate(entries):
        key = f"secondary_grammars[{i}]"
        if not isinstance(entry, dict):
            raise ManifestError(f"{path.name}: `{key}` must be a table")
        unknown = set(entry) - fields
        missing = fields - set(entry)
        if unknown:
            raise ManifestError(
                f"{path.name}: `{key}` has unknown field(s) {sorted(unknown)}"
            )
        if missing:
            raise ManifestError(
                f"{path.name}: `{key}` missing required field(s) {sorted(missing)}"
            )
        for field in sorted(fields):
            value = entry[field]
            if not isinstance(value, str) or not value:
                raise ManifestError(
                    f"{path.name}: `{key}.{field}` must be a non-empty string"
                )
        if re.fullmatch(r"[a-z][a-z0-9_]*", entry["name"]) is None:
            raise ManifestError(
                f"{path.name}: `{key}.name` must contain lowercase letters, "
                "digits and underscores and start with a letter"
            )
        out.append(SecondaryGrammar(**entry))
    names = [grammar.name for grammar in out]
    within = [grammar.within for grammar in out]
    if len(set(names)) != len(names):
        raise ManifestError(f"{path.name}: `secondary_grammars` contains duplicate names")
    if len(set(within)) != len(within):
        raise ManifestError(
            f"{path.name}: `secondary_grammars` contains duplicate `within` nodes"
        )
    return tuple(out)


def _comment_kinds(raw: dict[str, Any], path: Path) -> tuple[str, ...]:
    kinds = raw.get("comment_kinds", [])
    if not isinstance(kinds, list):
        raise ManifestError(f"{path.name}: `comment_kinds` must be a list")
    for i, kind in enumerate(kinds):
        if not isinstance(kind, str) or not kind:
            raise ManifestError(
                f"{path.name}: `comment_kinds[{i}]` must be a non-empty string"
            )
    if len(set(kinds)) != len(kinds):
        raise ManifestError(f"{path.name}: `comment_kinds` contains duplicates")
    return tuple(kinds)


def _incomparable(
    raw: dict[str, Any], name: str, extensions: tuple[str, ...], path: Path
) -> dict[str, str]:
    """Files the reference rewrites in a way linearity forbids.

    Optional. A table so the reason is structurally required; a list of names
    can drift from its comments. Removing an entry (when the construct later
    becomes comparable) is a one-line delete. The name is a current measurement
    state, not a permanent exile — do not read it as "excluded forever".
    """
    if "incomparable" not in raw:
        return {}
    table = raw["incomparable"]
    if not isinstance(table, dict):
        raise ManifestError(
            f"{path.name}: `incomparable` must be a table of "
            f"`\"filename{extensions[0]}\" = \"reason\"`"
        )
    src_dir = ROOT / "corpus" / "src" / name
    out: dict[str, str] = {}
    for filename, reason in table.items():
        key = f"incomparable.{filename}"
        if not isinstance(filename, str) or Path(filename).name != filename:
            raise ManifestError(
                f"{path.name}: `{key}` must be a filename in "
                f"corpus/src/{name}/, not a path"
            )
        if not any(filename.endswith(ext) for ext in extensions):
            raise ManifestError(
                f"{path.name}: `{key}` must end in one of this language's "
                f"extensions {list(extensions)}"
            )
        if not isinstance(reason, str) or not reason.strip():
            raise ManifestError(
                f"{path.name}: `{key}` needs a non-empty reason "
                f"(why the reference rewrite is not comparable)"
            )
        if not (src_dir / filename).is_file():
            raise ManifestError(
                f"{path.name}: `{key}` names a file that does not exist at "
                f"corpus/src/{name}/{filename}"
            )
        out[filename] = reason.strip()
    return out


def _corpus_thresholds(
    raw: dict[str, Any], path: Path
) -> dict[str, CorpusThreshold]:
    """Per-reference exceptions to the universal corpus-quality floors."""
    table = raw.get("corpus_thresholds", {})
    if not isinstance(table, dict):
        raise ManifestError(f"{path.name}: `corpus_thresholds` must be a table")

    metrics = {"width_sensitive", "comments"}
    unknown = set(table) - metrics
    if unknown:
        raise ManifestError(
            f"{path.name}: `corpus_thresholds` has unknown metric(s) "
            f"{sorted(unknown)}"
        )

    out = {}
    for metric, declaration in table.items():
        key = f"corpus_thresholds.{metric}"
        if not isinstance(declaration, dict):
            raise ManifestError(f"{path.name}: `{key}` must be a table")
        unknown_fields = set(declaration) - {
            "minimum_files", "inapplicable", "reason"
        }
        if unknown_fields:
            raise ManifestError(
                f"{path.name}: `{key}` has unknown field(s) "
                f"{sorted(unknown_fields)}"
            )
        reason = declaration.get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise ManifestError(
                f"{path.name}: `{key}.reason` must be a non-empty string"
            )

        has_floor = "minimum_files" in declaration
        inapplicable = declaration.get("inapplicable")
        if has_floor == (inapplicable is True):
            raise ManifestError(
                f"{path.name}: `{key}` must declare exactly one of a positive "
                "`minimum_files` or `inapplicable = true`"
            )
        if inapplicable is not None and inapplicable is not True:
            raise ManifestError(
                f"{path.name}: `{key}.inapplicable` must be true when present"
            )

        minimum = declaration.get("minimum_files")
        if has_floor and (
            not isinstance(minimum, int) or isinstance(minimum, bool) or minimum < 1
        ):
            raise ManifestError(
                f"{path.name}: `{key}.minimum_files` must be a positive integer"
            )
        out[metric] = CorpusThreshold(minimum, reason.strip())
    return out


def parse(path: Path) -> Manifest:
    raw = tomllib.loads(path.read_text(encoding="utf-8"))

    unknown = set(raw) - _KNOWN
    if unknown:
        # Silently ignoring a typo'd field is how a builder loses an hour.
        raise ManifestError(f"{path.name}: unknown field(s) {sorted(unknown)}")

    name = _need(raw, "name", str, path)
    if name != path.stem:
        raise ManifestError(f"{path.name}: `name` is {name!r}, must match the filename")

    grammar = _need(raw, "grammar", str, path)
    if "==" not in grammar and "@" not in grammar:
        # An unpinned grammar makes the committed corpus unreproducible: the
        # trees are ground truth and a silent grammar bump rewrites them.
        raise ManifestError(
            f"{path.name}: `grammar` must be a pinned requirement "
            f"(`tree-sitter-x==1.2.3`, or `name @ git+https://...`), got {grammar!r}"
        )

    if "grammar_module" in raw:
        grammar_module = _need(raw, "grammar_module", str, path)
        if not grammar_module:
            raise ManifestError(f"{path.name}: `grammar_module` must not be empty")
    elif COMPILED_PIN.fullmatch(grammar):
        grammar_module = ""
    else:
        raise ManifestError(
            f"{path.name}: `grammar_module` may be left out only for a grammar pinned "
            f"to a full commit (`name @ git+https://...@<40 hex digits>`), which is "
            f"compiled from its `parser.c`; got {grammar!r}"
        )
    if not grammar_module and "grammar_symbol" in raw:
        raise ManifestError(
            f"{path.name}: `grammar_symbol` names a function on a Python module, "
            f"and this manifest has no `grammar_module`"
        )

    unported = raw.get("scanner_unported_reason", "")
    if not isinstance(unported, str) or ("scanner_unported_reason" in raw and not unported.strip()):
        raise ManifestError(
            f"{path.name}: `scanner_unported_reason` must be a non-empty string"
        )

    highlight_only = raw.get("highlight_only", False)
    if not isinstance(highlight_only, bool):
        raise ManifestError(f"{path.name}: `highlight_only` must be a boolean")
    reason = raw.get("highlight_only_reason", "")
    if not isinstance(reason, str):
        raise ManifestError(
            f"{path.name}: `highlight_only_reason` must be a string"
        )
    if highlight_only:
        if not reason.strip():
            raise ManifestError(
                f"{path.name}: `highlight_only` requires a non-empty "
                f"`highlight_only_reason` (why there is no reference formatter)"
            )
        forbidden = [key for key in _FORMATTER_FIELDS if key in raw]
        if forbidden:
            raise ManifestError(
                f"{path.name}: highlight-only manifest must not set "
                f"{forbidden}; those fields describe a reference formatter"
            )
        widths: tuple[int, ...] = ()
        ref_width = ""
        reference = ""
        reference_version = ""
        gate3 = ""
    else:
        if "highlight_only_reason" in raw:
            raise ManifestError(
                f"{path.name}: `highlight_only_reason` is set but "
                f"`highlight_only` is not true"
            )
        widths = tuple(_need(raw, "widths", list, path))
        if not widths or not all(isinstance(w, int) and w > 0 for w in widths):
            raise ManifestError(
                f"{path.name}: `widths` must be a non-empty list of ints"
            )

        ref_width = _need(raw, "reference_width", str, path)
        reference = _need(raw, "reference", str, path)
        if ref_width == "flag":
            if "{width}" not in reference:
                raise ManifestError(
                    f"{path.name}: reference_width = \"flag\" but `reference` has no "
                    f"`{{width}}` placeholder -- the width would never reach the tool"
                )
        elif ref_width == "fixed":
            if "{width}" in reference:
                raise ManifestError(
                    f"{path.name}: reference_width = \"fixed\" but `reference` "
                    f"interpolates `{{width}}`; use \"flag\" instead"
                )
            if len(widths) != 1:
                raise ManifestError(
                    f"{path.name}: reference_width = \"fixed\" needs exactly one width "
                    f"(the reference has only one output), got {list(widths)}"
                )
        else:
            raise ManifestError(
                f"{path.name}: `reference_width` must be \"flag\" or \"fixed\", "
                f"got {ref_width!r}"
            )
        reference_version = _need(raw, "reference_version", str, path)
        gate3 = _need(raw, "gate3", str, path)

    extensions = tuple(_need(raw, "extensions", list, path))
    if not extensions or not all(
        isinstance(e, str) and e.startswith(".") for e in extensions
    ):
        raise ManifestError(
            f"{path.name}: `extensions` must be a non-empty list like [\".py\"]"
        )

    equiv = []
    for group in raw.get("equivalent_kinds", []):
        if not isinstance(group, list) or len(group) < 2:
            raise ManifestError(
                f"{path.name}: each `equivalent_kinds` entry must be a list of "
                f"two or more node kinds"
            )
        equiv.append(frozenset(group))

    whitespace_nodes = raw.get("whitespace_nodes", [])
    if not isinstance(whitespace_nodes, list) or not all(
        isinstance(kind, str) for kind in whitespace_nodes
    ):
        raise ManifestError(f"{path.name}: `whitespace_nodes` must be a list of node kinds")
    separators = raw.get("optional_tokens", [])
    if not isinstance(separators, list) or not all(
        isinstance(tok, str) and tok and not tok.strip() == "" for tok in separators
    ):
        raise ManifestError(
            f"{path.name}: `optional_tokens` must be a list of non-empty "
            f"anonymous token spellings like [\",\", \";\"]"
        )
    tok_equiv = []
    for group in raw.get("equivalent_tokens", []):
        if not isinstance(group, list) or len(group) < 2 or not all(
            isinstance(tok, str) and tok for tok in group
        ):
            raise ManifestError(
                f"{path.name}: each `equivalent_tokens` entry must be a list of "
                f"two or more anonymous token spellings"
            )
        tok_equiv.append(frozenset(group))
    prose_nodes = raw.get("prose_nodes", [])
    if not isinstance(prose_nodes, list) or not all(
        isinstance(kind, str) and kind for kind in prose_nodes
    ):
        raise ManifestError(f"{path.name}: `prose_nodes` must be a list of node kinds")
    prose_prefix_nodes = raw.get("prose_prefix_nodes", [])
    if not isinstance(prose_prefix_nodes, list) or not all(
        isinstance(kind, str) and kind for kind in prose_prefix_nodes
    ):
        raise ManifestError(
            f"{path.name}: `prose_prefix_nodes` must be a list of node kinds"
        )
    comment_kinds = _comment_kinds(raw, path)
    if set(prose_nodes).intersection(comment_kinds):
        # Comments are compared verbatim by the universal extras layer, which
        # has no opt-out and never consults this field. A kind in both would
        # read as a permission that layer will not honour.
        raise ManifestError(
            f"{path.name}: `prose_nodes` and `comment_kinds` must not overlap"
        )
    if set(prose_nodes).intersection(whitespace_nodes):
        raise ManifestError(
            f"{path.name}: `prose_nodes` and `whitespace_nodes` must not overlap"
        )
    if set(whitespace_nodes).intersection(comment_kinds):
        raise ManifestError(f"{path.name}: `whitespace_nodes` and `comment_kinds` must not overlap")

    return Manifest(
        name=name,
        extensions=extensions,
        grammar=grammar,
        grammar_module=grammar_module,
        grammar_symbol=raw.get("grammar_symbol", "language"),
        injection_aliases=_injection_aliases(raw, path),
        injections=_injections(raw, path),
        secondary_grammars=_secondary_grammars(raw, path),
        reference=reference,
        reference_version=reference_version,
        widths=widths,
        reference_width=ref_width,
        gate3=gate3,
        highlight_only=highlight_only,
        highlight_only_reason=reason.strip(),
        scanner_unported_reason=unported.strip(),
        gate3_requires=tuple(raw.get("gate3_requires", [])),
        transparent_wrappers=frozenset(raw.get("transparent_wrappers", [])),
        equivalent_kinds=tuple(equiv),
        incomparable=_incomparable(raw, name, extensions, path),
        path=path,
        comment_kinds=comment_kinds,
        optional_tokens=frozenset(separators),
        equivalent_tokens=tuple(tok_equiv),
        layout_leaves=frozenset(raw.get("layout_leaves", [])),
        whitespace_nodes=frozenset(whitespace_nodes),
        prose_nodes=frozenset(prose_nodes),
        prose_prefix_nodes=frozenset(prose_prefix_nodes),
        corpus_thresholds=_corpus_thresholds(raw, path),
    )


def load_all() -> dict[str, Manifest]:
    if not LANG_DIR.is_dir():
        raise ManifestError(f"no manifest directory at {LANG_DIR}")
    out = {}
    for path in sorted(LANG_DIR.glob("*.toml")):
        m = parse(path)
        out[m.name] = m
    if not out:
        raise ManifestError(f"no manifests in {LANG_DIR}")
    injection_map(out)
    grammar_names = set(out)
    for manifest in out.values():
        for grammar in manifest.secondary_grammars:
            if grammar.name in grammar_names:
                raise ManifestError(
                    f"{manifest.path.name}: secondary grammar name "
                    f"{grammar.name!r} is already declared"
                )
            grammar_names.add(grammar.name)
    return out


def injection_map(manifests: dict[str, Manifest]) -> dict[str, Manifest]:
    """Info-string alias -> guest manifest, rejecting ambiguous aliases."""
    out = {}
    for manifest in manifests.values():
        for alias in manifest.injection_aliases:
            if alias in out:
                other = out[alias]
                raise ManifestError(
                    f"{manifest.path.name}: injection alias {alias!r} is already "
                    f"declared by {other.path.name}"
                )
            out[alias] = manifest
    return out


def grammar_targets(manifests: dict[str, Manifest]) -> dict[str, GrammarTarget]:
    """Artifact name -> manifest-selected binding and source-corpus identity."""
    out = {}
    for manifest in manifests.values():
        out[manifest.name] = GrammarTarget(
            manifest.name, manifest.name, manifest.grammar_symbol
        )
        for grammar in manifest.secondary_grammars:
            out[grammar.name] = GrammarTarget(
                grammar.name,
                manifest.name,
                grammar.grammar_symbol,
                grammar.within,
            )
    return out


def formatted_guests(
    host: Manifest, aliases: dict[str, Manifest]
) -> frozenset[str]:
    """Languages this host may format inside an embedded region.

    Same routing `injection.region_for` uses: a `guest` field is looked up in
    the alias map, and an `info` site can resolve to any alias. Opaque sites
    (`format = false`) splice a parse for readers but emit the host's bytes,
    so their package is never loaded. A highlight-only alias is still a parse
    guest and is not a formatted one: it has no package, or one like jq's with no
    reference to score against, and counting it would pend every info-site host.
    """
    names: set[str] = set()
    for site in host.injections:
        if not site.format:
            continue
        if site.guest is not None:
            guest = aliases.get(site.guest)
            if guest is not None and not guest.highlight_only:
                names.add(guest.name)
            continue
        names.update(
            m.name for m in aliases.values() if not m.highlight_only
        )
    return frozenset(names)


def formattable(manifests: dict[str, Manifest]) -> dict[str, Manifest]:
    """Drop highlight-only languages from a formatter-facing selection.

    The grammar, corpus, and trees stay in the roster. The formatter scorer,
    gate 3, and the reference corpus do not apply to a language that has said
    it has no reference formatter.
    """
    return {name: m for name, m in manifests.items() if not m.highlight_only}


# --------------------------------------------------------------------------
# grammar bootstrap


# The runtime the frozen trees come from. `harness/ts_lr.mjs` is a port of this
# release's `lib/src`, and every fixture in `corpus/trees-edited/` before
# 2026-11-28 was frozen under it. The scripts' headers asked for an unpinned
# `tree-sitter` until 2026-11-29, so without this pin the re-exec resolved 0.27.0
# and froze four languages' error-recovery trees from a runtime `ts_lr` does
# not follow: one C# edited tree differed on that alone.
TREE_SITTER = "tree-sitter==0.26.0"


def _requirements(manifests: dict[str, Manifest]) -> list[str]:
    reqs: list[str] = [TREE_SITTER]
    for m in manifests.values():
        if m.grammar_module:
            reqs.append(m.grammar)
        reqs.extend(m.gate3_requires)
    return sorted(set(reqs))


def _missing(manifests: dict[str, Manifest]) -> list[str]:
    out = []
    for m in manifests.values():
        if m.grammar_module and importlib.util.find_spec(m.grammar_module) is None:
            out.append(m.name)
    return out


def _wrong_runtime() -> str | None:
    """The installed tree-sitter version when it is not TREE_SITTER's, else None."""
    want = TREE_SITTER.split("==", 1)[1]
    try:
        have = importlib.metadata.version("tree-sitter")
    except importlib.metadata.PackageNotFoundError:
        return "none"
    return None if have == want else have


def bootstrap(manifests: dict[str, Manifest] | None = None) -> dict[str, Manifest]:
    """Ensure every manifest's grammar is importable under the pinned runtime,
    re-execing under uv if not.

    Call this first thing in `main()`. Returns the manifests so the caller does
    not load them twice. An environment that already has every grammar but a
    different tree-sitter is re-exec'd too: the trees it would freeze come from
    a runtime `ts_lr` does not follow.
    """
    manifests = manifests if manifests is not None else load_all()
    wrong = _wrong_runtime()
    if not _missing(manifests) and wrong is None:
        return manifests

    if os.environ.get(_BOOTSTRAPPED):
        if wrong is not None:
            raise ManifestError(
                f"tree-sitter {wrong} still installed after `uv run --with "
                f"{TREE_SITTER}`"
            )
        missing = ", ".join(
            f"{n} ({manifests[n].grammar})" for n in _missing(manifests)
        )
        raise ManifestError(
            f"grammar module(s) still unimportable after `uv run --with`: {missing}"
        )

    script = Path(sys.argv[0]).resolve()
    cmd = ["uv", "run", "--quiet"]
    for req in _requirements(manifests):
        cmd += ["--with", req]
    cmd += ["--script", str(script), *sys.argv[1:]]
    proc = subprocess.run(cmd, env={**os.environ, _BOOTSTRAPPED: "1"})
    raise SystemExit(proc.returncode)


def parser_for(m: Manifest, grammar_symbol: str | None = None):
    """tree_sitter.Parser for a manifest.

    A `grammar_module` must already be importable. Without one the pinned
    `parser.c` is fetched and compiled.
    """
    from tree_sitter import Language, Parser

    if not m.grammar_module:
        import ts_grammars  # it imports this module, so not at the top

        try:
            capsule = ts_grammars.compiled_language(m.name, m)
        except ts_grammars.GrammarError as exc:
            raise ManifestError(f"{m.path.name}: {exc}") from exc
        return Parser(Language(capsule))
    try:
        mod = importlib.import_module(m.grammar_module)
    except ImportError as exc:  # pragma: no cover -- bootstrap should prevent
        raise ManifestError(
            f"{m.path.name}: cannot import `{m.grammar_module}` ({exc}). "
            f"Is `grammar_module` right for distribution `{m.grammar}`?"
        ) from exc
    symbol = m.grammar_symbol if grammar_symbol is None else grammar_symbol
    fn = getattr(mod, symbol, None)
    if fn is None:
        exported = sorted(n for n in dir(mod) if n.startswith("language"))
        raise ManifestError(
            f"{m.path.name}: `{m.grammar_module}` has no `{symbol}()`; "
            f"it exports {exported}. Set `grammar_symbol` to one of those."
        )
    return Parser(Language(fn()))


def parsers(manifests: dict[str, Manifest]) -> dict[str, Any]:
    return {
        name: parser_for(manifests[target.source_language], target.grammar_symbol)
        for name, target in grammar_targets(manifests).items()
    }


def cli(main) -> None:
    """Run a harness script's `main`, reporting a bad manifest as a message.

    A builder who typos a field should read one line, not a traceback through
    the loader -- the manifest is the thing they are editing and the error
    already names the file and the field.
    """
    try:
        code = main()
    except ManifestError as exc:
        raise SystemExit(f"manifest error: {exc}") from None
    raise SystemExit(code)


def selected(manifests: dict[str, Manifest], only: str | None) -> dict[str, Manifest]:
    """Apply a `--language` filter, erroring on an unknown name."""
    if only is None:
        return manifests
    if only not in manifests:
        raise ManifestError(
            f"no manifest for {only!r}; known: {', '.join(sorted(manifests))}"
        )
    return {only: manifests[only]}
