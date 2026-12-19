// The browser adapter: the language registry, and how to parse, format and
// highlight each language from the generated data directory (see
// `setDataUrl`).
//
// Everything here is lazy and cached. A page load costs one `languages.json`
// (a few KB); a parse table is fetched only when something first needs a
// parse, which on a page that shows text it has not yet edited may be never.
//
// That ordering is the point. The blobs run from 6 KB (json) to 7.1 MB
// (kotlin), and a page that fetched one eagerly would pay for a parser most
// visits never use.

import { parseDoc } from "./ts_doc.mjs";
import { injectAll } from "./ts_inject.mjs";
import { attachSecondaries } from "./ts_secondary.mjs";
import { project } from "./prose.mjs";
import { format, Refusal } from "./bundle.js";
import { highlight, loadPackage } from "./highlight.js";

let DATA = null;

/**
 * Where the generated data directory is served from: `languages.json`, the
 * parse tables, and the formatting and highlight packages. Call it once,
 * before anything loads a language.
 *
 * The setting is per loaded module, not per editor: the caches below are
 * shared by every caller, and a second directory would mix one directory's
 * tables with another's packages mid-parse. So a repeat with the same URL
 * (after normalising, and with a trailing slash added) is accepted, and a
 * different one throws. `resetAssets()` clears the caches, not this.
 *
 * The URL must be a directory: no query or fragment, which every asset URL
 * resolved against it would drop, and a hierarchical scheme.
 *
 * @param {string | URL} url absolute, or relative to the page in a browser
 */
export function setDataUrl(url) {
  // A URL from another window fails `instanceof URL`, so ask its brand.
  const isUrl = Object.prototype.toString.call(url) === "[object URL]";
  if (!isUrl && (typeof url !== "string" || url.trim() === "")) {
    throw new TypeError(`setDataUrl: expected a URL or a non-empty string, not ${String(url)}`);
  }
  let next;
  try {
    next = new URL(isUrl ? url.href : url, globalThis.location?.href);
  } catch {
    throw new TypeError(`setDataUrl: ${String(url)} is not absolute, and there is no page to resolve it against`);
  }
  if (next.search !== "" || next.hash !== "") {
    throw new TypeError(`setDataUrl: ${next.href} has a query or fragment, which the asset URLs would drop`);
  }
  // A bare `?` or `#` leaves search and hash empty but stays in href, where it
  // would make the same directory compare unequal.
  next.search = "";
  next.hash = "";
  if (next.username !== "" || next.password !== "") {
    throw new TypeError("setDataUrl: the URL carries credentials, which fetch refuses");
  }
  if (!next.pathname.startsWith("/")) throw new TypeError(`setDataUrl: ${next.href} is not a directory URL`);
  if (!next.pathname.endsWith("/")) next.pathname += "/";
  if (DATA === null) {
    DATA = next;
  } else if (DATA.href !== next.href) {
    throw new Error(`setDataUrl: the data directory is already ${DATA.href}; it cannot change to ${next.href}`);
  }
}

/** A URL under the data directory; throws if `setDataUrl` was never called. */
export function dataUrl(path) {
  if (DATA === null) throw new Error("call setDataUrl(url) before loading a language");
  return new URL(path, DATA);
}

const encoder = new TextEncoder();

let index = null;
let injections = null;
let secondaries = null;
const blobs = new Map();
const packages = new Map();
const highlights = new Map();

async function json(path) {
  const response = await fetch(dataUrl(path));
  if (!response.ok) throw new Error(`${path}: ${response.status} ${response.statusText}`);
  return response.json();
}

/** Every language, in corpus order. @returns {Promise<object[]>} */
export async function languages() {
  if (index === null) index = await json("languages.json");
  return index;
}

/** One language's registry entry, or null. */
export async function language(name) {
  return (await languages()).find((entry) => entry.name === name) ?? null;
}

/** The parse table for one language. Megabytes; fetched once, held forever. */
export async function blobFor(name) {
  if (!blobs.has(name)) blobs.set(name, await json(`blobs/${name}.blob.json`));
  return blobs.get(name);
}

/**
 * The injection routing declarations: which node type holds an embedded
 * region, which info string names which guest, and which guests have tables.
 *
 * A few hundred bytes, and every parse wants it, so it is fetched alongside
 * the first parse rather than lazily per language.
 */
export async function injectionConfig() {
  if (injections === null) injections = await json("injections.json");
  return injections;
}

/** Required parallel grammars and the host nodes whose ranges they parse. */
export async function secondaryConfig() {
  if (secondaries === null) secondaries = await json("secondaries.json");
  return secondaries;
}

/** One formatting package. */
export async function packageFor(name) {
  if (!packages.has(name)) packages.set(name, await json(`packages/${name}.json`));
  return packages.get(name);
}

/**
 * One language's highlight rules, loaded, or null when it has none.
 *
 * Kilobytes, fetched on the first fence in that language. A missing (404)
 * or refused package is cached as null, so a fence in it stays plain rather
 * than refetching on every reparse. A network error, another failed status or
 * a body cut off while reading is not cached, so the next reparse tries again
 * (Neon paint review P3.1; Astra review).
 */
export async function highlightFor(name) {
  // Outside the fetch handler below, which would turn a missing data
  // directory into a quietly unhighlighted fence.
  const url = dataUrl(`highlight/${name}.json`);
  if (!highlights.has(name)) {
    let pending;
    // A failure worth retrying forgets this attempt, unless a newer one (after
    // `resetAssets`) already replaced it. Set before the attempt starts, so a
    // synchronous throw cannot run the forget first.
    const forget = () => {
      if (highlights.get(name) === pending) highlights.delete(name);
      return null;
    };
    pending = Promise.resolve().then(async () => {
      let response;
      try {
        response = await fetch(url);
      } catch {
        return forget();
      }
      if (response.status === 404) return null;
      if (!response.ok) return forget();
      let text;
      try {
        text = await response.text();
      } catch {
        return forget(); // the body broke off in transit (Astra review P2)
      }
      try {
        return loadPackage(JSON.parse(text));
      } catch {
        return null; // a refused or malformed package stays refused
      }
    });
    highlights.set(name, pending);
  }
  return highlights.get(name);
}

/**
 * Scope spans inside the guest regions of `tree`, as `{ start, end, scope }`
 * byte ranges in document order. `guests` are `{ start, end, language }`.
 *
 * Only guest regions are painted: the host's own language is never loaded,
 * and a span outside every guest region (the highlighter stains host ERROR
 * nodes whatever packages it holds) is dropped, so markdown prose stays plain
 * (Neon paint review P2.4).
 */
export async function guestSpans(tree, guests) {
  const loaded = new Map();
  for (const name of new Set(guests.map((guest) => guest.language))) {
    if (name === tree.language) continue;
    const pkg = await highlightFor(name);
    if (pkg !== null) loaded.set(name, pkg);
  }
  if (loaded.size === 0) return [];
  // Outermost painted regions, sorted, so one pass keeps the spans inside them.
  const regions = [];
  for (const { start, end } of guests.filter((guest) => loaded.has(guest.language)).sort((a, b) => a.start - b.start)) {
    const last = regions[regions.length - 1];
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else regions.push({ start, end });
  }
  const kept = [];
  let i = 0;
  for (const span of highlight(tree, loaded)) {
    while (i < regions.length && regions[i].end <= span.start) i++;
    if (i < regions.length && span.start >= regions[i].start && span.end <= regions[i].end) kept.push(span);
  }
  return kept;
}

/**
 * Whether this parse attaches secondary grammars.
 *
 * Default off: nothing in the editor reads `doc.secondary` yet, and attaching
 * it held the main thread for 354 ms median (399 ms max) on a 199 KB markdown
 * buffer -- a third-of-a-second stall after every 150 ms typing quiet, for a
 * consumer that does not exist. A2.1 turns this on when it has one.
 *
 * An explicit `{ secondaries: true | false }` wins. Otherwise the browser
 * honors `?secondaries=1` on `location.search`, so the attached baseline is
 * reproducible without editing source. Node has no `location`, so omitted is
 * off there too.
 *
 * This flag does not reach the harness producers. They call
 * `attachSecondaries` directly and unconditionally; the corpus gate is not
 * this switch.
 */
export function secondariesWanted(options = {}, search = locationSearch()) {
  if (Object.hasOwn(options, "secondaries")) return Boolean(options.secondaries);
  return new URLSearchParams(search).get("secondaries") === "1";
}

function locationSearch() {
  try {
    return globalThis.location?.search ?? "";
  } catch {
    return "";
  }
}

/**
 * Drop memoised assets. The flag-off fetch check is untestable without this:
 * `blobFor` caches, so a prior on-parse would hide a later off-parse that
 * still asked for the inline table.
 */
export function resetAssets() {
  index = null;
  injections = null;
  secondaries = null;
  blobs.clear();
  packages.clear();
  highlights.clear();
}

/**
 * Parse text with the C3 table interpreter.
 *
 * Bytes, not characters: the tables index UTF-8, and every offset in the
 * resulting tree is a byte offset. Encoding here rather than inside the parser
 * keeps that visible at the call site.
 *
 * Secondary attachment is off unless `secondariesWanted` says otherwise.
 *
 * `{ injections: false }` skips the guest pass below, so an embedded region
 * (a fenced block, an HTML block, front matter) stays the host grammar's own
 * opaque content: no guest table is fetched and no guest node is spliced.
 */
export async function parse(text, name, options = {}) {
  const blob = await blobFor(name);
  const source = encoder.encode(text);
  const doc = parseDoc(blob, name, source, `<${name} buffer>`);
  if (secondariesWanted(options)) {
    const secondary = await secondaryConfig();
    // A parallel parse, not a splice: the block CST stays the formatter's tree
    // and each inline root is retained beside it. Its table is a separate asset
    // -- 43 KB gzipped, on top of markdown's own -- and `attachSecondaries` asks
    // for one only when the document holds a node the declaration covers, so a
    // buffer of nothing but a fenced block never fetches it. Same rule the fenced
    // block itself gets below. With the flag off, none of this runs and the
    // table is not fetched at all.
    await attachSecondaries(doc, source, secondary, (grammar) => blobFor(grammar));
  }
  if (options.injections === false) return doc;
  const config = await injectionConfig();
  if (!config.sites[name]) return doc;
  // The second pass: reparse each fenced region with its guest grammar and
  // splice the result in, so ```ruby really is ruby. `injectAll` asks for one
  // guest table at a time and stops when nothing new is wanted, which is why
  // the loader may be async -- node has every table in hand, a browser fetches
  // them. A guest with no table listed is not fetched at all, and its region
  // stays verbatim, exactly as an unknown info string does.
  const load = async (guest) => (config.blobs[guest] ? blobFor(guest) : null);
  return injectAll(doc, source, config, load, new Map([[name, blob]]));
}

/**
 * Format text: parse it, then run the same formatter (`bundle.js`) the scorer
 * runs. Returns the formatted text.
 *
 * A `Refusal` is the formatter declining a tree it cannot format, which is a
 * normal outcome for a buffer someone is halfway through editing. It is
 * rethrown rather than swallowed so the caller can say so instead of silently
 * leaving the buffer alone.
 *
 * `options.injections === false` lays out the host document only: every
 * embedded region is emitted byte for byte as written, including the
 * delimiters and line endings of Markdown fences. Guest formatter refusals
 * cannot stop the prose and tables around the fences from being laid out.
 * A fence the host parser recognizes can run to EOF without a closing
 * delimiter. An unclosed fence inside a list keeps the blank lines that end
 * it, including lines of only spaces or tabs, and no separator is added after
 * them. When it ends inside the indent of a paragraph outdented by less than
 * the item's content, that line is not broken. Host syntax errors, such as a bare
 * opening line before its first newline, can still cause a refusal.
 */
export async function formatText(text, name, width, options = {}) {
  const rootPackage = await packageFor(name);
  const projects = (rootPackage.source_partitions?.length ?? 0) > 0;
  // Projection reads the parallel inline CST. A caller may disable it for the
  // shared syntax view, but a package that requests source partitions makes it
  // mandatory for the separate formatter view.
  const parsed = await parse(text, name, projects ? { ...options, secondaries: true } : options);
  const tree = projects ? project(parsed) : parsed;
  const keepFences = name === "markdown" && options.injections === false;
  const pkg = keepFences
    ? {
      ...rootPackage,
      // A verbatim fence emits its own trailing line breaks. An unclosed fence
      // inside a list keeps the blank lines before outdented text, and can end
      // inside that text's indent, so the separator after the list must count
      // them as already spent.
      blank_owner: [...(rootPackage.blank_owner ?? []), "fenced_code_block"],
      rules: { ...rootPackage.rules, fenced_code_block: ["verbatim"] },
    }
    : rootPackage;
  const pkgs = new Map([[name, pkg]]);
  for (const lang of treeLanguages(tree)) {
    if (!pkgs.has(lang)) pkgs.set(lang, await packageFor(lang));
  }
  const out = format(tree, pkgs, width);
  // The runtime normally supplies a final newline. If the fence owns EOF,
  // keep the source's exact line-ending suffix, including an empty suffix.
  if (keepFences && fenceEndsAt(tree.root, encoder.encode(text).length)) {
    return out.replace(/[\r\n]+$/, "") + (text.match(/[\r\n]+$/)?.[0] ?? "");
  }
  return out;
}

function fenceEndsAt(node, end) {
  return node.end === end && (node.type === "fenced_code_block" ||
    (node.children ?? []).some((child) => fenceEndsAt(child, end)));
}

/**
 * Every language a tree needs a package for -- its own, plus any an injected
 * region names. `fmt-js` does this too; the browser needs it for the same
 * reason, since a markdown file with a fenced rust block formats the rust.
 */
export function treeLanguages(tree) {
  const out = new Set([tree.language]);
  const visit = (node) => {
    // An opaque region is emitted from source. Its package, and any package
    // a descendant names, is not fetched. fmt-js and the Rust loader share
    // this boundary. Only a stamped node is a region, as in evaluation.
    if (node.opaque === true && node.language !== undefined) return;
    if (node.language !== undefined) out.add(node.language);
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree.root);
  return out;
}

/**
 * The editing rules for one language: how far it indents, and what it spells a
 * line comment as. What the markdown surface adopts when the cursor enters a
 * fence -- see `syntax()` in `editor.js`.
 */
export async function syntaxOf(name) {
  const entry = await language(name);
  if (entry === null) return null;
  return { language: name, indent: entry.indent, lineComment: entry.lineComment };
}

export { Refusal };
