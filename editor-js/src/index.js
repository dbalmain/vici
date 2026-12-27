// The package's public surface. `types/index.d.ts` declares exactly these
// names; `test/types.test.js` fails if the two sets drift apart.

export { Plain } from "@dbalmain/vici";
export { VimEditor } from "./editor.js";
export { highlightRuns } from "./host.js";
export { attachCompletion } from "./completion.js";
export { attachDiagnostics } from "./diagnostics.js";
export { attachLsp } from "./attach-lsp.js";
export { PageKeys } from "./page-keys.js";
export { LspClient } from "./lsp-client.js";
export {
  DEFAULT_TOKEN_TYPES,
  DEFAULT_TOKEN_MODIFIERS,
  DEFAULT_SEMANTIC_SCOPES,
  decodeSemanticTokens,
} from "./semantic-tokens.js";
export {
  byteOffsetToIndex,
  indexToByteOffset,
  byteOffsetToPosition,
  positionToByteOffset,
  rangeToByteSpan,
  textEditsToByteEdits,
  diagnosticsToByteSpans,
} from "./lsp-text.js";
