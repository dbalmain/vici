"""The wheel-only fetch decides its inputs before it compiles anything.

The comparison itself is a C program, ts_wheel_agree.c. AgreementTests
compile it against a generated fixture grammar (fixtures/wheel_agree, made by
`tree-sitter generate` 0.27.1 at ABI 15) and check it accepts a copy and
refuses a mutant. The other tests cover the choices that program never sees:
which header layout, which wheel, which repository, which binding symbol.
"""

import ctypes
import re
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import ts_grammars as tg


PHP_BINDING = """\
static PyObject* _binding_language_php(PyObject *Py_UNUSED(self), PyObject *Py_UNUSED(args)) {
    return PyCapsule_New(tree_sitter_php(), "tree_sitter.Language", NULL);
}

static PyObject* _binding_language_php_only(PyObject *Py_UNUSED(self), PyObject *Py_UNUSED(args)) {
    return PyCapsule_New(tree_sitter_php_only(), "tree_sitter.Language", NULL);
}

static PyMethodDef methods[] = {
    {"language_php", _binding_language_php, METH_NOARGS, ""},
    {"language_php_only", _binding_language_php_only, METH_NOARGS, ""},
    {NULL, NULL, 0, NULL}
};
"""


class WheelFetchTests(unittest.TestCase):
    def test_header_abi_follows_the_struct_the_compiler_sees(self):
        cases = {
            15: "struct TSLanguage {\n  uint32_t abi_version;\n  const TSStateId *primary_state_ids;\n};",
            14: "struct TSLanguage {\n  uint32_t version;\n  const TSStateId *primary_state_ids;\n};",
            13: "struct TSLanguage {\n  uint32_t version;\n  const TSLexMode *lex_modes;\n};",
        }
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for abi, body in cases.items():
            path = root / f"{abi}.h"
            # A comment naming a newer field must not promote an older struct.
            path.write_text(f"/* abi_version primary_state_ids */\n{body}\n")
            self.assertEqual(tg.header_abi(path), abi)

    def test_repository_url_uses_project_metadata_then_the_org_fallback(self):
        info = {"project_urls": {"Homepage": "https://github.com/tree-sitter/tree-sitter-php"}}
        self.assertEqual(
            tg.repo_urls_from_info(info),
            [
                "https://github.com/tree-sitter/tree-sitter-php",
                "https://github.com/tree-sitter-grammars/tree-sitter-php",
            ],
        )
        home = {"home_page": "https://github.com/example/grammar.git"}
        self.assertEqual(tg.repo_urls_from_info(home)[0], "https://github.com/example/grammar")
        with self.assertRaises(tg.GrammarError):
            tg.repo_urls_from_info({})

    def test_wheel_prefers_the_host_libc_and_rejects_other_machines(self):
        urls = [
            {"packagetype": "bdist_wheel", "filename": "g-0.25.2-cp310-abi3-musllinux_1_2_x86_64.whl"},
            {"packagetype": "bdist_wheel", "filename": "g-0.25.2-cp310-abi3-manylinux2014_x86_64.whl"},
            {"packagetype": "bdist_wheel", "filename": "g-0.25.2-cp310-abi3-manylinux2014_aarch64.whl"},
            {"packagetype": "sdist", "filename": "g-0.25.2.tar.gz"},
        ]
        glibc = tg.choose_wheel(urls, system="linux", machine="x86_64", glibc=True)
        musl = tg.choose_wheel(urls, system="linux", machine="x86_64", glibc=False)
        self.assertIn("manylinux", glibc["filename"])
        self.assertIn("musllinux", musl["filename"])
        with self.assertRaises(tg.GrammarError):
            tg.choose_wheel(urls, system="linux", machine="riscv64", glibc=True)

    def test_binding_exports_and_scanner_stubs_come_from_the_sources(self):
        exports = tg.binding_exports(PHP_BINDING)
        self.assertEqual(
            exports,
            {
                "tree_sitter_php": "language_php",
                "tree_sitter_php_only": "language_php_only",
            },
        )
        stubs = tg.scanner_stubs(
            "void *tree_sitter_php_only_external_scanner_create(void);\n"
            "void tree_sitter_php_only_external_scanner_destroy(void *);\n"
            "bool tree_sitter_php_only_external_scanner_scan(void *, TSLexer *, const bool *);\n"
        )
        self.assertIn(
            "void * tree_sitter_php_only_external_scanner_create(void) { return 0; }",
            stubs,
        )
        self.assertIn(
            "void tree_sitter_php_only_external_scanner_destroy(void *) {  }",
            stubs,
        )
        self.assertIn(
            "bool tree_sitter_php_only_external_scanner_scan(void *, TSLexer *, const bool *) { return 0; }",
            stubs,
        )
        self.assertIsNone(tg.scanner_stubs("int tree_sitter_php_only(void) { return 0; }\n"))


FIXTURE = Path(__file__).resolve().parent / "fixtures" / "wheel_agree" / "src"


class WantedTests(unittest.TestCase):
    """Which generated grammar directory a binding symbol names."""

    def test_secondary_symbol_names_the_last_component(self):
        self.assertEqual(tg.wanted("language_typescript", ["tsx", "typescript"]), "typescript")
        self.assertEqual(
            tg.wanted("inline_language", ["tree-sitter-markdown", "tree-sitter-markdown-inline"]),
            "tree-sitter-markdown-inline",
        )

    def test_nested_grammar_directories(self):
        # tree-sitter-ocaml 0.26.0 keeps its three grammars under grammars/.
        names = ["grammars/interface", "grammars/ocaml", "grammars/type"]
        self.assertEqual(tg.wanted("language_ocaml", names), "grammars/ocaml")
        self.assertEqual(tg.wanted("language_ocaml_interface", names), None)


class CompiledLanguageTests(unittest.TestCase):
    """A manifest with no `grammar_module` gets its language from `parser.c`."""

    def compiled(self, src: Path):
        with mock.patch.object(tg, "src_of", return_value=src):
            return tg.compiled_language("x", None)

    def test_the_capsule_holds_the_compiled_language(self):
        self.assertTrue(tg.capsule_pointer(self.compiled(FIXTURE)))

    def test_an_external_scanner_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            text = (FIXTURE / "parser.c").read_text(encoding="utf-8")
            old = "#define EXTERNAL_TOKEN_COUNT 0"
            self.assertIn(old, text)
            (Path(tmp) / "parser.c").write_text(
                text.replace(old, "#define EXTERNAL_TOKEN_COUNT 1"), encoding="utf-8")
            with self.assertRaisesRegex(tg.GrammarError, "external scanner"):
                self.compiled(Path(tmp))

    @staticmethod
    def copy_fixture(src: Path) -> None:
        # Not shutil: check_test_writes.py refuses it for a path in the checkout.
        for path in FIXTURE.rglob("*"):
            if path.is_file():
                target = src / path.relative_to(FIXTURE)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(path.read_bytes())

    def test_new_sources_at_the_same_path_are_compiled_again(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            self.copy_fixture(src)
            first = self.compiled(src)
            self.assertIs(self.compiled(src), first)
            parser = src / "parser.c"
            parser.write_text(parser.read_text(encoding="utf-8") + "\n/* v2 */\n", encoding="utf-8")
            self.assertIsNot(self.compiled(src), first)

    def test_a_grammar_that_does_not_load_is_a_grammar_error(self):
        text = (FIXTURE / "parser.c").read_text(encoding="utf-8")
        decoy = "/* TS_PUBLIC const TSLanguage *tree_sitter_decoy(void) */\n" + text
        null = text.replace("return &language;", "return NULL;")
        self.assertNotEqual(null, text)
        for source, message in ((decoy, "tree_sitter_decoy"), (null, "returned null")):
            with self.subTest(message=message), tempfile.TemporaryDirectory() as tmp:
                src = Path(tmp) / "src"
                self.copy_fixture(src)
                (src / "parser.c").write_text(source, encoding="utf-8")
                with self.assertRaisesRegex(tg.GrammarError, message):
                    self.compiled(src)


class AgreementTests(unittest.TestCase):
    """The fixture compiled once stands in for the wheel; each test compiles a
    copy of its parser.c, mutated or not, as the tag."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        wheel_dir = self.tmp / "wheel"
        wheel_dir.mkdir()
        self.wheel_lib = tg._compile_language(FIXTURE / "parser.c", wheel_dir)
        fn = self.wheel_lib.tree_sitter_agree
        fn.restype = ctypes.c_void_p
        self.wheel = fn()

    def tag(self, old: str = "", new: str = "", clear_reserved: bool = False) -> Path:
        src = self.tmp / "tag"
        (src / "tree_sitter").mkdir(parents=True, exist_ok=True)
        header = FIXTURE / "tree_sitter" / "parser.h"
        (src / "tree_sitter" / "parser.h").write_bytes(header.read_bytes())
        text = (FIXTURE / "parser.c").read_text(encoding="utf-8")
        if old:
            self.assertEqual(text.count(old), 1, old)
            text = text.replace(old, new)
        if clear_reserved:
            text, count = re.subn(
                r"\.reserved_word_set_id = [1-9]\d*", ".reserved_word_set_id = 0", text
            )
            self.assertGreater(count, 0)
        parser = src / "parser.c"
        parser.write_text(text, encoding="utf-8")
        return parser

    def test_an_identical_tag_agrees(self):
        tg.agree_parser(self.tag(), self.wheel, [])

    def test_a_changed_table_is_refused(self):
        parser = self.tag(
            "[3] = {.lex_state = 0, .reserved_word_set_id = 1},",
            "[3] = {.lex_state = 0, .reserved_word_set_id = 0},",
        )
        with self.assertRaisesRegex(tg.GrammarError, r"lex_modes\[3\] differs"):
            tg.agree_parser(parser, self.wheel, [])

    def test_a_keyword_spelled_differently_by_the_lexer_is_refused(self):
        # `while` is in no byte or fixed probe and no corpus is passed, so only
        # the token-spelling tapes lex it whole.
        parser = self.tag(
            "      if (lookahead == 'e') ADVANCE(8);",
            "      if (lookahead == 'f') ADVANCE(8);",
        )
        with self.assertRaisesRegex(tg.GrammarError, r"keyword token \d+ state 0"):
            tg.agree_parser(parser, self.wheel, [])


    def test_a_different_reserved_set_zero_is_refused(self):
        # Set 0 is the default set, used by every state without its own; the
        # fixture leaves it empty, so a tag that fills it differs only there.
        # Both sides point every state at set 0, so no state names a higher
        # set: a checker that compares the sets only when one does skips this.
        wheel_dir = self.tmp / "set-zero-wheel"
        wheel_dir.mkdir()
        lib = tg._compile_language(self.tag(clear_reserved=True), wheel_dir)
        lib.tree_sitter_agree.restype = ctypes.c_void_p
        wheel = lib.tree_sitter_agree()
        parser = self.tag(
            "static const TSSymbol ts_reserved_words[2][MAX_RESERVED_WORD_SET_SIZE] = {\n",
            "static const TSSymbol ts_reserved_words[2][MAX_RESERVED_WORD_SET_SIZE] = {\n"
            "  [0] = {\n    anon_sym_let,\n  },\n",
            clear_reserved=True,
        )
        with self.assertRaisesRegex(tg.GrammarError, r"reserved_words\[0\]: "):
            tg.agree_parser(parser, wheel, [])

    def test_a_zero_length_small_state_is_refused_even_when_both_sides_agree(self):
        # The same malformed table on both sides: equality alone would pass it.
        # small_words refuses it while comparing the small tables, before
        # note_actions ever walks them.
        parser = self.tag("[SMALL_STATE(3)] = 22,", "[SMALL_STATE(3)] = 0,")
        wheel_dir = self.tmp / "bad-wheel"
        wheel_dir.mkdir()
        lib = tg._compile_language(parser, wheel_dir)
        lib.tree_sitter_agree.restype = ctypes.c_void_p
        with self.assertRaisesRegex(tg.GrammarError, r"small parse state is empty"):
            tg.agree_parser(parser, lib.tree_sitter_agree(), [])

class CacheTests(unittest.TestCase):
    """A cache hit must be for the spec asked for, not merely for the name."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        patch = mock.patch.object(tg, "CACHE", Path(tmp.name))
        patch.start()
        self.addCleanup(patch.stop)
        self.dest = Path(tmp.name) / "x"

    def fetch(self, spec):
        meta = {"urls": [{"packagetype": "sdist"}]}
        with mock.patch.object(tg, "pypi_release", return_value=meta), \
                mock.patch.object(tg, "unpack_sdist") as unpack, \
                mock.patch.object(tg, "incomplete", return_value={}):
            tg.fetch("x", spec)
        return unpack

    def test_a_new_version_is_fetched_over_the_old_stamp(self):
        self.fetch("tree-sitter-x==1.0")
        (self.dest / "from-1.0").write_text("")
        unpack = self.fetch("tree-sitter-x==2.0")
        unpack.assert_called_once()
        self.assertFalse((self.dest / "from-1.0").exists())
        self.assertEqual((self.dest / ".verified").read_text().split("\n")[0],
                         "tree-sitter-x==2.0")

    def test_the_same_version_is_a_hit(self):
        self.fetch("tree-sitter-x==1.0")
        self.fetch("tree-sitter-x==1.0").assert_not_called()


class FetchBoundaryTests(unittest.TestCase):
    """Every way resolving sources fails is a GrammarError.

    Callers contain GrammarError per grammar; anything else unwinds the whole
    build or check (round 3).
    """

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cache = Path(tmp.name)
        patch = mock.patch.object(tg, "CACHE", self.cache)
        patch.start()
        self.addCleanup(patch.stop)

    def test_a_dropped_archive_download_is_a_grammar_error(self):
        import urllib.error

        meta = {"urls": [{"packagetype": "sdist", "url": "https://example/x.tar.gz"}]}
        reset = urllib.error.URLError(ConnectionResetError("reset by peer"))
        with mock.patch.object(tg, "pypi_release", return_value=meta), \
                mock.patch.object(tg.urllib.request, "urlopen", side_effect=reset):
            with self.assertRaisesRegex(tg.GrammarError, "cannot fetch tree-sitter-x==1.0"):
                tg.fetch("x", "tree-sitter-x==1.0")
        self.assertFalse((self.cache / "x").exists())

    @staticmethod
    def short_response():
        """A real HTTPResponse that promises 500 bytes and delivers three."""
        import http.client
        import io as stdio

        class Sock:
            def makefile(self, mode):
                return stdio.BytesIO(b"HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\nabc")

        response = http.client.HTTPResponse(Sock())
        response.begin()
        return response

    def test_a_short_archive_body_is_a_grammar_error(self):
        # Round 4: IncompleteRead is an HTTPException, not an OSError.
        meta = {"urls": [{"packagetype": "sdist", "url": "https://example/x.tar.gz"}]}
        with mock.patch.object(tg, "pypi_release", return_value=meta), \
                mock.patch.object(tg.urllib.request, "urlopen",
                                  side_effect=lambda url: self.short_response()):
            with self.assertRaisesRegex(tg.GrammarError, "cannot fetch tree-sitter-x==1.0"):
                tg.fetch("x", "tree-sitter-x==1.0")
        self.assertFalse((self.cache / "x").exists())

    def test_a_short_metadata_body_is_a_grammar_error(self):
        with mock.patch.object(tg.urllib.request, "urlopen",
                               side_effect=lambda url: self.short_response()):
            with self.assertRaisesRegex(tg.GrammarError, "cannot read tree-sitter-x==1.0"):
                tg.pypi_release("tree-sitter-x", "1.0")

    def test_a_verified_cache_with_no_parser_is_a_grammar_error(self):
        (self.cache / "x").mkdir()
        (self.cache / "x" / ".verified").write_text("tree-sitter-x==1.0\nsdist\n")
        m = SimpleNamespace(grammar="tree-sitter-x==1.0", grammar_symbol="language")
        with self.assertRaisesRegex(tg.GrammarError, "no src/parser.c"):
            tg.src_of("x", m)


class WheelOnlyPinTests(unittest.TestCase):
    """A release with no sdist is cloned at a pinned commit, never a movable tag."""

    def clone(self, version):
        refs = []

        def fetch_git(url, ref, dest):
            refs.append(ref)
            raise tg.GrammarError("stop here")

        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(tg, "repo_urls_from_info", return_value=["u"]), \
                mock.patch.object(tg, "fetch_git", fetch_git):
            with self.assertRaises(tg.GrammarError) as raised:
                tg.fetch_tag_for_wheel("php", "tree-sitter-php", version,
                                       {"info": {}}, Path(tmp) / "php")
        return refs, str(raised.exception)

    def test_a_pinned_release_clones_its_commit(self):
        refs, _ = self.clone("0.25.2")
        self.assertEqual(refs, ["c1e13490bd656b8869cd47e6f74997ed46750a08"])

    def test_an_unpinned_release_is_refused_before_cloning(self):
        refs, error = self.clone("9.9.9")
        self.assertEqual(refs, [])
        self.assertIn("SOURCE_COMMITS", error)


if __name__ == "__main__":
    unittest.main()
