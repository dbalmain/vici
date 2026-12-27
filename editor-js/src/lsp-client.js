// Minimal LSP client over a `postMessage` transport to a Web Worker, with no
// dependencies and no DOM access.
//
// Implements the JSON-RPC 2.0 subset an interactive editor needs:
//   * initialize (+ initialized notification)
//   * textDocument/didOpen, textDocument/didChange (full text sync), didClose
//   * textDocument/completion
//   * textDocument/publishDiagnostics (server -> client notification)
//   * textDocument/semanticTokens/full
//   * textDocument/formatting
//   * textDocument/codeAction
//   * shutdown / exit
//
// Also exports pure coordinate conversions between LSP UTF-16 `{ line, character }`
// positions and vici / editor-tools UTF-8 byte offsets, plus a decoder for LSP
// relative semantic token arrays into `{ start, end, scope }` highlight spans.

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

/** Default mapping from standard LSP semantic token types to editor-tools scopes. */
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

/** UTF-8 byte length of one Unicode code point. */
function utf8BytesOf(code) {
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

/**
 * Convert a UTF-16 code-unit offset within `line` to a UTF-8 byte offset.
 * Never splits a surrogate pair or UTF-8 character boundary.
 */
function utf16ToUtf8(line, charOffset) {
  if (charOffset <= 0) return 0;
  const limit = Math.min(charOffset, line.length);
  let bytes = 0;
  for (let i = 0; i < limit; ) {
    const code = line.codePointAt(i);
    const units = code > 0xffff ? 2 : 1;
    if (i + units > limit) break;
    bytes += utf8BytesOf(code);
    i += units;
  }
  return bytes;
}

/**
 * Split `text` into LF-delimited lines and the UTF-8 byte offset where each
 * line starts (matching vici's `TextBuffer`, which counts rows by LF only).
 */
function indexLines(text) {
  const lines = text.split("\n");
  const starts = new Array(lines.length);
  let bytes = 0;
  for (let i = 0; i < lines.length; i += 1) {
    starts[i] = bytes;
    const line = lines[i];
    for (let j = 0; j < line.length; ) {
      const code = line.codePointAt(j);
      bytes += utf8BytesOf(code);
      j += code > 0xffff ? 2 : 1;
    }
    bytes += 1; // LF
  }
  // The loop adds an LF after the final line too, which the text does not
  // have: EOF is one byte back. A position on line `lines.length` (the
  // usual LSP spelling of end-of-document) resolves there, not to the
  // start of the last line (review Finding 2.1.1).
  return { lines, starts, totalBytes: Math.max(0, bytes - 1) };
}

/**
 * Convert a UTF-8 byte offset in `text` to an LSP 0-based `{ line, character }`
 * position (UTF-16 code units).
 */
export function byteOffsetToPosition(text, byteOffset) {
  const target = Math.max(0, byteOffset);
  let line = 0;
  let character = 0;
  let bytes = 0;
  for (let i = 0; i < text.length && bytes < target; ) {
    const code = text.codePointAt(i);
    const units = code > 0xffff ? 2 : 1;
    const step = utf8BytesOf(code);
    if (bytes + step > target) break;
    bytes += step;
    if (code === 0x0a) {
      line += 1;
      character = 0;
    } else {
      character += units;
    }
    i += units;
  }
  return { line, character };
}

/** The index in the string `text` of a UTF-8 byte offset, clamped to it and to a character. */
export function byteOffsetToIndex(text, byteOffset) {
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index);
    bytes += utf8BytesOf(code);
    if (bytes > byteOffset) break;
    index += code > 0xffff ? 2 : 1;
  }
  return index;
}

/** The UTF-8 byte offset of an index in the string `text`, clamped to it and to a character. */
export function indexToByteOffset(text, index) {
  return utf16ToUtf8(text, index);
}

/**
 * Convert an LSP 0-based `{ line, character }` position (UTF-16 code units)
 * into a clamped UTF-8 byte offset in `text`.
 */
export function positionToByteOffset(text, position) {
  const { lines, starts, totalBytes } = indexLines(text);
  const line = position?.line ?? 0;
  if (line < 0) return 0;
  if (line >= lines.length) return totalBytes;
  return starts[line] + utf16ToUtf8(lines[line], position?.character ?? 0);
}

/** Convert an LSP `{ start, end }` range to `{ start, end }` UTF-8 byte offsets. */
export function rangeToByteSpan(text, range) {
  const { lines, starts, totalBytes } = indexLines(text);
  return rangeToByteSpanIndexed(lines, starts, totalBytes, range);
}

function positionToByteOffsetIndexed(lines, starts, totalBytes, position) {
  const line = position?.line ?? 0;
  if (line < 0) return 0;
  if (line >= lines.length) return totalBytes;
  return starts[line] + utf16ToUtf8(lines[line], position?.character ?? 0);
}

function rangeToByteSpanIndexed(lines, starts, totalBytes, range) {
  const start = positionToByteOffsetIndexed(lines, starts, totalBytes, range?.start);
  const end = positionToByteOffsetIndexed(lines, starts, totalBytes, range?.end);
  return { start, end: Math.max(start, end) };
}

/**
 * Convert LSP `TextEdit`s against `text` into the `{ from, to, text }` byte
 * edits `VimEditor#applyEdits` takes, ordered by start and then by end. LSP
 * lets an insertion share its start with a replacement, and a server may
 * list the replacement first; applyEdits needs the insertion first, which is
 * also the order VS Code applies them in. The sort is stable, so insertions
 * at one position keep the server's order, as LSP requires.
 */
export function textEditsToByteEdits(text, edits) {
  const { lines, starts, totalBytes } = indexLines(text);
  return edits
    .map(({ range, newText }) => {
      const { start, end } = rangeToByteSpanIndexed(lines, starts, totalBytes, range);
      return { from: start, to: end, text: newText ?? "" };
    })
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

/**
 * Decode an LSP `textDocument/semanticTokens/full` relative integer array into
 * editor-tools `{ start, end, scope }` UTF-8 byte spans.
 *
 * `scopeMap` may be a plain `{ [lspTokenType]: scope }` object or a function
 * `(tokenType, modifiers, typeIndex, modBits) => scope | null`.
 */
export function decodeSemanticTokens(text, data, legend, scopeMap = DEFAULT_SEMANTIC_SCOPES) {
  if (!Array.isArray(data) || data.length < 5) return [];
  const tokenTypes = legend?.tokenTypes ?? DEFAULT_TOKEN_TYPES;
  const tokenModifiers = legend?.tokenModifiers ?? DEFAULT_TOKEN_MODIFIERS;
  const { lines, starts } = indexLines(text);
  const spans = [];
  let line = 0;
  let char = 0;

  for (let i = 0; i + 4 < data.length; i += 5) {
    const deltaLine = data[i];
    const deltaStart = data[i + 1];
    const length = data[i + 2];
    const typeIndex = data[i + 3];
    const modBits = data[i + 4];

    line += deltaLine;
    char = deltaLine === 0 ? char + deltaStart : deltaStart;
    if (line < 0 || line >= lines.length || length <= 0) continue;

    const typeName = tokenTypes[typeIndex];
    if (!typeName) continue;

    let scope;
    if (typeof scopeMap === "function") {
      const mods = [];
      for (let bit = 0; bit < tokenModifiers.length; bit += 1) {
        if ((modBits & (1 << bit)) !== 0) mods.push(tokenModifiers[bit]);
      }
      scope = scopeMap(typeName, mods, typeIndex, modBits);
    } else {
      scope = scopeMap[typeName] ?? null;
    }
    if (!scope) continue;

    const lineText = lines[line];
    const lineStart = starts[line];
    const start = lineStart + utf16ToUtf8(lineText, char);
    const end = lineStart + utf16ToUtf8(lineText, char + length);
    if (end > start) spans.push({ start, end, scope });
  }
  return spans;
}

/**
 * Convert LSP `Diagnostic[]` (`{ range, severity, message, ... }`) into UTF-8
 * byte-offset diagnostics suitable for `VimEditor.setDiagnostics()`.
 *
 * Zero-width ranges inside a line are widened by one code point when possible
 * so an underline is still visible, without splitting a UTF-8 character.
 */
export function diagnosticsToByteSpans(text, diagnostics) {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) return [];
  const { lines, starts, totalBytes } = indexLines(text);
  const out = [];
  for (const diag of diagnostics) {
    if (!diag || !diag.range) continue;
    let { start, end } = rangeToByteSpanIndexed(lines, starts, totalBytes, diag.range);
    if (start === end) {
      // Widen by the code point at the snapped start. A `character` inside
      // a surrogate pair snaps back to the pair's start in `utf16ToUtf8`,
      // so widen from that code point (4 bytes), never from a lone low
      // surrogate (3 bytes, which would split the character and make the
      // editor drop every decoration). Out-of-bounds lines stay put at
      // EOF/0 instead of widening over the clamped line's first character
      // (review Finding 2.1.2).
      const sLine = diag.range.start?.line ?? 0;
      if (sLine >= 0 && sLine < lines.length && start < totalBytes) {
        const lineText = lines[sLine];
        let ch = Math.max(0, Math.min(diag.range.start?.character ?? 0, lineText.length));
        if (
          ch > 0 &&
          ch < lineText.length &&
          lineText.charCodeAt(ch) >= 0xdc00 &&
          lineText.charCodeAt(ch) <= 0xdfff &&
          lineText.charCodeAt(ch - 1) >= 0xd800 &&
          lineText.charCodeAt(ch - 1) <= 0xdbff
        ) {
          ch -= 1;
        }
        if (ch < lineText.length) {
          const code = lineText.codePointAt(ch);
          end = Math.min(totalBytes, start + utf8BytesOf(code));
        }
      }
    }
    out.push({
      start,
      end,
      severity: diag.severity ?? 1,
      message: diag.message ?? "",
      source: diag.source,
      code: diag.code,
      range: diag.range,
    });
  }
  return out;
}

/**
 * Minimal JSON-RPC 2.0 LSP client over a `postMessage` transport (a Web Worker
 * or `MessagePort`).
 */
export class LspClient {
  #transport;
  #nextId = 1;
  #pending = new Map();
  #notifications = new Map();
  #versions = new Map();
  #onMessage;
  #onAnyNotification;
  #onServerRequest;
  #disposed = false;
  #initPromise = null;
  #shutdownPromise = null;

  /**
   * @param {{ postMessage: (msg: any) => void, addEventListener: Function, removeEventListener: Function, start?: () => void }} transport
   * @param {object} [options]
   * @param {(params: { uri: string, version?: number, diagnostics: any[] }) => void} [options.onDiagnostics]
   * @param {(method: string, params: any) => void} [options.onNotification]
   * @param {(method: string, params: any) => any} [options.onRequest]
   */
  constructor(transport, options = {}) {
    if (!transport || typeof transport.postMessage !== "function") {
      throw new TypeError("LspClient requires a postMessage transport");
    }
    this.#transport = transport;
    this.#onAnyNotification = options.onNotification ?? null;
    this.#onServerRequest = options.onRequest ?? null;
    this.capabilities = null;
    this.serverInfo = null;
    this.semanticTokensLegend = null;
    this.initialized = false;

    if (options.onDiagnostics) this.onDiagnostics(options.onDiagnostics);

    this.#onMessage = (event) => this.#handleMessage(event?.data ?? event);
    this.#transport.addEventListener("message", this.#onMessage);
    if (typeof this.#transport.start === "function") this.#transport.start();
  }

  #handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    // Response to one of our requests. `id: undefined` (which structured
    // clone preserves as an own property) is not an id at all: a server
    // notification carrying it must not be misrouted as a response or a
    // request (review Finding 2.3.2).
    if (msg.id !== undefined && typeof msg.method !== "string") {
      const entry = this.#pending.get(msg.id);
      if (!entry) return;
      this.#pending.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error.message ?? `LSP error ${msg.error.code}`);
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Server -> client request (a real id: present and not null)
    if (typeof msg.method === "string" && msg.id !== undefined && msg.id !== null) {
      if (this.#disposed) return;
      if (this.#onServerRequest) {
        // Every callback re-checks disposal: if dispose() runs while the
        // handler is in flight, posting the settled result would throw
        // inside the promise chain as an unhandled rejection (Finding 2.3.1).
        Promise.resolve()
          .then(() => (this.#disposed ? null : this.#onServerRequest(msg.method, msg.params)))
          .then(
            (result) => {
              if (this.#disposed) return;
              this.#post({ jsonrpc: "2.0", id: msg.id, result: result ?? null });
            },
            (error) => {
              if (this.#disposed) return;
              this.#post({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32603, message: error?.message ?? String(error) },
              });
            },
          )
          .catch(() => {});
      } else {
        this.#post({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `Method not found: ${msg.method}` },
        });
      }
      return;
    }

    // Server -> client notification
    if (typeof msg.method === "string") {
      const listeners = this.#notifications.get(msg.method);
      if (listeners) {
        for (const listener of listeners) listener(msg.params);
      }
      this.#onAnyNotification?.(msg.method, msg.params);
    }
  }

  #post(message) {
    if (this.#disposed) throw new Error("LspClient is disposed");
    this.#transport.postMessage(message);
  }

  /** Send a JSON-RPC request and resolve with its `result`. */
  request(method, params = undefined) {
    if (this.#disposed) return Promise.reject(new Error("LspClient is disposed"));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        // `params` is omitted entirely when not supplied: JSON-RPC 2.0
        // allows only Structured values there, never null/undefined
        // (review Finding 2.3.3).
        const message = { jsonrpc: "2.0", id, method };
        if (params !== undefined) message.params = params;
        this.#post(message);
      } catch (error) {
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  /** Send a JSON-RPC notification (no response expected). */
  notify(method, params = undefined) {
    const message = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    this.#post(message);
  }

  /** Subscribe to a server notification by method name. Returns an unsubscribe function. */
  onNotification(method, listener) {
    let set = this.#notifications.get(method);
    if (!set) {
      set = new Set();
      this.#notifications.set(method, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  /** Subscribe to `textDocument/publishDiagnostics`. Returns an unsubscribe function. */
  onDiagnostics(listener) {
    return this.onNotification("textDocument/publishDiagnostics", listener);
  }

  /** Perform the LSP `initialize` handshake and send `initialized`. */
  async initialize(params = {}) {
    // Concurrent and repeat calls share the one handshake: a second
    // `initialize` request would be a protocol error, and the first
    // call's params win (review Finding 2.3.3).
    if (this.#initPromise) return this.#initPromise;
    const promise = this.#initialize(params ?? {});
    this.#initPromise = promise;
    try {
      return await promise;
    } catch (error) {
      if (this.#initPromise === promise) this.#initPromise = null;
      throw error;
    }
  }

  async #initialize(params) {
    const defaultTextDocument = {
      synchronization: { dynamicRegistration: false, willSave: false, didSave: false },
      completion: {
        completionItem: {
          snippetSupport: false,
          insertReplaceSupport: false,
          documentationFormat: ["plaintext"],
        },
      },
      publishDiagnostics: {},
      formatting: { dynamicRegistration: false },
      codeAction: {
        dynamicRegistration: false,
        isPreferredSupport: true,
        disabledSupport: true,
        codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix"] } },
      },
      semanticTokens: {
        requests: { full: true, range: false },
        tokenTypes: DEFAULT_TOKEN_TYPES,
        tokenModifiers: DEFAULT_TOKEN_MODIFIERS,
        formats: ["relative"],
      },
    };
    // Deep-merge the caller's capabilities into the defaults at the
    // `textDocument` level, so supplying e.g. `workspace.configuration`
    // cannot wipe the whole textDocument tree (Finding 2.3.3).
    const { capabilities: userCapabilities, ...rest } = params;
    const { textDocument: userTextDocument, ...restCapabilities } = userCapabilities ?? {};
    const result = await this.request("initialize", {
      processId: null,
      rootUri: null,
      ...rest,
      capabilities: {
        ...restCapabilities,
        textDocument: { ...defaultTextDocument, ...userTextDocument },
      },
    });
    this.capabilities = result?.capabilities ?? {};
    this.serverInfo = result?.serverInfo ?? null;
    this.semanticTokensLegend = this.capabilities.semanticTokensProvider?.legend ?? null;
    this.initialized = true;
    this.notify("initialized", {});
    return result;
  }

  /** The latest version this client has sent for `uri`, or undefined if none is open. */
  documentVersion(uri) {
    return this.#versions.get(uri);
  }

  /** Notify the server that a document was opened. */
  didOpen(uri, languageId, text, version = 1) {
    this.#versions.set(uri, version);
    this.notify("textDocument/didOpen", {
      textDocument: { uri, languageId, version, text },
    });
    return version;
  }

  /** Notify the server of a full-document text change. */
  didChange(uri, text, version = undefined) {
    const next = version ?? (this.#versions.get(uri) ?? 0) + 1;
    this.#versions.set(uri, next);
    this.notify("textDocument/didChange", {
      textDocument: { uri, version: next },
      contentChanges: [{ text }],
    });
    return next;
  }

  /** Notify the server that a document was closed. */
  didClose(uri) {
    this.#versions.delete(uri);
    this.notify("textDocument/didClose", { textDocument: { uri } });
  }

  /** Request completions at `position` (`{ line, character }`). Always returns `{ isIncomplete, items }`. */
  async completion(uri, position, context = undefined) {
    const params = { textDocument: { uri }, position };
    if (context) params.context = context;
    const result = await this.request("textDocument/completion", params);
    if (Array.isArray(result)) return { isIncomplete: false, items: result };
    if (result && Array.isArray(result.items)) {
      return { isIncomplete: Boolean(result.isIncomplete), items: result.items };
    }
    return { isIncomplete: false, items: [] };
  }

  /** Request full-document semantic tokens (`{ resultId?, data }` or `null`). */
  async semanticTokensFull(uri) {
    const result = await this.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    });
    return result ?? null;
  }

  /**
   * Ask the server to format the whole document (`textDocument/formatting`).
   * `options` is LSP `FormattingOptions` and needs at least `tabSize` and
   * `insertSpaces`. Resolves with the server's `TextEdit[]`, whose ranges
   * are LSP positions over the text the server last saw; a `null` result
   * (nothing to change) resolves as `[]`.
   */
  async formatting(uri, options) {
    const result = await this.request("textDocument/formatting", {
      textDocument: { uri },
      options,
    });
    return Array.isArray(result) ? result : [];
  }

  /**
   * Ask what the server can do about `range` (`textDocument/codeAction`).
   * `context` is LSP `CodeActionContext`: the diagnostics there, and with
   * `only` the kinds of action wanted. A `null` result resolves as `[]`.
   */
  async codeActions(uri, range, context) {
    const result = await this.request("textDocument/codeAction", { textDocument: { uri }, range, context });
    return Array.isArray(result) ? result : [];
  }

  /** Gracefully shut down the server and detach listeners. */
  async shutdown() {
    // Concurrent and repeat calls share the one shutdown: a second
    // `shutdown` request after the first is forbidden by LSP 3.17, and
    // the first call's outcome is every caller's (Finding 2.3.3).
    if (this.#shutdownPromise) return this.#shutdownPromise;
    if (this.#disposed) return;
    this.#shutdownPromise = (async () => {
      try {
        await this.request("shutdown");
        this.notify("exit");
      } finally {
        this.dispose();
      }
    })();
    return this.#shutdownPromise;
  }

  /** Detach listeners and reject any in-flight requests. */
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#transport.removeEventListener("message", this.#onMessage);
    const err = new Error("LspClient disposed");
    for (const entry of this.#pending.values()) entry.reject(err);
    this.#pending.clear();
    this.#notifications.clear();
    this.#versions.clear();
  }
}
