#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter==0.26.0"]
# ///
"""Measure packages/sql.json against Dave's picks and the compact styles.

    ./harness/sql_style_probe.py
    ./harness/sql_style_probe.py --gallery path/to/sql-gallery.json

Parses the gallery samples with the pinned grammar, formats each at width
80 with fmt-rust and fmt-js, and requires the two runtimes to agree
byte-for-byte. The default gallery is the tracked one-sample fixture
harness/fixtures/sql-style-gallery.json, which is what the unit tests read.
The 14-sample measurement is an external file; pass it with --gallery.
The package is Dave's picks. `dave` compares it to
harness/sql_dave_expected.json, derived from compact-a's gallery renders
(not written by Dave). compact-a compares that same formatting to the
gallery render. compact-b is the package with indent 2 and `fill` in place
of `each` on the select list, parenthesised lists, and SET assignments —
staged through FMT_PACKAGES, because the CLIs load `{language}.json` from a
directory and have no package-path argument.

Comparison case-folds keyword leaves (node types `keyword_*`) on both sides.
Identifier case is not folded: DATE and IDENTITY are identifiers in this
grammar, and a remaining case diff is reported as such rather than as layout.

The 12 corpus files are formatted the same way and checked with the generic
gate-3 signature (reparse, no ERROR, same token sequence, same comments).
SQL stays highlight_only, so its manifest leaves gate3 empty — that is not
"default", and signature() would look for a missing languages/_gate3.py.
generic_signature() is the default structural check without editing the
manifest. Corpus refusals, runtime disagreements, and gate-3 failures
exit 1. A style miss is printed and does not change the exit status. This
probe is the measurement, not a harness gate.
"""

import argparse
import difflib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate3  # noqa: E402
import gen_trees  # noqa: E402
import manifest as mf  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
# The suite's default. A full gallery is an explicit --gallery path, never a
# file outside this checkout.
DEFAULT_GALLERY = Path(__file__).resolve().parent / "fixtures" / "sql-style-gallery.json"
WIDTH = "80"


def fold_keywords(text: str, parser) -> str:
    """Lower keyword leaves. Interior nodes are folded through their leaves."""
    source = bytearray(text.encode())
    tree = parser.parse(bytes(source))

    def walk(node) -> None:
        if node.child_count == 0 and node.type.startswith("keyword_"):
            source[node.start_byte : node.end_byte] = source[
                node.start_byte : node.end_byte
            ].lower()
        for child in node.children:
            walk(child)

    walk(tree.root_node)
    return source.decode()


def case_only(before: str, after: str) -> bool:
    """True when the two strings differ only by case."""
    return before != after and before.lower() == after.lower()


def swap_each_for_fill(value):
    if isinstance(value, list):
        if value and value[0] == "each":
            return ["fill", *[swap_each_for_fill(part) for part in value[1:]]]
        return [swap_each_for_fill(part) for part in value]
    if isinstance(value, dict):
        return {key: swap_each_for_fill(item) for key, item in value.items()}
    return value


def compact_b(package: dict) -> dict:
    """indent 2, and fill the lists whose compact-b render packs."""
    out = json.loads(json.dumps(package))
    out["indent"] = 2
    for name in ("select_expression", "list", "update"):
        out["rules"][name] = swap_each_for_fill(out["rules"][name])
    return out


def format_tree(tree_path: Path, packages: Path) -> tuple[str | None, str | None, str, str]:
    """Return (rust, js, rust_err, js_err). None means that runtime refused."""
    env = {**os.environ, "FMT_PACKAGES": str(packages)}
    rust = subprocess.run(
        [ROOT / "fmt-rust", str(tree_path), WIDTH],
        capture_output=True,
        text=True,
        env=env,
    )
    js = subprocess.run(
        [ROOT / "fmt-js", str(tree_path), WIDTH],
        capture_output=True,
        text=True,
        env=env,
    )
    rust_out = rust.stdout if rust.returncode == 0 else None
    js_out = js.stdout if js.returncode == 0 else None
    return rust_out, js_out, rust.stderr.strip(), js.stderr.strip()


def write_tree(directory: Path, name: str, doc: dict) -> Path:
    path = directory / f"{name}.tree.json"
    path.write_text(json.dumps(doc), encoding="utf-8")
    return path


def stage(directory: Path, package: dict) -> None:
    (directory / "sql.json").write_text(
        json.dumps(package), encoding="utf-8"
    )


def diff_text(got: str, want: str, label: str) -> str:
    lines = difflib.unified_diff(
        want.splitlines(),
        got.splitlines(),
        fromfile=f"{label}.target",
        tofile=f"{label}.got",
        lineterm="",
    )
    return "\n".join(lines)


def gallery_report(parser, manifests, package: dict, gallery: dict) -> int:
    """Print the gallery measurement. Return the number of runtime disagreements.

    Style misses are printed and are not part of the count. dave and compact-a
    share one formatting of the package; a runtime disagreement is counted once.
    `gallery` is the loaded document: samples plus the style output maps.
    """
    styles = {style["id"]: style for style in gallery["styles"]}
    dave = json.loads(
        (Path(__file__).resolve().parent / "sql_dave_expected.json").read_text(
            encoding="utf-8"
        )
    )
    disagreements = 0
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        trees = tmp_path / "trees"
        trees.mkdir()
        a_dir = tmp_path / "a"
        b_dir = tmp_path / "b"
        a_dir.mkdir()
        b_dir.mkdir()
        stage(a_dir, package)
        stage(b_dir, compact_b(package))
        samples = []
        for sample in gallery["samples"]:
            doc, problems = gen_trees.parse_doc(
                manifests["sql"],
                sample["sql"].encode(),
                f"gallery/{sample['id']}.sql",
                manifests,
                {"sql": parser},
            )
            if problems:
                print(f"PARSE {sample['id']}: {problems}")
            samples.append((sample["id"], write_tree(trees, sample["id"], doc)))

        rendered: dict[tuple[str, str], tuple[str, str] | None] = {}
        for key, pkg_dir in (("pkg", a_dir), ("b", b_dir)):
            for sid, tree in samples:
                rust, js, rust_err, js_err = format_tree(tree, pkg_dir)
                if rust is None or js is None or rust != js:
                    disagreements += 1
                    rendered[(key, sid)] = None
                    print(f"\n### {sid}  RUNTIME ({key})")
                    if rust != js and rust is not None and js is not None:
                        print("rust and js disagree")
                        print(diff_text(js, rust, sid)[:2000])
                    if rust is None:
                        print(f"rust refuse: {rust_err}")
                    if js is None:
                        print(f"js refuse: {js_err}")
                    continue
                rendered[(key, sid)] = (rust, js)

        comparisons = (
            ("dave", "pkg", dave["outputs"]),
            ("compact-a", "pkg", styles["compact-a"]["outputs"]),
            ("compact-b", "b", styles["compact-b"]["outputs"]),
        )
        for style, key, outputs in comparisons:
            exact = 0
            case_leftover = 0
            print(f"\n## {style}")
            for sid, _tree in samples:
                got = rendered[(key, sid)]
                if got is None:
                    print(f"{sid}: runtime disagreement, see above")
                    continue
                rust, _js = got
                target = outputs[sid]
                got_f = fold_keywords(rust, parser)
                want_f = fold_keywords(target, parser)
                if got_f == want_f:
                    exact += 1
                    print(f"{sid}: exact")
                    continue
                if case_only(got_f, want_f):
                    case_leftover += 1
                    print(f"{sid}: identifier-case only")
                    continue
                print(f"\n### {sid}")
                print(diff_text(got_f, want_f, sid))
            print(
                f"\n{style}: {exact}/{len(samples)} exact after keyword fold, "
                f"{case_leftover}/{len(samples)} differ only by non-keyword case"
            )
    return disagreements


def corpus_report(parser, manifests, package: dict) -> int:
    """Format the corpus. Return refusals, runtime disagreements, and gate-3 failures.

    A parse note is printed and is not a failure: the file is still formatted
    and checked. Style is not judged here.
    """
    print("\n## corpus gate 3")
    failures = 0
    manifest = manifests["sql"]
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        pkg_dir = tmp_path / "pkg"
        pkg_dir.mkdir()
        stage(pkg_dir, package)
        trees = tmp_path / "trees"
        trees.mkdir()
        for path in sorted((ROOT / "corpus" / "src" / "sql").glob("*.sql")):
            source = path.read_text(encoding="utf-8")
            doc, problems = gen_trees.parse_doc(
                manifest,
                source.encode(),
                str(path.relative_to(ROOT)),
                manifests,
                {"sql": parser},
            )
            tree = write_tree(trees, path.stem, doc)
            rust, js, rust_err, js_err = format_tree(tree, pkg_dir)
            if problems:
                print(f"{path.name}: parse {problems}")
            if rust is None or js is None or rust != js:
                failures += 1
                print(f"{path.name}: RUNTIME rust={rust_err or 'ok'} js={js_err or 'ok'}")
                continue
            before = gate3.generic_signature(
                source, manifest, parser, manifests, {"sql": parser}
            )
            after = gate3.generic_signature(
                rust, manifest, parser, manifests, {"sql": parser}
            )
            if before is None or after is None or before != after:
                failures += 1
                print(f"{path.name}: gate3 FAIL")
                print(_gate3_why(before, after)[:800])
            else:
                print(f"{path.name}: gate3 ok ({len(rust)} bytes)")
    print(f"\ncorpus failures: {failures}")
    return failures


def _gate3_why(before, after) -> str:
    """Why two generic signatures differ.

    gate3.describe() loads a language override whenever gate3 is not
    "default". A highlight-only manifest stores "", so describe would look
    for languages/_gate3.py. The structural half is the same function the
    default path prints.
    """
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
        return "embedded regions differ"
    return gate3._describe_generic(before[1], after[1])


def main(gallery_path: Path | None = None) -> int:
    manifests = mf.bootstrap()
    parser = mf.parser_for(manifests["sql"])
    package = json.loads((ROOT / "packages" / "sql.json").read_text(encoding="utf-8"))
    path = DEFAULT_GALLERY if gallery_path is None else gallery_path
    gallery = json.loads(path.read_text(encoding="utf-8"))
    disagreements = gallery_report(parser, manifests, package, gallery)
    corpus_failures = corpus_report(parser, manifests, package)
    # Style misses stay in the gallery printout. Runtime disagreement and a
    # corpus correctness failure are the only exits.
    return 1 if disagreements or corpus_failures else 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--gallery",
        type=Path,
        default=DEFAULT_GALLERY,
        help="gallery JSON (default: the tracked one-sample fixture)",
    )
    return parser.parse_args(argv)


if __name__ == "__main__":
    raise SystemExit(main(parse_args().gallery))
