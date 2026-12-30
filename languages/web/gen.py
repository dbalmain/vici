#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter==0.26.0"]
# ///
"""Generate everything `web/` needs that is not hand-written.

    ./web/gen.py [--language NAME] [--skip-blobs]

The apps under `web/` are static: no server, no build step, no framework. That
is only possible because this script pre-computes the two things a browser
cannot cheaply derive -- the divergence set, which needs both formatters and
the reference outputs, and the transcoded parse tables.

Everything it writes lands in `web/data/`, which is gitignored. Nothing there
is edited by hand, so `rm -rf web/data` is always safe.

Why the blobs are not committed: the 41 total 134.5 MB raw on 2026-12-01
(swift alone is 19.0 MB, fsharp 18.8 MB). Gzipped at level 9 they are 6.7 MB.
One grammar is one blob, and the largest compressed is fsharp at 970 KB (swift,
the largest raw, compresses to 444 KB). A page that injects guests loads each
guest's blob as well, so one page can cost several. Size is a distribution
problem, not a runtime one, so it is solved by regenerating rather than by
committing.

No code is written: the pages import the parser, formatter and highlighter
from `lang-js/src/`, the same modules the scorer runs.
`packages/<lang>.highlight.json` is copied to `web/data/highlight/<lang>.json`.
"""

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "harness"))
import manifest as mf  # noqa: E402
import review_formatter  # noqa: E402
import review_ledger  # noqa: E402
import score  # noqa: E402
import ts_grammars as tg  # noqa: E402
import ts_injections as tj  # noqa: E402
import ts_secondaries as secondary  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
DATA = WEB / "data"

# The line-comment marker each language continues on `<CR>` and `o`.
#
# This is app configuration, not package data, and the distinction is real: a
# package's `comments` key lists *node types* (`line_comment`, `comment`), which
# is what the formatter needs to find comments in a tree, and says nothing about
# what a comment is spelled as. Autocomment needs the spelling, and needs it
# before a parse -- the whole point is to react to <CR> without re-parsing.
#
# Every manifest needs an entry, None for a language with no line comment:
# gen.py stops on a missing one, so a new language cannot ship without
# continuation by oversight (five did on 2026-11-28).
LINE_COMMENT = {
    "bash": "#",
    "c": "//",
    "cmake": "#",
    "cpp": "//",
    "csharp": "//",
    "css": None,          # /* */ only
    "dart": "//",
    "elixir": "#",
    "fsharp": "//",
    "graphql": "#",
    "go": "//",
    "haskell": "--",
    "hcl": "#",
    "html": None,         # <!-- --> only
    "java": "//",
    "javascript": "//",
    "jq": "#",
    "json": None,         # no comments
    "julia": "#",
    "kotlin": "//",
    "lua": "--",
    "make": "#",
    "nix": "#",
    "markdown": None,
    "objc": "//",
    "ocaml": None,        # (* *) only
    "php": "//",          # also #
    "powershell": "#",
    "python": "#",
    "ruby": "#",
    "rust": "//",
    "scala": "//",
    "perl": "#",
    "scheme": ";",
    "solidity": "//",
    "sql": "--",
    "swift": "//",
    "toml": "#",
    "typescript": "//",
    "xml": None,          # <!-- --> only
    "yaml": "#",
    "zig": "//",
}


def blobs(manifests: dict[str, mf.Manifest]) -> tuple[set[str], list[str]]:
    """Transcode each grammar to `web/data/blobs/<lang>.blob.json`.

    Returns the names written and the failures. A grammar whose manifest
    declares its scanner unported is skipped and is not a failure; any other
    grammar that cannot be built is one. A grammar not built this run has its
    blob deleted, because `ts_injections.config` routes fences to whatever
    blobs are on disk, and a table left from an earlier run would be served
    against packages and a scanner it no longer matches.
    """
    out = DATA / "blobs"
    out.mkdir(parents=True, exist_ok=True)
    done, failures = set(), []
    for name, target in sorted(mf.grammar_targets(manifests).items()):
        m = manifests[target.source_language]
        blob = out / f"{name}.blob.json"
        try:
            src = tg.src_of(target.source_language, m, target.grammar_symbol)
        except tg.GrammarError as e:
            blob.unlink(missing_ok=True)
            print(f"  {name:<12} FAIL {e}", file=sys.stderr)
            failures.append(f"{name}: cannot resolve sources: {e}")
            continue
        cmd = [str(ROOT / "harness" / "ts_transcode.py"), str(src / "parser.c"),
               "-o", str(blob)]
        try:
            kind, detail = tg.scanner_plan(name, m, src)
        except tg.ScannerPlanError as e:
            blob.unlink(missing_ok=True)
            print(f"  {name:<12} FAIL {e}", file=sys.stderr)
            failures.append(str(e))
            continue
        if kind == "unported":
            blob.unlink(missing_ok=True)
            print(f"  {name:<12} SKIP -- {detail}", file=sys.stderr)
            continue
        if kind == "ported":
            cmd += ["--scanner", str(detail)]
        p = subprocess.run(cmd, capture_output=True, text=True)
        if p.returncode != 0:
            blob.unlink(missing_ok=True)
            why = (p.stdout + p.stderr).strip()[:200]
            print(f"  {name:<12} FAIL {why}", file=sys.stderr)
            failures.append(f"{name}: transcode failed: {why}")
            continue
        size = blob.stat().st_size
        print(f"  {name:<12} {size / 1024:8.0f} KiB")
        done.add(name)
    return done, failures


def reusable(manifests: dict[str, mf.Manifest]) -> tuple[set[str], list[str]]:
    """`--skip-blobs`: the blobs already on disk, and what is wrong with the rest.

    Every grammar target is required unless its manifest declares the scanner
    unported, the same rule `blobs` builds by, and such a target's blob must be
    absent. This reads no sources, so a
    reuse run stays offline.
    """
    out = DATA / "blobs"
    have, missing = set(), []
    for name, target in sorted(mf.grammar_targets(manifests).items()):
        on_disk = (out / f"{name}.blob.json").is_file()
        if manifests[target.source_language].scanner_unported_reason:
            # A build deletes this table, so one on disk is stale, and
            # publishing it would route fences to a grammar the build skips.
            if on_disk:
                missing.append(f"{name}: {name}.blob.json is stale; its scanner is "
                               "declared unported, so no build writes it")
        elif on_disk:
            have.add(name)
        else:
            missing.append(f"{name}: no {name}.blob.json to reuse")
    return have, missing


def cases(submission: Path, manifests: dict[str, mf.Manifest]) -> dict[str, list[dict]]:
    """Every current divergence, with both texts, its diff and its ledger verdict."""
    records, problems = review_formatter.divergences(submission, score.corpus(manifests))
    for problem in problems:
        print(f"  ! {problem}", file=sys.stderr)
    ledgers: dict[str, dict[str, review_ledger.Review]] = {}
    by_language: dict[str, list[dict]] = {name: [] for name in manifests}
    for record in records:
        if record.language not in ledgers:
            ledgers[record.language] = review_ledger.load("formatter", record.language)
        review = ledgers[record.language].get(record.id)
        # A file the manifest calls incomparable is outside the scorer's
        # denominator entirely -- the reference rewrites it in a way gate 3
        # cannot express as equivalent -- so it has no ledger entry and never
        # will. Counting it as "unreviewed" would invent review debt that
        # nobody can discharge; it gets its own state and its own reason.
        # Note the unit: `score.py` counts excluded *files* (12), this counts
        # excluded *cases* (file x width, 20 of which also diverge). Same set,
        # different denominator, and the two numbers are meant to differ.
        excuse = manifests[record.language].incomparable.get(record.file)
        state = "excluded" if excuse else review_ledger.state(record.hash, review)
        source = ROOT / "corpus" / "src" / record.language / record.file
        by_language[record.language].append(
            {
                "id": record.id,
                "file": record.file,
                "width": record.width,
                "hash": record.hash,
                "source": source.read_text(encoding="utf-8"),
                "ours": record.our_output,
                "reference": record.reference_output,
                "diff": record.unified_diff,
                "state": state,
                "excluded": excuse,
                "review": None if review is None else {
                    "verdict": review.verdict,
                    "reason": review.reason,
                    "reviewed_by": review.reviewed_by,
                    "reviewed_at": review.reviewed_at,
                },
            }
        )
    return by_language


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--language", help="only this language (blobs and divergences)")
    ap.add_argument("--skip-blobs", action="store_true", help="reuse whatever is already in web/data/blobs")
    args = ap.parse_args()

    known = mf.bootstrap()
    selected = mf.selected(known, args.language)
    DATA.mkdir(parents=True, exist_ok=True)

    if args.skip_blobs:
        have, failures = reusable(selected)
        print(f"blobs        reusing {len(have)}")
        if failures:
            print(f"\n{len(failures)} problem(s) with the blobs on disk; run without --skip-blobs:",
                  file=sys.stderr)
            for failure in failures:
                print(f"  {failure}", file=sys.stderr)
            return 1
    else:
        print("blobs")
        have, failures = blobs(selected)
        if failures:
            print(f"\n{len(failures)} grammar(s) failed to build:", file=sys.stderr)
            for failure in failures:
                print(f"  {failure}", file=sys.stderr)
            return 1

    print("packages")
    packages = DATA / "packages"
    packages.mkdir(exist_ok=True)
    shipped = set()
    highlights = DATA / "highlight"
    highlights.mkdir(exist_ok=True)
    for path in sorted((ROOT / "packages").glob("*.json")):
        if path.name.endswith(".highlight.json"):
            # `data/highlight/<lang>.json`: the editor fetches one per fence
            # language it paints, on first sight, like a blob.
            shutil.copy(path, highlights / path.name.replace(".highlight.json", ".json"))
            continue
        shutil.copy(path, packages / path.name)
        shipped.add(path.stem)

    # Which node types hold an embedded region, and which info string routes
    # to which guest. Manifest data rather than grammar data, so it cannot ride
    # in a blob; `blobs` lists only the guests whose tables were actually
    # written, and a guest missing from it leaves its fence verbatim.
    print("injections")
    injections = tj.config(known, DATA / "blobs")
    (DATA / "injections.json").write_text(
        json.dumps(injections, indent=1) + "\n", encoding="utf-8"
    )
    print(f"  {len(injections['sites'])} host(s), "
          f"{len(injections['aliases'])} aliases, {len(injections['blobs'])} tables")

    print("secondaries")
    secondaries = secondary.config(known)
    (DATA / "secondaries.json").write_text(
        json.dumps(secondaries, indent=1) + "\n", encoding="utf-8"
    )
    print(f"  {len(secondaries['sites'])} host(s), "
          f"{sum(len(v) for v in secondaries['sites'].values())} grammar(s)")

    print("divergences")
    # Highlight-only languages have trees and no reference output, so there is
    # nothing to diverge from, even for one that ships a formatter (jq).
    by_language = cases(ROOT, mf.formattable(selected))
    divergences = DATA / "divergences"
    divergences.mkdir(exist_ok=True)
    for name, items in sorted(by_language.items()):
        items.sort(key=lambda c: (c["file"], c["width"]))
        (divergences / f"{name}.json").write_text(
            json.dumps(items, indent=1, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        print(f"  {name:<12} {len(items):3d}")

    index = []
    for name, m in sorted(selected.items()):
        items = by_language.get(name, [])
        files = sorted(p.name for p in (ROOT / "corpus" / "src" / name).iterdir() if p.suffix)
        index.append(
            {
                "name": name,
                "extensions": list(m.extensions),
                "widths": list(m.widths),
                "reference": m.reference_version,
                "files": len(files),
                "cases": len(files) * len(m.widths),
                "divergences": len(items),
                "accepted": sum(1 for c in items if c["state"] == "accepted"),
                "excluded": sum(1 for c in items if c["state"] == "excluded"),
                "needsReview": sum(1 for c in items if c["state"] not in ("accepted", "excluded")),
                "indent": json.loads((packages / f"{name}.json").read_text())["indent"]
                if name in shipped else None,
                "lineComment": LINE_COMMENT[name],
                "hasPackage": name in shipped,
                "hasBlob": name in have,
            }
        )
    (DATA / "languages.json").write_text(
        json.dumps(index, indent=1, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    total = sum(entry["divergences"] for entry in index)
    print(f"\n{len(index)} languages, {total} divergences")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
