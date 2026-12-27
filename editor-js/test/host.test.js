// The host-side behaviours, tested where they are pure.
//
// `VimEditor` needs a DOM and is exercised in a browser; `continuation` and
// `keyOf` are the two pieces that decide behaviour rather than draw it, and
// both are reachable from node. Autoindent is the one worth a suite: it runs on
// every `<CR>` and it is the only place this component guesses.

import test from "node:test";
import assert from "node:assert/strict";
import {
  continuation,
  inputKeyOf,
  keyOf,
  extensionEscape,
  POINTER_WINDOW_MS,
  scopeClass,
  diagClass,
  shiftSpans,
  decorationPieces,
  highlightRuns,
  displayDiagnostics,
} from "../src/host.js";

const rust = { indent: 4, lineComment: "//" };
const python = { indent: 4, lineComment: "#" };
const none = { indent: 2, lineComment: null };

test("carries the previous line's indentation", () => {
  assert.equal(continuation("    let x = 1;", rust), "    ");
  assert.equal(continuation("\t\tfoo", rust), "\t\t");
  assert.equal(continuation("no indent", rust), "");
});

test("opens a level after a trailing opener", () => {
  assert.equal(continuation("fn main() {", rust), "    ");
  assert.equal(continuation("    let v = vec![", rust), "        ");
  assert.equal(continuation("  def f(", python), "      ");
});

test("a trailing opener inside a comment does not open a level", () => {
  // The comment branch wins, which is what a reader expects: continuing
  // `// see foo(` should give `// `, not four spaces.
  assert.equal(continuation("// see foo(", rust), "// ");
});

test("continues a line comment, keeping its one space", () => {
  assert.equal(continuation("// a note", rust), "// ");
  assert.equal(continuation("//no space", rust), "//");
  assert.equal(continuation("    # indented note", python), "    # ");
});

test("a language with no line comment never continues one", () => {
  assert.equal(continuation("  # not a comment here", none), "  ");
});

test("a comment marker that is not at the line start is not a comment", () => {
  assert.equal(continuation('    let s = "// not a comment";', rust), "    ");
});

test("keyOf spells browser keys the way vici does", () => {
  assert.equal(keyOf({ key: "a", ctrlKey: false }), "a");
  assert.equal(keyOf({ key: " ", ctrlKey: false }), " ");
  assert.equal(keyOf({ key: "Escape", ctrlKey: false }), "<Esc>");
  assert.equal(keyOf({ key: "Enter", ctrlKey: false }), "<CR>");
  assert.equal(keyOf({ key: "r", ctrlKey: true }), "<C-r>");
  assert.equal(keyOf({ key: "R", ctrlKey: true }), "<C-r>");
  assert.equal(keyOf({ key: "ArrowLeft", ctrlKey: false }), "<Left>");
  assert.equal(keyOf({ key: "é", ctrlKey: false }), "é");
  assert.equal(keyOf({ key: "<", shiftKey: true }), "<lt>");
});

test("keyOf declines keys vici has no name for", () => {
  assert.equal(keyOf({ key: "Shift", ctrlKey: false }), null);
  assert.equal(keyOf({ key: "F13", ctrlKey: false }), null);
});

test("keyOf spells shift-tab, and leaves every other shifted key alone", () => {
  assert.equal(keyOf({ key: "Tab", shiftKey: true, ctrlKey: false }), "<S-Tab>");
  assert.equal(keyOf({ key: "Tab", shiftKey: false, ctrlKey: false }), "<Tab>");
  // vici has no `<S-Left>` or `<S-CR>`; sending one would lose the plain key.
  assert.equal(keyOf({ key: "ArrowLeft", shiftKey: true, ctrlKey: false }), "<Left>");
  assert.equal(keyOf({ key: "Enter", shiftKey: true, ctrlKey: false }), "<CR>");
  assert.equal(keyOf({ key: "A", shiftKey: true, ctrlKey: false }), "A");
});

test("inputKeyOf keeps every modifier and the case the browser reported", () => {
  const mods = { ctrl: false, alt: false, shift: false, meta: false };
  assert.deepEqual(inputKeyOf({ key: "ArrowLeft" }), { key: "Left", ...mods });
  assert.deepEqual(inputKeyOf({ key: "ArrowLeft", shiftKey: true }), { key: "Left", ...mods, shift: true });
  assert.deepEqual(inputKeyOf({ key: "Z", ctrlKey: true, shiftKey: true }), {
    key: "Z", ...mods, ctrl: true, shift: true,
  });
  assert.deepEqual(inputKeyOf({ key: "i", ctrlKey: true }), { key: "i", ...mods, ctrl: true });
  assert.deepEqual(inputKeyOf({ key: "x", metaKey: true }), { key: "x", ...mods, meta: true });
  assert.deepEqual(inputKeyOf({ key: "F13" }), { key: "F13", ...mods });
  assert.equal(inputKeyOf({ key: "Shift", shiftKey: true }), null);
  assert.equal(inputKeyOf({ key: "AudioVolumeUp" }), null);
  assert.equal(inputKeyOf({ key: "a", isComposing: true }), null);
});

test("keyOf hands filters and hooks the spellings browser hosts always have", () => {
  // Written out, not derived: these are the strings extension hooks and
  // completion were keyed on before the core read keys losslessly.
  assert.equal(keyOf({ key: " " }), " ");
  assert.equal(keyOf({ key: "<", ctrlKey: true }), "<C-<>");
  assert.equal(keyOf({ key: ">", ctrlKey: true, shiftKey: true }), "<C->>");
  assert.equal(keyOf({ key: "R", ctrlKey: true, shiftKey: true }), "<C-r>");
  assert.equal(keyOf({ key: "İ", ctrlKey: true }), "<C-i̇>", "Ctrl+İ, lowercased to two code points");
  assert.equal(keyOf({ key: "i", ctrlKey: true }), "<C-i>");
  assert.equal(keyOf({ key: "Tab" }), "<Tab>");
});

test("a key the IME is composing with is not a vi key", () => {
  // Chrome's spelling and the other platforms' spelling of the same thing.
  assert.equal(keyOf({ key: "Process", keyCode: 229, ctrlKey: false }), null);
  assert.equal(keyOf({ key: "j", isComposing: true, ctrlKey: false }), null);
  // Escape during composition cancels the composition, not insert mode.
  assert.equal(keyOf({ key: "Escape", keyCode: 229, ctrlKey: false }), null);
  // The discriminator: the same keys outside a composition still map.
  assert.equal(keyOf({ key: "j", isComposing: false, keyCode: 74, ctrlKey: false }), "j");
  assert.equal(keyOf({ key: "Escape", keyCode: 27, ctrlKey: false }), "<Esc>");
});

test("a blur is an Escape candidate only when immediate focus checks pass", () => {
  const script = { relatedTarget: false, documentHasFocus: true, connected: true, sincePointer: 10_000 };
  // Vimium's Escape in insert mode: `activeElement.blur()` from a script.
  assert.equal(extensionEscape(script), true);
  // Never touched by a pointer at all.
  assert.equal(extensionEscape({ ...script, sincePointer: Infinity }), true);
  // Each of these is the user leaving, and must not pull focus back.
  assert.equal(extensionEscape({ ...script, relatedTarget: true }), false, "tabbed to another element");
  assert.equal(extensionEscape({ ...script, documentHasFocus: false }), false, "window, tab or iframe switch");
  assert.equal(extensionEscape({ ...script, connected: false }), false, "the view was removed");
  assert.equal(extensionEscape({ ...script, sincePointer: 5 }), false, "clicked elsewhere");
  // The boundary is the window, not "any pointer ever".
  assert.equal(extensionEscape({ ...script, sincePointer: POINTER_WINDOW_MS }), false);
  assert.equal(extensionEscape({ ...script, sincePointer: POINTER_WINDOW_MS + 1 }), true);
});

// -- decorations (highlight spans & diagnostics) -----------------------

test("scopeClass expands dotted scopes and diagClass maps LSP severities", () => {
  assert.equal(scopeClass("keyword"), "hl-keyword");
  assert.equal(scopeClass("string.escape"), "hl-string hl-string-escape");
  assert.equal(scopeClass(""), "");
  assert.equal(diagClass(1), "vici-diag-error");
  assert.equal(diagClass(2), "vici-diag-warning");
  assert.equal(diagClass(3), "vici-diag-info");
  assert.equal(diagClass(4), "vici-diag-hint");
  assert.equal(diagClass(99), "vici-diag-info");
});

test("shiftSpans preserves unaffected spans, shifts later ones, and drops edited ones", () => {
  const spans = [
    { start: 0, end: 3, scope: "keyword" },
    { start: 4, end: 9, scope: "function" },
    { start: 10, end: 15, scope: "string" },
  ];
  // Insert 2 bytes inside the second span (at byte 6).
  const inserted = shiftSpans(spans, { startByte: 6, oldEndByte: 6, newEndByte: 8 });
  assert.deepEqual(inserted, [
    { start: 0, end: 3, scope: "keyword" },
    { start: 12, end: 17, scope: "string" },
  ]);
  // Delete bytes [3, 10) touching nothing in first or third spans.
  const deleted = shiftSpans(spans, { startByte: 3, oldEndByte: 10, newEndByte: 3 });
  assert.deepEqual(deleted, [
    { start: 0, end: 3, scope: "keyword" },
    { start: 3, end: 8, scope: "string" },
  ]);
});

test("decorationPieces returns null when empty and merges overlapping spans and diagnostics", () => {
  assert.equal(decorationPieces(10, [], []), null);
  assert.equal(decorationPieces(0, [{ start: 0, end: 5, scope: "keyword" }], []), null);

  const pieces = decorationPieces(
    12,
    [
      { start: 0, end: 3, scope: "keyword" },
      { start: 4, end: 10, scope: "string" },
    ],
    [
      { start: 2, end: 8, severity: 2 },
      { start: 6, end: 11, severity: 1 },
    ],
  );
  assert.deepEqual(pieces, [
    { start: 0, end: 2, scope: "keyword", severity: null },
    { start: 2, end: 3, scope: "keyword", severity: 2 },
    { start: 3, end: 4, scope: null, severity: 2 },
    { start: 4, end: 6, scope: "string", severity: 2 },
    { start: 6, end: 10, scope: "string", severity: 1 },
    { start: 10, end: 11, scope: null, severity: 1 },
    { start: 11, end: 12, scope: null, severity: null },
  ]);
});

test("displayDiagnostics widens a zero-width diagnostic to a whole grapheme of its line, and marks an empty line", () => {
  const bytes = (text) => new TextEncoder().encode(text);
  // `|` is where the diagnostic is.
  for (const [marked, expected] of [
    ["ab|\ncd", "b"],
    ["ab|", "b"],
    ["a|b", "a"],
    ["ab\n|cd", "c"], // a line's start: the character after, never the newline
    ["|ab", "a"],
    ["é|", "é"],
    ["x😀|", "😀"],
    ["cafe\u0301|", "e\u0301"],
    ["cafe|\u0301", "e\u0301"], // inside a grapheme
    ["👩‍👩‍👧|\n", "👩‍👩‍👧"],
    ["日\n本|語", "本"],
  ]) {
    const at = marked.indexOf("|");
    const text = marked.replace("|", "");
    const start = bytes(marked.slice(0, at)).length;
    const { ranges, marks } = displayDiagnostics(bytes(text), [{ start, end: start, severity: 2, message: "m" }]);
    assert.deepEqual(marks, [], marked);
    assert.equal(ranges.length, 1);
    assert.equal(new TextDecoder().decode(bytes(text).subarray(ranges[0].start, ranges[0].end)), expected, marked);
    assert.deepEqual([ranges[0].severity, ranges[0].message], [2, "m"]);
  }
  // An offset inside a character belongs to that character, not the one before it.
  // "a" is byte 0; the emoji occupies bytes 1–4, so byte 3 is inside it.
  assert.deepEqual(
    displayDiagnostics(bytes("a😀"), [{ start: 3, end: 3 }]).ranges.map((d) => [d.start, d.end]),
    [[1, 5]],
  );
  // A point already on the boundary is still the character before it.
  assert.deepEqual(
    displayDiagnostics(bytes("a😀"), [{ start: 1, end: 1 }]).ranges.map((d) => [d.start, d.end]),
    [[0, 1]],
  );
  // The only character, entered mid-way, is that character (the walk lands on the line start).
  assert.deepEqual(
    displayDiagnostics(bytes("😀"), [{ start: 2, end: 2 }]).ranges.map((d) => [d.start, d.end]),
    [[0, 4]],
  );
  // A continuation byte at offset 0 cannot walk before the buffer. It stays on its own line.
  const broken = new Uint8Array([0x80, 0x61, 0x0a, 0x62]);
  const painted = displayDiagnostics(broken, [{ start: 0, end: 0 }]).ranges;
  assert.equal(painted.length, 1);
  assert.ok(painted[0].start >= 0 && painted[0].end <= 2 && painted[0].end > painted[0].start, "stays on the first line");

  const at = (start, severity) => ({ start, end: start, severity });
  assert.deepEqual(displayDiagnostics(bytes(""), [at(0, 1)]), { ranges: [], marks: [{ at: 0, severity: 1 }] });
  assert.deepEqual(displayDiagnostics(bytes("a\n\nb\n"), [at(2, 3), at(2, 2), at(5, 1), at(99, 2)]), {
    ranges: [],
    marks: [{ at: 2, severity: 2 }, { at: 5, severity: 1 }],
  });
  // Widening can move a start ahead of its neighbour's; the pieces need order.
  assert.deepEqual(
    displayDiagnostics(bytes("👩‍👩‍👧x"), [{ start: 4, end: 7 }, { start: 18, end: 18 }]).ranges.map((d) => d.start),
    [0, 4],
  );
});

test("highlightRuns cuts text at its highlights, with the view's classes", () => {
  const spans = [{ start: 3, end: 8, scope: "string" }, { start: 5, end: 7, scope: "string.escape" }];
  assert.deepEqual(highlightRuns("é a\\n b", spans).map(({ text }) => text).join(""), "é a\\n b");
  assert.deepEqual(highlightRuns("é ab", [{ start: 3, end: 4, scope: "string.escape" }]), [
    { text: "é ", className: "" },
    { text: "a", className: "hl-string hl-string-escape" },
    { text: "b", className: "" },
  ]);
  assert.deepEqual(highlightRuns("é", [{ start: 1, end: 2, scope: "keyword" }]), [{ text: "é", className: "" }]);
  assert.deepEqual(highlightRuns("ab", []), [{ text: "ab", className: "" }]);
  assert.deepEqual(highlightRuns("", []), []);
});
