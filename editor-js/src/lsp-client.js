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

import { DEFAULT_TOKEN_MODIFIERS, DEFAULT_TOKEN_TYPES } from "./semantic-tokens.js";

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
  /** The last version of each document closed, so that one opened in its place has later ones. */
  #closed = new Map();
  #onMessage;
  #onAnyNotification;
  #onServerRequest;
  #disposed = false;
  /** @type {Promise<any>|null} */
  #initPromise = null;
  /** @type {Promise<void>|null} */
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
        const { code, data, message } = msg.error;
        entry.reject(Object.assign(new Error(message ?? `LSP error ${code}`), { code, data }));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Server -> client request (a real id: present and not null)
    if (typeof msg.method === "string" && msg.id !== undefined && msg.id !== null) {
      if (this.#disposed) return;
      const answer = this.#onServerRequest;
      if (answer) {
        // Every callback re-checks disposal: if dispose() runs while the
        // handler is in flight, posting the settled result would throw
        // inside the promise chain as an unhandled rejection (Finding 2.3.1).
        Promise.resolve()
          .then(() => (this.#disposed ? null : answer(msg.method, msg.params)))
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

  /**
   * Send a JSON-RPC request and resolve with its `result`.
   * @param {string} method
   * @param {object} [params]
   * @returns {Promise<any>}
   */
  request(method, params = undefined) {
    if (this.#disposed) return Promise.reject(new Error("LspClient is disposed"));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        // `params` is omitted entirely when not supplied: JSON-RPC 2.0
        // allows only Structured values there, never null/undefined
        // (review Finding 2.3.3).
        this.#post({ jsonrpc: "2.0", id, method, ...(params !== undefined && { params }) });
      } catch (error) {
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  /**
   * Send a JSON-RPC notification (no response expected).
   * @param {string} method
   * @param {object} [params]
   */
  notify(method, params = undefined) {
    this.#post({ jsonrpc: "2.0", method, ...(params !== undefined && { params }) });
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
          documentationFormat: ["markdown", "plaintext"],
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

  /**
   * Notify the server that a document was opened. Its versions go on from those
   * of one closed under the same URI, whose diagnostics may still be on the way.
   */
  didOpen(uri, languageId, text, version = (this.#closed.get(uri) ?? 0) + 1) {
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
    if (this.#versions.has(uri)) this.#closed.set(uri, this.#versions.get(uri));
    this.#versions.delete(uri);
    this.notify("textDocument/didClose", { textDocument: { uri } });
  }

  /**
   * Request completions at `position` (`{ line, character }`). Always returns `{ isIncomplete, items }`.
   * @param {string} uri
   * @param {import("../types/index.d.ts").Position} position
   * @param {{ triggerKind: number, triggerCharacter?: string }} [context]
   */
  async completion(uri, position, context = undefined) {
    const params = { textDocument: { uri }, position, ...(context && { context }) };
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
    this.#closed.clear();
  }
}
