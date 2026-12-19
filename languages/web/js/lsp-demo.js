// Demo page script for `lsp.html`: a `VimEditor` wired to a toy LSP Web Worker
// providing fixed completions, diagnostics, and semantic tokens highlighting
// without loading `lang.js` or any `ts_lr` parse table.

import { VimEditor, LspClient, attachLsp } from "../../../editor-js/src/index.js";
import { attachToyLspServer } from "./lsp-demo-worker.js";

const STARTER = `# Toy LSP demo — try insert mode (i / A), type "st" or "status:", or press Ctrl-N / Tab
def slow_checkout = service:"checkout" status:500
  | count every 1m by user_id
  | where count > 10

# Move onto the next line to see a diagnostic warning, or type "unknown" for an error:
# TODO: replace threshold with a named constant
`;

function createTransport() {
  // Real Web Worker over http(s):; fall back to an in-page MessageChannel over file://
  // where browsers forbid constructing a Worker from a file URL.
  if (location.protocol !== "file:" && typeof Worker === "function") {
    window.lspTransportKind = "worker";
    return new Worker(new URL("./lsp-demo-worker.js", import.meta.url), { type: "module" });
  }
  window.lspTransportKind = "message-channel";
  const channel = new MessageChannel();
  attachToyLspServer(channel.port2);
  return channel.port1;
}

async function main() {
  const host = document.getElementById("editor");
  const editor = new VimEditor(host, {
    extensionEscapeFallback: true,
    language: "demo-lsp",
    text: STARTER,
    indent: 2,
    lineComment: "#",
  });
  const client = new LspClient(createTransport());
  const lsp = await attachLsp(editor, client, {
    uri: "file:///demo.kk",
    languageId: "demo-lsp",
  });
  window.editor = editor;
  window.lspClient = client;
  window.lsp = lsp;
  editor.focus();
}

main();
