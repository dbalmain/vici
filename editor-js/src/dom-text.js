// Where the browser is in the text an editor has drawn: whether it types here,
// what it has selected, and which byte a point or a place in the DOM is.

const encoder = new TextEncoder();

/** Whether `view` has the keyboard, inside a shadow root too. */
export function isFocused(view) {
  // The root's, not the document's: inside a shadow root the document
  // reports the host as active.
  return view.getRootNode().activeElement === view;
}

export function nativeSelection(view) {
  return view.getRootNode().getSelection?.() ?? view.ownerDocument.getSelection();
}

/** The part of `view` its text shows in, without borders or scrollbars. */
export function clientRect(view) {
  const { left, top, right, bottom } = view.getBoundingClientRect();
  const x = left + view.clientLeft;
  const y = top + view.clientTop;
  // clientWidth and clientHeight round to integer pixels, so cap them at the
  // actual edge.
  return {
    left: x,
    top: y,
    right: Math.min(right, x + view.clientWidth),
    bottom: Math.min(bottom, y + view.clientHeight),
  };
}

/** The buffer byte at a place in the DOM; one outside the text is its start or end. */
export function byteAtDomPoint({ view, code, cursorEl, editor }, node, offset) {
  const before = view.ownerDocument.createRange();
  before.selectNodeContents(code);
  if (!code.contains(node)) {
    return before.comparePoint(node, offset) < 0 ? 0 : editor.buffer.length;
  }
  before.setEnd(node, offset);
  const { length } = encoder.encode(before.toString());
  // The space of a caret with nothing under it is drawn, but not in the text.
  const blank = cursorEl?.dataset.blank === undefined ? null : cursorEl.firstChild;
  return blank !== null && before.comparePoint(blank, 1) === 0 ? length - 1 : length;
}

/** The DOM place nearest a viewport point, or null when the browser cannot say. */
function domPointAt(view, x, y) {
  const doc = view.ownerDocument;
  const root = view.getRootNode();
  if (typeof doc.caretPositionFromPoint === "function") {
    const shadowRoots = root !== doc && root.host !== undefined ? [root] : [];
    const position = doc.caretPositionFromPoint(x, y, { shadowRoots });
    return position === null ? null : [position.offsetNode, position.offset];
  }
  const range = doc.caretRangeFromPoint?.(x, y) ?? null;
  return range === null ? null : [range.startContainer, range.startOffset];
}

/** The buffer byte nearest a viewport point, or null when the browser cannot say. */
export function byteAtPoint(editor, x, y) {
  const point = domPointAt(editor.view, x, y);
  if (point === null) return null;
  const [node, offset] = point;
  const { code } = editor;
  if (!code.contains(node) && node.getRootNode() !== code.getRootNode()) return null;
  return byteAtDomPoint(editor, node, offset);
}
