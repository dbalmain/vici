"""`web/serve.py` answers only the prefixes in `web/serve-allow.txt`.

It is rooted at the repo so the pages can reach `editor-js/` and `js/`, which puts
`.git/`, `.ai/` and `.claude/` under the same root. Discriminating cases: a
path outside the list, an encoded `..` that steps out of an allowed prefix,
a directory listing inside one, and a `Host` other than localhost (a page on
another origin reaching the server by DNS rebinding).
"""

import http.client
import importlib.util
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("web_serve", ROOT / "web" / "serve.py")
serve = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(serve)


class _Quiet(serve.Handler):
    def log_message(self, *args):
        pass


class ServeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), _Quiet)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def status(self, path, host="localhost"):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1])
        try:
            conn.request("GET", path, headers={"Host": f"{host}:{self.server.server_address[1]}"})
            return conn.getresponse().status
        finally:
            conn.close()

    def test_the_demo_and_the_package_are_served(self):
        self.assertEqual(self.status("/languages/web/index.html"), 200)
        self.assertEqual(self.status("/languages/web/"), 200)  # index.html, not a listing
        self.assertEqual(self.status("/editor-js/src/index.js"), 200)
        self.assertEqual(self.status("/js/src/index.js"), 200)
        self.assertEqual(self.status("/lang-js/src/lang.js"), 200)
        self.assertEqual(self.status("/markdown-js/src/markdown.css"), 200)

    def test_the_rest_of_the_checkout_is_not(self):
        for path in ("/.git/config", "/.git", "/.gitignore", "/README.md", "/editor-js/package.json", "/languages/harness/", "/js/package.json", "/lang-js/package.json", "/lang-js/test/bundle.test.js", "/markdown-js/package.json", "/markdown-js/test/table.test.js"):
            with self.subTest(path=path):
                self.assertEqual(self.status(path), 404)

    def test_an_encoded_parent_step_cannot_leave_a_prefix(self):
        self.assertEqual(self.status("/languages/web/..%2f.gitignore"), 404)
        self.assertEqual(self.status("/languages/web/%2e%2e/.gitignore"), 404)

    def test_no_directory_is_listed(self):
        self.assertEqual(self.status("/editor-js/src/"), 404)
        self.assertEqual(self.status("/lang-js/src/"), 404)

    def test_another_host_is_refused(self):
        self.assertEqual(self.status("/languages/web/index.html", host="shop.example"), 403)
        self.assertEqual(self.status("/languages/web/index.html", host="127.0.0.1"), 200)
