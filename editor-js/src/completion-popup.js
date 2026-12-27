// The completion list on screen: its rows, and its place beside the caret.
//
// It lives outside `.vici-view`, so `contenteditable`, native copy and IME
// preedit stay untouched.

/** What to call each LSP `CompletionItemKind`, which counts from 1. */
const KINDS = [
  "text", "method", "fn", "ctor", "field", "var", "class", "iface", "mod", "prop", "unit", "val", "enum",
  "kw", "snip", "color", "file", "ref", "dir", "member", "const", "struct", "event", "op", "tparam",
];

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

export class CompletionPopup {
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
    host.append(element);
    this.element = element;
  }

  hide() {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.element.textContent = "";
    delete this.element.dataset.stale;
  }

  /** Draw `list`, which is open, at the caret. */
  draw(list, caret) {
    const { element } = this;
    element.replaceChildren(...list.items.map((item, index) => rowFor(item, index === list.selected)));
    delete element.dataset.stale;
    element.hidden = false;
    this.place(caret);
    element.children[list.selected]?.scrollIntoView({ block: "nearest" });
  }

  /** Fade the rows as they are, so that the list doesn't lose its scroll position. */
  markStale() {
    this.element.dataset.stale = "true";
    this.element.querySelector("[aria-selected=true]")?.setAttribute("aria-selected", "false");
  }

  /** Go below the caret, or above where there's no room. */
  place(caret) {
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

  remove() {
    this.element.remove();
  }
}
