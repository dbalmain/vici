// A keyboard extension takes Escape for itself and blurs the page. This takes
// the focus back and gives the editor its Escape, for hosts that opt in.

import { extensionEscape } from "./host.js";
import { isFocused } from "./dom-text.js";

const lastPointerDown = new WeakMap();

/**
 * Watch `view` for such a blur and call `escape` for each. Returns a function
 * that releases the focus without its being taken for one.
 */
export function guardExtensionEscape(view, escape) {
  const doc = view.ownerDocument;
  let timer = null;
  let releasing = false;
  if (!lastPointerDown.has(doc)) {
    lastPointerDown.set(doc, -Infinity);
    doc.addEventListener("pointerdown", () => {
      lastPointerDown.set(doc, performance.now());
    }, true);
  }
  view.addEventListener("blur", (event) => {
    clearTimeout(timer);
    if (releasing) return;
    const extension = extensionEscape({
      relatedTarget: event.relatedTarget !== null,
      documentHasFocus: doc.hasFocus(),
      connected: view.isConnected,
      sincePointer: performance.now() - lastPointerDown.get(doc),
    });
    if (!extension) return;
    // Check the settled focus before taking it back, because the blur can
    // precede a cross-frame handoff.
    timer = setTimeout(() => {
      if (!view.isConnected || view.ownerDocument !== doc || !doc.hasFocus()) return;
      const active = doc.activeElement;
      if (active !== null && active !== doc.body) return;
      // The DOM selection and vici cursor can be at different positions.
      view.focus({ preventScroll: true });
      if (view.isConnected && doc.hasFocus() && isFocused(view)) escape();
    }, 0);
  });
  return () => {
    clearTimeout(timer);
    releasing = true;
    try {
      view.blur();
    } finally {
      releasing = false;
    }
  };
}
