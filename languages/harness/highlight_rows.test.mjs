// Context rows that the corpus goldens do not reach.
//
//     node --test harness/highlight_rows.test.mjs
//
// `harness/test_highlight_rows.py` shells out to this, so `./test.sh` runs it.
//
// Each case parses a snippet with the generated parse table under
// `web/data/blobs/` and paints it with the shipped package, then checks the
// scope of one named identifier. Nothing is stubbed: the claim is what the
// real table and the real package do together.
//
// `ancestor` matches any enclosing node, so a row keyed on a field
// declaration also catches every local declared inside that field's
// initializer -- a lambda body, or an anonymous class's method. A preceding
// row keyed on the local declaration takes those back.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseDoc } from "./ts_doc.mjs";

const require = createRequire(import.meta.url);
const { highlight, loadPackage } = require("../runtime-js/highlight.js");
const ROOT = new URL("../", import.meta.url);

const read = (path) => JSON.parse(readFileSync(new URL(path, ROOT), "utf8"));

// The scope painted on each occurrence of `name` in `source`, in order.
function scopesOf(language, source, name) {
  const bytes = new TextEncoder().encode(source);
  const tree = parseDoc(read(`web/data/blobs/${language}.blob.json`), language, bytes);
  const packages = new Map([[language, loadPackage(read(`packages/${language}.highlight.json`))]]);
  const spans = highlight(tree, packages);
  const found = [];
  for (let at = source.indexOf(name); at !== -1; at = source.indexOf(name, at + 1)) {
    const start = new TextEncoder().encode(source.slice(0, at)).length;
    const span = spans.find((s) => s.start === start && s.end === start + name.length);
    found.push(span?.scope ?? null);
  }
  return found;
}

test("java: a field is a property", () => {
  assert.deepEqual(scopesOf("java", "class T { int count = 1; }", "count"), ["property"]);
});

test("java: a local in a field initializer's lambda is a variable", () => {
  const source = "class T { Runnable r = () -> { int local = 1; }; }";
  assert.deepEqual(scopesOf("java", source, "local"), ["variable"]);
});

test("java: a local in an anonymous class's method inside a field initializer is a variable", () => {
  const source = "class T { Runnable r = new Runnable() { public void run() { int local = 1; } }; }";
  assert.deepEqual(scopesOf("java", source, "local"), ["variable"]);
});

test("java: an anonymous class's own field inside a field initializer is a property", () => {
  const source = "class T { Object o = new Object() { int count; }; }";
  assert.deepEqual(scopesOf("java", source, "count"), ["property"]);
});

test("java: a local in an interface constant's lambda is a variable", () => {
  const source = "interface I { Runnable R = () -> { int local = 1; }; }";
  assert.deepEqual(scopesOf("java", source, "local"), ["variable"]);
});

test("csharp: a field is a property", () => {
  assert.deepEqual(scopesOf("csharp", "class C { int count = 1; }", "count"), ["property"]);
});

test("csharp: a local in a field initializer's lambda is a variable at its declaration and use", () => {
  const source = "class C { System.Func<int> f = () => { int local = 1; return local; }; }";
  assert.deepEqual(scopesOf("csharp", source, "local"), ["variable", "variable"]);
});

// Round 2: a local need not sit in a local declaration statement. Each case
// checks the declaration and its uses, inside a field initializer's lambda.
test("csharp: a for-initializer local in a field initializer's lambda is a variable", () => {
  const source = "class C { System.Func<int> f = () => { for (int index = 0; index < 3; index++) {} return 0; }; }";
  assert.deepEqual(scopesOf("csharp", source, "index"), ["variable", "variable", "variable"]);
});

test("csharp: a using-resource local in a field initializer's lambda is a variable", () => {
  const source = "class C { System.Action f = () => { using (var stream = Open()) { stream.Close(); } }; }";
  assert.deepEqual(scopesOf("csharp", source, "stream"), ["variable", "variable"]);
});

test("csharp: a fixed-statement local in a field initializer's lambda is a variable", () => {
  const source = "class C { System.Action f = () => { unsafe { fixed (int* ptr = arr) { ptr[0] = 1; } } }; }";
  assert.deepEqual(scopesOf("csharp", source, "ptr"), ["variable", "variable"]);
});

test("java: a for-initializer local in a field initializer's lambda is a variable", () => {
  const source = "class T { Runnable r = () -> { for (int index = 0; index < 3; index++) {} }; }";
  assert.deepEqual(scopesOf("java", source, "index"), ["variable", "variable", "variable"]);
});

test("java: a try-with-resources local in a field initializer's lambda is a variable", () => {
  const source = "class T { Runnable r = () -> { try (var stream = open()) { stream.close(); } catch (Exception e) {} }; }";
  assert.deepEqual(scopesOf("java", source, "stream"), ["variable", "variable"]);
});

// Neon highlight review, 2026-12-06. Tokens the grammars emit that no list
// named, and rows that took the wrong node inside an attribute or a C++
// declarator. None of these constructs is in the corpus.
test("c: GNU and MSVC extension keywords are keywords", () => {
  const source = "__inline__ void f(int * __restrict__ p) { __asm__ __volatile__(\"nop\"); }\n__declspec(dllexport) void __stdcall g(void) {}";
  for (const word of ["__inline__", "__restrict__", "__asm__", "__volatile__", "__declspec", "__stdcall"]) {
    assert.deepEqual(scopesOf("c", source, word), ["keyword"], word);
  }
  assert.deepEqual(scopesOf("c", "void f(void) { asm(\"nop\"); }", "asm"), ["keyword"]);
});

test("c: in a GNU attribute the attribute is the decorator and its argument a variable", () => {
  const source = "__attribute__((cleanup(release))) int y;";
  assert.deepEqual(scopesOf("c", source, "cleanup"), ["decorator"]);
  assert.deepEqual(scopesOf("c", source, "release"), ["variable"]);
});

test("c: a scoped attribute's prefix is a namespace and :: is punctuation", () => {
  const source = "[[gnu::unused]] int z;";
  assert.deepEqual(scopesOf("c", source, "gnu"), ["namespace"]);
  assert.deepEqual(scopesOf("c", source, "::"), ["punctuation"]);
});

test("cpp: __attribute__ is a keyword and its attribute a decorator", () => {
  const source = "__attribute__((aligned(16))) int v;";
  assert.deepEqual(scopesOf("cpp", source, "__attribute__"), ["keyword"]);
  assert.deepEqual(scopesOf("cpp", source, "aligned"), ["decorator"]);
});

test("cpp: a qualified value in a requires clause or a declarator's template argument is a variable", () => {
  const source = "template<typename T> void f(T x) requires (ns::sub::flag) {}\ntemplate<typename T, int N> void Holder<T, (a::b::limit + 1)>::method() {}";
  assert.deepEqual(scopesOf("cpp", source, "flag"), ["variable"]);
  assert.deepEqual(scopesOf("cpp", source, "limit"), ["variable"]);
  assert.deepEqual(scopesOf("cpp", source, "method"), ["function"]);
});

test("csharp: fixed, attribute targets and #nullable options are keywords; u8 is part of the string", () => {
  const source = "[assembly: Foo]\n#nullable enable warnings\nclass C { [field: Bar] int f; unsafe void M(int[] arr) { fixed (int* p = arr) {} } System.ReadOnlySpan<byte> u = \"hi\"u8; int type; }";
  for (const word of ["assembly", "warnings", "fixed"]) assert.deepEqual(scopesOf("csharp", source, word), ["keyword"], word);
  assert.deepEqual(scopesOf("csharp", source, "field"), ["keyword"]);
  assert.deepEqual(scopesOf("csharp", source, "\"hi\"u8"), ["string"]);
  // A field named after a target keyword stays an identifier, painted
  // variable as before (the package's first note).
  assert.deepEqual(scopesOf("csharp", source, "type"), ["variable"]);
});

test("php: the var property modifier is a keyword", () => {
  assert.deepEqual(scopesOf("php", "<?php\nclass A { var $x; }\n", "var"), ["keyword"]);
});

test("powershell: a doubled quote in a string is string; a path command and --% arguments are painted", () => {
  const source = "$a = \"say \"\"hi\"\"\"\n. $PSScriptRoot\\helpers.ps1\nicacls X: --% /grant A:(CI)F\n";
  assert.deepEqual(scopesOf("powershell", source, "\"say \"\"hi\"\"\""), ["string"]);
  assert.deepEqual(scopesOf("powershell", source, "$PSScriptRoot\\helpers.ps1"), ["function"]);
  assert.deepEqual(scopesOf("powershell", source, "--% /grant A:(CI)F"), ["string"]);
});

test("java: a string template's \\{ is punctuation", () => {
  assert.deepEqual(scopesOf("java", "class T { String s = STR.\"Hi \\{name}!\"; }", "\\{"), ["punctuation"]);
});

// Gemini highlight review, round 2.
test("c and cpp: identifiers inside a GNU attribute's argument expressions stay variables", () => {
  for (const language of ["c", "cpp"]) {
    const source = "__attribute__((unused, aligned(ALIGN_BASE * 2))) int g;\n";
    assert.deepEqual(scopesOf(language, source, "ALIGN_BASE"), ["variable"], language);
    assert.deepEqual(scopesOf(language, source, "unused"), ["decorator"], language);
  }
});

test("php: property hooks are keywords; a static variable in a catch block is a variable", () => {
  const source = "<?php\nclass A { public string $n { get => MY_CONST; set(string $v) {} } }\ntry {} catch (E $e) { static $count = 0; }\n";
  assert.deepEqual(scopesOf("php", source, "get"), ["keyword"]);
  assert.deepEqual(scopesOf("php", source, "set"), ["keyword"]);
  // An arrow hook's bare constant body is the hook's body field, not its name.
  assert.deepEqual(scopesOf("php", source, "MY_CONST"), ["variable"]);
  assert.deepEqual(scopesOf("php", source, "$count"), ["variable"]);
  assert.deepEqual(scopesOf("php", source, "$e"), ["parameter"]);
});

test("java: an unnamed catch parameter is a parameter; a module annotation's argument is a variable", () => {
  assert.deepEqual(scopesOf("java", "class T { void m() { try {} catch (Exception _) {} } }", "_"), ["parameter"]);
  assert.deepEqual(scopesOf("java", "@MyAnn(value = CONST_VAL) module com.example.mod {}", "CONST_VAL"), ["variable"]);
});

test("csharp: an expression-bodied lambda's assignment target in an initializer is a variable", () => {
  const source = "class T { void M() { var c = new Cfg { OnClick = () => count = 1 }; } }";
  assert.deepEqual(scopesOf("csharp", source, "count"), ["variable"]);
  assert.deepEqual(scopesOf("csharp", source, "OnClick"), ["property"]);
});

test("csharp: a file-based app directive is painted in full", () => {
  const source = "#:package Newtonsoft.Json@13.0.3\nclass T {}\n";
  assert.deepEqual(scopesOf("csharp", source, "#:package"), ["keyword"]);
  assert.deepEqual(scopesOf("csharp", source, "Newtonsoft.Json"), ["string"]);
  assert.deepEqual(scopesOf("csharp", source, "13.0.3"), ["string"]);
  assert.deepEqual(scopesOf("csharp", source, "@"), ["punctuation"]);
});
