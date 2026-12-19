import json
import tempfile
import re
import unittest
from pathlib import Path
from unittest import mock

import formatter_divergence
import manifest
import review_ledger
import score
from test_package_status import _parse_lang, pending_for


class ReviewLedgerScoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.reference = self.root / "reference"
        self.reviews = self.root / "reviews"
        self.reference.mkdir()
        self.tree = self.root / "json__sample.tree.json"
        self.tree.write_text(
            json.dumps(
                {
                    "source_file": "corpus/src/json/sample.json",
                    "root": {"text": "source"},
                }
            )
        )
        for width in (88, 60):
            (self.reference / f"json__sample@{width}.txt").write_text("reference")

    def manifest(self) -> manifest.Manifest:
        path = self.root / "json.toml"
        path.write_text(
            "\n".join(
                (
                    'name = "json"',
                    'extensions = [".json"]',
                    'grammar = "tree-sitter-json==1.0.0"',
                    'grammar_module = "tree_sitter_json"',
                    'injection_aliases = ["json"]',
                    'reference = "prettier --print-width {width}"',
                    'reference_version = "1.0.0"',
                    'reference_width = "flag"',
                    'widths = [88, 60]',
                    'gate3 = "default"',
                )
            )
        )
        return manifest.parse(path)

    def classify(self, outputs: dict[int, score.Run], m=None):
        m = m or self.manifest()

        def invoke(_exe, _tree, width):
            return outputs[width]

        with (
            mock.patch.object(score, "REFERENCE", self.reference),
            mock.patch.object(score, "invoke", side_effect=invoke),
        ):
            return score.reference_agreement(
                self.root, [(self.tree, m)], ledger_root=self.reviews
            )

    def approve(
        self,
        output: str = "house",
        item_id: str = "json/sample.json@60",
        verdict: str = "design limit",
    ):
        digest = formatter_divergence.make(
            "json", "sample.json", 60, output, "reference"
        ).hash
        review_ledger.approve(
            "formatter",
            "json",
            item_id,
            digest,
            verdict,
            "House containers break differently.",
            "reviewer@example.com",
            root=self.reviews,
            reviewed_at="2026-08-16T00:00:00Z",
        )

    def test_reports_unreviewed_then_accepted_with_review_metadata(self):
        outputs = {
            88: score.Run(ok=True, text="reference"),
            60: score.Run(ok=True, text="house"),
        }
        report = self.classify(outputs)
        self.assertEqual(
            (report["accepted"], report["stale"], report["unreviewed"], report["excluded"]),
            (0, 0, 1, 0),
        )
        self.assertFalse(report["review_threshold_met"])

        self.approve()
        ledger_before = (self.reviews / "formatter" / "json.jsonl").read_text()
        report = self.classify(
            outputs
        )

        self.assertEqual(
            (report["accepted"], report["stale"], report["unreviewed"]),
            (1, 0, 0),
        )
        entry = report["by_language"]["json"]
        self.assertEqual(
            entry["accepted_divergences"][0]["review"]["reviewed_by"],
            "reviewer@example.com",
        )
        self.assertEqual(entry["by_width"]["60"]["accepted"], 1)
        self.assertEqual(
            (self.reviews / "formatter" / "json.jsonl").read_text(), ledger_before
        )

    def test_shape_changing_divergence_is_stale_and_a_hard_failure(self):
        self.approve("first shape")
        report = self.classify(
            {
                88: score.Run(ok=True, text="reference"),
                60: score.Run(ok=True, text="different shape"),
            }
        )

        self.assertEqual(report["stale"], 1)
        self.assertEqual(
            report["by_language"]["json"]["stale_divergences"][0]["why"],
            "formatter divergence changed",
        )
        scored = score.Report(submission="submission")
        scored.gates = {"gate": {"pass": True}}
        scored.measures = {"6-reference-agreement": report}
        self.assertTrue(scored.disqualified)

    def test_package_bug_is_a_hard_failure(self):
        self.approve(verdict=review_ledger.DEFECT_VERDICT)
        report = self.classify(
            {
                88: score.Run(ok=True, text="reference"),
                60: score.Run(ok=True, text="house"),
            }
        )

        self.assertEqual((report["defect"], report["accepted"]), (1, 0))
        scored = score.Report(submission="submission")
        scored.gates = {"gate": {"pass": True}}
        scored.measures = {"6-reference-agreement": report}
        self.assertTrue(scored.disqualified)

    def test_review_that_now_agrees_is_stale(self):
        self.approve()
        report = self.classify(
            {
                88: score.Run(ok=True, text="reference"),
                60: score.Run(ok=True, text="reference"),
            }
        )

        self.assertEqual(report["stale"], 1)
        self.assertIn(
            "now agrees",
            report["by_language"]["json"]["stale_divergences"][0]["why"],
        )

    def test_review_cannot_cover_refusal(self):
        self.approve()
        report = self.classify(
            {
                88: score.Run(ok=True, text="reference"),
                60: score.Run(ok=False, refused=True, error="no"),
            }
        )

        self.assertEqual(report["stale"], 1)
        self.assertIn(
            "refuses",
            report["by_language"]["json"]["stale_divergences"][0]["why"],
        )

    def test_a_present_package_that_refuses_is_a_scored_failure_not_pending(self):
        """Only a missing file is pending. A refuse still enters the denominator."""
        packages = self.root / "packages"
        packages.mkdir()
        (packages / "json.json").write_text("{}")

        pending = pending_for(self.root, {"json": self.manifest()})
        report = self.classify(
            {
                88: score.Run(ok=False, refused=True, error="no"),
                60: score.Run(ok=False, refused=True, error="no"),
            }
        )
        scored = score.Report(submission="submission")
        scored.gates = {
            "0-coverage": {
                "pass": False,
                "got": 0,
                "of": 2,
                "what": "formatted every corpus file at every width",
            }
        }
        scored.measures = {"6-reference-agreement": report}
        scored.pending = pending

        self.assertEqual(pending, {})
        self.assertEqual(report["unreviewed"], 2)
        self.assertTrue(
            all(
                item.endswith("(refused)")
                for item in report["by_language"]["json"]["unreviewed_divergences"]
            )
        )
        self.assertTrue(scored.disqualified)

    def test_review_requires_a_reference(self):
        self.approve()
        (self.reference / "json__sample@60.txt").unlink()
        report = self.classify(
            {
                88: score.Run(ok=True, text="reference"),
                60: score.Run(ok=True, text="house"),
            }
        )

        self.assertEqual(report["stale"], 1)
        self.assertIn(
            "reference is missing",
            report["by_language"]["json"]["stale_divergences"][0]["why"],
        )

    def test_review_requires_a_corpus_case(self):
        self.approve(item_id="json/other.json@60")
        report = self.classify(
            {
                88: score.Run(ok=True, text="reference"),
                60: score.Run(ok=True, text="house"),
            }
        )

        self.assertEqual(report["stale"], 1)
        self.assertIn(
            "no corpus comparison",
            report["by_language"]["json"]["stale_divergences"][0]["why"],
        )


class SizeScoreTests(unittest.TestCase):
    def test_highlight_packages_are_not_formatter_download_bytes(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        submission = Path(tmp.name)
        runtime = submission / "runtime-js"
        packages = submission / "packages"
        runtime.mkdir()
        packages.mkdir()
        (runtime / "bundle.js").write_bytes(b"runtime")
        format_package = packages / "json.json"
        format_package.write_bytes(b"format")
        (packages / "json.highlight.json").write_bytes(b"highlight")

        measured = score.sizes(submission, {"json": object()})

        self.assertEqual(measured["js-runtime"], score.gzipped_tree(runtime / "bundle.js"))
        self.assertEqual(measured["packages"], score.gzipped(format_package))
        self.assertEqual(
            measured["total"], measured["js-runtime"] + measured["packages"]
        )

    def test_the_in_tree_runtime_is_the_lang_js_formatter(self):
        # The in-tree submission has no runtime-js/ of its own; measuring it
        # there would score zero bytes.
        src = score.ROOT.parent / "lang-js" / "src"
        measured = score.sizes(score.ROOT, {})
        self.assertGreater(measured["js-runtime"], score.gzipped(src / "bundle.js"))
        self.assertEqual(
            measured["js-runtime"],
            score.gzipped_files([src / name for name in score.FORMATTER_FILES]),
        )

    def test_the_formatter_files_are_bundle_js_and_what_it_imports(self):
        src = score.ROOT.parent / "lang-js" / "src"
        imported = set(
            re.findall(r'from\s+"\./([^"]+)"', (src / "bundle.js").read_text())
        )
        self.assertEqual(set(score.FORMATTER_FILES), {"bundle.js"} | imported)

    def test_a_missing_in_tree_runtime_fails_rather_than_scoring_zero(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        languages = Path(tmp.name) / "languages"
        languages.mkdir()
        with mock.patch.object(score, "ROOT", languages):
            with self.assertRaises(SystemExit) as raised:
                score.sizes(languages, {})
        self.assertIn("bundle.js is missing", str(raised.exception))




class PendingMainTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.submission = Path(tmp.name)
        (self.submission / "packages").mkdir()
        langs = self.submission / "langs"
        langs.mkdir()
        self.manifests = {
            "json": _parse_lang(langs, "json"),
            "toml": _parse_lang(langs, "toml"),
        }

    def run_main(self, selected, *extra):
        report = score.Report(submission="submission")
        with (
            mock.patch.object(score.mf, "bootstrap", return_value=self.manifests),
            mock.patch.object(score.mf, "selected", return_value=selected),
            mock.patch.object(score, "score", return_value=report) as score_run,
            mock.patch.object(
                score.sys,
                "argv",
                ["score.py", str(self.submission), "--json", *extra],
            ),
            mock.patch("builtins.print"),
        ):
            result = score.main()
        return result, report, score_run

    def test_full_roster_with_no_packages_fails_instead_of_scoring_nothing(self):
        # Regression: hiding every package used to make the whole gate pass.
        result, _, score_run = self.run_main(self.manifests)

        self.assertEqual(result, 1)
        score_run.assert_not_called()

    def test_single_pending_language_remains_a_successful_onboarding_state(self):
        result, _, score_run = self.run_main(
            {"toml": self.manifests["toml"]}, "--language", "toml"
        )

        self.assertEqual(result, 0)
        score_run.assert_not_called()

    def test_full_roster_scores_available_packages_while_others_are_pending(self):
        (self.submission / "packages" / "json.json").write_text("{}")

        result, report, score_run = self.run_main(self.manifests)

        self.assertEqual(result, 0)
        self.assertEqual(report.pending, {"toml": "corpus landed, not yet scored"})
        self.assertEqual(score_run.call_args.args[1], {"json": self.manifests["json"]})

    def test_propagation_does_not_empty_a_roster_that_still_has_packages(self):
        langs = self.submission / "langs"
        host = _parse_lang(
            langs,
            "markdown",
            extra=(
                "[[injections]]\n"
                'node = "fenced_code_block"\n'
                'info = "info_string"\n'
                'content = "code_fence_content"\n'
            ),
        )
        self.manifests["markdown"] = host
        (self.submission / "packages" / "json.json").write_text("{}")
        (self.submission / "packages" / "toml.json").write_text("{}")
        (self.submission / "packages" / "markdown.json").write_text("{}")
        # json is present; toml missing would pending markdown via the info
        # site, but json and toml both have packages here. Hide only json.
        (self.submission / "packages" / "json.json").unlink()

        result, report, score_run = self.run_main(self.manifests)

        self.assertEqual(result, 0)
        self.assertEqual(
            report.pending,
            {
                "json": "corpus landed, not yet scored",
                "markdown": "json is pending",
            },
        )
        self.assertEqual(score_run.call_args.args[1], {"toml": self.manifests["toml"]})

    def test_highlight_only_is_reported_and_not_scored(self):
        path = self.submission / "langs" / "sql.toml"
        path.write_text(
            "\n".join(
                (
                    'name = "sql"',
                    'extensions = [".sql"]',
                    'grammar = "tree-sitter-sql==0.3.11"',
                    'grammar_module = "tree_sitter_sql"',
                    'injection_aliases = ["sql"]',
                    "highlight_only = true",
                    'highlight_only_reason = "formatting is deferred"',
                    "",
                )
            )
        )
        sql = manifest.parse(path)
        self.manifests["sql"] = sql
        for name in ("json", "toml"):
            (self.submission / "packages" / f"{name}.json").write_text("{}")

        result, report, score_run = self.run_main(self.manifests)

        self.assertEqual(result, 0)
        self.assertEqual(report.highlight_only, {"sql": "formatting is deferred"})
        self.assertEqual(
            set(score_run.call_args.args[1]),
            {"json", "toml"},
        )

    def test_selecting_only_a_highlight_only_language_passes(self):
        path = self.submission / "langs" / "sql.toml"
        path.write_text(
            "\n".join(
                (
                    'name = "sql"',
                    'extensions = [".sql"]',
                    'grammar = "tree-sitter-sql==0.3.11"',
                    'grammar_module = "tree_sitter_sql"',
                    'injection_aliases = ["sql"]',
                    "highlight_only = true",
                    'highlight_only_reason = "formatting is deferred"',
                    "",
                )
            )
        )
        sql = manifest.parse(path)
        self.manifests["sql"] = sql

        result, _, score_run = self.run_main({"sql": sql}, "--language", "sql")

        self.assertEqual(result, 0)
        score_run.assert_not_called()

    def test_a_host_is_scored_when_its_guest_package_exists(self):
        """A guest that exists and would refuse is still scored, host included."""
        langs = self.submission / "langs"
        self.manifests["markdown"] = _parse_lang(
            langs,
            "markdown",
            extra=(
                "[[injections]]\n"
                'node = "fenced_code_block"\n'
                'info = "info_string"\n'
                'content = "code_fence_content"\n'
            ),
        )
        for name in self.manifests:
            (self.submission / "packages" / f"{name}.json").write_text("{}")
        failed = score.Report(submission="submission")
        failed.gates = {
            "0-coverage": {
                "pass": False,
                "got": 0,
                "of": 4,
                "what": "formatted every corpus file at every width",
            }
        }

        with (
            mock.patch.object(score.mf, "bootstrap", return_value=self.manifests),
            mock.patch.object(score.mf, "selected", return_value=self.manifests),
            mock.patch.object(score, "score", return_value=failed) as score_run,
            mock.patch.object(
                score.sys,
                "argv",
                ["score.py", str(self.submission), "--json"],
            ),
            mock.patch("builtins.print"),
        ):
            result = score.main()

        self.assertEqual(result, 1)
        self.assertEqual(failed.pending, {})
        self.assertEqual(set(score_run.call_args.args[1]), set(self.manifests))


class IncomparableScoreTests(unittest.TestCase):
    """Incomparable files stay gated, but they are not agreement."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.reference = self.root / "reference"
        self.reviews = self.root / "reviews"
        self.reference.mkdir()
        self.sample = self.root / "json__sample.tree.json"
        self.sample.write_text(
            json.dumps(
                {
                    "source_file": "corpus/src/json/sample.json",
                    "root": {"text": "source"},
                }
            )
        )
        self.quotes = self.root / "json__quotes.tree.json"
        self.quotes.write_text(
            json.dumps(
                {
                    "source_file": "corpus/src/json/quotes.json",
                    "root": {"text": "'hello'"},
                }
            )
        )
        for width in (88, 60):
            (self.reference / f"json__sample@{width}.txt").write_text("reference")
            (self.reference / f"json__quotes@{width}.txt").write_text("rewritten")

    def manifest(self, incomparable=None) -> manifest.Manifest:
        path = self.root / "json.toml"
        path.write_text(
            "\n".join(
                (
                    'name = "json"',
                    'extensions = [".json"]',
                    'grammar = "tree-sitter-json==1.0.0"',
                    'grammar_module = "tree_sitter_json"',
                    'injection_aliases = ["json"]',
                    'reference = "prettier --print-width {width}"',
                    'reference_version = "1.0.0"',
                    'reference_width = "flag"',
                    "widths = [88, 60]",
                    'gate3 = "default"',
                )
            )
        )
        parsed = manifest.parse(path)
        if incomparable is None:
            return parsed
        return manifest.Manifest(
            **{**parsed.__dict__, "incomparable": incomparable}
        )

    def classify(self, m, outputs):
        def invoke(_exe, tree, width):
            return outputs[Path(tree).name, width]

        with (
            mock.patch.object(score, "REFERENCE", self.reference),
            mock.patch.object(score, "invoke", side_effect=invoke),
        ):
            return score.reference_agreement(
                self.root,
                [(self.sample, m), (self.quotes, m)],
                ledger_root=self.reviews,
            )

    def test_incomparable_file_does_not_enter_the_denominator(self):
        m = self.manifest({"quotes.json": "prettier re-quotes to minimise escaping"})
        report = self.classify(
            m,
            {
                ("json__sample.tree.json", 88): score.Run(ok=True, text="reference"),
                ("json__sample.tree.json", 60): score.Run(ok=True, text="reference"),
                ("json__quotes.tree.json", 88): score.Run(ok=True, text="ours"),
                ("json__quotes.tree.json", 60): score.Run(ok=True, text="ours"),
            },
        )

        self.assertEqual(report["of"], 2)
        self.assertEqual(report["agreement"], 2)
        self.assertEqual(report["unreviewed"], 0)
        self.assertEqual(report["excluded"], 1)
        language = report["by_language"]["json"]
        self.assertEqual(language["of"], 2)
        self.assertEqual(language["excluded"], 1)
        self.assertEqual(
            language["excluded_files"],
            [
                {
                    "file": "quotes.json",
                    "reason": "prettier re-quotes to minimise escaping",
                }
            ],
        )
        self.assertEqual(language["by_width"]["88"]["of"], 1)
        self.assertEqual(language["by_width"]["60"]["of"], 1)

    def test_the_same_file_is_unreviewed_when_it_is_comparable(self):
        report = self.classify(
            self.manifest(),
            {
                ("json__sample.tree.json", 88): score.Run(ok=True, text="reference"),
                ("json__sample.tree.json", 60): score.Run(ok=True, text="reference"),
                ("json__quotes.tree.json", 88): score.Run(ok=True, text="ours"),
                ("json__quotes.tree.json", 60): score.Run(ok=True, text="ours"),
            },
        )

        self.assertEqual(report["of"], 4)
        self.assertEqual(report["agreement"], 2)
        self.assertEqual(report["unreviewed"], 2)
        self.assertEqual(report["excluded"], 0)

    def test_a_review_of_an_incomparable_file_is_not_an_orphan(self):
        digest = formatter_divergence.make(
            "json", "quotes.json", 60, "ours", "rewritten"
        ).hash
        review_ledger.approve(
            "formatter",
            "json",
            "json/quotes.json@60",
            digest,
            "design limit",
            "Reference rewrites quotes.",
            "reviewer@example.com",
            root=self.reviews,
            reviewed_at="2026-08-16T00:00:00Z",
        )
        report = self.classify(
            self.manifest({"quotes.json": "prettier re-quotes"}),
            {
                ("json__sample.tree.json", 88): score.Run(ok=True, text="reference"),
                ("json__sample.tree.json", 60): score.Run(ok=True, text="reference"),
                ("json__quotes.tree.json", 88): score.Run(ok=True, text="ours"),
                ("json__quotes.tree.json", 60): score.Run(ok=True, text="ours"),
            },
        )

        self.assertEqual(report["stale"], 0)
        self.assertEqual(report["excluded"], 1)


class TabsCountAsColumns(unittest.TestCase):
    """A tab-indented reference is measured in columns, not characters.

    gofmt indents with tabs always, and emacs `scheme-mode` does in 11 of 15
    scheme corpus files. Counting a tab as one character under-measures every
    indented line by seven, so a package that overflows the box is scored as
    fitting it.
    """

    def test_a_tab_indented_line_is_measured_in_columns(self):
        # Two tabs plus 10 characters: 16 columns of indent, 26 in total.
        line = "\t\t0123456789"
        self.assertEqual(len(line), 12)
        self.assertEqual(score.overflow_lines(line, 20, []), 1)
        self.assertEqual(score.overflow_lines(line, 30, []), 0)

    def test_spaces_are_unaffected(self):
        line = " " * 16 + "0123456789"
        self.assertEqual(score.overflow_lines(line, 20, []), 1)
        self.assertEqual(score.overflow_lines(line, 30, []), 0)


class HighlightOnlyCorpusTests(unittest.TestCase):
    """Highlight-only trees must not weaken the full-roster orphan check.

    `score.corpus` errors when a tree has no manifest, but only on a full
    roster: a `--language` subset leaves every other tree out on purpose.
    Comparing that roster to `load_all()` counted highlight-only languages,
    so the lengths never matched and a stray tree was skipped.
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.known = manifest.load_all()

    def _tree(self, name: str, language: str) -> None:
        (self.root / name).write_text(json.dumps({"language": language}))

    def test_highlight_only_trees_are_omitted_and_unknown_trees_still_fail(self):
        self._tree("sql__a.tree.json", "sql")
        self._tree("json__a.tree.json", "json")
        self._tree("zz__a.tree.json", "zz")
        with mock.patch.object(score, "TREES", self.root):
            with self.assertRaises(SystemExit) as caught:
                score.corpus(manifest.formattable(self.known))
        message = str(caught.exception)
        self.assertIn("zz__a.tree.json", message)
        self.assertNotIn("sql__a.tree.json", message)

    def test_a_subset_keeps_its_trees_and_skips_the_rest(self):
        self._tree("sql__a.tree.json", "sql")
        self._tree("json__a.tree.json", "json")
        self._tree("zz__a.tree.json", "zz")
        with mock.patch.object(score, "TREES", self.root):
            got = score.corpus({"json": self.known["json"]})
        self.assertEqual([path.name for path, _ in got], ["json__a.tree.json"])


if __name__ == "__main__":
    unittest.main()
