// The package's public surface. `types/index.d.ts` declares exactly these
// names; `test/types.test.js` fails if the two sets drift apart.

export { VimEditor } from "./editor.js";
export { attachCompletion, attachDiagnostics, attachLsp } from "./completion.js";
export {
  LspClient,
  DEFAULT_TOKEN_TYPES,
  DEFAULT_TOKEN_MODIFIERS,
  DEFAULT_SEMANTIC_SCOPES,
  byteOffsetToPosition,
  positionToByteOffset,
  rangeToByteSpan,
  textEditsToByteEdits,
  decodeSemanticTokens,
  diagnosticsToByteSpans,
} from "./lsp-client.js";
