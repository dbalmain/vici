import re
import subprocess
import unittest
from pathlib import Path


# Onboarding writes into corpus/, harness/languages/, and packages/ — see
# docs/onboarding/WORKFLOW.md. A top-level directory with no reader is how
# testdata/ landed; adding one without updating this set is the failure.
TOP_LEVEL_DIRECTORIES = {
    "corpus",
    "docs",
    "harness",
    "packages",
    "proposals",
    "reference",
    "runtime-js",
    "spike",
    "web",
}

ROOT = Path(__file__).resolve().parent.parent
# This tree is `languages/` inside the vici repository. The code it built on
# (the editor, and later the language runtime) lives beside it at the repo
# root, so routes are checked against the whole repository.
REPO = ROOT.parent
BASE = ROOT.relative_to(REPO).as_posix() + "/"

# The repository's own top-level directories, read from what git tracks so
# that build output and installs (`target/`, `node_modules/`) do not count.
REPO_DIRECTORIES = {
    "crates",
    "docs",
    "editor-js",
    "js",
    "languages",
    "scripts",
}

# Root paths that prose under `languages/` may name: the code that left this
# tree. The rest of the root's names collide with words that prose here uses in
# other senses (`crates/` in another project, `js/` under `web/`).
MOVED_OUT = {
    "editor-js/",
    "crates/vici-lang/",
    "crates/vici-lang-tools/",
}

# Directories that used to be here and moved to the repo root. Prose that
# still names them is checked, so it fails until it is rewritten to the new
# root path, rather than silently going unchecked.
RETIRED = {
    "rust",
}

# Plans name the paths they will create, so they are not routes yet.
UNCHECKED_DOCUMENTS = frozenset({
    "docs/plans/merge-edit-tools.md",
})


class RepoLayoutTests(unittest.TestCase):
    def test_top_level_directories_are_the_routed_set(self):
        found = {
            path.name
            for path in ROOT.iterdir()
            if path.is_dir() and not path.name.startswith(".")
        }
        self.assertEqual(found, TOP_LEVEL_DIRECTORIES)

    def test_repo_directories_are_the_routed_set(self):
        found = {
            path.split("/", 1)[0]
            for path in _tracked()
            if "/" in path and not path.startswith(".")
        }
        self.assertEqual(found, REPO_DIRECTORIES)

# A backticked repo path in tracked prose is a route, and a route that goes
# nowhere is a defect of whatever change broke it. Three landed in one week:
# `docs/onboarding/FINDINGS.md` named a report that lived only on
# `spike/rust-subwidth`; `docs/a2-inline-price.md` -- written on a spike branch
# and landed here alone -- labelled seven files "(tracked)" when three had
# stayed behind; and `docs/parse-all-languages.md` named a scanner under
# `spike/scanner-vm/` after it moved to `harness/scanners/`. None is visible to
# any other gate: the prose is valid, the build is green, and only a reader
# following the path finds out.

# Branch names share a prefix with real paths -- `spike/` is both a tracked
# directory and a branch namespace -- so prose citing a branch must be
# distinguished from prose citing a file. This list is tracked rather than read
# from `refs/heads/`, because a fresh clone has only `main` locally and a gate
# that consults the author's refs is green for its author and red for everyone
# else. Whether these branches still exist is a maintenance question, not a
# question for the default suite -- and on 2026-09-20 three of these were
# renamed under `archive/`, which changed nothing here: the frozen notes in
# `.ai/` still spell the pre-rename names, and a set read from refs would have
# gone red on prose that was never wrong.
BRANCH_REFERENCES = frozenset({
    "spike/a2-price",
    "spike/alignment",
    "spike/cell-node",
    "spike/cell-node-agy",
    "spike/rust-alignment",
    "spike/rust-subwidth",
})

# Paths that are deliberately absent, each scoped to the document that names it
# and each with a reason. Scoping is the point: a global exception would let the
# same wrong instruction reappear in a different file, which is the defect this
# check exists to catch.
UNRESOLVED_BY_DESIGN = {
    # A file the reader is told to create and delete again.
    ("ROADMAP.md", "crates/vici/tests/probe.rs"),
    # Written for edit-tools before the move; the move's docs step replaces it.
    ("languages/docs/editor-architecture.md", "editor-js/pnpm-lock.yaml"),
    # Working notes under .ai/ were left behind in the archived edit-tools
    # repo when this tree was copied into vici; these documents still cite them.
    ("languages/docs/onboarding/FINDINGS.md", ".ai/done-fits-suffix.md"),
    ("languages/docs/onboarding/FINDINGS.md", ".ai/done-share-line.md"),
    ("languages/REVIEW.md", ".ai/done-share-line.md"),
    ("languages/docs/onboarding/LEDGER.md", ".ai/done-trail-pin.md"),
    ("languages/docs/prose-projection.md", ".ai/reviews/a2/q30/report.md"),
    # Build outputs, gitignored and named to tell a reader what to run or what
    # a tool wrote.
    ("languages/DESIGN.md", "web/data/blobs/"),
    ("languages/README.md", "web/data/blobs/"),
    ("languages/REVIEW.md", "web/vendor/"),
    ("languages/docs/editor-architecture.md", "web/data/"),
    ("languages/docs/editor-architecture.md", "web/vendor/"),
    ("languages/web/README.md", "web/data/"),
    ("languages/web/README.md", "web/vendor/"),
    ("languages/docs/a2-inline-price.md", "web/data/blobs/markdown.blob.json"),
    ("languages/docs/a2-inline-price.md", "web/data/blobs/markdown_inline.blob.json"),
    # Prospective: both documents discuss what writing an Aven package *would*
    # involve. No such package is planned to exist here.
    ("languages/docs/highlight-design.md", "packages/aven.json"),
    ("languages/docs/tree-interface-probe.md", "packages/aven.json"),
    # Retained on `archive/spike/a2-price` on purpose -- `E2-COVERAGE.json`
    # is 1.2 MB of generated measurement and these regenerate it against the
    # predicate it measured. Appendix B of that file says so at each entry.
    ("languages/docs/a2-inline-price.md", "harness/probe_a2_coverage.py"),
    ("languages/docs/a2-inline-price.md", "harness/probe_a2_driver.mjs"),
    # Frozen-note spellings: a typo for `corpus/reference`, and a corpus case id
    # written without its extension.
    # The findings log names this path *as the defect* -- it moved to
    # `harness/scanners/` in `45c76a1` and `docs/parse-all-languages.md` did not
    # follow. Quoting a dead path to say why it was dead is the one case where
    # tracked prose should name something absent, and scoping the pair to
    # REVIEW.md means restoring the wrong path in the document it broke still
    # fails -- which a global exception did not.
    ("languages/REVIEW.md", "spike/scanner-vm/toml.program.js"),
    # Same path, same reason, in the review record that found it. Enumerating
    # these rather than exempting `.ai/reviews/**` wholesale is deliberate: a
    # blanket rule would let a genuinely wrong route hide in a review note, and
    # the reviewer who asked for document scoping also said that generating
    # exemptions automatically would undermine the check.
    # Frozen notes written while the editor lived in `web/js/`; it moved to
    # `editor-js/src/` and `editor-js/test/` when it became a package (D54).
}

_PATH_IN_PROSE = re.compile(r"`([A-Za-z0-9_./-]+)`")


def _tracked() -> set[str]:
    """Every tracked file, relative to the repository root."""
    out = subprocess.run(
        ["git", "ls-files"], cwd=REPO, capture_output=True, text=True, check=True
    )
    return set(out.stdout.split())


def _bases(document: str) -> tuple[str, ...]:
    """Where a path written in `document` may be rooted.

    Prose under `languages/` was written when that tree was a repository of
    its own, so its paths are relative to `languages/`. Prose that names code
    which has since moved to the repo root uses the root path instead. Either
    resolves; anything else in the repository is relative to the root.
    """
    return (BASE, "") if document.startswith(BASE) else ("",)


def _resolves(path: str, tracked: set[str], document: str) -> bool:
    """A tracked file, a tracked directory, or a corpus case id.

    Case ids are spelled `<language>/<file>` in reviews and ledgers -- the same
    id the scorer prints -- and live under `languages/corpus/src/`.
    """
    bare = path.rstrip("/")
    for base in _bases(document):
        full = base + bare
        if full in tracked or f"{BASE}corpus/src/{bare}" in tracked:
            return True
        if any(entry.startswith(full + "/") for entry in tracked):
            return True
    return False


def broken_routes(
    documents: dict[str, str], tracked: set[str]
) -> dict[str, set[str]]:
    """Backticked repo paths in `documents` that do not resolve.

    Takes the documents as text rather than reading them, so the negative
    control below can drive this exact function -- extraction, prefix filter,
    scoped exceptions and resolution -- on a synthetic page. A control that
    called `_resolves` directly would pass even if the regex matched nothing,
    which is the shape of vacuous gate this file exists to prevent.
    """
    repo_roots = tuple(f"{name}/" for name in REPO_DIRECTORIES)
    language_roots = tuple(
        f"{name}/" for name in TOP_LEVEL_DIRECTORIES | RETIRED
    ) + tuple(MOVED_OUT) + (".ai/",)
    broken: dict[str, set[str]] = {}
    for name, text in documents.items():
        if name in UNCHECKED_DOCUMENTS:
            continue
        roots = language_roots if name.startswith(BASE) else repo_roots
        for match in _PATH_IN_PROSE.finditer(text):
            path = match.group(1)
            if not path.startswith(roots):
                continue
            if path in BRANCH_REFERENCES:
                continue
            if (name, path) in UNRESOLVED_BY_DESIGN:
                continue
            if not _resolves(path, tracked, name):
                broken.setdefault(path, set()).add(name)
    return broken


class ProseRoutesResolveTests(unittest.TestCase):
    def setUp(self):
        self.tracked = _tracked()
        self.documents = {
            name: (REPO / name).read_text(errors="replace")
            for name in sorted(self.tracked)
            if name.endswith(".md")
        }

    def test_every_backticked_repo_path_in_tracked_prose_exists(self):
        self.assertEqual(
            broken_routes(self.documents, self.tracked),
            {},
            "tracked prose names repository paths that are not here. Either "
            "land the file, reword the sentence to say where it lives, or add "
            "the (document, path) pair to UNRESOLVED_BY_DESIGN with a reason.",
        )

    def test_the_scan_is_actually_looking(self):
        """The negative control, through the real extraction.

        A regex that matched nothing, a prefix filter that excluded everything,
        or an exception applied too widely would each leave the test above
        green. Driving a synthetic page through `broken_routes` catches all
        three, because the assertion names the route it must report.
        """
        page = "Run `harness/no_such_probe.py` against `harness/score.py`.\n"

        found = broken_routes({"languages/synthetic.md": page}, self.tracked)

        self.assertEqual(
            found, {"harness/no_such_probe.py": {"languages/synthetic.md"}}
        )

    def test_a_root_page_resolves_against_the_root_only(self):
        """The same route is good under `languages/` and broken at the root."""
        page = "See `harness/score.py` and `editor-js/src/index.js`.\n"

        self.assertEqual(broken_routes({"languages/x.md": page}, self.tracked), {})
        self.assertEqual(
            broken_routes({"languages/x.md": "`editor-js/no_such.js`"}, self.tracked),
            {"editor-js/no_such.js": {"languages/x.md"}},
        )
        self.assertEqual(
            broken_routes({"docs/x.md": page.replace("harness/", "js/no_such/")}, self.tracked),
            {"js/no_such/score.py": {"docs/x.md"}},
        )

    def test_an_exception_is_scoped_to_the_document_that_earned_it(self):
        """Restoring a known-wrong path in the document it broke must fail.

        `REVIEW.md` may quote `spike/scanner-vm/toml.program.js` because its
        findings entry explains that the path is dead. The same string in
        `docs/parse-all-languages.md` is the original defect.
        """
        quoted = "It moved from `spike/scanner-vm/toml.program.js`.\n"

        review = "languages/REVIEW.md"
        other = "languages/docs/parse-all-languages.md"
        self.assertEqual(broken_routes({review: quoted}, self.tracked), {})
        self.assertEqual(
            broken_routes({other: quoted}, self.tracked),
            {"spike/scanner-vm/toml.program.js": {other}},
        )

    def test_no_exception_outlives_its_reason(self):
        """Otherwise the list stops describing deliberate absences."""
        resolved = {
            (name, path)
            for name, path in UNRESOLVED_BY_DESIGN
            if _resolves(path, self.tracked, name)
        }

        self.assertEqual(
            resolved,
            set(),
            "these paths are allowlisted but now exist; drop the pairs so the "
            "set keeps describing only deliberate absences.",
        )

    def test_every_exception_names_a_document_that_exists(self):
        """A pair keyed on a renamed file silently exempts nothing."""
        orphans = {
            (name, path)
            for name, path in UNRESOLVED_BY_DESIGN
            if name not in self.tracked
        }

        self.assertEqual(orphans, set())

    def test_a_branch_reference_is_not_read_as_a_path(self):
        """`spike/` is both a tracked directory and a branch namespace."""
        page = "See `spike/a2-price` and `spike/scanner-vm/vm.js`.\n"
        doc = "languages/docs/x.md"

        self.assertEqual(broken_routes({doc: page}, self.tracked), {})
        self.assertFalse(_resolves("spike/a2-price", self.tracked, doc))
        self.assertTrue(_resolves("spike/scanner-vm", self.tracked, doc))
