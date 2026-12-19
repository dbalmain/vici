// `editor.css` reads its theme from `--editor-*` variables and defines none
// (D58). A definition anywhere in the sheet, even under a dark-mode selector,
// is what made a host's `:root` value lose in dark mode (review finding 6), so
// the first check is the one that matters.
//
// Discriminating cases: a `:root { --editor-x: … }` or `--x: …` block added
// back; a use site whose fallback disagrees with the variable's other sites
// (one surface would change colour when the default changed, another not);
// a variable read by the sheet but missing from the README's table, or
// listed there but read nowhere.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/editor.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

/** Every `var(name, fallback)` in the sheet, nested ones included. */
function references() {
  const out = [];
  for (let at = css.indexOf("var("); at !== -1; at = css.indexOf("var(", at + 4)) {
    let depth = 0;
    let comma = -1;
    let end = at + 4;
    for (; end < css.length; end++) {
      const c = css[end];
      if (c === "(") depth++;
      else if (c === ")" && depth-- === 0) break;
      else if (c === "," && depth === 0 && comma === -1) comma = end;
    }
    const name = css.slice(at + 4, comma === -1 ? end : comma).trim();
    const fallback = comma === -1 ? null : css.slice(comma + 1, end).trim();
    out.push({ name, fallback });
  }
  return out;
}

test("editor.css defines no custom properties", () => {
  assert.deepEqual(css.match(/--[\w-]+\s*:/g) ?? [], []);
});

test("every variable editor.css reads is an --editor-* name with a fallback", () => {
  const bad = references().filter(({ name, fallback }) => !name.startsWith("--editor-") || fallback === null);
  assert.deepEqual(bad, []);
});

test("each variable has the same fallback at every use site", () => {
  const fallbacks = {};
  for (const { name, fallback } of references()) (fallbacks[name] ??= new Set()).add(fallback);
  const split = Object.entries(fallbacks)
    .filter(([, set]) => set.size > 1)
    .map(([name, set]) => [name, [...set]]);
  assert.deepEqual(split, []);
});

test("the README's variable table lists exactly the variables editor.css reads", () => {
  const section = readme.slice(readme.indexOf("### Styling"), readme.indexOf("## What is not public"));
  const table = section.split("\n").filter((line) => line.startsWith("| `--"));
  const listed = new Set(table.flatMap((line) => line.split("|")[1].match(/--editor-[\w-]+/g) ?? []));
  const read = new Set(references().map(({ name }) => name));
  assert.deepEqual([...listed].sort(), [...read].sort());
});
