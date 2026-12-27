// The hand-written `types/index.d.ts` is the API contract (D53). These tests
// fail when it drifts from the code it describes.
//
// Discriminating cases, one per check below:
// - an export added to `src/index.js` but not declared, or declared but
//   missing (the export sets differ);
// - a method renamed on one side only (prototype membership);
// - a parameter added, dropped or made optional on one side only, such as
//   `jumpTo(offset)` becoming `jumpTo(row, col)` (arity: the runtime's
//   `Function#length` against the declared required count, so an optional
//   runtime parameter needs a default, `= undefined` if nothing else);
// - two parameters swapped, such as `formatting(uri, options)` becoming
//   `formatting(options, uri)`, which keeps the arity (parameter names in
//   order, parsed from the runtime function's own source);
// - a hook, option or mode renamed on one side only, such as `onModeChange`
//   becoming `onModeChanged` (these cross the boundary as strings, so the
//   runtime side is read from the editor's sources and `MODE_KEY`).
// Instance fields of `VimEditor` and the attach handles need a DOM; the
// browser suite checks those against a live editor with the same
// `declared()`. Return types are held by `test/types/consumer.ts`, which
// assigns every return to a typed local, plus the unit tests' assertions on
// what each function returns.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as runtime from "../src/index.js";
import { MODE_KEY } from "../src/modes.js";
import { declared, paramNames } from "./declared.mjs";

const { values, members, arity, params, unions } = declared();
// Without comments, which name options and hooks that the code may not read.
const editorSource = ["editor", "vi-view", "format"]
  .map((name) => readFileSync(new URL(`../src/${name}.js`, import.meta.url), "utf8"))
  .join("\n")
  .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
const runtimeFunction = (key) => {
  const [owner, method] = key.split("#");
  return method ? runtime[owner].prototype[method] : runtime[owner];
};
const matches = (pattern) => [...new Set([...editorSource.matchAll(pattern)].map((m) => m[1]))].sort();

test("the runtime exports and the declared value exports are the same set", () => {
  assert.deepEqual(Object.keys(runtime).sort(), values);
});

test("every declared VimEditor method and accessor exists on its prototype", () => {
  // Fields are assigned per instance and are checked in the browser suite; everything else lives
  // on the prototype.
  const fields = new Set(["host", "view", "language", "message", "composing", "editor", "code"]);
  const missing = members.VimEditor.filter((name) => !fields.has(name) && !(name in runtime.VimEditor.prototype));
  assert.deepEqual(missing, []);
});

test("a live LspClient has every declared member", () => {
  const transport = { postMessage() {}, addEventListener() {}, removeEventListener() {} };
  const client = new runtime.LspClient(transport);
  try {
    assert.deepEqual(members.LspClient.filter((name) => !(name in client)), []);
  } finally {
    client.dispose();
  }
});

test("every declared function, constructor and method takes the declared number of required parameters", () => {
  const runtimeArity = Object.fromEntries(Object.keys(arity).map((key) => [key, runtimeFunction(key).length]));
  assert.deepEqual(runtimeArity, arity);
});

test("every declared function, constructor and method names its parameters in the declared order", () => {
  const runtimeParams = Object.fromEntries(Object.keys(params).map((key) => [key, paramNames(runtimeFunction(key))]));
  assert.deepEqual(runtimeParams, params);
});

test("the hooks the editor calls are the VimEditorHook members", () => {
  assert.deepEqual(matches(/\bhook\.(on[A-Za-z]+)\?\.\(/g), [...members.VimEditorHook].sort());
});

test("the options the editor reads are the VimEditorOptions keys", () => {
  assert.deepEqual(matches(/\boptions\.([A-Za-z]+)/g), [...members.VimEditorOptions].sort());
});

test("the mode names VimEditor reports are the Mode union", () => {
  assert.deepEqual([...MODE_KEY.values(), "plain"].sort(), unions.Mode);
});

test("a typed consumer of every export type-checks against the declarations", () => {
  const project = fileURLToPath(new URL("./types/tsconfig.json", import.meta.url));
  const tsc = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));
  try {
    execFileSync(process.execPath, [tsc, "-p", project], { encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    assert.fail(`tsc --noEmit failed:\n${error.stdout}${error.stderr}`);
  }
});

test("the typed consumer imports every value export", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./types/consumer.ts", import.meta.url), "utf8");
  const imported = source.match(/import \{([^}]*)\} from "@dbalmain\/vici-editor";/)?.[1] ?? "";
  const names = imported.split(",").map((s) => s.trim()).filter((s) => s && !s.startsWith("type "));
  assert.deepEqual(names.sort(), values);
});
