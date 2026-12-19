#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter==0.26.0"]
# ///
"""A highlight-only fence is parsed, then kept byte for byte.

SQL has a highlighter and no formatter. A markdown fence tagged ``sql`` is
spliced so highlighting can paint it, and both formatter CLIs plus both
gate-3 signature functions treat the body as opaque bytes.

The JavaScript table interpreter has no ``sql.blob.json`` in this worktree,
so the inject stamp is checked with the JSON blob and a ``highlight_only``
set. The SQL file itself goes through the Python producer, ``fmt-rust``,
``fmt-js``, ``gate3.signature`` and ``gate3.generic_signature``.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate3  # noqa: E402
import gen_trees  # noqa: E402
import manifest as mf  # noqa: E402
import score  # noqa: E402
import ts_injections  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SOURCE = (
    "This paragraph is long enough that a width of forty columns wraps it, "
    "while the fence below must stay byte for byte including the double space.\n"
    "\n"
    "```sql\n"
    "select  1;\n"
    "```\n"
)
BODY_MARK = b"select  1;"
JS_INJECT = r"""
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { parseDoc } from "./harness/ts_doc.mjs";
import { inject } from "./harness/ts_inject.mjs";

const { highlight, loadPackage } = createRequire(resolve("runtime-js/highlight.js"))(
  "./highlight.js",
);

const markdown = JSON.parse(readFileSync("web/data/blobs/markdown.blob.json", "utf8"));
const jsonBlob = JSON.parse(readFileSync("web/data/blobs/json.blob.json", "utf8"));
const source = Buffer.from("```json\n{ \"a\" : 1 }\n```\n");
const base = {
  aliases: { json: "json" },
  sites: {
    markdown: [{
      node: "fenced_code_block",
      info: "info_string",
      content: "code_fence_content",
      guest: null,
      format: true,
    }],
  },
};
function guestIn(doc) {
  const found = [];
  const stack = [doc.root];
  while (stack.length) {
    const node = stack.pop();
    if (node.language === "json") found.push(node);
    for (const child of node.children ?? []) stack.push(child);
  }
  if (found.length !== 1) {
    console.error(`expected one json region, got ${found.length}`);
    process.exit(1);
  }
  return found[0];
}
function parentOf(root, target) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    for (const child of node.children ?? []) {
      if (child === target) return node;
      stack.push(child);
    }
  }
  return null;
}
function docFor(highlightOnly) {
  const doc = parseDoc(markdown, "markdown", source, "probe.md");
  inject(
    doc,
    source,
    { ...base, highlight_only: highlightOnly },
    new Map([["json", jsonBlob]]),
  );
  return doc;
}
const opaqueDoc = docFor(["json"]);
const opaque = guestIn(opaqueDoc);
if (opaque.opaque !== true || !(opaque.children && opaque.children.length)) {
  console.error(`highlight-only guest was not an opaque parse: ${JSON.stringify({
    opaque: opaque.opaque, children: (opaque.children || []).length,
  })}`);
  process.exit(1);
}
const opaqueParent = parentOf(opaqueDoc.root, opaque);
if (opaqueParent?.type !== "code_fence_content") {
  console.error(`highlight-only guest replaced the host content node: ${opaqueParent?.type}`);
  process.exit(1);
}
const openDoc = docFor([]);
const open = guestIn(openDoc);
if (open.opaque === true) {
  console.error("a guest outside highlight_only was stamped opaque");
  process.exit(1);
}
if (parentOf(openDoc.root, open)?.type !== "fenced_code_block") {
  console.error("a formatted guest was wrapped in the host content node");
  process.exit(1);
}

const tree = JSON.parse(readFileSync(process.argv[1], "utf8"));
const range = JSON.parse(process.argv[2]);
const sql = loadPackage(JSON.parse(readFileSync("packages/sql.highlight.json", "utf8")));
const spans = highlight(tree, new Map([["sql", sql]]));
const inside = spans.filter((span) => span.start >= range.start && span.end <= range.end);
if (inside.length === 0) {
  console.error("sql fence produced no highlight span");
  process.exit(1);
}
console.log(`highlight spans inside fence: ${inside.length}`);
"""


class Failed(Exception):
    """One probe assertion did not hold."""


def walk(node: dict):
    yield node
    for child in node.get("children", []):
        yield from walk(child)


def parent_of(root: dict, target: dict) -> dict | None:
    for node in walk(root):
        if any(child is target for child in node.get("children", [])):
            return node
    return None


def require(condition: bool, message: str) -> None:
    if not condition:
        raise Failed(message)


def region_bytes(signature: tuple | None, body: bytes) -> None:
    require(signature is not None, "signature refused a document that parses")
    regions = signature[3]
    require(
        ("verbatim", body) in regions,
        f"region signature {regions!r} does not keep {body!r}",
    )


def main() -> int:
    manifests = mf.bootstrap()
    parsers = mf.parsers(manifests)
    markdown = manifests["markdown"]
    source = SOURCE.encode()
    doc, problems = gen_trees.parse_doc(
        markdown, source, "sql-fence.md", manifests, parsers
    )
    require(not problems, f"markdown+sql did not parse cleanly: {problems}")
    guests = [node for node in walk(doc["root"]) if node.get("language") == "sql"]
    require(len(guests) == 1, f"expected one sql region, found {len(guests)}")
    guest = guests[0]
    require(guest.get("opaque") is True, "sql region was parsed without opaque")
    require(bool(guest.get("children")), "sql region has no guest children")
    parent = parent_of(doc["root"], guest)
    require(
        parent is not None and parent.get("type") == "code_fence_content",
        f"sql guest replaced the host content node: {None if parent is None else parent.get('type')}",
    )
    require(
        (parent["start"], parent["end"]) == (guest["start"], guest["end"]),
        "host content range and guest root range diverged",
    )
    body = source[parent["start"] : parent["end"]]
    require(BODY_MARK in body, f"fence body lost the double space: {body!r}")

    config = ts_injections.config(manifests, ROOT / "web" / "data" / "blobs")
    require("sql" in config["highlight_only"], "injection config omitted sql")
    fence = next(
        site for site in config["sites"]["markdown"]
        if site["node"] == "fenced_code_block"
    )
    require(fence["format"] is True, "the fence site itself was turned off")

    with tempfile.TemporaryDirectory(prefix="hl-only-") as tmp:
        directory = Path(tmp)
        tree_path = directory / "sql-fence.tree.json"
        tree_path.write_text(json.dumps(doc), encoding="utf-8")
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", JS_INJECT, str(tree_path),
             json.dumps({"start": guest["start"], "end": guest["end"]})],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
        require(
            proc.returncode == 0,
            f"js inject/highlight failed: {proc.stderr.strip() or proc.stdout.strip()}",
        )
        print(f"  {proc.stdout.strip()}")

        for width in (80, 40):
            outputs = {}
            for name in ("fmt-rust", "fmt-js"):
                run = score.invoke(ROOT / name, tree_path, width)
                require(run.ok, f"{name} at {width} refused: {run.error}")
                formatted = run.text.encode()
                require(
                    body in formatted,
                    f"{name} at {width} changed the sql body\n{run.text}",
                )
                outputs[name] = run.text
                for sign in (gate3.signature, gate3.generic_signature):
                    before = sign(SOURCE, markdown, parsers["markdown"], manifests, parsers)
                    after = sign(run.text, markdown, parsers["markdown"], manifests, parsers)
                    region_bytes(before, body)
                    require(
                        before == after,
                        f"{sign.__name__} moved at {width} via {name}: "
                        f"{gate3.describe(before, after, markdown)}",
                    )
            require(
                outputs["fmt-rust"] == outputs["fmt-js"],
                f"runtimes disagree at width {width}",
            )
            print(f"  width {width}: both runtimes kept the fence; gate 3 agrees")
    print("ok  highlight-only sql fence")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Failed as exc:
        print(f"FAIL {exc}", file=sys.stderr)
        raise SystemExit(1) from None
