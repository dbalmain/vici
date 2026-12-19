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
byte `cursor`. `lsp-client.js` converts between them.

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

| File             | What it does                                                            | Uses                                    |
| ---------------- | ----------------------------------------------------------------------- | --------------------------------------- |
| `editor.js`      | `VimEditor`: view, status line, `:` line, formatting, autoindent, hooks | vici, `host.js`, `caret-edits.js`       |
| `host.js`        | Pure rules: key names, indentation, Escape handling, span arithmetic    | nothing                                 |
| `caret-edits.js` | Splits an edit that covers the caret, so the caret keeps its character  | vici's `editsBetween`                   |
| `completion.js`  | The completion popup, the diagnostics bar, and `attachLsp`              | `VimEditor`, `host.js`, `lsp-client.js` |
| `lsp-client.js`  | `LspClient` and the LSP-to-editor conversions                           | nothing                                 |
| `editor.css`     | Layout and colours, set through `--editor-*` variables                  | nothing                                 |

A host connects to `VimEditor` in three ways:

- **Options**, given to the constructor: `text`, `language`, `indent`, `lineComment`, `format`,
  `highlight`, `onChange`, `onWrite` and a few more.
- **Methods**: `text()`, `setText()`, `applyEdits()`, `jumpTo()`, `setSpans()`,
  `setDiagnostics()`, `render()`.
- **Hooks**, through `addHook()`: `onKey`, `onEdit`, `onModeChange`, `onRender`.

### One key press

![KEYSTROKE: what happens when you press a key](diagrams/keystroke.svg)

The order matters in two places. An open `:` line or a half-typed leader command
takes the key before any hook sees it. Otherwise the `onKey` hooks go first, and
can consume the key, which is how the completion popup takes `<Tab>`.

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

[`web/js/lang.js`](../web/js/lang.js) is the entry point in the browser. It
fetches each language's files when first needed and keeps them, so the functions
listed below return promises.

| Function                                     | Returns                                                                                                                             |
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
| `language.html` | `language.js`      | `VimEditor`                           | `language`, `casesFor`, `formatText`       |
| `lsp.html`      | `lsp-demo.js`      | `VimEditor`, `LspClient`, `attachLsp` | none                                       |
| `markdown.html` | `markdown-page.js` | `MarkdownEditor`                      | `formatText`, and the parsing listed below |

### `MarkdownEditor`

`MarkdownEditor` in `markdown-js/src/markdown.js` extends `VimEditor`. It shows the block
under the caret as raw markdown and draws the others as formatted text. In a
table, only the cell under the caret is raw. It re-parses 150 ms after the last
edit, and until then shifts the old block positions by each edit.

It is the only class built on both layers. It uses `VimEditor` from `editor-js/`,
and `parse`, `syntaxOf` and `guestSpans` from `lang.js`. It also reads the parse
tree itself: node types, byte offsets, and the language of each embedded region.

## Where parts reach past an API

These are the places where changing one part can break another without changing
any declared API.

1. **`MarkdownEditor` uses `VimEditor`'s internals.** It overrides `syntax`,
   `draw`, `dispatch`, `onEdited`, `autoIndent`, `forgetView` and `replaceAll`,
   as well as the public `handle` and `applyEdits`. It also uses `drawText`,
   `caret`, `drawStatus`, `code`, `ex`, `leaderPending` and the vici `editor`
   inside. None of the internal ones are in `types/index.d.ts`.
2. **`completion.js` uses `VimEditor`'s internals**: `batch`, `dispatch`,
   `replaceRange`, `commitText`, `syntax`, `cursorEl`, the vici `editor` inside,
   and the status line's CSS class. Both files are in one package, so one commit
   can change both.
3. **`completion.js` reads vici's undo journal**: `changeKeys` and the open
   changes in `doc.open`. It uses them to tell typed text from inserted text, so
   that `.` repeats correctly. It depends on how vici records an insert, not only
   on the names. Nothing in vici says that the editor relies on this, but the
   editor's tests would fail.
4. **The editor's tests reach further.** They read vici's keymap tables,
   `VimEditor`'s internals and `MarkdownEditor`'s parse cache. They also load the
   toy server, the pages and `MarkdownEditor` from `web/`.

## What this means for repo boundaries

**vici and `editor-js/` are closely tied.** The editor uses much of vici's API and
depends on its undo journal (point 3). Today the editor takes vici from npm, so
when the editor needs new vici code, vici is released first and the editor
updated after.

A pinned editor commit does not pin vici. The editor asks for `^0.5.0` and its
tests run against the version in `editor-js/pnpm-lock.yaml`. A project gets
whatever vici its own lockfile records, so a vici patch release reaches it
without a new editor commit.

Keeping vici's JavaScript beside its Rust matters too. The JS tests read the
Rust crate's fixture file and snapshots by relative path, and those are what
keep the two implementations the same. So moving `editor-js/` into the vici repo
keeps that, while moving vici's JS out to join the editor would split the tests
from their data.

**`editor-js/` and the language layer are separate at run time.** Projects already
install `editor-js/` alone, at a pinned commit, without the language layer. But
they share a layout, so moving `editor-js/` out would mean changing:

- the editor tests that load files from `web/`
- the page scripts' imports of `../../editor-js/src/index.js`, and the pages'
  import maps
- `test.sh` and the demo server's list of allowed paths
- the pages' stylesheet, which imports the editor's
- the install address a project uses for its next upgrade; existing pins still
  work

**`MarkdownEditor` is the main tie between the editor and the language layer.**
Wherever it lives, it needs both:

- **`VimEditor`'s internals, and the editor's CSS classes.** It can stay in the
  same repo as `editor-js/`, or those internals can become a supported API, or
  compatible versions of both can be pinned and upgraded together.
- **The language layer**: `lang.js` for parsing, embedded languages, colours and
  each embedded language's editing rules,
  the shape of the parse tree, `formatText` for its page, and the generated
  parser files and data. These could be shipped to another repo as generated
  files, without making a new package.

## See also

- [web-editor.md](web-editor.md): why the web pages work as they do, with the
  decisions behind them.
- [diagrams/README.md](diagrams/README.md): the diagrams' source files.
