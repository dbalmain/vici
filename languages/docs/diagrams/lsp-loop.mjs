// Generates lsp-loop.excalidraw. Colours as in editor-map.mjs.
import { homedir } from "node:os";
const { Diagram } = await import(`${homedir()}/.claude/skills/excalidraw-diagram/lib.mjs`);
const d = new Diagram();
d.title(0, 0, "LSP-LOOP", "How a language server reaches the editor");
d.box(0, 100, 230, 800, "VimEditor", { fill: "green", size: 22 });
const rows = [
  ["On attach\nattachLsp opens the document", null, null, "didOpen", "to"],
  ["On every edit\nattachLsp sends the whole text", "onEdit", null, "didChange", "to"],
  ["Completion popup\nafter typing (80 ms by\ndefault), or on <C-n>", "onKey, onEdit", "accepted item", "completion", "both"],
  ["Diagnostics\nunderlines and message bar", null, "underlines", "publishDiagnostics", "from"],
  ["Semantic tokens, if the\nserver has them: on attach\nand after edits", "onEdit", "colours", "semanticTokens/full", "both"],
  ["Optional: format on\nreturn to normal mode\nfrom insert or replace", "onModeChange", "edits", "formatting", "both"],
];
rows.forEach(([text, inn, out, msg, dir], i) => {
  const y = 100 + i * 138, m = y + 55;
  d.box(470, y, 290, 110, text, { fill: "green", size: 16 });
  const two = inn && out;
  if (inn) d.arrow([236, two ? m - 26 : m], [464, two ? m - 26 : m], { label: inn });
  if (out) d.arrow([464, two ? m + 26 : m], [236, two ? m + 26 : m], { label: out });
  const a = [766, m], b = [1054, m];
  if (dir === "from") d.arrow(b, a, { label: msg });
  else d.arrow(a, b, { label: msg, tail: dir === "both" ? "arrow" : null });
});
d.box(1060, 100, 200, 800, "LspClient\n\nJSON-RPC over\npostMessage", { fill: "green" });
d.box(1400, 100, 240, 800, "Language server\n\nin a Web Worker,\nstarted by the\nhost page", { fill: "amber" });
d.arrow([1266, 500], [1394, 500], { tail: "arrow" });
d.text(0, 930, "Late answers are dropped: tokens and formatting if the text has changed, diagnostics if their version is old.\nThe server counts in UTF-16 positions and the editor in UTF-8 bytes. lsp-client.js converts.", { size: 17 });
d.save("lsp-loop.excalidraw");
