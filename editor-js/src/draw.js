// Drawing a run of text: its highlighting, underlines, selection and caret.

import { sliceToByte, decorationPieces, diagClass, displayDiagnostics, pieceTexts, scopeClass } from "./host.js";

const encoder = new TextEncoder();

/**
 * Vi's block cursor covers the character `under` it, or a space that isn't in
 * the text when that is empty.
 */
export function blockCaret(under) {
  const node = document.createElement("span");
  node.className = "vici-cursor";
  node.textContent = under || " ";
  if (!under) node.dataset.blank = "";
  return node;
}

/** Plain's caret sits between characters and takes no room. */
export function insertionCaret() {
  const node = document.createElement("span");
  node.className = "vici-insertion-caret";
  const stroke = node.appendChild(document.createElement("span"));
  stroke.className = "vici-insertion-stroke";
  return node;
}

/** Append `text`, with its line endings in elements of their own when `selected`, to be painted. */
function appendText(into, text, selected) {
  if (!selected) {
    into.append(document.createTextNode(text));
    return;
  }
  for (const part of text.split(/(\r?\n)/)) {
    if (part.endsWith("\n")) {
      const lineBreak = document.createElement("span");
      lineBreak.className = "vici-selection-break";
      lineBreak.textContent = part;
      into.append(lineBreak);
    } else if (part) {
      into.append(document.createTextNode(part));
    }
  }
}

/**
 * Append `text`, and the caret at byte `cursor` unless that is null.
 * @param {Node & ParentNode} into
 * @param {string} text
 * @param {object} how
 * @param {number|null} how.cursor
 * @param {boolean} [how.selected]
 * @param {boolean} how.covers whether the caret covers a character, as vi's does
 * @param {(under: string) => HTMLElement} how.caret
 */
export function drawText(into, text, { cursor, selected, covers, caret }) {
  if (cursor === null) {
    appendText(into, text, selected);
    return;
  }
  const before = sliceToByte(text, cursor);
  const rest = text.slice(before.length);
  if (before) appendText(into, before, selected);
  if (!covers) {
    into.append(caret(""));
    if (rest) appendText(into, rest, selected);
    return;
  }
  // At end of text, and on an empty line, there is no character to cover --
  // draw a space, so the block still has something to be.
  const atBreak = rest === "" || rest.startsWith("\n");
  const under = atBreak ? "" : [...rest][0];
  into.append(caret(under));
  // The block already fills the cell a selected line ending would paint.
  const lineEnd = rest.startsWith("\n") ? "\n" : "";
  if (lineEnd) into.append(document.createTextNode(lineEnd));
  const after = rest.slice(atBreak ? lineEnd.length : under.length);
  if (after) appendText(into, after, selected);
}

/**
 * `text` cut wherever its look changes, with the marks an empty line's
 * diagnostics get between pieces. Null when it is all drawn alike.
 */
function piecesOf(text, bytes, { spans, diagnostics, selection }) {
  const { ranges, marks } = displayDiagnostics(bytes, diagnostics);
  let pieces = decorationPieces(bytes.length, spans, ranges);
  if (selection !== null && pieces?.some(({ end }) =>
    !Number.isInteger(end) || (bytes[end] & 0xc0) === 0x80)) {
    // A stale decoration cannot stop a valid selection from drawing.
    pieces = null;
  }
  if (pieces === null) {
    if (marks.length === 0 && selection === null) return null;
    pieces = bytes.length > 0 ? [{ start: 0, end: bytes.length, scope: null, severity: null }] : [];
  }
  // Empty-line markers and selection endpoints both sit between pieces.
  for (const at of [...marks.map(({ at }) => at), ...(selection ?? [])]) {
    const i = pieces.findIndex((piece) => piece.start < at && at < piece.end);
    if (i >= 0) pieces.splice(i, 1, { ...pieces[i], end: at }, { ...pieces[i], start: at });
  }
  const texts = pieceTexts(text, bytes, pieces);
  if (texts === null) return null;
  return { pieces: pieces.map((piece, i) => ({ ...piece, text: texts[i] })), marks };
}

/**
 * `text` with highlight spans, diagnostics and the selection merged in one
 * pass, or null when it needs none of them. `editor` draws the text itself.
 * @param {import('./editor.js').VimEditor} editor
 * @param {string} text
 * @param {{ cursor: number|null, selection: [number, number]|null, spans: object[], diagnostics: object[], covers: boolean }} what
 */
export function decorated(editor, text, { cursor, selection, spans, diagnostics, covers }) {
  if (selection === null && spans.length === 0 && diagnostics.length === 0) return null;
  const bytes = encoder.encode(text);
  const cut = piecesOf(text, bytes, { spans, diagnostics, selection });
  if (cut === null) return null;
  const frag = document.createDocumentFragment();
  const markAt = new Map(cut.marks.map(({ at, severity }) => /** @type {const} */ ([at, severity])));
  // Vi's block cursor takes the marker's cell. Plain's zero-width caret
  // sits in front, leaving the marker visible.
  const drawMark = (at) => {
    if (!markAt.has(at)) return false;
    const mark = document.createElement("span");
    mark.className = `vici-diag-mark ${diagClass(markAt.get(at))}`;
    if (cursor === at) (covers ? mark : frag).append(editor.caret(""));
    frag.append(mark);
    return cursor === at;
  };
  for (const { start, end, scope, severity, text: part } of cut.pieces) {
    const caretDrawn = drawMark(start);
    // An EOF cursor (`cursor === bytes.length` === the last piece's end)
    // is drawn after the loop, outside the final decorated span (review
    // Finding 2.1.4); every other cursor belongs to exactly one piece.
    const here = cursor !== null && cursor >= start && cursor < end && !caretDrawn;
    const selected = selection !== null && start >= selection[0] && end <= selection[1];
    const cls = [scopeClass(scope), severity === null ? "" : diagClass(severity),
      selected ? "vici-selection" : ""].filter(Boolean).join(" ");
    let target = /** @type {DocumentFragment|HTMLElement} */ (frag);
    if (cls) {
      const span = document.createElement("span");
      span.className = cls;
      frag.append(span);
      target = span;
    }
    editor.drawText(target, part, here ? cursor - start : null, selected);
  }
  if (!drawMark(bytes.length) && cursor === bytes.length) frag.append(editor.caret(""));
  return frag;
}
