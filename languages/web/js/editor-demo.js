import { Plain } from "@dbalmain/vici";
import { VimEditor } from "../../../editor-js/src/index.js";

const host = document.getElementById("editor");
const inputStyle = document.getElementById("input-style");
const viKeys = document.getElementById("vi-keys");
const starter = "Try the editor here.\n  Start with this text, or write your own.\n";
let editor;

function mount() {
  const usePlain = inputStyle.value === "plain";
  const text = editor?.text() ?? starter;
  const cursor = editor?.cursor ?? 0;
  editor = new VimEditor(host, { text, input: usePlain ? new Plain() : undefined });
  editor.view.setAttribute("aria-labelledby", "editor-title");
  if (cursor !== 0) {
    // A placement-only batch leaves the new editor's history and jumps empty.
    editor.applyEdits([{ from: cursor, to: cursor, text: "" }], { cursorAfter: 0 });
    editor.render();
  }
  viKeys.hidden = usePlain;
}

inputStyle.addEventListener("change", mount);
mount();
