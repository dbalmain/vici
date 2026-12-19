// A highlight-only guest is wrapped in a host content node that carries no
// `language`. A second inject() used to reparse that wrapper. The guest's
// own `language` is the completion marker; this stamps one and checks it
// survives.
//
//     node --test harness/ts_inject.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseDoc } from "../../lang-js/src/ts_doc.mjs";
import { inject } from "../../lang-js/src/ts_inject.mjs";

const markdown = JSON.parse(
  readFileSync(new URL("../web/data/blobs/markdown.blob.json", import.meta.url), "utf8"),
);
const jsonBlob = JSON.parse(
  readFileSync(new URL("../web/data/blobs/json.blob.json", import.meta.url), "utf8"),
);

const config = {
  aliases: { json: "json" },
  highlight_only: ["json"],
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

function languageNodes(node, out = []) {
  if (node.language !== undefined) out.push(node);
  for (const child of node.children ?? []) languageNodes(child, out);
  return out;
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

test("a second injection pass keeps an already-wrapped guest", () => {
  const source = Buffer.from("```json\n{ \"a\" : 1 }\n```\n");
  const doc = parseDoc(markdown, "markdown", source, "second-pass.md");
  const blobs = new Map([["json", jsonBlob]]);
  inject(doc, source, config, blobs);
  const first = languageNodes(doc.root);
  assert.equal(first.length, 1);
  assert.equal(first[0].language, "json");
  assert.equal(first[0].opaque, true);
  const wrapper = parentOf(doc.root, first[0]);
  assert.equal(wrapper.type, "code_fence_content");
  assert.equal(wrapper.language, undefined);
  assert.equal(wrapper.children.length, 1);
  first[0].kept = "wrapped";
  const snapshot = JSON.stringify(doc);
  inject(doc, source, config, blobs);
  const second = languageNodes(doc.root);
  assert.equal(second.length, 1);
  assert.equal(second[0].kept, "wrapped");
  assert.equal(JSON.stringify(doc), snapshot);
});
