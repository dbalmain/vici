import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseDocHorizontal, parseDocumentation, placeDocBox } from "../src/completion-doc.js";

test("parseDocumentation handles absent, blank, plaintext, and unknown kinds", () => {
  assert.equal(parseDocumentation(undefined), null);
  assert.equal(parseDocumentation(null), null);
  assert.equal(parseDocumentation(""), null);
  assert.equal(parseDocumentation("   \n\t "), null);
  assert.equal(parseDocumentation({ kind: "plaintext", value: "  " }), null);
  assert.equal(parseDocumentation({ kind: "markdown", value: "\n\n" }), null);
  assert.equal(parseDocumentation({}), null);

  assert.deepEqual(parseDocumentation("Line one\r\n  indented\rline three"), {
    kind: "plaintext",
    value: "Line one\n  indented\nline three",
  });
  assert.deepEqual(parseDocumentation({ kind: "plaintext", value: "a\n  b" }), {
    kind: "plaintext",
    value: "a\n  b",
  });
  assert.deepEqual(parseDocumentation({ kind: "other", value: "fallback" }), {
    kind: "plaintext",
    value: "fallback",
  });
});

test("parseDocumentation parses markdown paragraphs, inline code, and fenced blocks as text", () => {
  const md = [
    "Keeps rows where `cond` is true.",
    "Second line with `` `template` `` and <b>raw</b>.",
    "",
    "```kk",
    "| group",
    "    by .user",
    "```",
    "",
    "Unclosed `tick stays literal.",
  ].join("\n");

  assert.deepEqual(parseDocumentation({ kind: "markdown", value: md }), {
    kind: "markdown",
    blocks: [
      {
        type: "paragraph",
        runs: [
          { type: "text", text: "Keeps rows where " },
          { type: "code", text: "cond" },
          { type: "text", text: " is true." },
          { type: "break" },
          { type: "text", text: "Second line with " },
          { type: "code", text: "`template`" },
          { type: "text", text: " and <b>raw</b>." },
        ],
      },
      { type: "code", text: "| group\n    by .user" },
      {
        type: "paragraph",
        runs: [{ type: "text", text: "Unclosed `tick stays literal." }],
      },
    ],
  });
});

test("parseDocumentation supports unclosed fences and tilde fences", () => {
  assert.deepEqual(
    parseDocumentation({ kind: "markdown", value: "~~~\n  keep  spaces\n~~~" }),
    { kind: "markdown", blocks: [{ type: "code", text: "  keep  spaces" }] },
  );
  assert.deepEqual(
    parseDocumentation({ kind: "markdown", value: "```\nstill code" }),
    { kind: "markdown", blocks: [{ type: "code", text: "still code" }] },
  );
});

function overlaps(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function assertInvariants(placed, docSize, menu, caret, viewport) {
  const box = {
    left: placed.left,
    top: placed.top,
    right: placed.left + docSize.width,
    bottom: placed.top + Math.min(docSize.height, placed.maxHeight),
  };
  const caretLine = { left: 0, right: viewport.width, top: caret.top, bottom: caret.bottom };
  assert.equal(overlaps(box, menu), false, `doc ${JSON.stringify(box)} covers menu ${JSON.stringify(menu)}`);
  assert.equal(overlaps(box, caretLine), false, `doc ${JSON.stringify(box)} covers caret line ${JSON.stringify(caretLine)}`);
  assert.ok(box.left >= 4 && box.right <= viewport.width - 4 + 0.01, `horizontal ${box.left}..${box.right} in ${viewport.width}`);
  assert.ok(box.top >= 4 && box.bottom <= viewport.height - 4 + 0.01, `vertical ${box.top}..${box.bottom} in ${viewport.height}`);
}

test("chooseDocHorizontal and placeDocBox put the box right, then left, then stacked", () => {
  // Wide viewport, menu on left -> right of menu.
  const wide = { width: 1280, height: 720 };
  const caretTop = { top: 60, bottom: 80 };
  const menuLeft = { left: 40, top: 82, right: 320, bottom: 260 };
  const hRight = chooseDocHorizontal({ menu: menuLeft, viewport: wide });
  assert.equal(hRight.side, "right");
  const pRight = placeDocBox({ side: hRight.side, menu: menuLeft, caret: caretTop, doc: { width: 300, height: 140 }, viewport: wide });
  assert.equal(pRight.placement, "right");
  assert.equal(pRight.left, 324);
  assert.equal(pRight.top, 82);
  assertInvariants(pRight, { width: 300, height: 140 }, menuLeft, caretTop, wide);

  // Wide viewport, menu near right edge -> left of menu.
  const menuRight = { left: 960, top: 82, right: 1260, bottom: 260 };
  const hLeft = chooseDocHorizontal({ menu: menuRight, viewport: wide });
  assert.equal(hLeft.side, "left");
  const pLeft = placeDocBox({ side: hLeft.side, menu: menuRight, caret: caretTop, doc: { width: 300, height: 140 }, viewport: wide });
  assert.equal(pLeft.placement, "left");
  assert.equal(pLeft.left, 656);
  assertInvariants(pLeft, { width: 300, height: 140 }, menuRight, caretTop, wide);

  // Wide viewport, menu above caret near bottom -> side-by-side doc never crosses caret's line.
  const caretLow = { top: 640, bottom: 660 };
  const menuAbove = { left: 40, top: 538, right: 320, bottom: 638 };
  const pAboveSide = placeDocBox({ side: "right", menu: menuAbove, caret: caretLow, doc: { width: 300, height: 220 }, viewport: wide });
  assertInvariants(pAboveSide, { width: 300, height: 220 }, menuAbove, caretLow, wide);

  // Narrow viewport (390px), menu below caret -> below menu.
  const narrow = { width: 390, height: 700 };
  const menuNarrow = { left: 10, top: 82, right: 360, bottom: 280 };
  const hNarrow = chooseDocHorizontal({ menu: menuNarrow, viewport: narrow });
  assert.equal(hNarrow.side, "stack");
  const pBelow = placeDocBox({ side: hNarrow.side, menu: menuNarrow, caret: caretTop, doc: { width: 350, height: 140 }, viewport: narrow });
  assert.equal(pBelow.placement, "below");
  assert.equal(pBelow.top, 284);
  assertInvariants(pBelow, { width: 350, height: 140 }, menuNarrow, caretTop, narrow);

  // Narrow viewport (390px), menu below caret but near bottom -> flips above caret (never covering caret's line).
  const caretMid = { top: 380, bottom: 400 };
  const menuLow = { left: 10, top: 402, right: 360, bottom: 640 };
  const pFlipAbove = placeDocBox({ side: "stack", menu: menuLow, caret: caretMid, doc: { width: 350, height: 140 }, viewport: narrow });
  assert.equal(pFlipAbove.placement, "above");
  assertInvariants(pFlipAbove, { width: 350, height: 140 }, menuLow, caretMid, narrow);

  // Narrow viewport (390px), menu above caret -> above menu.
  const menuAboveNarrow = { left: 10, top: 418, right: 360, bottom: 638 };
  const pAboveMenu = placeDocBox({ side: "stack", menu: menuAboveNarrow, caret: caretLow, doc: { width: 350, height: 140 }, viewport: narrow });
  assert.equal(pAboveMenu.placement, "above");
  assertInvariants(pAboveMenu, { width: 350, height: 140 }, menuAboveNarrow, caretLow, narrow);
});
