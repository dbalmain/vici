// The page script for `markdown.html`: one `MarkdownEditor` on a starter
// document, saved to `sessionStorage` on `:w`.
//
// The editor is the `@dbalmain/vici-markdown` package (`markdown-js/` at the
// repo root), which has no side effects at import. `./lang.js` is this page's
// host setup: it points the language adapter at `data/` before the editor
// loads anything.

import { formatText } from "./lang.js";
import { MarkdownEditor } from "@dbalmain/vici-markdown";

const STARTER = `# The markdown surface

This pane is one editor. The block your cursor is in shows as **raw markdown**;
every other block is rendered. Move down and watch this paragraph turn back into
prose with asterisks in it.

## What is bound

- vim keys, from vici — motions, operators, counts, text objects, visual mode,
  undo, dot-repeat, macros
- \`:w\` formats the buffer with our own formatter and saves it to the session
- \`\\F\` formats without saving
- autoindent and comment continuation on \`<CR>\`, \`o\` and \`O\`

## What a block is

A block is what the parser says it is, not what a line is. This list is one
block, so the whole list goes raw when you enter it. A fenced code block is one
block too:

\`\`\`js
const blocks = flatten(root);   // containers are walked through, not rendered
\`\`\`

> A block quote is a block. So is a heading, a table, and a thematic break.

Nothing here is written to disk. \`:w\` saves to \`sessionStorage\`, and closing
the tab is how you discard it.
`;

const SESSION_KEY = "editor-tools:markdown";

function main() {
  const host = document.getElementById("editor");
  const saved = sessionStorage.getItem(SESSION_KEY);
  const editor = new MarkdownEditor(host, {
    extensionEscapeFallback: true,
    language: "markdown",
    text: saved ?? STARTER,
    indent: 2,
    lineComment: null,
    format: (text) => formatText(text, "markdown", 80),
    onWrite: (text) => sessionStorage.setItem(SESSION_KEY, text),
  });
  editor.focus();
}

main();
