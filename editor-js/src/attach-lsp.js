// Wires a `VimEditor` to a language server: what the server can do decides what
// the editor offers.

import { attachCompletion, DEFAULT_TRIGGER_CHARS } from "./completion.js";
import { attachDiagnostics } from "./diagnostics.js";
import { textEditsToByteEdits } from "./lsp-text.js";
import { attachQuickFixes } from "./quick-fixes.js";
import { Requests } from "./requests.js";
import { decodeSemanticTokens, DEFAULT_SEMANTIC_SCOPES } from "./semantic-tokens.js";

/**
 * Highlight an editor from its server's tokens. `schedule()` asks again soon,
 * and `refresh()` now.
 */
function attachSemanticTokens(editor, client, uri, { scopeMap, debounceMs, wanted }) {
  // `full` may be an options object. A server with only `range` isn't asked.
  const offered = wanted && Boolean(client.capabilities?.semanticTokensProvider?.full);
  const requests = new Requests(editor);
  let gone = false;
  let timer;

  async function refresh() {
    if (gone || !offered) return;
    const request = requests.start();
    const { text } = request;
    let answer;
    try {
      answer = await client.semanticTokensFull(uri);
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
    destroy() {
      gone = true;
      clearTimeout(timer);
      requests.cancel();
    },
  };
}

/**
 * Format with the server, unless the host gave the editor a formatter of its
 * own. Returns a function that takes this away.
 */
function attachFormatting(editor, client, uri, { onInsertLeave }) {
  const format = async (text) => {
    const edits = await client.formatting(uri, { tabSize: editor.syntax().indent, insertSpaces: true });
    return { edits: textEditsToByteEdits(text, edits) };
  };
  if (editor.format === null) editor.format = format;
  // The answer applies as one undo step of its own, after the insert session's,
  // unless a `:w` got in first. Vim's InsertLeave fires for replace mode too.
  const removeHook = editor.addHook({
    onModeChange(mode, previous) {
      const typed = previous === "insert" || previous === "replace";
      if (onInsertLeave && typed && mode === "normal") editor.runFormat({ quiet: true });
    },
  });
  return () => {
    removeHook();
    if (editor.format === format) editor.format = null;
  };
}

/**
 * Convenience glue: connect an `LspClient` to a `VimEditor` with completion,
 * diagnostics, semantic-tokens highlighting, formatting and quick fixes, each
 * where the server offers it. Resolves to null, with nothing attached, when the
 * editor was destroyed while the server started.
 *
 * @param {import('./editor.js').VimEditor} editor
 * @param {import('./lsp-client.js').LspClient} client
 * @param {object} options
 * @param {string} options.uri
 * @param {string} [options.languageId="plaintext"]
 * @param {boolean} [options.semanticTokens=true]
 * @param {object|Function} [options.scopeMap]
 * @param {number} [options.debounceMs=80]
 * @param {number} [options.tokenDebounceMs=80]
 * @param {boolean} [options.filter=true]
 * @param {string[]} [options.triggerCharacters]
 * @param {RegExp} [options.wordPattern]
 * @param {boolean} [options.formatOnInsertLeave=false]
 */
export async function attachLsp(editor, client, options = {}) {
  const uri = options.uri ?? "file:///buffer";
  // What takes each part away again. The last attached goes first.
  const parts = [];
  let gone = false;
  const destroy = () => {
    gone = true;
    for (const end of parts.splice(0).reverse()) end();
  };
  parts.push(editor.addHook({ onDestroy: destroy }));

  try {
    if (!client.initialized) await client.initialize(options.initializeParams);
    if (gone) return null;

    client.didOpen(uri, options.languageId ?? editor.language ?? "plaintext", editor.text());
    parts.push(() => {
      try {
        client.didClose(uri);
      } catch {
        // The client may already be disposed.
      }
    });

    const tokens = attachSemanticTokens(editor, client, uri, {
      scopeMap: options.scopeMap ?? DEFAULT_SEMANTIC_SCOPES,
      debounceMs: options.tokenDebounceMs ?? 80,
      wanted: options.semanticTokens ?? true,
    });
    parts.push(() => tokens.destroy());

    // Before completion's hook: the server hears of an edit before it is asked about it.
    parts.push(
      editor.addHook({
        onEdit(text) {
          client.didChange(uri, text);
          tokens.schedule();
        },
      }),
    );

    if (client.capabilities?.documentFormattingProvider) {
      parts.push(attachFormatting(editor, client, uri, { onInsertLeave: options.formatOnInsertLeave ?? false }));
    }

    const diagnostics = attachDiagnostics(editor);
    parts.push(() => diagnostics.destroy());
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
        client.completion(uri, position, triggerCharacter ? { triggerKind, triggerCharacter } : { triggerKind }),
    });
    parts.push(() => completion.destroy());

    let published = { text: "", list: [] };
    parts.push(
      client.onDiagnostics((params) => {
        if (params?.uri !== uri) return;
        // One for a version the text has moved past is about a buffer that is gone.
        const latest = client.documentVersion?.(uri);
        if (typeof params.version === "number" && typeof latest === "number" && params.version < latest) return;
        published = { text: editor.text(), list: params.diagnostics ?? [] };
        diagnostics.setDiagnostics(published.list);
      }),
    );

    if (client.capabilities?.codeActionProvider) {
      parts.push(attachQuickFixes(editor, client, uri, (text) => (published.text === text ? published.list : [])));
    }

    await tokens.refresh();
    return { completion, diagnostics, refreshTokens: tokens.refresh, destroy };
  } catch (error) {
    destroy();
    throw error;
  }
}
