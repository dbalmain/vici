# How the editor fits together

The browser editor is three layers:

1. **vici** holds the text and decides what each key does. It draws nothing.
2. **`editor-js/`** puts vici in a web page: the view, the `:` line, completion,
   diagnostics and a language-server client.
3. **The language layer** parses, formats and highlights source text. Its
   browser adapter, `lang.js`, also supplies each language's indent width and
   comment marker, and the formatter review data the demo pages show.

The editor imports vici directly. The editor and the language layer meet only in
a host page.

![EDITOR-MAP: what the parts are, and who uses whom](diagrams/editor-map.svg)

The code in `editor-js/` and the language layer never imports the other. A host
page connects them, usually by passing a function such as `formatText` to the
editor. Only their tests and the web pages use both.

| Part                   | Where                                                                                    | Runs in                               | How a consumer gets it                        |
| ---------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------- |
| vici                   | `js/`; [JS API][vici]                                                                    | anything; no DOM                      | npm, `@dbalmain/vici`; also a Rust crate      |
| The editor             | `editor-js/`                                                                             | the browser                           | npm, `@dbalmain/vici-editor`                  |
| Parser                 | `lang-js/src/ts_*.mjs`, with a Rust port in `crates/vici-lang/src/ts/` for corpus checks | browser, Node, native (corpus checks) | npm, `@dbalmain/vici-lang`                    |
| Formatter, highlighter | `lang-js/src/`, with a Rust twin in `crates/vici-lang/`                                  | browser, Node, native                 | npm, `@dbalmain/vici-lang`                    |
| Language registry      | `lang-js/src/lang.js`, reading the data directory `web/gen.py` writes                    | the browser                           | npm, `@dbalmain/vici-lang`; the data is built |
| Markdown editor        | `markdown-js/src/`                                                                       | the browser                           | npm, `@dbalmain/vici-markdown`                |

[vici]: https://github.com/dbalmain/vici/blob/main/js/README.md#api

All layers count offsets in UTF-8 bytes. Positions shaped like LSP's
(`{ line, character }`) count UTF-16 units wherever they appear, including the
`position` that `attachCompletion` passes to your `complete` function beside the
byte `cursor`. `lsp-text.js` converts between them.

## vici: the editing core

Holds the buffer, cursor, modes, undo history, registers, marks and macros.

The API is one main call. `editor.handleKey(key)` may edit the text, move the
caret, change mode, or wait for more keys. It returns a list of effects, the
things a host may need to act on:

| Effect                                                   | What the editor does with it                             |
| -------------------------------------------------------- | -------------------------------------------------------- |
| `edit`                                                   | moves colours and diagnostics, and autoindents new lines |
| `prompt`                                                 | opens the `:` line                                       |
| `mode`                                                   | nothing; it compares vici's `mode` after each key        |
| `scroll`, `bell`, `recordingStarted`, `recordingStopped` | nothing                                                  |

The editor also uses:

- **To read:** `text()`, `cursor`, `cursorPoint()`, `mode`, `pendingKeys()`,
  `keymap`, and `buffer` for rows and characters.
- **To change:** `jumpTo()`, `setText()`, `setIndent()`, and `applyEdits()` for
  edits that did not come from keys.
- **Helpers:** `editsBetween(before, after)`, which computes the edits between
  two texts, `keys`, `keyText`, `EditError`, and the mode and keymap constants.

vici stops where a host must choose a policy. So the `:` commands, autoindent,
comment continuation and `\F` are all in `editor-js/`.

## `editor-js/`: the editor

The public API is [`types/index.d.ts`](../editor-js/types/index.d.ts), explained
in [the package README](../editor-js/README.md). Anything not declared there is
internal, except the stylesheet `editor.css` and the `--editor-*` variables it
reads. `index.js` lists the exports; the rest of `src/` is:

| File                                        | What it does                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| `editor.js`                                 | `VimEditor`: the public surface, drawing, spans, hooks                 |
| `vi-view.js`, `plain-view.js`               | vi and Plain, each behind the same members (`Input` in `editor.js`)    |
| `native-edits.js`                           | Text the browser commits itself: an IME, a paste, a correction         |
| `format.js`                                 | Running a host's formatter while its user types on                     |
| `draw.js`, `dom-text.js`                    | Text to elements, and points in them back to bytes                     |
| `ex-line.js`, `modes.js`, `edit-reports.js` | The `:` line; the modes' names; which edits make one report            |
| `lifetime.js`                               | The order hooks are told in, and what goes when an editor does         |
| `host-keys.js`, `key-help.js`               | A host's bindings, and the list `g?` opens                             |
| `page-keys.js`                              | A page's keys, inside its editor and outside                           |
| `vi-clipboard.js`, `extension-escape.js`    | Copy and paste in vi; Escape taken by a browser extension              |
| `requests.js`                               | Whether an answer that comes late is still wanted                      |
| `completion.js`                             | When to ask for items, the popup's keys, and accepting one            |
| `completion-list.js`, `completion-popup.js` | The items and what is selected, and drawing them                       |
| `vi-completion.js`                          | Putting an item in so that `.` repeats it                              |
| `diagnostics.js`                            | The underlines and the diagnostics bar                                 |
| `attach-lsp.js`, `quick-fixes.js`           | An editor joined to a language server                                  |
| `lsp-client.js`                             | `LspClient`, the protocol alone                                        |
| `lsp-text.js`, `semantic-tokens.js`         | A server's positions, edits and tokens as the editor's bytes           |
| `host.js`, `caret-edits.js`                 | Pure rules: key names, indentation, span arithmetic, the caret's edits |
| `editor.css`                                | Layout and colours, set through `--editor-*` variables                 |

A host connects to `VimEditor` in three ways:

- **Options**, given to the constructor: `text`, `language`, `indent`, `lineComment`, `format`,
  `highlight`, `onChange`, `onWrite` and a few more.
- **Methods**: `text()`, `setText()`, `applyEdits()`, `jumpTo()`, `select()`,
  `bind()`, `setSpans()`, `setDiagnostics()`, `render()`, `destroy()`.
- **Hooks**, through `addHook()`: `onKey`, `onEdit`, `onModeChange`, `onRender`,
  `onDiagnosticClick`. `onDestroy()` is a method: what it is given runs when the
  editor goes.

### One key press

![KEYSTROKE: what happens when you press a key](diagrams/keystroke.svg)

The order matters in two places. An open `:` line takes the key before any hook
sees it. Otherwise the `onKey` hooks go first, and can consume the key, which is
how the completion popup takes `<Tab>`. The hooks hear what a key did once it has
done all of it: first the edit, then the mode.

`\F` and `:w` call the `format` option and put the result back as edits. If the
text or mode changed while the formatter ran, the result is dropped. Otherwise
`:w` then calls `onWrite`.

### With a language server

![LSP-LOOP: how a language server reaches the editor](diagrams/lsp-loop.svg)

`attachLsp(editor, client, options)` joins a `VimEditor` to an `LspClient`. The
client talks to a Web Worker that the host page starts, or to any object with
the same message functions, such as a `MessagePort`. `attachCompletion` and
`attachDiagnostics` also work alone, with items or diagnostics from any source.

A host that uses a language server does not need the language layer below. A
browser test checks that `lsp.html` fetches none of it.

## The language layer

![LANGUAGE-LAYER: from text to formatted text and colours](diagrams/language-layer.svg)

`LanguageService` in [`lang-js/src/lang.js`](../../lang-js/src/lang.js) is the
entry point in the browser. A page makes one on its data directory and gives it
to each editor. It fetches each language's files when first needed and keeps
them, so the methods listed below return promises.

| Method                                       | Returns                                                                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `parse(text, language, options)`             | a syntax tree, by default with each code fence parsed in its own language when that language has a parse table and the fence parses |
| `formatText(text, language, width, options)` | formatted text; throws `Refusal` if the tree can't be formatted, or another error if a file can't be loaded                         |
| `guestSpans(tree, guests)`                   | colours for code fences and other embedded regions only                                                                             |
| `syntaxOf(language)`                         | the language's name, indent width and line-comment marker, or `null`                                                                |
| `languages()`, `language(name)`              | the list of languages, or one entry                                                                                                 |

Behind it:

- **Parser**: `ts_lr.mjs` reads parse tables converted from tree-sitter grammars,
  and `ts_scanner_vm.mjs` runs their scanners. `ts_doc.mjs` builds the tree,
  `ts_inject.mjs` parses embedded languages, and `ts_secondary.mjs` parses
  markdown's inline text. See [parse-layer.md](parse-layer.md).
- **Formatter**: `format(tree, packages, width)` in `lang-js/src/bundle.js`. The
  rules for a language are data, in `packages/<language>.json`. See
  [DESIGN.md](../DESIGN.md).
- **Highlighter**: `highlight(tree, packages)` in `lang-js/src/highlight.js`, with
  rules in `packages/<language>.highlight.json`. See
  [highlight-design.md](highlight-design.md).

`web/gen.py` writes the data to `web/data/` (parse tables about 134 MB, or
6.7 MB gzipped), which is not in git; the code is imported from `lang-js/src/`.

Of the 41 languages, 40 parse (all but Perl), 39 have highlight rules and 17 have
formatter rules. `formatText` fails for the rest.

Today only code fences in the markdown editor are coloured this way. The
language pages show plain text, and the `lsp.html` demo gets its colours from
its server.

## The host pages in `web/`

| Page            | Script             | Editor                                | Language layer                             |
| --------------- | ------------------ | ------------------------------------- | ------------------------------------------ |
| `index.html`    | `dashboard.js`     | none                                  | `languages()`                              |
| `language.html` | `language.js`      | `VimEditor`                           | `language`, `formatText`                   |
| `lsp.html`      | `lsp-demo.js`      | `VimEditor`, `LspClient`, `attachLsp` | none                                       |
| `markdown.html` | `markdown-page.js` | `MarkdownEditor`                      | `formatText`, and the parsing listed below |

### `MarkdownEditor`

`MarkdownEditor` in `markdown-js/src/markdown.js` extends `VimEditor`. It shows the block
under the caret as raw markdown and draws the others as formatted text. In a
table, only the cell under the caret is raw. It re-parses 150 ms after the last
edit, and until then shifts the old block positions by each edit.

It is the only class built on both layers. It uses `VimEditor` from `editor-js/`,
and `parse`, `syntaxOf` and `guestSpans` from the `LanguageService` it is given. It also reads the parse
tree itself: node types, byte offsets, and the language of each embedded region.

## Where parts reach past an API

These are the places where changing one part can break another without changing
any declared API. (`MarkdownEditor` was one, until the members it needs were
declared `protected` in `types/index.d.ts`.)

1. **The rest of `editor-js/` uses `VimEditor`'s undeclared members**: `batch`,
   `replaceRange` and `cursorEl` for completion, `options` and `applySyntax` for
   vi and Plain, and `destroyed` for whatever waits for an answer. They are in one package, so one commit can change both.
2. **The editor's tests reach further.** They read vici's keymap tables,
   `VimEditor`'s internals and `MarkdownEditor`'s parse cache. They also load the
   toy server and the pages from `web/`.

## What ties the packages together

They share one repository and depend on each other as `workspace:*`, so one
commit can change several. The JS tests of vici read the Rust crate's fixture
file and snapshots by relative path, which keeps the two implementations the
same.

**`editor-js/` and the language layer are separate at run time.** A project can
install the editor without the language layer. Only the editor's tests and the
pages in `web/` load both.

**`MarkdownEditor` is the main tie between the editor and the language layer.**
It needs both:

- **`VimEditor`'s `protected` members, and the editor's CSS classes.** The first
  are declared and tested; the classes are not.
- **The language layer**: a `LanguageService` for parsing, embedded languages, colours and
  each embedded language's editing rules,
  the shape of the parse tree, `formatText` for its page, and the generated
  parser files and data.

## See also

- [web-editor.md](web-editor.md): why the web pages work as they do, with the
  decisions behind them.
- [diagrams/README.md](diagrams/README.md): the diagrams' source files.
