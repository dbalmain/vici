// Wires a `VimEditor` to a language server: what the server can do decides what
// the editor offers.

import { attachCompletion, DEFAULT_TRIGGER_CHARS } from "./completion.js";
import { attachDiagnostics } from "./diagnostics.js";
import { Lifetime } from "./lifetime.js";
import { textEditsToByteEdits } from "./lsp-text.js";
import { attachQuickFixes } from "./quick-fixes.js";
import { Requests } from "./requests.js";
import { decodeSemanticTokens, DEFAULT_SEMANTIC_SCOPES } from "./semantic-tokens.js";

/**
 * Highlight an editor from its server's tokens. `schedule()` asks again soon,
 * and `refresh()` now, until `life` ends.
 */
function attachSemanticTokens(life, editor, client, uri, ask, { scopeMap, debounceMs, wanted }) {
  // `full` may be an options object. A server with only `range` isn't asked.
  const offered = wanted && Boolean(client.capabilities?.semanticTokensProvider?.full);
  const requests = new Requests(editor);
  let timer;
  life.add(() => {
    clearTimeout(timer);
    requests.cancel();
  });

  async function refresh() {
    if (life.over || !offered) return;
    const request = requests.start();
    const { text } = request;
    let answer;
    try {
      answer = await ask(text, () => client.semanticTokensFull(uri));
    } catch {
      return;
    }
    if (!request.newest() || editor.text() !== text) return;
    editor.setSpans(answer?.data ? decodeSemanticTokens(text, answer.data, client.semanticTokensLegend, scopeMap) : []);
  }

  return {
    refresh,
    schedule() {
      clearTimeout(timer);
      if (offered) timer = setTimeout(refresh, debounceMs);
    },
  };
}

/**
 * Format with the server, unless the host gave the editor a formatter of its
 * own.
 */
function attachFormatting(life, editor, client, uri, ask, { onInsertLeave, extra }) {
  const format = async (text) => {
    const options = { tabSize: editor.syntax().indent, insertSpaces: true, ...extra?.() };
    const edits = await ask(text, () => client.formatting(uri, options));
    return { edits: textEditsToByteEdits(text, edits) };
  };
  if (editor.format === null) editor.format = format;
  life.add(() => {
    if (editor.format === format) editor.format = null;
  });
  // The answer applies as one undo step of its own, after the insert session's,
  // unless a `:w` got in first. Vim's InsertLeave fires for replace mode too.
  if (!onInsertLeave) return;
  life.add(editor.addHook({
    onModeChange(mode, previous) {
      const typed = previous === "insert" || previous === "replace";
      if (typed && mode === "normal" && editor.mode === mode) editor.runFormat({ quiet: true });
    },
  }));
}

/**
 * Convenience glue: connect an `LspClient` to a `VimEditor` with completion,
 * diagnostics, semantic-tokens highlighting, formatting and quick fixes, each
 * where the server offers it. Resolves to null, with nothing attached, when the
 * editor is destroyed by the time the server is ready.
 *
 * @param {import('./editor.js').VimEditor} editor
 * @param {import('./lsp-client.js').LspClient} client
 * @param {import('../types/index.d.ts').AttachLspOptions} [options]
 */
export async function attachLsp(editor, client, options = {}) {
  const uri = options.uri ?? "file:///buffer";
  const life = new Lifetime(editor);
  try {
    if (!life.over && !client.initialized) await client.initialize(options.initializeParams);
    if (life.over) return null;

    /** The text the server has, or null when it may not have what it was sent. @type {string|null} */
    let sent = editor.text();
    client.didOpen(uri, options.languageId ?? editor.language ?? "plaintext", sent);
    life.add(() => {
      try {
        client.didClose(uri);
      } catch {
        // The client may already be disposed.
      }
    });

    let changes = 0;
    const sync = () => {
      const text = editor.text();
      if (life.over || sent === text) return;
      changes += 1;
      const mine = changes;
      let told = false;
      sent = null;
      try {
        client.didChange(uri, text);
        told = true;
      } finally {
        // Another sent meanwhile may have come before this one or after it.
        sent = told && mine === changes ? text : null;
      }
    };
    // A hook can ask while the edit's own report still waits its turn, or after
    // the server could not be told of one, so it is told before each question.
    const ask = (text, question) => {
      sync();
      if (life.over) throw new Error("the server is detached");
      if (sent !== text) throw new Error("the server doesn't have this text");
      return question();
    };

    const tokens = attachSemanticTokens(life, editor, client, uri, ask, {
      scopeMap: options.scopeMap ?? DEFAULT_SEMANTIC_SCOPES,
      debounceMs: options.tokenDebounceMs ?? 80,
      wanted: options.semanticTokens ?? true,
    });

    // Before completion's hook: the server hears of an edit before it is asked about it.
    life.add(
      editor.addHook({
        onEdit() {
          sync();
          tokens.schedule();
        },
      }),
    );

    if (client.capabilities?.documentFormattingProvider) {
      attachFormatting(life, editor, client, uri, ask, {
        onInsertLeave: options.formatOnInsertLeave ?? false,
        extra: options.formattingOptions,
      });
    }

    const diagnostics = attachDiagnostics(editor);
    life.add(() => diagnostics.destroy());
    const completion = attachCompletion(editor, {
      triggerCharacters:
        options.triggerCharacters ??
        client.capabilities?.completionProvider?.triggerCharacters ??
        DEFAULT_TRIGGER_CHARS,
      debounceMs: options.debounceMs,
      minPrefix: options.minPrefix,
      wordPattern: options.wordPattern,
      filter: options.filter,
      complete: ({ position, triggerKind, triggerCharacter }) =>
        ask(editor.text(), () =>
          client.completion(uri, position, triggerCharacter ? { triggerKind, triggerCharacter } : { triggerKind })),
    });
    life.add(() => completion.destroy());

    let published = { text: "", list: [] };
    life.add(
      client.onDiagnostics((params) => {
        if (params?.uri !== uri) return;
        // One for another version is about a buffer that is gone.
        const latest = client.documentVersion?.(uri);
        if (typeof params.version === "number" && typeof latest === "number" && params.version !== latest) return;
        // So is one for a text that a batch only passed through, and told no one of.
        if (sent !== null && sent !== editor.text()) return;
        published = { text: editor.text(), list: params.diagnostics ?? [] };
        diagnostics.setDiagnostics(published.list);
      }),
    );

    if (client.capabilities?.codeActionProvider) {
      attachQuickFixes(life, editor, client, uri, ask, (text) => (published.text === text ? published.list : []));
    }

    await tokens.refresh();
    if (life.over) return null;
    return { completion, diagnostics, refreshTokens: tokens.refresh, destroy: () => life.end() };
  } catch (error) {
    life.end();
    throw error;
  }
}
