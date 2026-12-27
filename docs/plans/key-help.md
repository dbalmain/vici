# Plan: host key bindings, and help for every key

Status: reviewed, being built. The owner chose bindings in the core keymap, in both
implementations, over a layer in the browser editor only.

## Why

The owner wants `g?` to show what the keys do, including keys a host adds.
Two things are missing.

- **A host's keys are outside the keymap.** A binding can only be one of vi's
  own commands, so a host intercepts keys with the browser editor's `onKey`
  hook, before vici sees them. A host that binds `gra` has to hold back the `g`
  and the `r`, then replay them if another key follows; every such host repeats
  that, and two of them on one prefix have to know about each other. The keymap
  already waits on a prefix correctly.
- **Nothing says what a binding does.** The table can't be listed from outside,
  and has no descriptions.

## What gets built

### 1. A binding for the host (core, Rust and JS)

`Binding::Host(HostCommand)`; in JS, `{ b: B_HOST, id, does, group }`.

- `id`: a string the host chooses. The core only hands it back.
- `does`: a short description, `apply the quick fix`.
- `group`: a heading in the help, `Code`.

It is data, not a callback, so a keymap can still be read from a config file.
When the keys are typed, the core returns `Effect::Host { id, count }`
(`{ type: 'host', id, count }`), with `count` empty if none was typed.

How it behaves in the grammar:

| Case                     | Result                                                       |
| ------------------------ | ------------------------------------------------------------ |
| Normal mode              | the effect                                                   |
| Visual mode              | the effect, only if bound in the visual layer; the selection stays |
| Insert and replace mode  | bell, as an operator bound there gives                       |
| With an operator pending | bell: `d` then `gra` is not a command                        |
| `.`                      | never repeats it, and still repeats the change before it     |
| While recording a macro  | its keys are recorded, as any keys are                       |
| Playing a macro          | one effect each time, in order among the others              |

- **Visual mode does not inherit host bindings.** It falls back to normal's
  bindings, which suits motions, but a host that asked for normal mode must not
  be called in the middle of a selection. A host binding found through the
  fallback is unbound.
- **`.` after a selection.** Vi keeps the keys that shaped a selection, to
  repeat them. A host command's keys are left out: `vl`, a host key, then `d`
  repeats as `vld`.
- **No insert mode.** A binding of two printable keys there would swallow
  ordinary typing, and pasted text would run it. Nothing needs it yet.

One limit: `handle_key` returns after the whole macro has run, so the host acts
on the effects then, not between the macro's keys. A `:` in a macro already has
this limit. It is documented, not solved.

### 2. Descriptions for the built-in bindings (core, Rust and JS)

A function of the binding, not text stored beside each `bind` call:
`Binding::help() -> Help { does, group }`. In Rust it is an exhaustive `match`,
so a new command without a description does not compile. And a user who moves a
command to another key gets the right description for free.

### 3. Listing the keymap (core, Rust and JS)

`keymap.entries(layer)` returns every key sequence that works in a layer, with
its binding. It is the layer laid over its fallback: a binding hides whatever
the fallback has at those keys, below them, or on the way to them. The order is
by each key's written form, so both implementations agree.

It lists what the keymap holds. In the operator layer that includes commands
that an operator refuses, so the help does not use that layer.

Rust and JS disagree today about a layer that binds `g` over a fallback that
binds `gg`: Rust's `walk` finds `gg` through the fallback, though `g` has already
run. Rust takes JS's answer, unbound.

`keymap.objects()` lists the text objects with their descriptions. `iw` and `aw`
are made from a scope and an object, so they are not entries.

### 4. `bind` in the browser editor

```js
const remove = editor.bind('gra', { does: 'apply the quick fix', group: 'Code', run: () => … });
```

- `modes` is optional, and defaults to `['normal']`. `'visual'` is the other.
- `run(editor, { count })` is called after the key is dealt with, the edit is
  reported and the view is drawn, so it may edit, move focus or replace the text.
- It returns a function that removes the binding. The editor keeps its bindings
  in a list, and removing one builds the keymap again from vi's own plus those
  left. So they can be removed in any order, and what one replaced comes back.
- A command that a macro runs twice, and that removes itself the first time, is
  not run again.
- Keys that don't parse, an unknown mode or a missing description throw.
- The leader key's `F` is bound this way too, so a host can bind its own keys
  after the leader, and the editor's separate leader state goes.
- An editor with Plain input throws: it has no vi keymap. Its keys are later work.

The `onKey` hook stays, because the completion popup needs keys that depend on
whether it is open.

### 5. `g?` in the browser editor

`g?` is bound by the editor itself, through `bind`, so it is listed too, and a
host can replace it. (In Vim `g?` is rot13, which vici doesn't have.)

- It is a `<dialog>` opened with `showModal()`. The browser then keeps focus
  inside it, closes it on `<Esc>`, tells a screen reader what it is, draws it
  over the page however small the editor is, and gives focus back to whatever
  had it.
- It lists the keys that work in the current mode under their groups, the
  host's first. Keys with the same description share a line: `h`, `<Left>`.
- Keys that are not in the keymap are added by hand, for the modes they work in:
  counts, doubled operators (`dd`), `ds` and `cs`, text objects after `i` and
  `a`, the `q` that stops recording, `:w`, `:s` and `:12`.
- `q`, `g?`, a Close button or a click outside closes it too. `j`, `k`, `<C-d>`
  and `<C-u>` scroll it.
- `editor.showKeys(extra)` opens it, so a host can give it a button; `extra` is
  rows of `{ keys, does, group }` for keys that work outside the editor. Called
  while it is open, it draws it again.

It is built with DOM calls and `textContent`, never HTML strings, since
descriptions come from the host.

### 6. Hints for a half-typed key

`editor.keysAfter()` returns `{ keys, does, group }` for what can follow the keys
typed so far, `keys` being the part still to type. It is empty when nothing is
half typed, when an operator is waiting, and with Plain input. A host can then
label its buttons after `g`. The editor draws nothing for this itself.

`editor.needsEscape` says whether vi has a use for `<Esc>`: outside normal mode,
or with a count, a command, a search or a `:` line half typed. Hosts read this
out of the status line's DOM today.

## Order

1. Core, Rust: the host binding, its effect, and the grammar cases above.
2. Core, JS: the same, against the same fixtures.
3. Descriptions and listing in both.
4. Browser editor: `bind`, then `g?`, then `keysAfter`.
5. The host: its quick fix and `g` keys move to `bind`, and the code that
   holds and replays keys in the editor is deleted. This is the test of the
   design: if any of that has to stay, the binding is missing something. The
   page still reads its own `g` keys outside the editor.

Each step is its own commit with both suites green.

## Tests

- **Shared fixtures.** `editor.vici` gains a `with bind=<layer>:<keys>:<id>`
  setting (an `<id>` holds no `:`; `<keys>` may), so both implementations run the same cases for the table above: the
  count, a pending operator, `.` before and after, a macro played twice, a
  prefix shared with `gg`, and a binding that replaces a built-in one.
- **Shared help list.** One fixture holds every default entry for each layer
  with its description and group. Both implementations must print exactly it,
  so the wording can't drift. The cost is each sentence written twice.
- **The fuzzer** binds one host command, so random keys reach it.
- **Browser:** `run` sees the edit already applied; bindings removed in either order
  leave vi's own; `g?` opens, scrolls, closes and gives focus back; a host description
  holding `<b>` is shown as text.

## Not included

- Remapping keys from a config file, and mapping keys to other keys (`:map`).
- A help panel for the terminal harness. It can print `entries` when a host
  needs one.
- Help for Plain input.
