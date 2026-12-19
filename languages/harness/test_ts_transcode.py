"""Unit tests for the ts_lex recoverer and the interval algebra under it.

`python3 -m unittest discover -s harness` picks these up, so `./test.sh` runs
them. `InterpreterSuiteTest` shells out to `node --test harness/ts_lr.test.mjs`
through `node_suite`, which is how the JavaScript half reaches the same gate
without editing `test.sh` -- a shared file that four other tracks are also
touching.

Everything here covers behaviour the frozen corpus cannot reach. The corpus is
3 JSON files and 16 Go files; `docs/parse-tables-spike.md` measures how little
of the blob that exercises.
"""

import json
import re
import subprocess
import unittest
from pathlib import Path

import node_suite
import ts_transcode as tt
from mutate import mutated

HARNESS = Path(__file__).resolve().parent

# A synthetic `parser.c` carrying only what the recoverer reads.
SOURCE = """
enum ts_symbol_identifiers {
  sym_word = 1,
  sym_nl = 2,
};

static const TSCharacterRange sym_word_character_set_1[] = {
  {'A', 'Z'}, {'a', 'z'},
};

static bool ts_lex(TSLexer *lexer, TSStateId state) {
  START_LEXER();
  eof = lexer->eof(lexer);
  switch (state) {
    case 0:
      if (eof) ADVANCE(4);
      ADVANCE_MAP(
        'a', 1,
        'b', 2,
      );
      if (set_contains(sym_word_character_set_1, 2, lookahead)) ADVANCE(1);
      if ((!eof && lookahead == 00) ||
          lookahead == '\\n') ADVANCE(3);
      if (lookahead != 0 &&
          lookahead != '\\n') SKIP(0);
      END_STATE();
    case 1:
      ACCEPT_TOKEN(sym_word);
      if ((lookahead < 'a' || 'z' < lookahead)) ADVANCE(2);
      END_STATE();
    case 2:
      ADVANCE(1);
      END_STATE();
    case 3:
      ACCEPT_TOKEN(sym_nl);
      END_STATE();
    case 4:
      ACCEPT_TOKEN(ts_builtin_sym_end);
      END_STATE();
    default:
      return false;
  }
}
"""

INT32_MIN, INT32_MAX = -(2**31), 2**31 - 1


class CStringTest(unittest.TestCase):
    def test_nul_truncates(self):
        # tree-sitter-go names its EOF terminator "\0". As a C string that is
        # the empty name, and the node's type is "" -- not "\x00".
        self.assertEqual(tt.c_string(r'"\0"'), "")
        self.assertEqual(tt.c_string(r'"ab\0cd"'), "ab")

    def test_c_escapes_json_does_not_have(self):
        self.assertEqual(tt.c_string(r'"\'"'), "'")
        self.assertEqual(tt.c_string(r'"\v"'), "\v")
        self.assertEqual(tt.c_string(r'"a\tb"'), "a\tb")


class CharLiteralTest(unittest.TestCase):
    def test_double_zero_is_zero(self):
        # `lookahead == 00` is a generator bug (parse-survey.md 3f): the
        # `\0` branch writes "lookahead == 0" then appends another 0. Harmless
        # in C, where 00 is octal zero.
        syms = tt.Symbols("enum ts_symbol_identifiers {\n  sym_a = 1,\n};")
        self.assertEqual(syms.value("00"), 0)
        self.assertEqual(syms.value("0"), 0)

    def test_escapes(self):
        self.assertEqual(tt.char_literal(r"'\n'"), 10)
        self.assertEqual(tt.char_literal(r"'\\'"), 92)
        self.assertEqual(tt.char_literal(r"'\''"), 39)
        self.assertEqual(tt.char_literal(r"'\x7f'"), 127)


class IntervalTest(unittest.TestCase):
    def test_complement_spans_the_whole_int32_line(self):
        # `lookahead != 0` must accept -1, the UTF-8 decode-error value, so the
        # domain cannot be [0, 0x10FFFF].
        got = tt.complement([(0, 0)])
        self.assertEqual(got, [(INT32_MIN, -1), (1, INT32_MAX)])

    def test_adjacent_ranges_merge(self):
        self.assertEqual(tt.norm([(1, 3), (4, 6)]), [(1, 6)])

    def test_intersect_and_union(self):
        self.assertEqual(tt.intersect([(1, 10)], [(5, 20)]), [(5, 10)])
        self.assertEqual(tt.union([(1, 3)], [(10, 12)]), [(1, 3), (10, 12)])


class CondTest(unittest.TestCase):
    def test_contradiction_emits_an_empty_set_not_an_absent_guard(self):
        # `lookahead < 0 && lookahead >= 0`. The interpreter must read the empty
        # set as "false", never as "no character test"; op 3 is the encoding for
        # a genuinely unconditional action.
        cond = tt.ranges_cond(tt.cmp_ranges("lookahead", "<", 0)).intersect(
            tt.ranges_cond(tt.cmp_ranges("lookahead", ">=", 0))
        )
        self.assertEqual(cond.emit(0, 7), [2, tt.ANY_EOF, [], 0, 7])

    def test_full_domain_has_a_non_empty_representation(self):
        cond = tt.ranges_cond(tt.ALL)
        self.assertEqual(cond.emit(0, 7), [2, tt.ANY_EOF, [INT32_MIN, INT32_MAX], 0, 7])

    def test_eof_only_and_not_eof_collapse(self):
        self.assertEqual(tt.Cond(tt.ALL, []).emit(0, 3)[:2], [2, tt.IS_EOF])
        self.assertEqual(tt.Cond([], tt.ALL).emit(0, 3)[:2], [2, tt.NOT_EOF])

    def test_disagreeing_clauses_need_the_split_encoding(self):
        # (!eof && lookahead == 0) || lookahead == '\n'
        cond = tt.Cond([], [(0, 0)]).union(tt.ranges_cond([(10, 10)]))
        op = cond.emit(0, 3)
        self.assertEqual(op[0], 4, "an eof-dependent guard cannot collapse to op 2")
        self.assertEqual(op[1], [0, 0, 10, 10], "not at eof: NUL or newline")
        self.assertEqual(op[2], [10, 10], "at eof: newline only")


class LexRecoveryTest(unittest.TestCase):
    def setUp(self):
        self.syms = tt.Symbols(SOURCE)
        self.sets = tt.parse_charsets(SOURCE)
        self.states = tt.parse_lex_fn(SOURCE, "ts_lex", self.syms, self.sets)

    def test_character_set_is_found_without_const(self):
        # 0.23/0.24-era generators emit `static TSCharacterRange`, not
        # `static const`. haskell, kotlin, typescript and xml all do.
        source = mutated(SOURCE, "static const TSCharacterRange", "static TSCharacterRange")
        sets = tt.parse_charsets(source)
        self.assertEqual(sets["sym_word_character_set_1"], [(65, 90), (97, 122)])

    def test_every_case_becomes_a_state(self):
        self.assertEqual(len(self.states), 5)

    def test_eof_guard_is_first_and_carries_the_eof_mode(self):
        first = self.states[0]["o"][0]
        self.assertEqual(first, [2, tt.IS_EOF, [INT32_MIN, INT32_MAX], 0, 4])

    def test_advance_map_keeps_its_order(self):
        self.assertEqual(self.states[0]["o"][1], [1, [ord("a"), 1, ord("b"), 2]])

    def test_set_contains_expands_to_the_table(self):
        self.assertEqual(self.states[0]["o"][2], [2, tt.ANY_EOF, [65, 90, 97, 122], 0, 1])

    def test_eof_split_guard_recovers_as_op_4(self):
        op = self.states[0]["o"][3]
        self.assertEqual(op, [4, [0, 0, 10, 10], [10, 10], 0, 3])

    def test_negated_conjunction_becomes_one_interval_set(self):
        # `lookahead != 0 && lookahead != '\n'` -> SKIP
        op = self.states[0]["o"][4]
        self.assertEqual(op, [2, tt.ANY_EOF, [INT32_MIN, -1, 1, 9, 11, INT32_MAX], 1, 0])

    def test_accept_token_then_negated_range(self):
        self.assertEqual(self.states[1]["o"][0], [0, self.syms.sym["sym_word"]])
        self.assertEqual(
            self.states[1]["o"][1],
            [2, tt.ANY_EOF, [INT32_MIN, 96, 123, INT32_MAX], 0, 2],
        )

    def test_unconditional_advance_is_op_3(self):
        # The generator can emit a bare ADVANCE when the character set
        # simplifies away; it does not in any pinned grammar, so this is the
        # only place it is exercised.
        self.assertEqual(self.states[2]["o"], [[3, 0, 1]])

    def test_unknown_construct_raises_rather_than_being_skipped(self):
        broken = mutated(SOURCE, "if (eof) ADVANCE(4);", "lexer->mark_end(lexer);")
        with self.assertRaises(tt.Unrecognised):
            tt.parse_lex_fn(broken, "ts_lex", self.syms, self.sets)

    def test_unknown_character_set_raises(self):
        broken = mutated(SOURCE, "sym_word_character_set_1, 2,", "nonexistent_set, 2,")
        with self.assertRaises(tt.Unrecognised):
            tt.parse_lex_fn(broken, "ts_lex", self.syms, self.sets)

    def test_wrong_character_set_length_raises(self):
        broken = mutated(
            SOURCE, "sym_word_character_set_1, 2,", "sym_word_character_set_1, 3,"
        )
        with self.assertRaises(tt.Unrecognised):
            tt.parse_lex_fn(broken, "ts_lex", self.syms, self.sets)


class InterpreterSuiteTest(unittest.TestCase):
    def test_javascript_lexer_tests_pass(self):
        node_suite.assert_passed(self, "ts_lr.test.mjs", 19)


class ScannerPortTest(unittest.TestCase):
    """The ported external scanners, against what the real C scanners did.

    Two separate hazards, so two separate gates.

    `--check` catches a `.svm` that no longer matches the source it was
    assembled from -- the hazard `spike/scanner-vm/build-svm.js` was written
    for, when a committed artifact had been produced by a command nobody could
    re-run.

    The replay catches a port that is wrong. Its floor is a **call count**, not
    an exit status: a replay that stops finding traces, or a scanner that quietly
    stops being replayed, exits 0 with nothing done and would read green
    forever. The numbers below are what the committed traces contain, so a drop
    is as much a failure as a mismatch.

    The state count is floored separately for the same reason. xml is the first
    port that carries state across tokens, and its serialize/deserialize
    correspondence is a different check from its scan behaviour -- one that a
    replay could stop performing while still walking every call.
    """

    # toml 230 scan calls, css 461, xml 803, html 1102, rust 943, yaml 1480,
    # ruby 1905, python 2199, javascript 2525, kotlin 2548, haskell 2721,
    # typescript 2858, markdown 6515, markdown_inline 20629, powershell 398,
    # csharp 1134, php 305, cpp 62, lua 2593,
    # dart 4601, hcl 4583, swift 4050, bash 2347, julia 925,
    # ocaml 2012, elixir 2884, cmake 2088, nix 673, scala 9890,
    # fsharp 8067, sql 328.
    # Every external scanner but perl's is ported, so these are regression
    # checks rather than a ratchet -- and they only work if they are raised
    # when one is added. Set against the totals `ts_scanner_replay.mjs --all` reports, so
    # a scanner that stops being replayed takes the sum below the floor
    # instead of hiding under a number left over from a smaller set. A2.0's
    # inline port is 44% of the calls on its own, and the previous floor of
    # 22617 would not have noticed losing all of it; markdown's own count
    # more than doubled at the same time, when `trace_scanner.c` stopped
    # truncating its log at 65,535 bytes.
    MIN_SCANNER_CALLS = 93859
    MIN_SCANNER_STATES = 18762
    MIN_PORTED_LANGUAGES = 31

    def _run(self, script: str, *args: str) -> str:
        result = subprocess.run(
            ["node", str(HARNESS / script), *args], capture_output=True, text=True
        )
        report = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, report)
        return result.stdout

    def test_packed_scanners_match_their_source(self):
        out = self._run("ts_scanner_build.mjs", "--check")
        self.assertGreaterEqual(
            len(re.findall(r"up to date", out)), self.MIN_PORTED_LANGUAGES, out
        )

    def test_ports_replay_the_recorded_calls(self):
        out = self._run("ts_scanner_replay.mjs", "--all")
        self.assertNotIn("MISMATCH", out)
        self.assertGreaterEqual(
            len(re.findall(r"no mismatches", out)), self.MIN_PORTED_LANGUAGES, out
        )
        calls = sum(int(n.replace(",", "")) for n in re.findall(r"(\d+) calls", out))
        self.assertGreaterEqual(calls, self.MIN_SCANNER_CALLS, out)
        states = sum(int(n.replace(",", "")) for n in re.findall(r"(\d+) states", out))
        self.assertGreaterEqual(states, self.MIN_SCANNER_STATES, out)

    def test_an_unfinished_or_stale_trace_is_a_mismatch(self):
        # An empty file, a truncated one, or one recorded from different bytes
        # used to replay as an input that never calls the scanner, adding
        # nothing to the floors. Each now fails the replay; the untouched copy
        # is the control that proves the copied directory replays at all.
        import tempfile

        language = "julia"
        with tempfile.TemporaryDirectory() as tmp:
            traces = Path(tmp) / language
            traces.mkdir()
            # Read and write rather than shutil.copy: the write audit in
            # check_test_writes.py refuses any copy that names a repo path.
            for trace in (HARNESS.parent / "corpus" / "scanner-traces" / language).glob("*.jsonl"):
                (traces / trace.name).write_bytes(trace.read_bytes())
            control = subprocess.run(
                ["node", str(HARNESS / "ts_scanner_replay.mjs"), "--traces", tmp, language],
                capture_output=True, text=True)
            self.assertEqual(control.returncode, 0, control.stdout + control.stderr)
            self.assertIn("no mismatches", control.stdout)

            victims = sorted(p for p in traces.glob("*.jsonl") if p.stat().st_size > 200)[:3]
            empty, truncated, stale = victims
            empty.write_text("")
            lines = truncated.read_text().splitlines(keepends=True)
            truncated.write_text("".join(lines[: len(lines) // 2]))
            end = json.loads(stale.read_text().splitlines()[-1])
            end["source_sha256"] = "0" * 64
            stale.write_text("".join(stale.read_text().splitlines(keepends=True)[:-1])
                             + json.dumps(end) + "\n")
            broken = subprocess.run(
                ["node", str(HARNESS / "ts_scanner_replay.mjs"), "--traces", tmp, language],
                capture_output=True, text=True)
        self.assertEqual(broken.returncode, 1, broken.stdout)
        self.assertIn("3 MISMATCHES", broken.stdout)
        self.assertIn(f"{empty.stem}: trace has no end record", broken.stdout)
        self.assertIn(f"{truncated.stem}: trace has no end record", broken.stdout)
        self.assertIn(f"{stale.stem}: source changed", broken.stdout)

    def test_record_out_and_replay_traces_agree_and_require_coverage(self):
        # Round 2: the recorder wrote `--out DIR` flat while the replay read
        # DIR/<language>, and the replay skipped a missing directory and
        # walked only the files it found. So a flat recording, an empty
        # directory and a missing file all exited 0.
        import contextlib
        import io
        import sys
        import tempfile
        from unittest import mock

        import ts_scanner_record as rec

        language = "julia"
        committed = HARNESS.parent / "corpus" / "scanner-traces" / language

        def replay(root):
            return subprocess.run(
                ["node", str(HARNESS / "ts_scanner_replay.mjs"), "--traces", str(root), language],
                capture_output=True, text=True)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # The recorder's real main decides where a language's traces go.
            seen = []
            # --keep: without it main deletes the build directory in the checkout.
            argv = ["ts_scanner_record.py", language, "--out", str(root / "rec"), "--keep"]
            def record(name, out, jobs):
                seen.append(out)
                return {"language": name, "externals": 0, "files": 0, "calls": 0,
                        "per_file": {}}

            with mock.patch.object(rec, "record", record), \
                    mock.patch.object(sys, "argv", argv), \
                    contextlib.redirect_stdout(io.StringIO()):
                rec.main()
            self.assertEqual(seen, [root / "rec" / language])

            flat = root / "flat"
            flat.mkdir()
            for trace in committed.glob("*.jsonl"):
                (flat / trace.name).write_bytes(trace.read_bytes())
            (root / "empty" / language).mkdir(parents=True)
            partial = root / "partial" / language
            partial.mkdir(parents=True)
            traces = sorted(committed.glob("*.jsonl"))
            for trace in traces[1:]:
                (partial / trace.name).write_bytes(trace.read_bytes())
            nested = root / "nested" / language
            nested.mkdir(parents=True)
            for trace in traces:
                (nested / trace.name).write_bytes(trace.read_bytes())

            results = {name: replay(root / name) for name in ("flat", "empty", "partial", "nested")}

        for name in ("flat", "empty"):
            self.assertEqual(results[name].returncode, 1, results[name].stdout)
            self.assertIn(f"{len(traces)} MISMATCHES", results[name].stdout)
        self.assertEqual(results["partial"].returncode, 1, results["partial"].stdout)
        self.assertIn(f"{traces[0].stem}: no trace in", results["partial"].stdout)
        # The control: the same files in the agreed layout replay clean.
        self.assertEqual(results["nested"].returncode, 0, results["nested"].stdout)
        self.assertIn("no mismatches", results["nested"].stdout)

    def test_a_port_with_no_listed_inputs_is_a_mismatch(self):
        # Round 3: with no inputs discovered and no traces, the replay printed
        # "0 files ... no mismatches" and exited 0. The listing stands in for
        # the recorder's --sources on a checkout missing the corpus; the real
        # listing for the same language is the control.
        import os
        import tempfile

        def replay(env):
            return subprocess.run(
                ["node", str(HARNESS / "ts_scanner_replay.mjs"), "julia"],
                capture_output=True, text=True, env={**os.environ, **env})

        with tempfile.TemporaryDirectory() as tmp:
            listing = Path(tmp) / "sources.json"
            listing.write_text(json.dumps({"julia": []}))
            empty = replay({"TS_SCANNER_SOURCES": str(listing)})
        control = replay({})
        self.assertEqual(empty.returncode, 1, empty.stdout)
        self.assertIn("the recorder lists no inputs", empty.stdout)
        self.assertEqual(control.returncode, 0, control.stdout)
        self.assertIn("no mismatches", control.stdout)

    def test_every_scanner_source_has_a_trace(self):
        # The replay walks the traces it finds, so a corpus file added without
        # `ts_scanner_record.py` leaves the replay and the floors green while
        # nothing checks it. Round 1's csharp, swift, lua, cpp and dart files
        # went in that way. Driven by the recorder's own `sources()`, so the
        # two cannot disagree about which files a language has.
        import manifest as mf
        import ts_scanner_record as rec

        manifests = mf.load_all()
        targets = mf.grammar_targets(manifests)
        missing = []
        for svm in sorted((HARNESS / "scanners").glob("*.svm")):
            target = targets[svm.stem]
            for path in rec.sources(target, manifests[target.source_language]):
                if not (rec.TRACES / svm.stem / f"{path.stem}.jsonl").is_file():
                    missing.append(f"{svm.stem}/{path.name}")
        self.assertEqual(missing, [], "record with harness/ts_scanner_record.py")


if __name__ == "__main__":
    unittest.main()
