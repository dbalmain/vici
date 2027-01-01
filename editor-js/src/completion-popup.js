// The completion list on screen: its rows, its place beside the caret, and the
// documentation box for the selected item.
//
// Both elements live outside `.vici-view`, so `contenteditable`, native copy
// and IME preedit stay untouched.

import { chooseDocHorizontal, parseDocumentation, placeDocBox } from "./completion-doc.js";

/** What to call each LSP `CompletionItemKind`, which counts from 1. */
const KINDS = [
  "text", "method", "fn", "ctor", "field", "var", "class", "iface", "mod", "prop", "unit", "val", "enum",
  "kw", "snip", "color", "file", "ref", "dir", "member", "const", "struct", "event", "op", "tparam",
];

let nextDocId = 0;

function part(name, text) {
  const span = document.createElement("span");
  span.className = `vici-completion-${name}`;
  span.textContent = text;
  return span;
}

function rowFor(item, selected) {
  const row = document.createElement("div");
  row.className = "vici-completion-item";
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", String(selected));
  row.append(part("label", item.label ?? ""));
  const kind = typeof item.kind === "number" ? KINDS[item.kind - 1] : item.kind;
  if (kind) row.append(part("kind", String(kind)));
  if (item.detail) row.append(part("detail", item.detail));
  return row;
}

/**
 * Draw parsed documentation into `box` using text nodes only (never HTML).
 * @param {HTMLElement} box
 * @param {import('./completion-doc.js').ParsedDoc} parsed
 */
function renderDoc(box, parsed) {
  if (parsed.kind === "plaintext") {
    const plain = document.createElement("div");
    plain.className = "vici-completion-doc-plain";
    plain.textContent = parsed.value;
    box.replaceChildren(plain);
    return;
  }
  const nodes = parsed.blocks.map((block) => {
    if (block.type === "code") {
      const pre = document.createElement("pre");
      pre.className = "vici-completion-doc-code";
      const code = document.createElement("code");
      code.textContent = block.text;
      pre.append(code);
      return pre;
    }
    const p = document.createElement("p");
    p.className = "vici-completion-doc-p";
    for (const run of block.runs) {
      if (run.type === "break") p.append(document.createElement("br"));
      else if (run.type === "code") {
        const code = document.createElement("code");
        code.textContent = run.text;
        p.append(code);
      } else {
        p.append(document.createTextNode(run.text));
      }
    }
    return p;
  });
  box.replaceChildren(...nodes);
}

export class CompletionPopup {
  /** @type {readonly any[]|null} */
  #drawnItems = null;

  /** `onPress` is told the index of an item pressed, or null for the space around them. */
  constructor(host, onPress) {
    const element = document.createElement("div");
    element.className = "vici-completion";
    element.setAttribute("role", "listbox");
    element.hidden = true;
    element.addEventListener("mousedown", (event) => {
      const row = /** @type {Element} */ (event.target).closest(".vici-completion-item");
      // The view keeps the focus, so pressing an item never blurs it.
      if (row !== null) event.preventDefault();
      onPress(row === null ? null : [...element.children].indexOf(row));
    });

    const docElement = document.createElement("div");
    docElement.className = "vici-completion-doc";
    docElement.id = `vici-completion-doc-${++nextDocId}`;
    docElement.hidden = true;
    // Pressing the box never blurs the editor, closes the menu or accepts an item.
    docElement.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });

    host.append(element, docElement);
    this.element = element;
    this.docElement = docElement;
  }

  hide() {
    this.#drawnItems = null;
    if (!this.element.hidden) {
      this.element.hidden = true;
      this.element.textContent = "";
      delete this.element.dataset.stale;
    }
    this.#hideDoc();
  }

  #hideDoc() {
    if (this.docElement.hidden) return;
    this.docElement.hidden = true;
    this.docElement.textContent = "";
    delete this.docElement.dataset.stale;
  }

  /** Draw `list`, which is open, at the caret. */
  draw(list, caret) {
    const { element, docElement } = this;
    const sameItems = !element.hidden && this.#drawnItems === list.items;
    delete element.dataset.stale;
    if (sameItems) {
      for (let i = 0; i < element.children.length; i++) {
        const row = element.children[i];
        row.setAttribute("aria-selected", String(i === list.selected));
        row.removeAttribute("aria-describedby");
      }
    } else {
      element.replaceChildren(...list.items.map((item, index) => rowFor(item, index === list.selected)));
      this.#drawnItems = list.items;
      element.hidden = false;
      this.#placeMenu(caret);
    }
    const selectedRow = element.children[list.selected];
    selectedRow?.scrollIntoView({ block: "nearest" });

    const item = list.selected >= 0 ? list.items[list.selected] : null;
    const parsed = parseDocumentation(item?.documentation);
    if (parsed === null) {
      this.#hideDoc();
    } else {
      renderDoc(docElement, parsed);
      delete docElement.dataset.stale;
      docElement.hidden = false;
      docElement.scrollTop = 0;
      selectedRow?.setAttribute("aria-describedby", docElement.id);
      this.#placeDoc(caret);
    }
  }

  /** Fade the rows and box as they are, so that the list doesn't lose its scroll position. */
  markStale() {
    this.element.dataset.stale = "true";
    const selected = this.element.querySelector("[aria-selected=true]");
    if (selected) {
      selected.setAttribute("aria-selected", "false");
      selected.removeAttribute("aria-describedby");
    }
    if (!this.docElement.hidden) this.docElement.dataset.stale = "true";
  }

  /** Place the menu at the caret, and the documentation box beside it. */
  place(caret) {
    this.#placeMenu(caret);
    if (!this.docElement.hidden) this.#placeDoc(caret);
  }

  /** Go below the caret, or above where there's no room. */
  #placeMenu(caret) {
    if (!caret) return;
    const { element } = this;
    const at = caret.getBoundingClientRect();
    // `clientWidth` leaves out a classic page scrollbar. `100vw` and `innerWidth` count it,
    // and moving `left` cannot pull a popup back once it is already at the 4px margin.
    const { clientWidth, clientHeight } = document.documentElement;
    const height = window.innerHeight || clientHeight;
    const cap = Math.max(0, (clientWidth || window.innerWidth) - 8);
    element.style.maxWidth = `min(28rem, ${cap}px)`;
    element.style.minWidth = `min(12rem, ${cap}px)`;
    const { offsetWidth, offsetHeight } = element;
    element.style.left = `${Math.max(4, Math.min(at.left, 4 + cap - Math.min(offsetWidth, cap)))}px`;
    const below = at.bottom + 2;
    const above = at.top - offsetHeight - 2;
    element.style.top = `${below + offsetHeight > height - 8 && above > 4 ? above : below}px`;
  }

  /** Place the documentation box beside the menu, or stacked on narrow screens. */
  #placeDoc(caret) {
    if (!caret || this.docElement.hidden) return;
    const { element, docElement } = this;
    const menu = element.getBoundingClientRect();
    const at = caret.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const viewport = {
      width: clientWidth || window.innerWidth,
      height: window.innerHeight || clientHeight,
    };
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const { side, maxWidth } = chooseDocHorizontal({
      menu,
      viewport,
      minSideWidth: 12.5 * rem,
      maxSideWidth: 22 * rem,
      maxStackWidth: 28 * rem,
    });
    docElement.style.maxWidth = `${maxWidth}px`;
    docElement.style.maxHeight = "";
    const doc = { width: docElement.offsetWidth, height: docElement.offsetHeight };
    const placed = placeDocBox({
      side,
      menu,
      caret: at,
      doc,
      viewport,
      maxHeight: 18 * rem,
    });
    docElement.style.left = `${placed.left}px`;
    docElement.style.top = `${placed.top}px`;
    docElement.style.maxHeight = `${placed.maxHeight}px`;
  }

  remove() {
    this.element.remove();
    this.docElement.remove();
  }
}
