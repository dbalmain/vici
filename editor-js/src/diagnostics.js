// Opt-in diagnostics for `VimEditor`: underlines in the text, and a bar with the
// message of the one on the cursor's line.

import { diagnosticsToByteSpans } from "./lsp-text.js";

const INFO = { cls: "vici-diag-info", label: "info" };
const SEVERITY_META = new Map([
  [1, { cls: "vici-diag-error", label: "error" }],
  [2, { cls: "vici-diag-warning", label: "warning" }],
  [3, INFO],
  [4, { cls: "vici-diag-hint", label: "hint" }],
]);

/**
 * Attach diagnostics rendering (inline wavy underlines + cursor-line message
 * bar) to a `VimEditor`.
 *
 * `setDiagnostics(list)` accepts either LSP `Diagnostic[]` (`{ range, severity,
 * message }`) or pre-converted byte-offset diagnostics (`{ start, end,
 * severity, message }`).
 */
export function attachDiagnostics(editor) {
  const barEl = document.createElement("div");
  barEl.className = "vici-diag-bar";
  barEl.setAttribute("role", "status");
  barEl.setAttribute("aria-live", "polite");
  barEl.hidden = true;
  const statusEl = editor.host.querySelector(".vici-status");
  if (statusEl) editor.host.insertBefore(barEl, statusEl);
  else editor.host.append(barEl);

  function updateBar() {
    const list = editor.getDiagnostics();
    if (!list || list.length === 0) {
      barEl.hidden = true;
      barEl.textContent = "";
      return;
    }
    const buf = editor.editor.buffer;
    const len = buf.length;
    const cursorRow = editor.editor.cursorPoint().row;
    const onLine = [];
    for (const diag of list) {
      const s = Math.max(0, Math.min(diag.start, len));
      const e = Math.max(s, Math.min(diag.end, len));
      const startRow = buf.rowOf(s);
      const endRow = buf.rowOf(e > s ? e - 1 : s);
      if (startRow <= cursorRow && cursorRow <= endRow) onLine.push(diag);
    }
    if (onLine.length === 0) {
      barEl.hidden = true;
      barEl.textContent = "";
      return;
    }
    onLine.sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1));
    const primary = onLine[0];
    const meta = SEVERITY_META.get(primary.severity ?? 1) ?? INFO;
    barEl.className = `vici-diag-bar ${meta.cls}-bar`;
    barEl.textContent = "";

    const badge = document.createElement("span");
    badge.className = "vici-diag-badge";
    badge.textContent = meta.label;
    const msg = document.createElement("span");
    msg.className = "vici-diag-text";
    msg.textContent =
      onLine.length > 1
        ? `${primary.message} (+${onLine.length - 1} more)`
        : primary.message;
    barEl.append(badge, msg);
    barEl.hidden = false;
  }

  const removeHook = editor.addHook({
    onRender() {
      updateBar();
    },
    onDestroy: () => destroy(),
  });

  function setDiagnostics(list) {
    if (!Array.isArray(list) || list.length === 0) {
      editor.setDiagnostics([]);
      updateBar();
      return;
    }
    const text = editor.text();
    const normalized = list[0]?.range ? diagnosticsToByteSpans(text, list) : list;
    editor.setDiagnostics(normalized);
    updateBar();
  }

  updateBar();
  let gone = false;

  function destroy() {
    if (gone) return;
    gone = true;
    removeHook();
    editor.setDiagnostics([]);
    barEl.remove();
  }

  return {
    barEl,
    setDiagnostics,
    clear() {
      setDiagnostics([]);
    },
    destroy,
  };
}
