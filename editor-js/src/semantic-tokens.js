// LSP semantic tokens as highlight spans: the names a client offers a server,
// and decoding what the server sends. Pure, with no DOM.

import { LineIndex } from "./lsp-text.js";

export const DEFAULT_TOKEN_TYPES = [
  "namespace",
  "type",
  "class",
  "enum",
  "interface",
  "struct",
  "typeParameter",
  "parameter",
  "variable",
  "property",
  "enumMember",
  "event",
  "function",
  "method",
  "macro",
  "keyword",
  "modifier",
  "comment",
  "string",
  "number",
  "regexp",
  "operator",
  "decorator",
];

export const DEFAULT_TOKEN_MODIFIERS = [
  "declaration",
  "definition",
  "readonly",
  "static",
  "deprecated",
  "abstract",
  "async",
  "modification",
  "documentation",
  "defaultLibrary",
];

/** Default mapping from standard LSP semantic token types to the editor's scopes. */
export const DEFAULT_SEMANTIC_SCOPES = {
  namespace: "namespace",
  type: "type",
  class: "type",
  enum: "type",
  interface: "type",
  struct: "type",
  typeParameter: "type",
  parameter: "parameter",
  variable: "variable",
  property: "property",
  enumMember: "constant",
  constant: "constant",
  function: "function",
  method: "function",
  macro: "macro",
  keyword: "keyword",
  modifier: "keyword",
  comment: "comment",
  string: "string",
  number: "number",
  regexp: "regexp",
  operator: "operator",
  decorator: "decorator",
  punctuation: "punctuation",
};

/**
 * Decode an LSP `textDocument/semanticTokens/full` relative integer array into
 * the editor's `{ start, end, scope }` UTF-8 byte spans.
 *
 * `scopeMap` may be a plain `{ [lspTokenType]: scope }` object or a function
 * `(tokenType, modifiers, typeIndex, modBits) => scope | null`.
 * @param {string} text
 * @param {readonly number[]} data
 * @param {{ tokenTypes?: string[], tokenModifiers?: string[] }|null} legend
 * @param {import("../types/index.d.ts").ScopeMap} [scopeMap]
 */
export function decodeSemanticTokens(text, data, legend, scopeMap = DEFAULT_SEMANTIC_SCOPES) {
  if (!Array.isArray(data) || data.length < 5) return [];
  const types = legend?.tokenTypes ?? DEFAULT_TOKEN_TYPES;
  const modifiers = legend?.tokenModifiers ?? DEFAULT_TOKEN_MODIFIERS;
  const scopeOf =
    typeof scopeMap === "function"
      ? (type, index, bits) => scopeMap(type, modifiers.filter((_, bit) => (bits & (1 << bit)) !== 0), index, bits)
      : (type) => scopeMap[type];
  const lines = new LineIndex(text);
  const spans = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    const length = data[i + 2];
    const index = data[i + 3];
    const bits = data[i + 4];
    character = data[i] === 0 ? character + data[i + 1] : data[i + 1];
    line += data[i];
    const type = types[index];
    const scope = type && length > 0 ? scopeOf(type, index, bits) : null;
    if (!scope) continue;
    // A line past the last is an empty span here, at the end of the text.
    const { start, end } = lines.span({ start: { line, character }, end: { line, character: character + length } });
    if (end > start) spans.push({ start, end, scope });
  }
  return spans;
}
