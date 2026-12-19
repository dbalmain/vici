# Diagrams

Used by [editor-architecture.md](../editor-architecture.md). Each has a
generator (`.mjs`), an editable scene (`.excalidraw`, opens at excalidraw.com)
and the rendered `.svg`.

| Label          | File                                     | Shows                                       |
| -------------- | ---------------------------------------- | ------------------------------------------- |
| EDITOR-MAP     | [editor-map.svg](editor-map.svg)         | The parts, and who uses whom                |
| KEYSTROKE      | [keystroke.svg](keystroke.svg)           | One key press, from the browser to the view |
| LSP-LOOP       | [lsp-loop.svg](lsp-loop.svg)             | How a language server reaches the editor    |
| LANGUAGE-LAYER | [language-layer.svg](language-layer.svg) | Parsing, formatting and highlighting        |

Colours mean the same in all four: blue is vici, green is `editor-js/`, violet
is the language layer, and amber is a host page, or an input or output.

The generators import a drawing library that is not in this repo, from
`~/.claude/skills/excalidraw-diagram/`. Once a scene has been edited by hand,
the `.excalidraw` file is the source and its generator is out of date.
