// Opt-in completion popup, diagnostics rendering, and LSP wiring for `VimEditor`.
//
// Editors that do not import this module never load it and pay nothing.
// Everything attaches through `VimEditor`'s public extension hooks (`addHook`,
// `setSpans`, `setDiagnostics`) and places its DOM chrome outside `.vici-view`
// so `contenteditable`, native copy, and IME preedit stay untouched.

import { isEscape, sliceToByte } from "./host.js";
import {
  byteOffsetToPosition,
  rangeToByteSpan,
  textEditsToByteEdits,
  decodeSemanticTokens,
  diagnosticsToByteSpans,
  DEFAULT_SEMANTIC_SCOPES,
} from "./lsp-client.js";

const DEFAULT_WORD_PATTERN = /[A-Za-z0-9_@$]+$/;
const DEFAULT_TRIGGER_CHARS = [".", ":"];

const COMPLETION_KINDS = new Map([
  [1, "text"],
  [2, "method"],
  [3, "fn"],
  [4, "ctor"],
  [5, "field"],
  [6, "var"],
  [7, "class"],
  [8, "iface"],
  [9, "mod"],
  [10, "prop"],
  [11, "unit"],
  [12, "val"],
  [13, "enum"],
  [14, "kw"],
  [15, "snip"],
  [16, "color"],
  [17, "file"],
  [18, "ref"],
  [19, "dir"],
  [20, "member"],
  [21, "const"],
  [22, "struct"],
  [23, "event"],
  [24, "op"],
  [25, "tparam"],
]);

const SEVERITY_META = new Map([
  [1, { cls: "vici-diag-error", label: "error" }],
  [2, { cls: "vici-diag-warning", label: "warning" }],
  [3, { cls: "vici-diag-info", label: "info" }],
  [4, { cls: "vici-diag-hint", label: "hint" }],
]);

/** Extract the text on the cursor's current line up to the cursor byte offset. */
function linePrefixAtCursor(editor) {
  const buf = editor.editor.buffer;
  const cursor = editor.cursor;
  const row = buf.rowOf(cursor);
  const rowStart = buf.rowStart(row);
  const rowEnd = buf.rowContentEnd(row);
  const line = buf.textIn(rowStart, rowEnd);
  return sliceToByte(line, Math.max(0, cursor - rowStart));
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
let segmenter = null;

const utf8Length = (text) => encoder.encode(text).length;

/** Shift inserted-byte ranges across one edit, dropping what it removed. */
function shiftInserted(ranges, startByte, oldEndByte, newEndByte) {
  const delta = newEndByte - oldEndByte;
  const next = [];
  for (const [start, end] of ranges) {
    if (end <= startByte) next.push([start, end]);
    else if (start >= oldEndByte) next.push([start + delta, end + delta]);
    else {
      if (start < startByte) next.push([start, startByte]);
      if (end > oldEndByte) next.push([newEndByte, end + delta]);
    }
  }
  return next;
}

/** Add `[start, end)` to sorted, non-overlapping ranges, merging neighbours. */
function addInserted(ranges, start, end) {
  const next = [];
  let lo = start;
  let hi = end;
  let placed = false;
  for (const [s, e] of ranges) {
    if (e < lo) next.push([s, e]);
    else if (s > hi) {
      if (!placed) {
        next.push([lo, hi]);
        placed = true;
      }
      next.push([s, e]);
    } else {
      lo = Math.min(lo, s);
      hi = Math.max(hi, e);
    }
  }
  if (!placed) next.push([lo, hi]);
  return next;
}

function coversRanges(ranges, start, end) {
  if (end <= start) return false;
  let at = start;
  for (const [s, e] of ranges) {
    if (e <= at) continue;
    if (s > at) return false;
    at = e;
    if (at >= end) return true;
  }
  return false;
}

function overlapsRanges(ranges, start, end) {
  if (end <= start) return false;
  for (const [s, e] of ranges) {
    if (e <= start) continue;
    return s < end;
  }
  return false;
}

/** The grapheme that ends at byte `at`, or null at a row boundary. */
function graphemeEndingAt(buf, at) {
  if (at <= 0) return null;
  const rowStart = buf.rowStart(buf.rowOf(at - 1));
  if (at <= rowStart) return null;
  // A grapheme ending on an ASCII byte is that byte: a combining mark is
  // non-ASCII and would be the last byte if it belonged to this grapheme.
  if ((buf.byteAt(at - 1) & 0x80) === 0) return { start: at - 1, end: at };
  const line = buf.textIn(rowStart, at);
  const index = decoder.decode(encoder.encode(line)).length;
  if (index <= 0) return null;
  segmenter ??= new Intl.Segmenter();
  const grapheme = segmenter.segment(line).containing(index - 1);
  if (!grapheme) return null;
  const start = rowStart + encoder.encode(line.slice(0, grapheme.index)).length;
  const end = start + encoder.encode(grapheme.segment).length;
  if (end !== at) return null;
  return { start, end };
}

/**
 * How far `<BS>` may walk back from `cursor` and still delete only graphemes
 * `typed` covers entirely. Stops at `keptEnd`, except one grapheme that
 * starts inside the kept prefix when that whole grapheme was typed: `<BS>`
 * takes it and the caller types the overshoot back.
 */
function backspaceLimit(buf, cursor, keptEnd, typed) {
  let at = cursor;
  while (at > keptEnd) {
    const grapheme = graphemeEndingAt(buf, at);
    if (!grapheme || !coversRanges(typed, grapheme.start, grapheme.end)) break;
    at = grapheme.start;
    if (at < keptEnd) break;
  }
  return at;
}

/** The code points `a` and `b` both start with. */
function commonPrefix(a, b) {
  let end = 0;
  for (const ch of a) {
    if (!b.startsWith(ch, end)) break;
    end += ch.length;
  }
  return a.slice(0, end);
}

/**
 * Attach an insert-mode completion popup to a `VimEditor`.
 *
 * Keyboard convention (insert mode):
 *   * Typing a word prefix or trigger character requests completions (debounced).
 *     An auto-opened popup selects nothing (`selectedIndex === -1`, Vim's
 *     `completeopt=noselect`): until the user navigates, `<CR>` inserts a
 *     newline instead of accepting item 0 and swallowing the line break
 *     (review Finding 3.3).
 *   * `<C-n>` / `<C-p>` open completions immediately (selecting first / last),
 *     or step through items when the popup is already open.
 *   * `<Tab>` triggers completions when after a non-whitespace character and
 *     accepts when the popup is open (otherwise inserts a literal tab; a
 *     Tab-triggered request that finds nothing also falls back to a
 *     literal tab, Finding 3.4).
 *   * `<CR>` accepts the selected item; `<Tab>` / `<C-y>` accept the
 *     selected item, or the first item when nothing is selected.
 *   * `<Esc>`, `<C-[>` and `<C-c>` dismiss the popup and go on to vici, which
 *     leaves insert mode, as in Vim.
 *   * `<C-e>` dismisses the popup, or the request about to open one, without
 *     leaving insert mode. It stays closed until the next edit.
 *   * While an answer for the current buffer is awaited, `<Tab>` / `<C-y>` ask
 *     for it at once and accept its first item when it lands. Any other input
 *     takes that back. A second `<Tab>` is a literal tab; a second `<C-y>`
 *     cancels the wait and types nothing.
 *   * With `filter: false` the open list stays up, marked stale, until the
 *     server has answered for the new text. A stale item is never accepted.
 *
 * @param {import('./editor.js').VimEditor} editor
 * @param {object} options
 * @param {(ctx: { text: string, cursor: number, position: { line: number, character: number }, prefix: string, triggerKind: number, triggerCharacter: string|null }) => Promise<any>|any} options.complete
 * @param {string[]} [options.triggerCharacters]
 * @param {number} [options.debounceMs=80]
 * @param {number} [options.minPrefix=1] Word-prefix length that opens the popup while
 *   typing. Typing never opens it at an empty prefix, so 0 acts like 1 there; trigger
 *   characters and an explicit open still work at an empty prefix.
 * @param {RegExp} [options.wordPattern]
 * @param {boolean} [options.filter=true]
 */
export function attachCompletion(editor, options) {
  if (typeof options?.complete !== "function") {
    throw new TypeError("attachCompletion requires an options.complete function");
  }
  const triggerCharacters = new Set(options.triggerCharacters ?? DEFAULT_TRIGGER_CHARS);
  const debounceMs = options.debounceMs ?? 80;
  const minPrefix = options.minPrefix ?? 1;
  const wordPattern = options.wordPattern ?? DEFAULT_WORD_PATTERN;
  const filterItems = options.filter ?? true;

  const popupEl = document.createElement("div");
  popupEl.className = "vici-completion";
  popupEl.setAttribute("role", "listbox");
  popupEl.hidden = true;
  editor.host.append(popupEl);

  let items = [];
  let selectedIndex = -1;
  let open = false;
  let stale = false;
  let requestId = 0;
  let timer = null;
  let pendingRequest = null;
  let accepting = false;
  /** The buffer and caret the list was last requested for; it holds for no others. */
  let asked = { text: "", cursor: 0 };
  /**
   * Indexes into the open insert group's changes that this popup applied
   * without keys. Their bytes must not later count as typed: `.` will not
   * recreate them, so a backspace for them would delete something else.
   */
  let quietSession = null;
  let quietIndexes = new Set();

  function syncQuietSession() {
    const keys = editor.editor.changeKeys;
    if (keys === quietSession) return;
    quietSession = keys;
    quietIndexes = new Set();
  }

  /**
   * Byte ranges this insert session inserted and still has. The open undo
   * group is that session; a change applied without keys is left out.
   */
  function sessionTypedRanges() {
    syncQuietSession();
    const open = editor.editor.doc?.open;
    if (!open || open.length === 0) return [];
    let ranges = [];
    for (let i = 0; i < open.length; i += 1) {
      const { startByte, oldEndByte, newEndByte } = open[i].edit;
      ranges = shiftInserted(ranges, startByte, oldEndByte, newEndByte);
      if (!quietIndexes.has(i) && newEndByte > startByte) ranges = addInserted(ranges, startByte, newEndByte);
    }
    return ranges;
  }

  /** Replace without recording keys, and remember the inserted bytes as not typed. */
  function quietReplace(from, to, text, placeAfter) {
    const open = editor.editor.doc?.open;
    const before = open?.length ?? 0;
    try {
      if (placeAfter) editor.replaceRange(from, to, text);
      else editor.applyEdits([{ from, to, text }], { joinInsert: true });
    } catch (error) {
      if (error?.name !== "EditError") throw error;
      return false;
    }
    if (open) {
      syncQuietSession();
      for (let i = before; i < open.length; i += 1) quietIndexes.add(i);
    }
    return true;
  }

  function prefixInfo() {
    const before = linePrefixAtCursor(editor);
    const match = wordPattern.exec(before);
    const prefix = match ? match[0] : "";
    // By code point, not code unit: an astral trigger character must match
    // whole, not as its trailing low surrogate (review Finding 2.1.3).
    const lastChar = before.length > 0 ? ([...before].at(-1) ?? "") : "";
    return { before, prefix, lastChar };
  }

  function close() {
    clearTimeout(timer);
    timer = null;
    requestId += 1;
    pendingRequest = null;
    stale = false;
    delete popupEl.dataset.stale;
    if (!open && items.length === 0) return;
    open = false;
    items = [];
    selectedIndex = -1;
    popupEl.hidden = true;
    popupEl.textContent = "";
  }

  function markStale() {
    if (!open) return;
    stale = true;
    selectedIndex = -1;
    popupEl.dataset.stale = "true";
    for (const row of popupEl.children) {
      if (row.getAttribute("aria-selected") === "true") {
        row.setAttribute("aria-selected", "false");
      }
    }
  }

  function hasCurrentPending() {
    return (
      pendingRequest !== null &&
      pendingRequest.text === editor.text() &&
      pendingRequest.cursor === editor.cursor
    );
  }

  /** Anything but the awaited answer takes back a Tab or <C-y> still waiting for it. */
  function cancelDeferred() {
    if (pendingRequest === null) return;
    pendingRequest.acceptOnArrive = false;
    pendingRequest.tabFallback = false;
  }

  /** Synchronously drop open items that no longer match the buffer (Findings 2.2.3, 2.4). */
  function refilterOpenItems(willRequest) {
    const { prefix, lastChar } = prefixInfo();
    if (!filterItems) {
      // With server-side filtering (`filter: false`), keep the popup visible
      // but marked stale while the fresh request is pending so typing does not
      // flicker the popup closed on every keystroke. Stale items can never be
      // committed.
      if (willRequest) markStale();
      else close();
      return;
    }
    if (
      prefix.length === 0 ||
      prefix.length < minPrefix ||
      (lastChar && triggerCharacters.has(lastChar))
    ) {
      close();
      return;
    }
    const needle = prefix.toLowerCase();
    const kept = items.filter((item) => {
      if (item.textEdit) return false;
      return (item.filterText ?? item.label ?? "").toLowerCase().startsWith(needle);
    });
    if (kept.length === 0) {
      close();
      return;
    }
    items = kept;
    // Reset to noselect immediately on narrowing so typing behaves the same
    // before and after the debounced request resolves (Finding 2.4).
    selectedIndex = -1;
    renderPopup();
  }

  function positionPopup() {
    if (!open || !editor.cursorEl) return;
    const rect = editor.cursorEl.getBoundingClientRect();
    // `clientWidth` excludes a classic page scrollbar. `100vw` and `innerWidth` include it,
    // and moving `left` cannot pull a popup back once it is already at the 4px margin.
    const vw = document.documentElement.clientWidth || window.innerWidth || 800;
    const vh = window.innerHeight || document.documentElement.clientHeight || 600;
    const cap = Math.max(0, vw - 8);
    popupEl.style.maxWidth = `min(28rem, ${cap}px)`;
    popupEl.style.minWidth = `min(12rem, ${cap}px)`;
    const width = Math.min(popupEl.offsetWidth, cap);
    popupEl.style.left = `${Math.max(4, Math.min(rect.left, vw - width - 4))}px`;
    const belowTop = rect.bottom + 2;
    const popupHeight = popupEl.offsetHeight || 160;
    if (belowTop + popupHeight > vh - 8 && rect.top - popupHeight - 2 > 4) {
      popupEl.style.top = `${rect.top - popupHeight - 2}px`;
    } else {
      popupEl.style.top = `${belowTop}px`;
    }
  }

  function renderPopup() {
    if (!open || items.length === 0) {
      popupEl.hidden = true;
      popupEl.textContent = "";
      return;
    }
    popupEl.textContent = "";
    const frag = document.createDocumentFragment();
    items.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "vici-completion-item";
      row.setAttribute("role", "option");
      const active = index === selectedIndex;
      row.setAttribute("aria-selected", String(active));

      const label = document.createElement("span");
      label.className = "vici-completion-label";
      label.textContent = item.label ?? "";
      row.append(label);

      const kindLabel = typeof item.kind === "number" ? COMPLETION_KINDS.get(item.kind) : item.kind;
      if (kindLabel) {
        const kind = document.createElement("span");
        kind.className = "vici-completion-kind";
        kind.textContent = String(kindLabel);
        row.append(kind);
      }

      if (item.detail) {
        const detail = document.createElement("span");
        detail.className = "vici-completion-detail";
        detail.textContent = item.detail;
        row.append(detail);
      }

      row.addEventListener("mousedown", (event) => {
        // Keep focus inside `.vici-view` so clicking an item never fires a blur.
        event.preventDefault();
        if (stale) return;
        selectedIndex = index;
        accept();
      });
      frag.append(row);
    });
    popupEl.append(frag);
    popupEl.hidden = false;
    positionPopup();
    popupEl.children[selectedIndex]?.scrollIntoView?.({ block: "nearest" });
  }

  function select(delta) {
    if (!open || stale || items.length === 0) return;
    // From the no-selection state, forward selects the first item and
    // backward the last (Finding 3.3); otherwise step with wraparound.
    selectedIndex =
      selectedIndex < 0
        ? delta > 0
          ? 0
          : items.length - 1
        : (selectedIndex + delta + items.length) % items.length;
    renderPopup();
  }

  function accept() {
    if (!open || stale || items.length === 0) return false;
    // No explicit selection means item 0 for Tab/C-y/click/programmatic
    // accepts; <CR> never reaches here in that state (see onKey).
    const item = items[selectedIndex >= 0 ? selectedIndex : 0];
    if (!item) return false;
    const text = editor.text();
    const cursor = editor.cursor;

    let startByte;
    let endByte;
    let newText;
    if (item.textEdit?.range) {
      ({ start: startByte, end: endByte } = rangeToByteSpan(text, item.textEdit.range));
      newText = item.textEdit.newText ?? "";
    } else {
      const { prefix } = prefixInfo();
      const prefixBytes = utf8Length(prefix);
      startByte = Math.max(0, cursor - prefixBytes);
      endByte = cursor;
      newText = item.insertText ?? item.label ?? "";
    }

    close();
    if (editor.mode !== "insert") return false;

    accepting = true;
    try {
      // One batch: a single onChange / didChange / highlight refresh for
      // the whole acceptance, however it is applied (review Finding 3.5).
      editor.batch(() => {
        const buf = editor.editor.buffer;
        const rowStart = buf.rowStart(buf.rowOf(cursor));
        const existing = buf.textIn(startByte, endByte);
        // What is already there and stays: usually the whole prefix.
        const kept = commonPrefix(existing, newText);
        const keptEnd = startByte + utf8Length(kept);
        if (endByte === cursor && keptEnd >= rowStart) {
          // <BS> only for graphemes this insert session typed and still has,
          // so `.` on another line cannot delete more than those keys would.
          // A suffix already in the buffer, and a grapheme the session did
          // not type, is replaced without keys (Finding 2.6, B8).
          const typed = sessionTypedRanges();
          const limit = backspaceLimit(buf, cursor, keptEnd, typed);
          const sessionHas = limit < cursor || overlapsRanges(typed, startByte, endByte);
          if (!sessionHas && keptEnd < cursor) {
            quietReplace(startByte, endByte, newText, true);
          } else if (limit > keptEnd && !quietReplace(keptEnd, limit, "", false)) {
            quietReplace(startByte, endByte, newText, true);
          } else {
            let at = editor.cursor;
            while (at > keptEnd) {
              editor.dispatch("<BS>", { autoIndent: false });
              if (editor.cursor >= at) break;
              at = editor.cursor;
            }
            // <BS> takes a whole grapheme, which can begin before the range or
            // inside the kept text (`e` before a combining accent): put back
            // what it took too much of. Only reached when that grapheme was
            // typed, so the repair is itself a typed key.
            const overshot = at < keptEnd ? sliceToByte(text, keptEnd).slice(sliceToByte(text, at).length) : "";
            const tail = overshot + newText.slice(kept.length);
            if (tail) editor.commitText(tail);
          }
        } else {
          // Arbitrary ranges (multi-line, reaching past the cursor or ending
          // before it) replace atomically; relative <Right>/<BS> replay
          // cannot reach them across lines and corrupts the buffer and
          // dot-repeat (review Findings 2.2.4, 3.1).
          quietReplace(startByte, endByte, newText, true);
        }
      });
    } finally {
      accepting = false;
    }
    editor.render();
    // If the accepted completion ends in a trigger character (e.g. `stream:`),
    // request completions again as if that character had just been typed.
    const acceptedLast = newText.length > 0 ? ([...newText].at(-1) ?? "") : "";
    if (
      editor.mode === "insert" &&
      acceptedLast &&
      triggerCharacters.has(acceptedLast) &&
      prefixInfo().lastChar === acceptedLast
    ) {
      request({ triggerKind: 2, triggerCharacter: acceptedLast });
    }
    return true;
  }

  function request({
    triggerKind = 1,
    triggerCharacter = null,
    selectLast = false,
    selectFirst = false,
    immediate = false,
    tabFallback = false,
  } = {}) {
    clearTimeout(timer);
    timer = null;
    const id = ++requestId;
    asked = { text: editor.text(), cursor: editor.cursor };
    const req = {
      id,
      ...asked,
      sent: false,
      acceptOnArrive: false,
      selectFirst,
      selectLast,
      /** Steps taken with Up/Down while this answer was still out. Replayed from nothing-selected. */
      nav: [],
      tabFallback,
      sendNow() {
        if (req.sent || req.id !== requestId) return;
        req.sent = true;
        clearTimeout(timer);
        timer = null;
        run();
      },
    };
    pendingRequest = req;
    const run = async () => {
      const { text, cursor } = req;
      const current = () => editor.mode === "insert" && editor.text() === text && editor.cursor === cursor;
      if (id !== requestId) return;
      // Closed, not merely dropped: with no answer to come, a stale list
      // would stay on screen for good.
      if (!current()) return close();
      const position = byteOffsetToPosition(text, cursor);
      const { prefix } = prefixInfo();
      let raw;
      try {
        raw = await options.complete({ text, cursor, position, prefix, triggerKind, triggerCharacter });
      } catch {
        if (id === requestId) {
          const canFallBack = req.tabFallback && current();
          close();
          if (canFallBack) {
            editor.dispatch("<Tab>", { autoIndent: false });
            editor.render();
          }
        }
        return;
      }
      if (id !== requestId) return;
      if (!current()) return close();
      pendingRequest = null;
      let list = Array.isArray(raw) ? raw : (raw?.items ?? []);
      if (filterItems && prefix.length > 0) {
        const needle = prefix.toLowerCase();
        list = list.filter((item) => {
          if (item.textEdit) return true;
          const hay = (item.filterText ?? item.label ?? "").toLowerCase();
          return hay.startsWith(needle);
        });
      }
      if (list.length === 0) {
        // A Tab that asked for completions and found none is a literal
        // tab, not a swallowed keystroke (review Finding 3.4) -- but only
        // when nothing has been typed over it in the meantime.
        close();
        if (req.tabFallback) {
          editor.dispatch("<Tab>", { autoIndent: false });
          editor.render();
        }
        return;
      }
      if (req.acceptOnArrive) {
        items = list;
        open = true;
        stale = false;
        delete popupEl.dataset.stale;
        selectedIndex = 0;
        accept();
        return;
      }
      const prevSelected =
        !req.selectLast && !req.selectFirst && open && !stale && selectedIndex >= 0
          ? items[selectedIndex]
          : undefined;
      // Identity among duplicate labels is the nth occurrence in the list
      // the user navigated (possibly refiltered), not the first match.
      let prevOccurrence = -1;
      if (prevSelected !== undefined) {
        prevOccurrence = 0;
        for (let i = 0; i < selectedIndex; i += 1) {
          if (items[i]?.label === prevSelected.label) prevOccurrence += 1;
        }
      }
      items = list;
      open = true;
      stale = false;
      delete popupEl.dataset.stale;
      // Manual triggers select; auto-opened (typing) popups select
      // nothing until the user navigates (Finding 3.3). If the user
      // navigated during a pending debounce window, preserve that choice.
      // If that item (or its occurrence) is gone in the refreshed list,
      // fall back to noselect (-1) rather than clamping onto an unseen
      // item, so <CR> inserts a newline (report-03 Finding 2.1).
      if (req.nav.length > 0) {
        // The same rule as `select`, from nothing selected. A net count is
        // wrong: Down lands on the first item, and Up from there wraps.
        selectedIndex = -1;
        for (const delta of req.nav) {
          selectedIndex =
            selectedIndex < 0
              ? delta > 0
                ? 0
                : items.length - 1
              : (selectedIndex + delta + items.length) % items.length;
        }
      } else if (req.selectLast) {
        selectedIndex = items.length - 1;
      } else if (req.selectFirst) {
        selectedIndex = 0;
      } else if (prevSelected !== undefined) {
        selectedIndex = -1;
        let seen = -1;
        for (let i = 0; i < items.length; i += 1) {
          if (items[i]?.label !== prevSelected.label) continue;
          seen += 1;
          if (seen === prevOccurrence) {
            selectedIndex = i;
            break;
          }
        }
      } else {
        selectedIndex = -1;
      }
      renderPopup();
    };
    if (immediate || debounceMs <= 0) {
      Promise.resolve().then(() => req.sendNow());
    } else {
      timer = setTimeout(() => req.sendNow(), debounceMs);
    }
  }

  const removeHook = editor.addHook({
    onKey(key) {
      if (editor.mode !== "insert") {
        if (open || pendingRequest) close();
        return false;
      }
      if (key !== "<Tab>" && key !== "<C-y>") cancelDeferred();
      if ((isEscape(key) || key === "<C-c>") && (open || pendingRequest !== null)) {
        close();
        return false;
      }
      if (key === "<C-e>" && (open || pendingRequest !== null)) {
        close();
        return true;
      }
      if (open && !stale) {
        if (key === "<C-n>" || key === "<Down>") {
          select(1);
          return true;
        }
        if (key === "<C-p>" || key === "<Up>") {
          select(-1);
          return true;
        }
        if (key === "<CR>") {
          // With nothing selected (auto-opened popup), Enter is a newline
          // as the user typed it, not an acceptance of item 0 (Finding 3.3).
          if (selectedIndex < 0) {
            close();
            return false;
          }
          accept();
          return true;
        }
        if (key === "<Tab>" || key === "<C-y>") {
          accept();
          return true;
        }
        if (key === "<Left>" || key === "<Right>" || key === "<Home>" || key === "<End>") {
          close();
          return false;
        }
        return false;
      }

      if ((key === "<Tab>" || key === "<C-y>") && hasCurrentPending()) {
        if (pendingRequest.acceptOnArrive) {
          // A second Tab stops waiting and is a literal tab. A second <C-y>
          // stops waiting and types nothing, so the unseen item never lands.
          close();
          return key === "<C-y>";
        }
        pendingRequest.acceptOnArrive = true;
        if (!open && key === "<Tab>") pendingRequest.tabFallback = true;
        pendingRequest.sendNow();
        return true;
      }
      if (open && stale) {
        if (key === "<CR>") {
          close();
          return false;
        }
        if (key === "<Left>" || key === "<Right>" || key === "<Home>" || key === "<End>") {
          close();
          return false;
        }
        // Arrows on a list that is being refreshed count, even after the
        // request was sent, and select that far into the fresh list.
        // Ctrl-N and Ctrl-P still mean its first and last item.
        if ((key === "<Down>" || key === "<Up>") && hasCurrentPending()) {
          pendingRequest.selectFirst = false;
          pendingRequest.selectLast = false;
          pendingRequest.nav.push(key === "<Down>" ? 1 : -1);
          pendingRequest.sendNow();
          return true;
        }
        if ((key === "<C-n>" || key === "<C-p>") && hasCurrentPending()) {
          pendingRequest.nav = [];
          pendingRequest.selectFirst = key === "<C-n>";
          pendingRequest.selectLast = key === "<C-p>";
          pendingRequest.sendNow();
          return true;
        }
      }

      // Popup closed in insert mode: vi completion triggers.
      if (key === "<C-n>") {
        request({ triggerKind: 1, selectFirst: true, immediate: true });
        return true;
      }
      if (key === "<C-p>") {
        request({ triggerKind: 1, selectLast: true, immediate: true });
        return true;
      }
      if (key === "<Tab>") {
        const { before } = prefixInfo();
        if (before.length > 0 && !/\s$/.test(before)) {
          request({ triggerKind: 1, selectFirst: true, immediate: true, tabFallback: true });
          return true;
        }
        return false;
      }
      return false;
    },

    onEdit(_text, edits) {
      if (accepting) return;
      // Whole-buffer replacement or non-insert edit closes any open popup.
      if (edits === null || editor.mode !== "insert") {
        close();
        return;
      }
      const { prefix, lastChar } = prefixInfo();
      const isTrigger = Boolean(lastChar && triggerCharacters.has(lastChar));
      const shouldRequest = isTrigger || (prefix.length > 0 && prefix.length >= minPrefix);
      // While a debounced re-request is pending, the open items are stale
      // against the new buffer: accepting one now would commit the wrong
      // item (or apply a textEdit range computed before this keystroke).
      // With `filter: true`, re-filter synchronously (dropping textEdit items).
      // With `filter: false`, keep the popup visible as stale until the fresh
      // response arrives, never letting a stale item be committed.
      if (open) refilterOpenItems(shouldRequest);
      if (isTrigger) {
        request({ triggerKind: 2, triggerCharacter: lastChar });
      } else if (prefix.length > 0 && prefix.length >= minPrefix) {
        // Never auto-request at empty prefix, even with minPrefix: 0: a
        // space (or backspace to empty) must keep the popup closed once
        // the debounce fires instead of reopening the unfiltered list.
        // Trigger characters above, and manual <C-n>/<Tab>/open(), still
        // request explicitly at empty prefix (report-03 Finding 2.2).
        request({ triggerKind: 1 });
      } else {
        close();
      }
    },

    onRender() {
      if (editor.mode !== "insert") {
        if (open || pendingRequest) close();
        return;
      }
      // A host's jumpTo moves the caret with no key and no edit. (A changed
      // text is an edit drawn before its `onEdit`, which deals with it.)
      if ((open || pendingRequest) && editor.cursor !== asked.cursor && editor.text() === asked.text) close();
      if (open) positionPopup();
    },
  });

  const onScroll = () => {
    if (open) positionPopup();
  };
  const onBlur = () => {
    if (open || pendingRequest) close();
  };
  editor.view.addEventListener("scroll", onScroll);
  // `position: fixed` is relative to the viewport. A page scroll moves the caret
  // and would leave the popup behind; the view's own scroll already follows.
  // The viewport's scroll event is fired at the document, and at the window
  // as well where the browser does that.
  document.addEventListener("scroll", onScroll);
  window.addEventListener("scroll", onScroll);
  editor.view.addEventListener("blur", onBlur);
  // Input that never reaches `onKey` and need not edit: a click, the start of
  // an IME composition, a paste of nothing.
  const DEFERRED_CANCELS = ["mousedown", "compositionstart", "paste"];
  for (const type of DEFERRED_CANCELS) editor.view.addEventListener(type, cancelDeferred);
  popupEl.addEventListener("mousedown", cancelDeferred);

  return {
    get isOpen() {
      return open;
    },
    get items() {
      return items;
    },
    get selectedIndex() {
      return selectedIndex;
    },
    popupEl,
    open(opts) {
      request({ triggerKind: 1, selectFirst: true, immediate: true, ...opts });
    },
    close,
    select,
    accept,
    setTriggerCharacters(chars) {
      triggerCharacters.clear();
      for (const ch of chars ?? []) triggerCharacters.add(ch);
    },
    destroy() {
      close();
      removeHook();
      editor.view.removeEventListener("scroll", onScroll);
      document.removeEventListener("scroll", onScroll);
      window.removeEventListener("scroll", onScroll);
      editor.view.removeEventListener("blur", onBlur);
      for (const type of DEFERRED_CANCELS) editor.view.removeEventListener(type, cancelDeferred);
      popupEl.remove();
    },
  };
}

/**
 * Attach diagnostics rendering (inline wavy underlines + cursor-line message
 * bar) to a `VimEditor`.
 *
 * `setDiagnostics(list)` accepts either LSP `Diagnostic[]` (`{ range, severity,
 * message }`) or pre-converted byte-offset diagnostics (`{ start, end,
 * severity, message }`).
 */
export function attachDiagnostics(editor) {
  const barEl = document.createElement("div");
  barEl.className = "vici-diag-bar";
  barEl.setAttribute("role", "status");
  barEl.setAttribute("aria-live", "polite");
  barEl.hidden = true;
  const statusEl = editor.host.querySelector(".vici-status");
  if (statusEl) editor.host.insertBefore(barEl, statusEl);
  else editor.host.append(barEl);

  function updateBar() {
    const list = editor.getDiagnostics();
    if (!list || list.length === 0) {
      barEl.hidden = true;
      barEl.textContent = "";
      return;
    }
    const buf = editor.editor.buffer;
    const len = buf.length;
    const cursorRow = editor.editor.cursorPoint().row;
    const onLine = [];
    for (const diag of list) {
      const s = Math.max(0, Math.min(diag.start, len));
      const e = Math.max(s, Math.min(diag.end, len));
      const startRow = buf.rowOf(s);
      const endRow = buf.rowOf(e > s ? e - 1 : s);
      if (startRow <= cursorRow && cursorRow <= endRow) onLine.push(diag);
    }
    if (onLine.length === 0) {
      barEl.hidden = true;
      barEl.textContent = "";
      return;
    }
    onLine.sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1));
    const primary = onLine[0];
    const meta = SEVERITY_META.get(primary.severity ?? 1) ?? SEVERITY_META.get(3);
    barEl.className = `vici-diag-bar ${meta.cls}-bar`;
    barEl.textContent = "";

    const badge = document.createElement("span");
    badge.className = "vici-diag-badge";
    badge.textContent = meta.label;
    const msg = document.createElement("span");
    msg.className = "vici-diag-text";
    msg.textContent =
      onLine.length > 1
        ? `${primary.message} (+${onLine.length - 1} more)`
        : primary.message;
    barEl.append(badge, msg);
    barEl.hidden = false;
  }

  const removeHook = editor.addHook({
    onRender() {
      updateBar();
    },
  });

  function setDiagnostics(list) {
    if (!Array.isArray(list) || list.length === 0) {
      editor.setDiagnostics([]);
      updateBar();
      return;
    }
    const text = editor.text();
    const normalized = list[0]?.range ? diagnosticsToByteSpans(text, list) : list;
    editor.setDiagnostics(normalized);
    updateBar();
  }

  updateBar();

  return {
    barEl,
    setDiagnostics,
    clear() {
      setDiagnostics([]);
    },
    destroy() {
      removeHook();
      editor.setDiagnostics([]);
      barEl.remove();
    },
  };
}

/**
 * Convenience glue: connect an `LspClient` to a `VimEditor` with completion,
 * diagnostics, and semantic-tokens highlighting.
 *
 * @param {import('./editor.js').VimEditor} editor
 * @param {import('./lsp-client.js').LspClient} client
 * @param {object} options
 * @param {string} options.uri
 * @param {string} [options.languageId="plaintext"]
 * @param {boolean} [options.semanticTokens=true]
 * @param {object|Function} [options.scopeMap]
 * @param {number} [options.debounceMs=80]
 * @param {number} [options.tokenDebounceMs=80]
 * @param {boolean} [options.filter=true]
 * @param {string[]} [options.triggerCharacters]
 * @param {RegExp} [options.wordPattern]
 * @param {boolean} [options.formatOnInsertLeave=false]
 */
export async function attachLsp(editor, client, options = {}) {
  const uri = options.uri ?? "file:///buffer";
  const languageId = options.languageId ?? editor.language ?? "plaintext";
  const useSemanticTokens = options.semanticTokens ?? true;
  const scopeMap = options.scopeMap ?? DEFAULT_SEMANTIC_SCOPES;
  const tokenDebounceMs = options.tokenDebounceMs ?? 80;

  if (!client.initialized) {
    await client.initialize(options.initializeParams);
  }

  const triggerChars =
    options.triggerCharacters ??
    client.capabilities?.completionProvider?.triggerCharacters ??
    DEFAULT_TRIGGER_CHARS;

  let tokenGen = 0;
  let tokenTimer = null;
  let destroyed = false;

  async function refreshTokens() {
    // `full` specifically: a range-only provider must never be sent
    // `semanticTokens/full` (review Finding 2.3.4). (`full` may be an
    // options object such as `{ delta: true }`, hence Boolean().)
    if (destroyed || !useSemanticTokens || !client.capabilities?.semanticTokensProvider?.full) return;
    const gen = ++tokenGen;
    const text = editor.text();
    let res;
    try {
      res = await client.semanticTokensFull(uri);
    } catch {
      return;
    }
    if (destroyed || gen !== tokenGen || editor.text() !== text) return;
    const spans = res?.data
      ? decodeSemanticTokens(text, res.data, client.semanticTokensLegend, scopeMap)
      : [];
    editor.setSpans(spans);
  }

  function scheduleTokens() {
    if (!useSemanticTokens || !client.capabilities?.semanticTokensProvider?.full) return;
    clearTimeout(tokenTimer);
    tokenTimer = setTimeout(refreshTokens, tokenDebounceMs);
  }

  // Register didChange before attachCompletion so edits always post to the
  // worker ahead of any completion request.
  const unsubEdit = editor.addHook({
    onEdit(text) {
      if (destroyed) return;
      client.didChange(uri, text);
      scheduleTokens();
    },
  });

  // Leaving insert mode asks the server to format the buffer. The answer
  // applies as one undo step of its own, after the insert session's, and
  // only to the buffer it was asked about: if the text or the mode moved on
  // while the request was out, the edits describe a buffer that is gone.
  let formatGen = 0;
  async function formatAfterInsert() {
    const gen = ++formatGen;
    const text = editor.text();
    const mode = editor.mode;
    const current = () => !destroyed && gen === formatGen && editor.text() === text && editor.mode === mode;
    let edits;
    try {
      edits = await client.formatting(uri, { tabSize: editor.syntax().indent, insertSpaces: true });
    } catch (error) {
      if (!current()) return;
      editor.message = `not formatted: ${error?.message ?? error}`;
      editor.render();
      return;
    }
    if (!current() || !Array.isArray(edits) || edits.length === 0) return;
    try {
      editor.applyEdits(textEditsToByteEdits(text, edits));
    } catch (error) {
      if (error?.name !== "EditError") throw error;
      editor.message = `not formatted: ${error.message}`;
    }
    editor.render();
  }
  const unsubMode =
    options.formatOnInsertLeave && client.capabilities?.documentFormattingProvider
      ? editor.addHook({
          onModeChange(mode, previous) {
            // Replace mode is insert mode's sibling, and Vim's InsertLeave
            // fires for both.
            const typed = previous === "insert" || previous === "replace";
            if (!destroyed && typed && mode === "normal") formatAfterInsert();
          },
        })
      : () => {};

  const diagnostics = attachDiagnostics(editor);
  const completion = attachCompletion(editor, {
    triggerCharacters: triggerChars,
    debounceMs: options.debounceMs ?? 80,
    minPrefix: options.minPrefix ?? 1,
    wordPattern: options.wordPattern,
    filter: options.filter ?? true,
    complete: async ({ position, triggerKind, triggerCharacter }) => {
      const ctx = triggerCharacter ? { triggerKind, triggerCharacter } : { triggerKind };
      return client.completion(uri, position, ctx);
    },
  });

  const unsubDiag = client.onDiagnostics((params) => {
    if (params?.uri !== uri) return;
    // A delayed publish for a version this client has already moved past
    // describes a buffer that no longer exists; drop it rather than
    // painting it over the newer text (review Finding 2.2.1).
    const latest =
      typeof client.documentVersion === "function" ? client.documentVersion(uri) : undefined;
    if (typeof params.version === "number" && typeof latest === "number" && params.version < latest) return;
    diagnostics.setDiagnostics(params.diagnostics ?? []);
  });

  client.didOpen(uri, languageId, editor.text());
  await refreshTokens();

  return {
    completion,
    diagnostics,
    refreshTokens,
    destroy() {
      destroyed = true;
      clearTimeout(tokenTimer);
      unsubEdit();
      unsubMode();
      unsubDiag();
      completion.destroy();
      diagnostics.destroy();
      try {
        client.didClose(uri);
      } catch {
        // client may already be disposed
      }
    },
  };
}
