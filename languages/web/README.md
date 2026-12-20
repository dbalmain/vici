# The web apps

The editor component is the package in the repo root's `editor-js/` (see its
README). The editor demo, language and LSP pages use its public API. The
markdown surface subclasses the editor through internals.

| Page | What it is |
| --- | --- |
| `index.html` | the dashboard: every language and its divergence count |
| `language.html?lang=NAME` | one language's divergences, ours on the left and the reference on the right |
| `editor.html` | a text editor with a vi/Plain input switch that keeps the text and starts a new undo history |
| `markdown.html` | a single-pane markdown editor: the block under the cursor is raw, the rest renders -- except a table, where it is the cell |

## Running it

```sh
pnpm install                     # at the repo root: the editor and vici
./build.sh                       # the Rust formatter, which gen.py runs for the divergences
./web/gen.py                     # writes web/data/; takes a few minutes
./web/serve.sh                   # http://localhost:8017/languages/web/
```

`serve.sh` serves the repository root, not `web/`, because the pages import
packages at the root (`editor-js/src/`, `lang-js/src/`, `markdown-js/src/`)
and map `@dbalmain/vici` and the other package names to them with an import
map. So every page URL has a `/languages/web/` prefix:
`http://localhost:8017/languages/web/markdown.html`. It answers
only the path prefixes listed in `web/serve-allow.txt` (`web/serve.py` is the
server), so `.git/` and the rest of the checkout are not served; a page that
needs a new directory adds it there, and the browser suite, which serves the
same list, fails until it does.

`gen.py` is the only build step, and `data/`, which it writes, is gitignored. `--skip-blobs` reuses the parse tables when only the divergence
data has changed, which is the common case.
To try the editor demo without generating language data, run
`python3 ./web/serve.py` from `languages/` and open
<http://localhost:8017/languages/web/editor.html>.

`./test.sh` also needs the blobs: `probe_injection_parity.py` and
`probe_secondary_grammar.py` read `data/blobs/`, `harness/lang_format.test.mjs`
reads the go, json and python tables and `data/injections.json` and
`data/secondaries.json`, and the suite fails at the start if any of them is
missing. It does not run `gen.py` itself.

<details>
<summary>fish</summary>

```fish
./web/gen.py --skip-blobs; and ./web/serve.sh
```

</details>

## Why it is static

The formatter ships no parser, so anything that reformats text a human just
typed needs a parse from somewhere. Until 2026-09-07 that meant a local parse
server, because the C3 parse layer covered 4 of 16 grammars. It covers all
sixteen now, so the browser answers `parse(text, lang)` for the whole corpus
and there is nothing for a server to do. See `docs/web-editor.md`, Q1.

Two measurements decided it, and both are recorded there: the worst single
page load is kotlin's parse table at 339 KB gzipped, and `ts_lr.mjs` parses at
roughly 1 MB/s -- sub-millisecond for a corpus file, 81 ms for a 40 KB
markdown document. The markdown surface reparses 150 ms after typing quiet,
not per keystroke; secondary attachment is off on that path unless
`?secondaries=1`.

## What is generated

Everything under `web/data/`. Nothing hand-written lives there, so deleting it
is always safe. No code is generated: the pages import the parser, formatter
and highlighter from `lang-js/src/`, the modules the scorer runs, and
`js/lang.js` points that adapter at `data/` with `setDataUrl`.

- `data/languages.json` -- the registry the dashboard renders
- `data/injections.json` -- which node types hold an embedded region, and which
  info string routes to which guest grammar
- `data/divergences/<lang>.json` -- both texts, the diff and the ledger verdict
- `data/blobs/<lang>.blob.json` -- transcoded parse tables, 6 KB to 7.3 MB
- `data/packages/<lang>.json` -- the formatting packages, copied
- `data/highlight/<lang>.json` -- the highlight rules, copied from
  `packages/<lang>.highlight.json`

## Inside a fenced code block, it is that language

A ` ```ruby ` block is parsed by the ruby parser, not held as opaque markdown
text. The adapter (`lang-js/src/lang.js`) runs the same second pass `harness/injection.py` does --
slice the fence's content, parse it with the guest grammar, rebase every offset
and splice it in -- so a markdown buffer holding ruby holds a real ruby tree.

Three things follow, and all are visible:

- `:w` and `\F` **format the code inside the fence**, because the formatter is
  handed a tree that knows what the fence is. Without it, `web/` disagreed with
  `fmt-rust` on every markdown file with a code block.
- The editor **adopts the guest's rules while the cursor is in the region**.
  The status line names the language, `<CR>` continues ruby's `#` rather than
  markdown's nothing, and `>>` shifts by ruby's width. Leave the fence and it
  is markdown again, which is what the range the guest parser actually covered
  says -- not a guess from the info string.

- The fence is **coloured** by the guest's highlight rules, raw or rendered.
  Only code blocks are painted; markdown prose stays plain.

Guest tables are fetched only when a document routes to them, and highlight
rules only when a code block holds that guest. So a markdown page with no fences
fetches no highlight rules; an HTML block still fetches the HTML table, for
syntax.

### Known gaps in fence colouring

Found in the Astra review of the colouring branch (6 Dec 2026), and left for
later:

- A fence inside a list item or block quote isn't coloured. The rendered list
  joins its lines into prose, so the fence isn't drawn as code either; colouring
  it belongs with rendering nested code blocks.
- Moving the caret inside one very large fence repaints the whole fence: 66 ms a
  key at 2,000 lines (8,000 painted elements), about a tenth of that at 200.
  Reusing the painted runs and moving only the caret would fix it.
- A markdown fence (````` ````markdown `````) has three problems, all from
  `lang-js/src/ts_inject.mjs`, and all present before colouring:
  - Its own fences are found only when another guest region on the page (a
    fence, an HTML block) loads a table, because `injectAll` stops before its
    first splice when nothing new loads.
  - Once it is spliced, each format adds one more blank line after an indented
    code line that ends the fence: the host's closing delimiter and the guest
    both emit the line break.
  - Deeply nested markdown fences re-walk the same guest subtrees: 12, 14 and 16
    levels took 57, 155 and 556 ms to parse.

  Splicing unconditionally fixes the first and makes the other two reachable
  from a lone fence, so the three need fixing together.
- After `yyp` among identical lines, a native text selection on one copy can
  move to its neighbour. The text and the caret stay right.

## The inline grammar is a second table, fetched the same way

Markdown is parsed twice: once by the block grammar, which produces the tree the
formatter reads, and once by `markdown_inline` over each `inline` range, whose
roots are retained *beside* that tree rather than spliced into it. Nothing reads
the second parse yet -- it is the foundation the prose projection will check
candidate line breaks against. `docs/prose-projection.md` is where that goes.

That is why the second parse is **off by default** in the browser. On
`docs/onboarding/FINDINGS.md` (199 KB, 594 ranges) `attachSecondaries` held the
main thread for **354 ms median / 399 ms max** in one uninterrupted synchronous
stretch; `parse()` went 448 ms → 807 ms. 58 of 114 tracked markdown files have
an attach stretch over one frame. The editor reparses after 150 ms of typing
quiet (`markdown-js/src/markdown.js`), so this was a third-of-a-second stall after every
pause, for work nothing consumes. A2.1 turns it on when it has a consumer.

Opt in with `{ secondaries: true }` on `parse()`, or load the page with
`?secondaries=1`. The harness producers (`gen_trees.py`, `ts_check_trees.mjs`,
`probe_secondary_driver.mjs`) do not go through `parse()` and still attach
unconditionally -- that is what keeps `secondary grammar: 2553/2553` a
measurement of agreement rather than of a flag that defaulted into them.
`harness/lang_parse.test.mjs` is the gate that would fail if the flag stopped
working in either direction.

A dirty inline range cannot stop a page formatting. It is recorded as
`outcome: "dirty"` and costs that range alone -- the same rule a fenced code
block has always had, where a guest language that will not parse leaves its
fence verbatim and the page formats normally. It briefly did throw, which would
have let this table make a document unformattable that formatted before the
table existed.

It is a separate asset on purpose: `data/blobs/markdown_inline.blob.json` is
440 KB raw and 43 KB gzipped, against 50 KB gzipped for markdown's own block
table. Bundling the two would very nearly double what every markdown page loads,
to carry a grammar that page may never reach. Kept apart, `js/lang.js` asks for
it on the same terms as a guest table -- only once the document is known to hold
an `inline` node -- so a buffer that is empty, or is nothing but a fenced block,
never fetches it at all. With the flag off (the default) it is not fetched even
when the document *does* hold one.

Which grammars exist and which host node each one reparses come from
`data/secondaries.json`, generated from the manifests, so shipping policy stays
configuration rather than a decision baked into the loader.

## A table is edited cell by cell

Every block goes raw whole when the cursor enters it. A table does not, and the
reason is the only reason to render one at all: markdown tables are wider than
the screen, and a table that reverted to source on entry would hand that width
back at the moment you wanted to edit it.

So a `pipe_table` is drawn as a real `<table>`, which the browser wraps to the
pane, and the **cell** under the cursor is what goes raw -- in monospace, with
its own pipe in front of it, so what you are editing is visibly source. The
delimiter row is the ruler rather than content, so it is drawn only while the
caret is in it.

`<Tab>` and `<S-Tab>` step between cells, skipping the delimiter row. They are
normal-mode only: vici binds `<Tab>` in insert mode to insert a tab, and this
host does not shadow the editing core's own bindings.

Nothing about the *file* changes. The buffer is still the pipe table you typed,
every vi motion still moves over the source, and `:w` re-pads it through the
same formatter the scorer runs. The grid is a view, not a format.

**Why not switch wide tables to HTML instead**, which is where this started:
because the width is the content. Of the 3,860 tables wider than 100 columns
under `~/w`, 3,601 are still wider than 100 with every pad byte removed, and
1,535 have a single cell that alone exceeds it. There is no layout the source
could adopt that would make those narrow, so a format switch at 100 columns
would fire on half of all tables and buy nothing that this does not.

## Keys

vim, from [vici](https://github.com/dbalmain/vici) -- motions, operators,
counts, text objects, visual mode, undo, dot-repeat, macros, marks, surround.
Four things are the host's rather than vici's, and `editor-js/src/editor.js` says why; a
fifth, cell stepping, belongs to the markdown surface alone:

| Key | What it does |
| --- | --- |
| `:w` | format the buffer and save it to the session |
| `\F` | format without saving |
| `:123` | go to a line |
| `<Tab>`, `<S-Tab>` | in a table, step to the next or previous cell |
| `<CR>`, `o`, `O` | continue the previous line's indentation and comment marker |

Nothing writes to disk. `:w` saves to `sessionStorage`, and closing the tab
discards it.

### Keyboard extensions

The editor view is `contenteditable`, so extensions such as Vimium, which pass
keys through only when focus is in an editable element, leave its keys alone.
The guard cancels browser edits (including cut, drop and browser undo) and
routes plain-text paste through vici without letting the browser mutate the DOM.
Standalone `beforeinput` text commits and completed IME text go through vici
at the editor cursor in insert and replace modes. Live IME preedit survives
idle reparses. The view redraws from the buffer when composition ends.
Vimium can consume `<Esc>` and blur the editable view. The shipped pages opt
in to `extensionEscapeFallback`, which restores focus and sends `<Esc>` when
the editor remains connected, its document retains focus, focus has settled
on the document body, and there was no recent pointer press. Embedded hosts
can opt in using the same constructor option. Call `editor.blur()` for a
deliberate handoff that should leave the editor's mode alone.
Opted-in editors share one pointer listener per document, including when a
host replaces an editor instance.
