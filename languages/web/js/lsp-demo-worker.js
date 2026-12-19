// Toy LSP server over `postMessage` for the demo page (`web/lsp.html`) and tests.
//
// Returns fixed completions, simple diagnostics, and semantic tokens over the
// exact JSON-RPC 2.0 subset `editor-js/src/lsp-client.js` speaks. Runs inside a Web
// Worker when loaded via `new Worker(...)`, and also exports `attachToyLspServer`
// for `MessageChannel` / Node tests.

const TOKEN_TYPES = [
  "keyword",
  "function",
  "string",
  "number",
  "comment",
  "operator",
  "property",
];

const FIXED_COMPLETIONS = [
  { label: "status", kind: 5, detail: "field · HTTP status code" },
  { label: "service", kind: 5, detail: "field · service name" },
  { label: "user_id", kind: 5, detail: "field · synthetic user id" },
  { label: "path", kind: 5, detail: "field · request path" },
  { label: "count", kind: 14, detail: "verb · aggregate event counts" },
  { label: "where", kind: 14, detail: "verb · filter rows" },
  { label: "group", kind: 14, detail: "verb · group by key" },
  { label: "topk", kind: 14, detail: "verb · top k groups" },
  { label: "ratio", kind: 14, detail: "verb · compute ratio" },
  { label: "every", kind: 14, detail: "clause · time bucket" },
  { label: "def", kind: 14, detail: "define a named filter" },
  { label: "checkout", kind: 12, detail: "service value" },
  { label: "login", kind: 12, detail: "service value" },
];

const STATUS_VALUES = [
  { label: "200", kind: 12, detail: "OK" },
  { label: "404", kind: 12, detail: "Not Found" },
  { label: "500", kind: 12, detail: "Internal Server Error" },
  { label: "503", kind: 12, detail: "Service Unavailable" },
];

const KEYWORDS = new Set(["def", "where", "by", "every", "within", "count", "topk", "ratio", "group", "record"]);

function analyzeDiagnostics(text) {
  const diagnostics = [];
  const lines = text.split("\n");
  for (let line = 0; line < lines.length; line += 1) {
    const src = lines[line];
    // Unterminated string (outside a comment)
    const hash = src.indexOf("#");
    const code = hash === -1 ? src : src.slice(0, hash);
    let quotes = 0;
    let lastQuote = -1;
    for (let i = 0; i < code.length; i += 1) {
      if (code[i] === '"') {
        quotes += 1;
        lastQuote = i;
      }
    }
    if (quotes % 2 === 1) {
      diagnostics.push({
        range: {
          start: { line, character: lastQuote },
          end: { line, character: code.length },
        },
        severity: 1,
        source: "toy-lsp",
        message: "Unterminated string literal",
      });
    }

    for (const match of code.matchAll(/\b(?:unknown|bogus)\b/g)) {
      diagnostics.push({
        range: {
          start: { line, character: match.index },
          end: { line, character: match.index + match[0].length },
        },
        severity: 1,
        source: "toy-lsp",
        message: `Unknown identifier '${match[0]}'`,
      });
    }

    for (const match of src.matchAll(/\bTODO\b/g)) {
      diagnostics.push({
        range: {
          start: { line, character: match.index },
          end: { line, character: match.index + match[0].length },
        },
        severity: 2,
        source: "toy-lsp",
        message: "Unresolved TODO item",
      });
    }
  }
  return diagnostics;
}

function encodeSemanticTokens(text) {
  const data = [];
  const lines = text.split("\n");
  let prevLine = 0;
  let prevChar = 0;

  const push = (line, start, length, typeIndex) => {
    const deltaLine = line - prevLine;
    const deltaStart = deltaLine === 0 ? start - prevChar : start;
    data.push(deltaLine, deltaStart, length, typeIndex, 0);
    prevLine = line;
    prevChar = start;
  };

  const tokenRe = /#.*$|"(?:[^"\\]|\\.)*"|\b\d+[smhd]?\b|[A-Za-z_@][A-Za-z0-9_@]*(?=\s*\()|[A-Za-z_@][A-Za-z0-9_@]*(?=:)|\b[A-Za-z_@][A-Za-z0-9_@]*\b|[|=><:]+/g;

  for (let line = 0; line < lines.length; line += 1) {
    const src = lines[line];
    for (const m of src.matchAll(tokenRe)) {
      const tok = m[0];
      let type = -1;
      if (tok.startsWith("#")) type = 4; // comment
      else if (tok.startsWith('"')) type = 2; // string
      else if (/^\d/.test(tok)) type = 3; // number
      else if (/^[|=><:]+$/.test(tok)) type = 5; // operator
      else if (KEYWORDS.has(tok)) type = 0; // keyword
      else if (src[m.index + tok.length] === ":") type = 6; // property
      else if (/^\s*\(/.test(src.slice(m.index + tok.length))) type = 1; // function
      if (type !== -1) push(line, m.index, tok.length, type);
    }
  }
  return data;
}

/** Attach the toy LSP server handlers to a Worker global or MessagePort. */
export function attachToyLspServer(port) {
  const docs = new Map();

  const send = (msg) => port.postMessage({ jsonrpc: "2.0", ...msg });

  const publishDiagnostics = (uri, text, version) => {
    send({
      method: "textDocument/publishDiagnostics",
      params: { uri, version, diagnostics: analyzeDiagnostics(text) },
    });
  };

  const onMessage = (event) => {
    const msg = event?.data ?? event;
    if (!msg || typeof msg !== "object" || typeof msg.method !== "string") return;

    const { id, method, params } = msg;

    if (method === "initialize") {
      send({
        id,
        result: {
          serverInfo: { name: "toy-lsp-worker", version: "0.1.0" },
          capabilities: {
            textDocumentSync: 1,
            completionProvider: { triggerCharacters: [".", ":"] },
            semanticTokensProvider: {
              legend: { tokenTypes: TOKEN_TYPES, tokenModifiers: [] },
              full: true,
            },
          },
        },
      });
      return;
    }

    if (method === "initialized" || method === "exit") return;

    if (method === "shutdown") {
      send({ id, result: null });
      return;
    }

    if (method === "textDocument/didOpen") {
      const td = params.textDocument;
      docs.set(td.uri, { text: td.text, version: td.version });
      publishDiagnostics(td.uri, td.text, td.version);
      return;
    }

    if (method === "textDocument/didChange") {
      const td = params.textDocument;
      const text = params.contentChanges?.[0]?.text ?? "";
      docs.set(td.uri, { text, version: td.version });
      publishDiagnostics(td.uri, text, td.version);
      return;
    }

    if (method === "textDocument/didClose") {
      docs.delete(params.textDocument.uri);
      return;
    }

    if (method === "textDocument/completion") {
      const doc = docs.get(params.textDocument.uri);
      const lineText = doc ? (doc.text.split("\n")[params.position.line] ?? "") : "";
      const before = lineText.slice(0, params.position.character);
      const items = /status:$/.test(before) ? STATUS_VALUES : FIXED_COMPLETIONS;
      send({ id, result: { isIncomplete: false, items } });
      return;
    }

    if (method === "textDocument/semanticTokens/full") {
      const doc = docs.get(params.textDocument.uri);
      const data = doc ? encodeSemanticTokens(doc.text) : [];
      send({ id, result: { data } });
      return;
    }

    if (id !== undefined) {
      send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  };

  port.addEventListener("message", onMessage);
  if (typeof port.start === "function") port.start();
  return () => port.removeEventListener("message", onMessage);
}

// Auto-bind when loaded inside a Web Worker.
if (typeof self !== "undefined" && typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  attachToyLspServer(self);
}
