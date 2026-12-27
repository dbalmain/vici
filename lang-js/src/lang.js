// The browser adapter: the language registry, and how to parse, format and
// highlight each language from a generated data directory. A `LanguageService`
// is one such directory and what has been loaded from it.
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

/** The directory `url` names, or a TypeError saying what is wrong with it. */
function directory(url) {
  // A URL from another window fails `instanceof URL`, so ask its brand.
  const isUrl = Object.prototype.toString.call(url) === "[object URL]";
  if (!isUrl && (typeof url !== "string" || url.trim() === "")) {
    throw new TypeError(`LanguageService: expected a URL or a non-empty string, not ${String(url)}`);
  }
  let next;
  try {
    next = new URL(isUrl ? url.href : url, globalThis.location?.href);
  } catch {
    throw new TypeError(`LanguageService: ${String(url)} is not absolute, and there is no page to resolve it against`);
  }
  if (next.search !== "" || next.hash !== "") {
    throw new TypeError(`LanguageService: ${next.href} has a query or fragment, which the asset URLs would drop`);
  }
  if (next.username !== "" || next.password !== "") {
    throw new TypeError("LanguageService: the URL carries credentials, which fetch refuses");
  }
  if (!next.pathname.startsWith("/")) throw new TypeError(`LanguageService: ${next.href} is not a directory URL`);
  if (!next.pathname.endsWith("/")) next.pathname += "/";
  return next;
}

const encoder = new TextEncoder();

/**
 * The languages of one data directory: `languages.json`, the parse tables, and
 * the formatting and highlight packages.
 *
 * A page makes one and gives it to each editor, which then share what it has
 * loaded. Two services share nothing, so one directory's tables never meet
 * another's packages.
 */
export class LanguageService {
  #data;
  /** Each JSON file asked for, by its path: a promise, which a failure drops. */
  #files = new Map();
  #highlights = new Map();

  /**
   * The URL must be a directory: no query or fragment, which every asset URL
   * resolved against it would drop, and a hierarchical scheme.
   *
   * @param {string | URL} url absolute, or relative to the page in a browser
   */
  constructor(url) {
    this.#data = directory(url);
  }

  /** A URL under the data directory. */
  url(path) {
    return new URL(path, this.#data);
  }

  /** One JSON file, fetched once and held forever. A failed fetch is tried again. */
  #json(path) {
    const held = this.#files.get(path);
    if (held !== undefined) return held;
    const file = (async () => {
      const response = await fetch(this.url(path));
      if (!response.ok) throw new Error(`${path}: ${response.status} ${response.statusText}`);
      return response.json();
    })();
    this.#files.set(path, file);
    file.catch(() => this.#files.delete(path));
    return file;
  }

  /** Every language, in corpus order. @returns {Promise<object[]>} */
  languages() {
    return this.#json("languages.json");
  }

  /** One language's registry entry, or null. */
  async language(name) {
    return (await this.languages()).find((entry) => entry.name === name) ?? null;
  }

  /** The parse table for one language. Megabytes. */
  blobFor(name) {
    return this.#json(`blobs/${name}.blob.json`);
  }

  /**
   * The injection routing declarations: which node type holds an embedded
   * region, which info string names which guest, and which guests have tables.
   *
   * A few hundred bytes, and every parse wants it, so it is fetched alongside
   * the first parse rather than lazily per language.
   */
  injectionConfig() {
    return this.#json("injections.json");
  }

  /** Required parallel grammars and the host nodes whose ranges they parse. */
  secondaryConfig() {
    return this.#json("secondaries.json");
  }

  /** One formatting package. */
  packageFor(name) {
    return this.#json(`packages/${name}.json`);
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
  highlightFor(name) {
    const held = this.#highlights.get(name);
    if (held !== undefined) return held;
    const rules = this.#rulesFor(name).catch(() => {
      this.#highlights.delete(name);
      return null;
    });
    this.#highlights.set(name, rules);
    return rules;
  }

  /** Those rules, or null when the language has none to use. Rejects when the fetch failed. */
  async #rulesFor(name) {
    const response = await fetch(this.url(`highlight/${name}.json`));
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`highlight/${name}.json: ${response.status} ${response.statusText}`);
    const text = await response.text();
    try {
      return loadPackage(JSON.parse(text));
    } catch {
      return null;
    }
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
  async guestSpans(tree, guests) {
    const loaded = new Map();
    for (const name of new Set(guests.map((guest) => guest.language))) {
      if (name === tree.language) continue;
      const pkg = await this.highlightFor(name);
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
  async parse(text, name, options = {}) {
    const blob = await this.blobFor(name);
    const source = encoder.encode(text);
    const doc = parseDoc(blob, name, source, `<${name} buffer>`);
    if (secondariesWanted(options)) {
      const secondary = await this.secondaryConfig();
      // A parallel parse, not a splice: the block CST stays the formatter's tree
      // and each inline root is retained beside it. Its table is a separate asset
      // -- 43 KB gzipped, on top of markdown's own -- and `attachSecondaries` asks
      // for one only when the document holds a node the declaration covers, so a
      // buffer of nothing but a fenced block never fetches it. Same rule the fenced
      // block itself gets below. With the flag off, none of this runs and the
      // table is not fetched at all.
      await attachSecondaries(doc, source, secondary, (grammar) => this.blobFor(grammar));
    }
    if (options.injections === false) return doc;
    const config = await this.injectionConfig();
    if (!config.sites[name]) return doc;
    // The second pass: reparse each fenced region with its guest grammar and
    // splice the result in, so ```ruby really is ruby. `injectAll` asks for one
    // guest table at a time and stops when nothing new is wanted, which is why
    // the loader may be async -- node has every table in hand, a browser fetches
    // them. A guest with no table listed is not fetched at all, and its region
    // stays verbatim, exactly as an unknown info string does.
    const load = async (guest) => (config.blobs[guest] ? this.blobFor(guest) : null);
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
  async formatText(text, name, width, options = {}) {
    const rootPackage = await this.packageFor(name);
    const projects = (rootPackage.source_partitions?.length ?? 0) > 0;
    // Projection reads the parallel inline CST. A caller may disable it for the
    // shared syntax view, but a package that requests source partitions makes it
    // mandatory for the separate formatter view.
    const parsed = await this.parse(text, name, projects ? { ...options, secondaries: true } : options);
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
      if (!pkgs.has(lang)) pkgs.set(lang, await this.packageFor(lang));
    }
    const out = format(tree, pkgs, width);
    // The runtime normally supplies a final newline. If the fence owns EOF,
    // keep the source's exact line-ending suffix, including an empty suffix.
    if (keepFences && fenceEndsAt(tree.root, encoder.encode(text).length)) {
      return out.replace(/[\r\n]+$/, "") + (text.match(/[\r\n]+$/)?.[0] ?? "");
    }
    return out;
  }

  /**
   * The editing rules for one language: how far it indents, and what it spells a
   * line comment as. What the markdown surface adopts when the cursor enters a
   * fence -- see `syntax()` in `editor.js`.
   */
  async syntaxOf(name) {
    const entry = await this.language(name);
    if (entry === null) return null;
    return { language: name, indent: entry.indent, lineComment: entry.lineComment };
  }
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

export { Refusal };
