# Plan: host key bindings, and help for every key

Status: proposed. The owner chose bindings in the core keymap, in both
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

How it behaves in the grammar, which is how `:` behaves today:

| Case                      | Result                                                        |
| ------------------------- | ------------------------------------------------------------- |
| Normal and visual mode    | the effect; the mode and selection are left alone             |
| Insert and replace mode   | the effect, for a binding in the insert layer                 |
| With an operator pending  | bell: `d` then `gra` is not a command                         |
| `.`                       | never repeats it, and still repeats the change before it      |
| While recording a macro   | its keys are recorded, as any keys are                        |
| Playing a macro           | one effect each time, in order among the others               |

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
its binding, in a fixed order. It follows the layer's fallback: visual lists
normal's motions, but not a normal binding that visual replaces. The test of
"works" is `walk` itself returning that binding, so the list and the lookup
can't disagree.

`keymap.objects()` lists the text objects with their descriptions. `iw` and `aw`
are made from a scope and an object, so they are not entries.

### 4. `bind` in the browser editor

```js
const remove = editor.bind('gra', { does: 'apply the quick fix', group: 'Code', run: () => … });
```

- `modes` is optional, and defaults to `['normal']`. `'visual'` and `'insert'`
  are the others.
- `run(editor, { count })` is called after the key is dealt with, the edit is
  reported and the view is drawn, so it may edit, move focus or replace the text.
- It returns a function that removes the binding and restores what it replaced,
  including a subtree. Calling it after someone else has bound the same keys
  does nothing.
- An editor with Plain input throws: it has no vi keymap. Its keys are later work.

The `onKey` hook stays, because the completion popup needs keys that depend on
whether it is open.

### 5. `g?` in the browser editor

`g?` is bound by the editor itself, through `bind`, so it is listed too, and a
host can replace it. (In Vim `g?` is rot13, which vici doesn't have.)

- It opens a panel over the editor, with the keys that work in the current
  mode, under their groups. The host's groups come first.
- Keys with the same description share a line: `h`, `<Left>`.
- Keys that are not in the keymap are added by hand: counts, doubled operators
  (`dd`), the `q` that stops recording, `:w`, `:s`, and the leader key's `F`.
- `<Esc>`, `q`, `g?` or a click outside closes it, and focus returns to the
  editor. Arrow keys, `j`, `k`, `<C-d>` and `<C-u>` scroll it.
- `editor.showKeys()` opens it, so a host can give it a button. It takes extra
  rows, for the host's keys that work outside the editor.

It is built with DOM calls and `textContent`, never HTML strings, since
descriptions come from the host.

### 6. Hints for a half-typed key

`editor.keysAfter()` returns what can follow the keys typed so far, from the
same table. A host can then label its buttons after `g`. The editor draws
nothing for this itself.

## Order

1. Core, Rust: the host binding, its effect, and the grammar cases above.
2. Core, JS: the same, against the same fixtures.
3. Descriptions and listing in both.
4. Browser editor: `bind`, then `g?`, then `keysAfter`.
5. The host: its quick fix and `g` keys move to `bind`, and the code that
   holds and replays keys is deleted. This is the test of the design: if any
   of that code has to stay, the binding is missing something.

Each step is its own commit with both suites green.

## Tests

- **Shared fixtures.** `editor.vici` gains a `with bind=<layer>:<keys>:<id>`
  setting, so both implementations run the same cases for the table above: the
  count, a pending operator, `.` before and after, a macro played twice, a
  prefix shared with `gg`, and a binding that replaces a built-in one.
- **Shared help list.** One fixture holds every default entry for each layer
  with its description and group. Both implementations must print exactly it,
  so the wording can't drift.
- **The fuzzer** binds one host command, so random keys reach it.
- **Browser:** `run` sees the edit already applied; `remove` restores a replaced
  subtree; `g?` opens, scrolls, closes and gives focus back; a host description
  holding `<b>` is shown as text.

## Not included

- Remapping keys from a config file, and mapping keys to other keys (`:map`).
- A help panel for the terminal harness. It can print `entries` when a host
  needs one.
- Help for Plain input.
