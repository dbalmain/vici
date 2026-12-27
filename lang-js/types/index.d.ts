// The public API of @dbalmain/vici-lang, written by hand. `test/types.test.js`
// fails if it and `src/lang.js` differ in their exports, members or parameters.
// Offsets are UTF-8 bytes.

import type { Span, Tree } from "./tree.js";

export type { Node, Span, Tree } from "./tree.js";

/** An embedded region and the language it was parsed as. */
export interface Guest {
  start: number;
  end: number;
  language: string;
}

/** One language of `languages.json`. */
export interface Language {
  name: string;
  extensions: string[];
  /** Null when the language has no formatting package. */
  indent: number | null;
  lineComment: string | null;
  hasPackage: boolean;
  hasBlob: boolean;
  [field: string]: unknown;
}

export interface ParseOptions {
  /** False leaves an embedded region, such as a fenced block, as plain content. Default true. */
  injections?: boolean;
  /** Attach the parallel grammars' trees. Default: whether the page's URL has `?secondaries=1`. */
  secondaries?: boolean;
}

/**
 * The languages of one data directory, fetched as they are needed and then
 * kept. A page makes one and gives it to each editor.
 */
export class LanguageService {
  /** `url` is a directory: absolute, or relative to the page in a browser. Throws a TypeError for anything else. */
  constructor(url: string | URL);
  /** A URL under the data directory. */
  url(path: string): URL;
  /** Every language, in corpus order. */
  languages(): Promise<Language[]>;
  language(name: string): Promise<Language | null>;
  /** A language's parse table, for `@dbalmain/vici-lang/parse`. Up to megabytes. */
  blobFor(name: string): Promise<object>;
  /** Which nodes hold another language, and which languages have tables. */
  injectionConfig(): Promise<object>;
  /** The parallel grammars and the nodes they parse. */
  secondaryConfig(): Promise<object>;
  /** A language's formatting package, for `@dbalmain/vici-lang/format`. */
  packageFor(name: string): Promise<object>;
  /** A language's highlight rules, for `@dbalmain/vici-lang/highlight`, or null when it has none. */
  highlightFor(name: string): Promise<object | null>;
  /** What to paint inside the `guests` of `tree`, in document order. The host language isn't painted. */
  guestSpans(tree: Tree, guests: readonly Guest[]): Promise<Span[]>;
  parse(text: string, name: string, options?: ParseOptions): Promise<Tree>;
  /** The formatted text. Rejects with a `Refusal` for text it can't format, such as half-typed code. */
  formatText(text: string, name: string, width: number, options?: ParseOptions): Promise<string>;
  /** How a language indents and comments, or null for one it doesn't know. */
  syntaxOf(name: string): Promise<{ language: string; indent: number | null; lineComment: string | null } | null>;
}

/** Whether a parse with these options attaches the parallel grammars. */
export function secondariesWanted(options?: ParseOptions, search?: string): boolean;

/** The tree's language and those embedded in it that the formatter needs. */
export function treeLanguages(tree: Tree): Set<string>;

/** Thrown when the formatter declines a tree, or the highlighter a package. */
export class Refusal extends Error {}
