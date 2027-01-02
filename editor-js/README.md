# @dbalmain/vici-editor

A browser editor with vi and non-modal input, built on the headless editing core
[vici](https://github.com/dbalmain/vici), with an opt-in LSP client, a
completion popup and diagnostics. No build step: the package is plain ES
modules, one stylesheet, and hand-written type declarations.

Projects depend on it and extend it through the extension points below. They do
not copy it, patch it, or reach into its internals (decision D48).

## Install

```sh
pnpm add @dbalmain/vici-editor
```

It brings in one dependency, `@dbalmain/vici`, at the same version: the two are
released together from the vici repository.

To try an unreleased commit, pack the two packages from a vici checkout and
install both tarballs together:

```sh
cd /path/to/vici && pnpm install && pnpm -r --filter ./js --filter ./editor-js pack --pack-destination /tmp/vici-packs
```

The editor depends on `@dbalmain/vici` by version, so override it with the
tarball, or pnpm fetches the registry's copy. The
[markdown package's recipe](../markdown-js/README.md) shows how, for all
four packages; for these two, list `vici` and `vici-editor`.

pnpm's default `minimumReleaseAge` holds back a package version for a day after
it is published. In the day after a release, pnpm installs it anyway and adds
the version to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`, saying so in
its output. That is expected; review it and commit it or drop it.

### Loading it

With a bundler (Vite, esbuild, Rollup) nothing more is needed:

```js
import "@dbalmain/vici-editor/editor.css";
import { VimEditor } from "@dbalmain/vici-editor";
```

TypeScript resolves the types from the package's `exports`. A side-effect CSS
import needs your bundler's module types, such as `"types": ["vite/client"]`.

Without a bundler, a page cannot resolve bare names by itself: map both the
package and vici with an import map before the first module script. pnpm links
only your direct dependencies at the top of `node_modules`, and vici is the
package's dependency, not yours. So add it as a direct dependency at the range
the package asks for (`pnpm add @dbalmain/vici@^0.5.0`), which links it there
and keeps one copy:

```html
<script type="importmap">
  {
    "imports": {
      "@dbalmain/vici-editor": "/node_modules/@dbalmain/vici-editor/src/index.js",
      "@dbalmain/vici": "/node_modules/@dbalmain/vici/src/index.js"
    }
  }
</script>
<link
  rel="stylesheet"
  href="/node_modules/@dbalmain/vici-editor/src/editor.css"
/>
```

The demo pages in `../languages/web/` use the same import map with relative
paths into the repository's `editor-js/src/` and `js/src/`.

### Non-modal input

The editor defaults to vi. For Plain keyboard bindings, give each editor a
fresh interpreter.

```js
import { Plain, VimEditor } from "@dbalmain/vici-editor";

const editor = new VimEditor(host, { input: new Plain(), text: "Hello" });
```

The browser closes a typing group after 500 ms of inactivity. Paste, cut
and each IME commit undo in one step. As in a text field, a click places
Plain's caret, a drag selects and Shift+click extends the selection; the
browser's own mouse selection is cancelled, so the highlighted selection is
the one that copy, cut and typing act on. Browser Select All updates that
selection, and browser Copy and Cut act on it. Copy and cut with nothing
selected leave the clipboard alone. Native text corrections are one undo
step. Double- and triple-click selection, drag autoscroll and drag-and-drop
are not supported.

## The public API

[`types/index.d.ts`](types/index.d.ts) is the contract (D53). It is written by
hand, not generated, and the tests fail if it and the runtime exports drift
apart. **Anything it does not declare is internal**, whatever the JavaScript
happens to expose.

Offsets (`cursor`, `start`, `end`, `offset`) are UTF-8 byte offsets, as vici
counts them. JavaScript string indexes and LSP positions are UTF-16;
`byteOffsetToIndex` and `indexToByteOffset` convert the first, and
`byteOffsetToPosition`, `positionToByteOffset` and `rangeToByteSpan` the second.

| Export                                                                                                      | What it is                                                                              |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `VimEditor`                                                                                                 | The editor: `new VimEditor(host, options)` builds it inside `host`                      |
| `Plain`                                                                                                     | Non-modal keys, for the `input` option                                                  |
| `attachCompletion(editor, { complete })`                                                                    | A completion popup fed by your function                                                 |
| `attachDiagnostics(editor)`                                                                                 | Diagnostic underlines and the bar that shows the one under the cursor                   |
| `attachLsp(editor, client, options)`                                                                        | Both of the above plus semantic tokens, formatting and quick fixes, from an `LspClient` |
| `LspClient`                                                                                                 | A JSON-RPC 2.0 LSP client over `postMessage` (a Web Worker or `MessagePort`)            |
| `byteOffsetToIndex`, `indexToByteOffset`, `byteOffsetToPosition`, `positionToByteOffset`, `rangeToByteSpan` | Coordinate conversion                                                                   |
| `textEditsToByteEdits(text, edits)`                                                                         | LSP `TextEdit`s as `applyEdits` edits                                                   |
| `decodeSemanticTokens`, `diagnosticsToByteSpans`                                                            | LSP payloads to the editor's spans                                                      |
| `PageKeys`                                                                                                  | Keys that work across a page as well as in its editor                                   |
| `highlightRuns(text, spans)`                                                                                | Text cut into runs with the editor's `.hl-*` classes, for a page's own code blocks      |
| `DEFAULT_TOKEN_TYPES`, `DEFAULT_TOKEN_MODIFIERS`, `DEFAULT_SEMANTIC_SCOPES`                                 | The client's semantic-token legend and scope map                                        |

`VimEditor` members:

- text: `text()`, `setText(text)`, `replaceText(text)`, `applyEdits(edits, options)`,
  `undoPath()`;
- caret and mode: `cursor`, `mode`, `composing`, `jumpTo(offset)`,
  `select(start, end)`, `focused`, `needsEscape`;
- keys: `handle(key)`, `bind(keys, binding)`, `keysAfter()`, `showKeys(extra)`,
  `showsKeys`;
- drawing: `render()`, `message`, `setSpans` / `getSpans`, `setDiagnostics` /
  `getDiagnostics`;
- the page: `focus()`, `blur()`, `destroy()`, `onDestroy(end)`, `addHook(hook)`, `format`, and the read-only
  `host`, `view` and `language`.

Its options are in the declarations: `text`, `input`, `label`, `language`,
`indent`, `lineComment` (what `gc` writes and a new line continues, unless
`continueComments` is false), `newLine`, `reindent`, `format`, `onWrite`, `onChange`,
`spans`, `diagnostics`, `highlight`, `leader`, `yankToClipboard` and
`extensionEscapeFallback`.

A redraw scrolls the page to the caret only while the editor has focus. At other
times it scrolls only the view.

`message` is the status line's one message: set it and call `render()` to show
it; the next key clears it. `composing` is true while an IME composition is open
in the view, and `render()` defers drawing until it ends, because replacing the
view's DOM mid-composition cancels it. A host calling `render()` from a hook
needs no guard of its own.

## Extension points

### Hooks

`addHook` takes an object with any of five callbacks and returns a function that
removes it:

- `onKey(key, editor)` sees each vi key, in vici's spelling, before core
  dispatch. Return `true` to consume it.
- `onEdit(text, edits, editor, context)` runs after each logical edit. `edits`
  is `null` when `setText` replaced the whole buffer. `context.origin` is
  `"typed"`, `"completion"` or `"host"`. `context.undoGroupId` identifies
  the group still open after the edit, or is `null` when there is no open group.
- `onRender(editor)` runs after each redraw.
- `onModeChange(mode, previous, editor)` runs once per actual change of mode,
  whatever caused it.
- `onDiagnosticClick(range, editor)` runs after a click on an underline, with all
  the bytes it covers, or on an empty line's mark, with an empty range there.

A hook may call back into the editor synchronously, including `handle`,
`setText` and `jumpTo` from `onModeChange`. A key is reported once it has done
everything: its edit, then its mode, as they were then. Reports are
delivered in the order they happened: if a hook edits or changes the mode while
one is being delivered, every hook gets the current report first and the new one
after it. So no hook is left with an older text, or believing the editor is in a
mode it has left. A hook that throws doesn't keep the others from hearing.

`attachLsp` sends the server the newest text before it asks for anything, even in
a hook. A hook of your own that asks a server something should wait until the
reports are delivered, for instance with `queueMicrotask`.

```js
const stop = editor.addHook({
  onEdit(text, edits) {
    scheduleQuery(edits === null ? 0 : 120);
  },
});
```

### `mode` and `onModeChange`

`editor.mode` is `"plain"` for Plain input. With vi it is `"normal"`,
`"insert"`, `"replace"`, `"visual"` or `"visual-line"`. `onModeChange` fires
when the vi mode changes, including when `setText` returns vi to normal mode.

```js
editor.addHook({
  onModeChange(mode, previous) {
    if (previous === "insert" && mode === "normal") saveDraft(editor.text());
  },
});
```

### `jumpTo(offset)`

Moves the cursor to a byte offset and redraws. The offset is clamped to the
buffer and to a character boundary, and the move goes on the jump list, so
`<C-o>` returns to where the cursor was. It does not take focus.

```js
// Jump to an error the server reported as an LSP position.
editor.jumpTo(positionToByteOffset(editor.text(), error.position));
editor.focus();
```

### `select(start, end)` and `replaceText(text)`

`select` makes a visual selection of a byte range, or Plain's, whatever the
editor was doing. A range that holds no character, as the end of a line doesn't
in vi, only moves the caret. `replaceText` makes `text` the whole buffer as one
undo step. It changes only the lines that differ, so the mode, the marks and the
caret's character stay; `setText` opens a new text instead, and forgets them.

### `undoPath()`

One object for each undo step that made the text, after one for the text the
editor opened with. Undo drops the last and redo brings the same object back, so
a page can keep something about a step without seeing every edit:

```js
const origin = new WeakMap();
editor.replaceText(solution);
origin.set(editor.undoPath().at(-1), "solution");
// Later, wherever undo and redo have gone:
const from = editor.undoPath().findLast((step) => origin.has(step));
```

### `newLine({ text, offset, above })`

This option says what a line opened by `<CR>`, `o` or `O` starts with, for vi
input. `text` already has the new line, which starts at the byte `offset`; after
`<CR>` it may hold what was to the caret's right. `above` is true for `O`.
Return null for the default, the indentation and comment marker of the line
before. What you return is typed, so `.` repeats it and `u` takes it away with
the line.

```js
new VimEditor(host, {
  newLine: ({ text, offset }) => (isInsideList(text, offset) ? "- " : null),
});
```

### `reindent({ text, offset })`

This option says how far in a line goes once its first character has been typed,
for vi input. That character is at the byte `offset` of `text`. Return the
indentation, or null to leave the line where it is. It is typed too, so `.`
repeats it.

```js
new VimEditor(host, {
  reindent: ({ text, offset }) => (closesBlock(text, offset) ? outerIndent(text, offset) : null),
});
```

### `applyEdits(edits, options)`

Applies `{ from, to, text }` edits made outside the keys: a formatter's, a
language server's. Every offset is a byte offset into the buffer as it stands,
and the edits must not overlap; several may share a start if all but the last
there are insertions. Each edit is trimmed to the bytes it changes, so a batch
that changes nothing leaves no undo step.

The batch is one undo step of its own, even in insert mode, unless
`{ joinInsert: true }` makes it part of the insert session (as an accepted
completion is). Marks, the jump list and highlight spans move with the text,
and hooks see one edit. It does not redraw; call `render()`.

The caret stays on its character, or goes to the end of `edits[i]` with
`{ cursorAfter: i }`. That holds even when an edit covers it: servers often
replace a whole word or line to change a character or two (quoting `lo` as
`"lo"` is one edit over the word), so the edit over the caret is split into the
line and character changes it makes before it is applied. After `i` `lo` Esc
and that format, the caret is on the `o`, as Vim leaves it. A caret whose
character was deleted goes to the next one. One limit: past 1,000 changed
characters in the caret's hunk the split is skipped, and the caret keeps its
row and column instead.

Edits that break those rules throw vici's `EditError` (`name` `"EditError"`,
`kind` one of `Malformed`, `Reversed`, `PastEnd`, `SplitsChar`, `Overlap`,
`NoSuchEdit`) and change nothing. Catch it in a key handler.

```js
// Apply a server's formatting answer to the text it was asked about.
const text = editor.text();
const edits = await client.formatting(uri, { tabSize: 2, insertSpaces: true });
if (editor.text() === text) {
  editor.applyEdits(textEditsToByteEdits(text, edits));
  editor.render();
}
```

### Your own keys

```js
const remove = editor.bind("gra", {
  does: "apply the quick fix",
  group: "Code",
  run: (editor, { count }) => applyFix(editor),
});
```

A key bound this way is part of vi: it takes a count, shares `g` with `gg`, is
refused after an operator, and is recorded in a macro. `.` doesn't repeat it.
`run` is called once the key is dealt with, so it may edit or move the focus. A
macro runs all its keys before the first `run`. `modes` is `["normal"]` unless
you add `"visual"`; visual mode doesn't inherit the binding. Calling `remove`
gives back whatever had the keys. The `leader` option's `F` is bound this way,
so your own keys can start with the leader too.

`run` comes after the key is drawn, so call `editor.render()` if it edits or
sets `editor.message`. A browser's Alt and function keys never reach vi, and a
digit from 1 to 9 starts a count, so keys can't begin with those. `bind` starts
from vici's own keymap each time: a change made to `editor.editor.keymap`
directly is lost.

`g?` lists the keys that work in the current mode, yours first. For a button, or
to add keys your page answers outside the editor, call
`editor.showKeys([{ keys: "<C-CR>", does: "run the query", group: "Page" }])`.
To add them to `g?` itself, bind `g?` to that call, with
`modes: ["normal", "visual"]`. With Plain input, Plain's editing keys are shown
too, along with the completion popup's keys when completions are attached.

Keys that should work across the whole page, and not only while the editor has
the keyboard, go in a `PageKeys`:

```js
const keys = new PageKeys({
  group: "This page",
  keys: {
    gn: { does: "next page", run: () => next.click() },
    ge: { does: "go to the editor", where: "page", run: (editor) => editor?.focus() },
    "g?": { does: "show these keys", modes: ["normal", "visual"], run: () => keys.list() },
  },
  onNext: (rest) => document.body.classList.toggle("shows-keys", rest.length > 0),
});
keys.attach(editor); // and again for each new editor
```

Inside the editor these are bound as above. Outside they are read from the
window, but not in a text box or a picker. `active` can turn them off (and
leaves them out of `list()` too), `rows` lists keys the page answers itself, and
`attach(editor, own)` adds keys for one editor. `onNext` hears what can follow a
half-typed `g`, wherever it was typed.

`editor.keysAfter()` says what can follow a half-typed `g`, so that a page can
label its buttons; read it in an `onRender` hook. A page that closes something
on `<Esc>` should first check `editor.focused && editor.needsEscape`. The editor
ignores a key whose event the page has called `preventDefault()` on.

### Taking it away

`editor.destroy()` empties the host element and ends whatever was attached to
the editor: completion, diagnostics, a language server's document, a formatter
still at work. Call it before making another editor in its place. Your own
additions can end with it: `editor.onDestroy(end)` runs `end` then, and returns a
function that takes it off for one that ends sooner. `attachLsp` resolves to
null when the editor is destroyed before the server is ready.

### Drawing the text your own way

Subclass `VimEditor` and override `draw`. The members meant for this are marked
`protected` in `types/index.d.ts`: `code` is the element to fill, `drawText` and
`caret` draw text and the caret, and `drawStatus` finishes the draw. Override
`syntax` too if the rules for new lines depend on where the cursor is.
`@dbalmain/vici-markdown` is an example.

### Paste

The clipboard's `text/plain` goes through vici; the browser never edits the
view. CRLF and lone CR become LF, and pasted lines get no autoindent and no
continued comment marker. Drop is refused, and so is cut in vi.

- **Insert and Replace mode**: typed at the cursor as part of the session, so
  one `u` takes back the session and `.` types the pasted text again. Replace
  mode overwrites characters, but a pasted line break only inserts.
- **Normal mode**: inserted before the cursor as one undo step, and after it
  when the caret is already on the last character of the line, so a second
  paste concatenates. That differs from gvim, which inserts before the last
  character. An empty line has no character to sit past, so the first paste
  lands at the caret and the next one appends. The mode does not change, so
  `formatOnInsertLeave` does not run, and `.` still repeats the last vi edit.
- **Visual mode, the ex line, or a half-typed command** (`d`, `/pattern`):
  ignored.

Ctrl+V is left to the browser, which answers with its paste event, unless vici
has a binding for `<C-v>` in the current mode. While a command is half typed,
Ctrl+V is ignored and that command stays.

### Copy

A yank (`yy`, `yiw`, `y` in visual mode) also goes to the system clipboard,
unless `yankToClipboard` is false. A delete or a change doesn't, so `dd` can't
replace what the user copied elsewhere. `p` puts vici's own register; Ctrl+V
pastes the clipboard.

Ctrl+C copies the visual selection, or text selected with the mouse, and leaves
the mode alone. In insert mode it leaves insert mode, as in Vim.

### The command line

`:`, `/` and `?` open a line below the text. Up and Down bring back earlier
ones, the last 100, each once: lines run after a `:`, patterns searched for
after a `/` or `?`. As in Vim, text typed before the first Up picks only those
that start with it. The history isn't stored: a new editor starts with none.

### The completion popup

In Plain, typing at a collapsed caret outside IME preedit can open the popup.
With unmodified keys, Up and Down navigate, Enter accepts a selected item,
and Tab accepts a current visible item. Tab holds focus while a visible list
refreshes and keeps its normal action when the popup is hidden. Escape
dismisses a visible popup. If only a request is pending, Escape cancels it
and passes through to the host. Ctrl+Y redoes. Accepting a suggestion is one
undo step of its own. For explicit suggestions, hosts can bind Ctrl+Space on
`editor.view` and call the completion handle's `open()`.

In vi Insert mode, while an answer for the current text is awaited:

- typing never waits for it;
- `<Tab>` or `<C-y>` asks at once and accepts, when it lands, the item you had
  picked (`<C-p>` picks the last) or else the first. Any
  other input takes that back: a key, a click, a paste, a cursor move, blur or
  `setText`. A second `<Tab>` stops waiting and is a literal tab; a second
  `<C-y>` stops waiting and types nothing. A server that never answers cannot
  hold the key;
- `<C-e>` cancels it, and the popup stays closed until the next edit.

With `filter: false` the open list stays up, dimmed, until the new answer
replaces it or, if it is empty, closes it. A stale item cannot be selected or
accepted, so `accept()` returns `false` then even though `isOpen` is true.
`<Down>` and `<Up>` while it is stale still count: two Downs select the second
item of the fresh list. `<C-n>` and `<C-p>` select its first and last.

Accepting an item whose text ends in a trigger character (`stream:`) asks again,
as if that character had been typed. A space works as a trigger character when
the server or the `triggerCharacters` option declares it.

When the selected item has LSP `documentation` (a plain string, or
`{ kind, value }` with `"plaintext"` or `"markdown"`), a documentation box
appears beside the menu (to the right, to the left when there is no room, or
below/above on narrow screens) and follows the selection. An auto-opened menu
selects nothing, so the box stays hidden until you step to an item, and stays
hidden for items without documentation. Plain text keeps its line breaks and
indentation; markdown renders paragraphs, inline `` `code` `` and fenced code
blocks as plain text nodes, never HTML. Pressing or scrolling the box keeps
focus in the editor, and `aria-describedby` links the selected option to it.
`LspClient` advertises `documentationFormat: ["markdown", "plaintext"]`.

`.` repeats an accepted completion, with or without a `textEdit`, when its range
is on the cursor's line and ends at the cursor. A `<BS>` goes into that repeat
only for a character this insert session typed and still has. The rest of the
range — a suffix already in the buffer, or a grapheme the session did not type —
is replaced without being recorded, so `.` on another line never removes more
than those typed keys would. A range reaching past the cursor, ending before it,
or starting on an earlier line is replaced the same way, and `.` repeats only
what was typed.

### Zero-width diagnostics

A diagnostic whose `start` equals its `end` ("expected a value here") is drawn
under the character before it on its line, or the first one when it is at the
line's start. A point inside a multibyte character marks that character. On an
empty line it is a marker one cell wide. Only the drawing is widened:
`getDiagnostics()` and the diagnostic bar keep the range they were given.

### `format` and `:w`

`options.format(text)` is what `:w` and `<leader>F` run over the whole buffer.
It returns the formatted text, or `{ text, message }` to add a note to the
status (`formatted -- 2 tables realigned`), directly or as a promise. A
formatter that knows what it changed can return `{ edits }`, as `applyEdits`
takes them. `editor.format` reads or replaces it later.

Keys keep arriving while the formatter is awaited. If they changed the buffer or
the mode, the result is for a text the user has moved past, so it is **not
applied**: the buffer is left alone, the status says
`not formatted: the buffer changed while formatting` (`not written: …` for
`:w`), and `onWrite` does not fire. A cursor that only moved is kept where it
was moved to.

The result goes back as line edits through `applyEdits`, so `u` undoes the
format alone and marks and the jump list survive it. The caret stays on its
character, as `applyEdits` describes.

```js
const editor = new VimEditor(host, {
  format: async (text) => {
    const { formatted, reordered } = await formatQuery(text);
    return {
      text: formatted,
      message: reordered ? `${reordered} clauses reordered` : undefined,
    };
  },
});
```

### `LspClient#formatting(uri, options)`

Sends `textDocument/formatting` and resolves with the server's `TextEdit[]`
(`[]` when the server answers `null`). `options` is LSP `FormattingOptions`, so
`tabSize` and `insertSpaces` are required. The edits' ranges are over the text
the server last saw. `textEditsToByteEdits` turns them into edits for
`applyEdits` (see the example there). It orders an insertion ahead of a
replacement at the same start, as VS Code does, because servers may list the
replacement first.

`attachLsp` sets `editor.format` to this when the server has
`documentFormattingProvider` and the host gave no `format`.
`attachLsp(editor, client, { formatOnInsertLeave: true })` also formats on every
return to normal mode from insert or Replace mode (Vim's InsertLeave), as one
undo step after the typing's. `.` repeating an insert starts and ends in normal
mode, so its text is not formatted until the next Esc from insert mode. An
answer is dropped if the buffer or the mode changed while it was out, and a
server without `documentFormattingProvider` is never asked. It runs the same
`editor.format` as `:w`, so a `:w` typed straight after Esc takes its place.
`formattingOptions: () => ({ … })` adds to what each request tells the server.

```js
const edits = await client.formatting("file:///cart.query", {
  tabSize: 2,
  insertSpaces: true,
});
```

### Quick fixes

When the server has `codeActionProvider`, `attachLsp` binds `gra` in normal mode
and listens for clicks on underlines. Either asks for the `quickfix` code actions
there and applies the one marked `isPreferred`, or else the first that has an
`edit` for this document, as one undo step. An action that is only a command is
passed over, and so is one for another version of the text. With none, `gra`
says `no fix here` and a click does nothing more. `LspClient#codeActions`
sends the request alone.

### Styling: `editor.css` and its variables

`editor.css` (D55) holds the editor, the completion popup, diagnostics and the
`.hl-*` highlight classes. Restyle it **only** by setting `--editor-*`
variables, on `:root` or on any ancestor of the editor's host element:

```css
.query-pane {
  --editor-font-size: 14px;
  --editor-line-height: 1.55;
  --editor-hl-property: #7a5214;
  --editor-hl-parameter: #9c4230;
}
```

The sheet defines no variables itself (D58). Each default is a `var()` fallback
where the variable is used, so whatever a host sets is inherited and wins,
whatever its selector. The defaults are a light theme. **Dark mode is the
host's**: set the variables in your own dark-mode rules. The demo's
`../languages/web/css/app.css` keeps its palette under its own names, with light and dark
blocks, and maps it onto the editor in one block:

```css
:root {
  --editor-panel: var(--panel);
  --editor-ink: var(--ink);
  --editor-accent: var(--pine);
  /* … one line per variable you set */
}
```

| Variable                                                                                                                            | Default                         | What it sets                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| `--editor-font-family`                                                                                                              | system monospace stack          | the editor's font                                                                        |
| `--editor-font-size`                                                                                                                | `13px`                          | the code's font size                                                                     |
| `--editor-line-height`                                                                                                              | `1.5`                           | the code's line height                                                                   |
| `--editor-panel`, `--editor-sunk`, `--editor-rule`                                                                                  | `#ffffff`, `#f2f1ec`, `#e0ded5` | the editor's background, recessed surfaces (the language tag, a hovered item), borders   |
| `--editor-ink`, `--editor-ink-soft`, `--editor-ink-faint`                                                                           | `#1a1d1b`, `#4e534e`, `#838878` | text, secondary text (punctuation, details), faint text (comments, hints)                |
| `--editor-accent`, `--editor-accent-wash`                                                                                           | `#2c5b48`, `#e8f0ea`            | the mode label, info diagnostics, the selected completion                                |
| `--editor-error`, `--editor-error-wash`                                                                                             | `#9c4230`, `#fbecea`            | error diagnostics and `.hl-error`                                                        |
| `--editor-warning`, `--editor-warning-wash`                                                                                         | `#8a5a15`, `#fbf2e2`            | warning diagnostics and status messages                                                  |
| `--editor-cursor`, `--editor-cursor-ink`                                                                                            | `--editor-accent`, `#ffffff`    | the caret and the character under vi's block cursor                                      |
| `--editor-selection`                                                                                                              | `#c7e1d5`                       | Selected text and line endings                                                           |
| `--editor-hl-keyword`, `--editor-hl-string`, `--editor-hl-number`, `--editor-hl-type`, `--editor-hl-function`, `--editor-hl-escape` | a light palette                 | the highlight scopes                                                                     |
| `--editor-hl-property`, `--editor-hl-parameter`, `--editor-hl-variable`                                                             | the text colour                 | the `property`, `parameter` and `variable` scopes, which are uncoloured until you opt in |

`test/css.test.js` keeps this table, the sheet and its fallbacks in step.

The `.hl-*` classes are global, not scoped to the editor, on purpose: a host's
static code blocks painted with the same span scopes get the same colours, and
any `.hl-keyword` on the page is styled by this sheet.

## What is not public

These exist at runtime and are not part of the API. They can change in any
commit:

- `editor.editor`, the vici core, from outside a subclass. Use `mode`, `cursor`,
  `jumpTo` and `handle` instead.
- Every other `VimEditor` field and method not in the declarations, such as
  `options`, `batch`, `replaceRange` and `runFormat`. The `protected` ones are
  declared, for a subclass alone.
- The `.vici-*` class names and the DOM inside the host element. Style through
  the variables above, not by selecting these.
- Deep imports such as `@dbalmain/vici-editor/src/host.js`; the package's
  `exports` map does not allow them.

## Repository layout

The package sits at `editor-js/` in the vici repository, beside the core in
`js/`. `../languages/web/` is its demo and first consumer. The language and LSP
demos use only the public API above. The markdown surface subclasses `VimEditor`
through its `protected` members, and also restyles `.vici-*`, which another
project shouldn't.

```sh
pnpm install                                                     # at the repo root
cd editor-js
node --test 'test/*.test.js'                                     # Node suites, including the d.ts checks
pnpm check                                                       # types of the source, then of a consumer
node --test --test-isolation=none test/editor.browser.test.mjs   # needs Chromium and generated data
```

The browser suite launches headless Chromium (`chromium` on `PATH`, or
`CHROMIUM` set to its path). It also opens the demo pages, so it needs
`../languages/web/data/` from `languages/web/gen.py`.

`pnpm check` type-checks `src` from its JSDoc, strictly except that a parameter
may go without a type. It holds `ViView` and `PlainView` to the one `Input`
interface that `editor.js` asks for.

`test/types.test.js` is the d.ts staleness check. Reading `types/index.d.ts`
with the TypeScript compiler, it checks that the runtime agrees on:

- the value exports of `src/index.js`, and each declared class member;
- each declared function's, constructor's and method's required parameter count
  (`Function#length`) and parameter names in order, so an added, dropped or
  swapped parameter fails; an optional runtime parameter needs a default;
- the names that cross as strings: the hooks the editor's sources call, the
  options they read, and the `Mode` names they report.

It also runs `tsc --noEmit` over `test/types/consumer.ts`, which uses every
export and assigns every return value to a typed local, so a changed return type
fails there. The browser suite checks the declared members of a live editor and
its attach handles. What it cannot see: a parameter's or return value's _type_
drifting while the runtime's behaviour drifts with it; the unit tests'
assertions on each function's results are the guard there.

The suites import the toy LSP server from
`../languages/web/js/lsp-demo-worker.js`, so they run from this repository, not
from an installed copy.
