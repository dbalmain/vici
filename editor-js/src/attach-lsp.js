// Wires a `VimEditor` to a language server: what the server can do decides what
// the editor offers.

import { attachCompletion, DEFAULT_TRIGGER_CHARS } from "./completion.js";
import { attachDiagnostics } from "./diagnostics.js";
import { displayDiagnostics } from "./host.js";
import {
  byteOffsetToPosition,
  decodeSemanticTokens,
  diagnosticsToByteSpans,
  textEditsToByteEdits,
  DEFAULT_SEMANTIC_SCOPES,
} from "./lsp-client.js";
import { applyAnswer, Requests } from "./requests.js";

const encoder = new TextEncoder();

/**
 * The edits to `uri` of the action to take: the one the server prefers, or
 * else its first. None when no action has any; a command alone isn't run.
 */
function quickFixEdits(actions, uri) {
  const editsOf = ({ edit }) =>
    edit?.documentChanges?.filter((change) => change.textDocument?.uri === uri).flatMap(({ edits }) => edits ?? [])
    ?? edit?.changes?.[uri]
    ?? [];
  const usable = actions.filter((action) => !action.disabled && editsOf(action).length > 0);
  const chosen = usable.find((action) => action.isPreferred) ?? usable[0];
  return chosen === undefined ? [] : editsOf(chosen);
}

/** `gra`, as in Neovim, fixes what is under the caret, and a click what it underlines. */
function attachFixes(editor, fix) {
  const removeHook = editor.addHook({
    // A click also places the caret, so one that finds no fix says nothing.
    onDiagnosticClick: ({ start, end }) => fix(start, end, { quiet: true }),
  });
  if (editor.mode === "plain") return removeHook;
  const unbind = editor.bind("gra", {
    does: "apply the quick fix",
    group: "Code",
    run: () => fix(editor.cursor, editor.cursor),
  });
  return () => {
    removeHook();
    unbind();
  };
}

/**
 * Convenience glue: connect an `LspClient` to a `VimEditor` with completion,
 * diagnostics, semantic-tokens highlighting, formatting and quick fixes, each
 * where the server offers it.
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
  const languageId = options.languageId ?? editor.language ?? "plaintext";
  const useSemanticTokens = options.semanticTokens ?? true;
  const scopeMap = options.scopeMap ?? DEFAULT_SEMANTIC_SCOPES;
  const tokenDebounceMs = options.tokenDebounceMs ?? 80;

  // The editor may go while the server starts; what is attached then goes at once.
  let editorGone = false;
  let detach = () => {
    editorGone = true;
  };
  const unsubDestroy = editor.addHook({ onDestroy: () => detach() });

  if (!client.initialized) {
    await client.initialize(options.initializeParams);
  }

  const triggerChars =
    options.triggerCharacters ??
    client.capabilities?.completionProvider?.triggerCharacters ??
    DEFAULT_TRIGGER_CHARS;

  let tokenGen = 0;
  let tokenTimer = null;
  let destroyed = false;
  let published = { text: "", list: [] };

  async function refreshTokens() {
    // `full` specifically: a range-only provider must never be sent
    // `semanticTokens/full` (review Finding 2.3.4). (`full` may be an
    // options object such as `{ delta: true }`, hence Boolean().)
    if (destroyed || !useSemanticTokens || !client.capabilities?.semanticTokensProvider?.full) return;
    const gen = ++tokenGen;
    const text = editor.text();
    let res;
    try {
      res = await client.semanticTokensFull(uri);
    } catch {
      return;
    }
    if (destroyed || gen !== tokenGen || editor.text() !== text) return;
    const spans = res?.data
      ? decodeSemanticTokens(text, res.data, client.semanticTokensLegend, scopeMap)
      : [];
    editor.setSpans(spans);
  }

  function scheduleTokens() {
    if (!useSemanticTokens || !client.capabilities?.semanticTokensProvider?.full) return;
    clearTimeout(tokenTimer);
    tokenTimer = setTimeout(refreshTokens, tokenDebounceMs);
  }

  // First, so that a client which refuses the document leaves nothing attached.
  client.didOpen(uri, languageId, editor.text());

  // Register didChange before attachCompletion so edits always post to the
  // worker ahead of any completion request.
  const unsubEdit = editor.addHook({
    onEdit(text) {
      if (destroyed) return;
      client.didChange(uri, text);
      scheduleTokens();
    },
  });

  const formats = Boolean(client.capabilities?.documentFormattingProvider);
  const requestFormat = async (text) => {
    const edits = await client.formatting(uri, { tabSize: editor.syntax().indent, insertSpaces: true });
    return { edits: textEditsToByteEdits(text, edits) };
  };
  // A formatter of the host's own stays what `:w` runs.
  const givesFormat = formats && editor.format === null;
  if (givesFormat) editor.format = requestFormat;

  // Leaving insert mode formats the buffer. The answer applies as one undo
  // step of its own, after the insert session's, unless a `:w` got in first.
  const unsubMode =
    options.formatOnInsertLeave && formats
      ? editor.addHook({
          onModeChange(mode, previous) {
            // Replace mode is insert mode's sibling, and Vim's InsertLeave
            // fires for both.
            const typed = previous === "insert" || previous === "replace";
            if (!destroyed && typed && mode === "normal") editor.runFormat({ quiet: true });
          },
        })
      : () => {};

  const diagnostics = attachDiagnostics(editor);
  const completion = attachCompletion(editor, {
    triggerCharacters: triggerChars,
    debounceMs: options.debounceMs ?? 80,
    minPrefix: options.minPrefix ?? 1,
    wordPattern: options.wordPattern,
    filter: options.filter ?? true,
    complete: async ({ position, triggerKind, triggerCharacter }) => {
      const ctx = triggerCharacter ? { triggerKind, triggerCharacter } : { triggerKind };
      return client.completion(uri, position, ctx);
    },
  });

  const unsubDiag = client.onDiagnostics((params) => {
    if (params?.uri !== uri) return;
    // A delayed publish for a version this client has already moved past
    // describes a buffer that no longer exists; drop it rather than
    // painting it over the newer text (review Finding 2.2.1).
    const latest =
      typeof client.documentVersion === "function" ? client.documentVersion(uri) : undefined;
    if (typeof params.version === "number" && typeof latest === "number" && params.version < latest) return;
    published = { text: editor.text(), list: params.diagnostics ?? [] };
    diagnostics.setDiagnostics(published.list);
  });

  /** The server's last diagnostics that are drawn over any of the bytes `start` to `end`. */
  const drawnAt = (text, start, end) => {
    if (published.text !== text) return [];
    const bytes = encoder.encode(text);
    return published.list.filter((diagnostic) => {
      const { ranges, marks } = displayDiagnostics(bytes, diagnosticsToByteSpans(text, [diagnostic]));
      return (
        ranges.some((range) => range.start < Math.max(end, start + 1) && start < range.end) ||
        marks.some(({ at }) => start <= at && at < Math.max(end, start + 1))
      );
    });
  };

  const fixes = new Requests(editor);

  /** Apply the server's preferred fix for what is drawn over the bytes `start` to `end`. */
  const fix = async (start, end, { quiet = false } = {}) => {
    const request = fixes.start();
    const { text } = request;
    const say = (message) => {
      editor.message = message;
      editor.render();
    };
    const found = drawnAt(text, start, end);
    // A diagnostic can be drawn beside the point it is about, so ask at its own place.
    const range = found[0]?.range ?? { start: byteOffsetToPosition(text, start), end: byteOffsetToPosition(text, end) };
    let edits;
    try {
      const actions = await client.codeActions(uri, range, { diagnostics: found, only: ["quickfix"] });
      edits = textEditsToByteEdits(text, quickFixEdits(actions, uri));
    } catch (error) {
      if (request.current()) say(`not fixed: ${error?.message ?? error}`);
      return;
    }
    if (!request.current()) return;
    if (edits.length === 0) {
      if (!quiet) say("no fix here");
      return;
    }
    try {
      const wrong = applyAnswer(editor, edits);
      if (wrong !== null) editor.message = `not fixed: ${wrong}`;
    } finally {
      editor.render();
    }
  };
  const unfix = client.capabilities?.codeActionProvider ? attachFixes(editor, fix) : () => {};

  detach = () => {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(tokenTimer);
    fixes.cancel();
    unsubDestroy();
    unsubEdit();
    unsubMode();
    unfix();
    if (givesFormat && editor.format === requestFormat) editor.format = null;
    unsubDiag();
    completion.destroy();
    diagnostics.destroy();
    try {
      client.didClose(uri);
    } catch {
      // client may already be disposed
    }
  };
  if (editorGone) detach();

  await refreshTokens();

  return { completion, diagnostics, refreshTokens, destroy: () => detach() };
}
