# @dbalmain/vici-markdown

A single-pane markdown editor built on
[`@dbalmain/vici-editor`](../editor-js/README.md). The block under the cursor
is raw markdown; every other block is rendered. A table is edited a cell at a
time, and a fenced code block is parsed, formatted and highlighted as the
language its info string names.

It parses with [`@dbalmain/vici-lang`](../lang-js/README.md), so the page needs
that package's generated data directory.

## Use

```html
<link
  rel="stylesheet"
  href="node_modules/@dbalmain/vici-editor/src/editor.css"
/>
<link
  rel="stylesheet"
  href="node_modules/@dbalmain/vici-markdown/src/markdown.css"
/>
<div id="editor" class="md"></div>
```

```js
import { setDataUrl, formatText } from "@dbalmain/vici-lang";
import { MarkdownEditor } from "@dbalmain/vici-markdown";

setDataUrl("/assets/vici-lang/"); // before the editor parses anything
const editor = new MarkdownEditor(document.getElementById("editor"), {
  language: "markdown",
  text: "# Notes\n",
  format: (text) => formatText(text, "markdown", 80),
  onWrite: (text) => save(text),
});
```

`MarkdownEditor` takes every `VimEditor` option. Importing the module builds
nothing; each `new MarkdownEditor` is one editor.

To try an unreleased commit, pack the four packages from a vici checkout and
install the tarballs together, then build the language data the adapter reads
and serve it beside your page:

```sh
cd /path/to/vici && pnpm install
pnpm -r --filter ./js --filter ./editor-js --filter ./lang-js --filter ./markdown-js pack --pack-destination /tmp/vici-packs
languages/build.sh && languages/web/gen.py    # writes languages/web/data/
```

The packages depend on each other by version, so pnpm looks the other three
up in the registry unless the project overrides them. pnpm 10.6 and later read
overrides from `pnpm-workspace.yaml`. In a project with a `package.json` and
no `overrides:` in that file yet:

```sh
cd /path/to/project
version=0.5.0    # the version in the tarball names
echo overrides: >> pnpm-workspace.yaml
for name in vici vici-editor vici-lang vici-markdown; do
  echo "  \"@dbalmain/$name\": file:/tmp/vici-packs/dbalmain-$name-$version.tgz" >> pnpm-workspace.yaml
done
pnpm add /tmp/vici-packs/*.tgz
```

Then copy the generated `data` directory, beside `gen.py`, to the URL the
page passes to `setDataUrl`.

## Styling

Give the host element the `md` class: `markdown.css` scopes its surface rules
to `.md` (`.md .vici-code` wraps long lines, `.md .vici-view` sets the measure
and padding) and styles the rendered blocks through `.md-*` classes. Links in
rendered blocks take `--editor-accent`. Code in a fence is highlighted like
the editor's own, except that `variable`, `parameter` and `property` are never
painted there, whatever their `--editor-hl-*` variables say. Colours
and fonts come from the editor's `--editor-*` variables, with the fallbacks
`editor.css` uses; rendered prose uses `--editor-prose-font-family`.

## What it uses that the editor does not export

`MarkdownEditor` subclasses `VimEditor` and reaches past its typed API. These
members are not in `@dbalmain/vici-editor`'s `types/index.d.ts`, so a change to
any of them in the editor can break this package without failing the editor's
own type check:

- read: `editor` (the core buffer), `code` (the element it draws into), `ex`,
  `leaderPending`;
- called: `caret`, `drawText`, `drawStatus`;
- overridden, calling the editor's version: `draw`, `syntax`, `replaceAll`,
  `onEdited`, `dispatch`, `autoIndent`;
- overridden as a hook the editor calls when its view is rebuilt:
  `forgetView`.

The editor's browser suite drives this package, which is what catches such a
break today.

## Tests

```sh
pnpm --dir markdown-js test
```

The editor's browser suite (`editor-js/test/editor.browser.test.mjs`) also
drives this package in Chromium.

## License

MIT OR Apache-2.0.
