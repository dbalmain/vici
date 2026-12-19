// Gate for the browser parse wrapper's secondary-attachment flag.
//
//     node --test harness/lang_parse.test.mjs
//
// `harness/test_lang_parse.py` shells out to this, so `python3 -m unittest
// discover -s harness` -- and therefore `./test.sh` -- runs it too.
//
// The corpus probe never calls the browser adapter (`lang-js/src/lang.js`).
// These tests cover what
// nothing else does: the browser default is off, an explicit option wins
// over `?secondaries=1`, and the 43 KB inline blob is not fetched when the
// flag is off.
//
// The adapter's imports of the parser, formatter and highlighter are remapped
// to stubs before it loads, so no parse table is needed. Flag resolution and which URLs `fetch` is asked
// for are the claims; CST agreement is the corpus probe, and the real
// loader's laziness is `ts_secondary.test.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const STUBS = {
  "./ts_doc.mjs": `
    export function parseDoc(blob, name, source, sourceFile) {
      const text = new TextDecoder().decode(source);
      const end = source.length;
      const root = { type: "document", start: 0, end, children: [] };
      if (text.includes("<div")) {
        // The post-injection shape of an HTML block: opaque, with a nested
        // language stamp the formatter must not go looking for a package for.
        root.children.push({
          type: "html_block",
          start: 0,
          end,
          language: "html",
          opaque: true,
          children: [{
            type: "element",
            start: 0,
            end,
            language: "unshipped",
            text,
          }],
        });
      } else if (text.trimStart().startsWith("\`\`\`")) {
        root.children.push({
          type: "fenced_code_block",
          start: 0,
          end,
          children: [{ type: "code_fence_content", start: 0, end, text: "" }],
        });
      } else {
        root.children.push({
          type: "paragraph",
          start: 0,
          end,
          children: [{ type: "inline", start: 0, end, text }],
        });
      }
      return { language: name, source_file: sourceFile, source: "", root };
    }
  `,
  "./ts_secondary.mjs": `
    function* hostNodes(root, kind) {
      const stack = [root];
      while (stack.length > 0) {
        const node = stack.pop();
        if (node.language !== undefined) continue;
        if (node.type === kind) yield node;
        const children = node.children ?? [];
        for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
      }
    }
    export async function attachSecondaries(doc, source, config, load) {
      const entries = [];
      for (const site of config.sites[doc.language] ?? []) {
        const nodes = [...hostNodes(doc.root, site.within)];
        if (nodes.length === 0) continue;
        const blob = await load(site.name, site.blob);
        if (blob == null) {
          throw new Error(\`secondary grammar \${site.name} has no parse table\`);
        }
        for (const node of nodes) {
          entries.push({
            language: site.name,
            within: site.within,
            start: node.start,
            end: node.end,
            outcome: "clean",
            root: { type: "inline", start: node.start, end: node.end, children: [{}] },
          });
        }
      }
      if (entries.length > 0) doc.secondary = entries;
    }
  `,
  "./ts_inject.mjs": `
    export async function injectAll(doc) { return doc; }
  `,
  "./prose.mjs": `
    export function project(doc) { return { ...doc, projected: true }; }
  `,
  "./bundle.js": `
    export function format(tree) {
      return JSON.stringify({
        projected: tree.projected === true,
        secondary: Array.isArray(tree.secondary) && tree.secondary.length > 0,
      });
    }
    export class Refusal extends Error {}
  `,
  "./highlight.js": `
    export function highlight() { return []; }
    export function loadPackage(raw) { return raw; }
    export class Refusal extends Error {}
  `,
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    // Without its query, so a second, separately loaded instance is stubbed too.
    if (STUBS[specifier] && context.parentURL?.split("?")[0].endsWith("/lang-js/src/lang.js")) {
      return {
        url: "data:text/javascript," + encodeURIComponent(STUBS[specifier]),
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const ADAPTER = "../../lang-js/src/lang.js";
const DATA = new URL("../web/data/", import.meta.url);
const lang = await import(ADAPTER);
lang.setDataUrl(DATA);

const WITH_INLINE = "hello **world**\n";
const FENCE_ONLY = "```\ncode\n```\n";

const FIXTURES = {
  "markdown.blob.json": {},
  "markdown_inline.blob.json": {},
  "plain.blob.json": {},
  "markdown.json": { source_partitions: ["prose_run"] },
  "plain.json": {},
  "secondaries.json": {
    grammars: { markdown_inline: { source_language: "markdown" } },
    sites: {
      markdown: [
        {
          name: "markdown_inline",
          within: "inline",
          blob: "markdown_inline.blob.json",
        },
      ],
    },
  },
  "injections.json": { sites: {}, aliases: {}, blobs: {} },
};

const fetches = [];

globalThis.fetch = async (url) => {
  const href = String(url);
  fetches.push(href);
  const name = href.split("/").pop();
  if (!Object.hasOwn(FIXTURES, name)) {
    return {
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => {
        throw new Error(`${href}: 404`);
      },
    };
  }
  const body = FIXTURES[name];
  return { ok: true, status: 200, json: async () => structuredClone(body) };
};

function askedFor(name) {
  return fetches.some((href) => href.endsWith(name));
}

function prepare() {
  fetches.length = 0;
  lang.resetAssets();
  delete globalThis.location;
}

test("secondariesWanted: omitted is off, ?secondaries=1 is on, explicit wins", () => {
  assert.equal(lang.secondariesWanted({}), false);
  assert.equal(lang.secondariesWanted({}, ""), false);
  assert.equal(lang.secondariesWanted({}, "?foo=1"), false);
  assert.equal(lang.secondariesWanted({}, "?secondaries"), false);
  assert.equal(lang.secondariesWanted({}, "?secondaries=0"), false);
  assert.equal(lang.secondariesWanted({}, "?secondaries=1"), true);
  assert.equal(lang.secondariesWanted({ secondaries: true }, ""), true);
  assert.equal(lang.secondariesWanted({ secondaries: false }, "?secondaries=1"), false);
});

test("flag off: no secondary field and no inline-blob fetch", async () => {
  prepare();
  const doc = await lang.parse(WITH_INLINE, "markdown");
  assert.equal(doc.secondary, undefined);
  assert.equal(askedFor("markdown_inline.blob.json"), false);
  assert.equal(askedFor("secondaries.json"), false);
  assert.equal(askedFor("markdown.blob.json"), true);
});

test("flag on: attaches a clean inline tree and fetches the blob", async () => {
  prepare();
  const doc = await lang.parse(WITH_INLINE, "markdown", { secondaries: true });
  assert.ok(Array.isArray(doc.secondary), "expected doc.secondary");
  assert.ok(doc.secondary.length > 0, "attachment produced no ranges");
  assert.equal(doc.secondary[0].language, "markdown_inline");
  assert.equal(doc.secondary[0].outcome, "clean");
  assert.ok(doc.secondary[0].root, "clean range attached no tree");
  assert.equal(askedFor("markdown_inline.blob.json"), true);
  assert.equal(askedFor("secondaries.json"), true);
});

test("flag on still does not fetch the blob for a fence-only buffer", async () => {
  prepare();
  const doc = await lang.parse(FENCE_ONLY, "markdown", { secondaries: true });
  assert.equal(doc.secondary, undefined);
  assert.equal(askedFor("secondaries.json"), true);
  assert.equal(askedFor("markdown_inline.blob.json"), false);
});

test("?secondaries=1 attaches; an explicit false still wins", async () => {
  prepare();
  globalThis.location = { search: "?secondaries=1" };
  const on = await lang.parse(WITH_INLINE, "markdown");
  assert.ok(on.secondary?.length > 0);
  assert.equal(on.secondary[0].outcome, "clean");

  prepare();
  globalThis.location = { search: "?secondaries=1" };
  const off = await lang.parse(WITH_INLINE, "markdown", { secondaries: false });
  assert.equal(off.secondary, undefined);
  assert.equal(askedFor("markdown_inline.blob.json"), false);
});

test("formatting follows the package opt-in and projects a secondary-backed view", async () => {
  prepare();
  const output = JSON.parse(
    await lang.formatText(WITH_INLINE, "markdown", 40, { secondaries: false }),
  );
  assert.deepEqual(output, { projected: true, secondary: true });
  assert.equal(askedFor("markdown.json"), true);
  assert.equal(askedFor("secondaries.json"), true);
  assert.equal(askedFor("markdown_inline.blob.json"), true);
});

test("an opaque html block does not fetch its package or a nested one", async () => {
  prepare();
  const output = JSON.parse(
    await lang.formatText('<div class="x">hello</div>\n', "markdown", 80),
  );
  // No `inline` node, so the projection stub does not see a secondary tree.
  // The claim is the fetches: html.json 404s when discovery crosses opaque.
  assert.deepEqual(output, { projected: true, secondary: false });
  assert.equal(askedFor("markdown.json"), true);
  assert.equal(askedFor("html.json"), false);
  assert.equal(askedFor("unshipped.json"), false);
});

test("formatting without a package opt-in keeps the syntax view", async () => {
  prepare();
  const output = JSON.parse(await lang.formatText("plain text\n", "plain", 40));
  assert.deepEqual(output, { projected: false, secondary: false });
  assert.equal(askedFor("secondaries.json"), false);
  assert.equal(askedFor("markdown_inline.blob.json"), false);
});

// The data directory is set once per loaded module. Each case below loads its
// own instance (a distinct query string), so none sees another's setting.
let instances = 0;
const fresh = () => import(`${ADAPTER}?instance=${++instances}`);

test("setDataUrl: the same directory again is accepted, with or without its slash", async () => {
  const adapter = await fresh();
  adapter.setDataUrl(DATA);
  adapter.setDataUrl(DATA.href.replace(/\/$/, ""));
  adapter.setDataUrl(new URL("../web/./data/", import.meta.url));
  assert.equal(String(adapter.dataUrl("languages.json")), new URL("languages.json", DATA).href);
});

test("setDataUrl: a different directory throws, naming both", async () => {
  const adapter = await fresh();
  adapter.setDataUrl(DATA);
  const other = new URL("../web/other/", import.meta.url).href;
  assert.throws(() => adapter.setDataUrl(other), (error) =>
    error.message.includes(DATA.href) && error.message.includes(other));
  // The first setting still holds.
  assert.equal(String(adapter.dataUrl("x.json")), new URL("x.json", DATA).href);
});

test("resetAssets keeps the data directory, and its lock", async () => {
  const adapter = await fresh();
  adapter.setDataUrl(DATA);
  adapter.resetAssets();
  assert.equal(String(adapter.dataUrl("x.json")), new URL("x.json", DATA).href);
  assert.throws(() => adapter.setDataUrl(new URL("../web/other/", import.meta.url)), /cannot change/);
});

test("setDataUrl: a slashless first setting is still a directory", async () => {
  const adapter = await fresh();
  adapter.setDataUrl("https://shop.example/assets/data");
  assert.equal(String(adapter.dataUrl("languages.json")), "https://shop.example/assets/data/languages.json");
});

test("setDataUrl: a string is normalised before it is compared", async () => {
  const adapter = await fresh();
  adapter.setDataUrl("https://shop.example/web/./data/");
  adapter.setDataUrl("https://shop.example/web/data");
  assert.throws(() => adapter.setDataUrl("https://shop.example/web/data/x/../../other/"), /cannot change/);
});

test("setDataUrl: an empty query or fragment delimiter is the same directory", async () => {
  const adapter = await fresh();
  adapter.setDataUrl("https://shop.example/data/?");
  adapter.setDataUrl("https://shop.example/data/#");
  adapter.setDataUrl("https://shop.example/data/");
  assert.equal(String(adapter.dataUrl("languages.json")), "https://shop.example/data/languages.json");
});

test("setDataUrl: a URL object from another realm is a URL", async () => {
  // What another window's URL looks like from here: the URL brand, and not
  // this realm's prototype.
  const foreign = { href: "https://shop.example/data/", [Symbol.toStringTag]: "URL" };
  assert.equal(foreign instanceof URL, false);
  const adapter = await fresh();
  adapter.setDataUrl(foreign);
  assert.equal(String(adapter.dataUrl("x.json")), "https://shop.example/data/x.json");
});

test("setDataUrl: a relative URL resolves against the page", async () => {
  const adapter = await fresh();
  globalThis.location = { href: "https://shop.example/cart/checkout.html" };
  try {
    adapter.setDataUrl("/assets/vici-lang/");
    adapter.setDataUrl("../assets/vici-lang");
  } finally {
    delete globalThis.location;
  }
  assert.equal(String(adapter.dataUrl("languages.json")), "https://shop.example/assets/vici-lang/languages.json");
});

test("setDataUrl: refuses what is not a directory URL", async () => {
  const adapter = await fresh();
  for (const bad of [undefined, null, "", 42]) {
    assert.throws(() => adapter.setDataUrl(bad), /expected a URL or a non-empty string/, String(bad));
  }
  assert.throws(() => adapter.setDataUrl("assets/"), /no page to resolve it against/);
  assert.throws(() => adapter.setDataUrl("https://shop.example/data/?v=1"), /query or fragment/);
  assert.throws(() => adapter.setDataUrl("https://shop.example/data/#top"), /query or fragment/);
  assert.throws(() => adapter.setDataUrl("data:text/plain,x"), /not a directory URL/);
  assert.throws(() => adapter.setDataUrl("   "), /non-empty string/);
  assert.throws(() => adapter.setDataUrl("https://shopper:pw@shop.example/data/"), /credentials/);
  // None of those took: the module is still unset.
  assert.throws(() => adapter.dataUrl("x.json"), /call setDataUrl/);
});

test("loading before setDataUrl throws and names the call, highlighting included", async () => {
  const adapter = await fresh();
  fetches.length = 0;
  const names = /setDataUrl/;
  await assert.rejects(adapter.languages(), names);
  await assert.rejects(adapter.parse("x\n", "markdown"), names);
  // The highlighter turns a failed fetch into an unhighlighted fence (null),
  // so a missing directory must fail before it gets that far.
  await assert.rejects(adapter.highlightFor("json"), names);
  assert.deepEqual(fetches, []);
});
