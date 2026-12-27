// The single-pane markdown surface: the block under the cursor is raw, and
// every other block is rendered.
//
// # What "the current component" turned out to be
//
// The premise it was specified under was that `document`'s children are the
// blocks. They are not: `tree-sitter-markdown`'s block grammar nests `section`
// nodes by heading level, so a whole file is usually one `section`, and taking
// the root's child containing the cursor would put the entire document in raw
// mode. The rule that works is to treat `document` and `section` as containers
// and flatten through them, which lands on the `paragraph`, `atx_heading`,
// `list`, `fenced_code_block`, `block_quote`, `table` or `html_block` the
// cursor is actually in.
//
// `CONTAINERS` is therefore the knob. Adding `list` to it narrows the raw
// region from a whole list to one `list_item`; removing `section` widens it to
// a whole heading's worth of document.
//
// # Why the block list is cached and patched rather than re-parsed
//
// A 40 KB document parses in about 81 ms, which is fine on `:w` and much too
// slow on a keystroke. But an edit only ever changes the block the cursor is
// in, so the other blocks' text is still exactly what the last parse said it
// was: shifting their offsets by the edit's delta is not an approximation, it
// is the same answer sooner. A real parse follows on idle, which is what
// notices a block that has just split in two.
//
// # A module, not a page
//
// Importing this file builds nothing. `markdown.html` loads
// `markdown-page.js`, which constructs the editor for that page; another host
// application imports `MarkdownEditor` and
// constructs its own with its own text, formatter and `onWrite`.

import { parse, syntaxOf, guestSpans } from "@dbalmain/vici-lang";
import { VimEditor } from "@dbalmain/vici-editor";
import { tableSlots } from "./table.js";

/** Node types that hold blocks rather than being one. See the header. */
const CONTAINERS = new Set(["document", "section"]);

/** Inline markdown, rendered by hand. */
function inline(text, into) {
  // The block grammar is the one this repo transcodes; emphasis, code spans and
  // links live in `tree-sitter-markdown-inline`, which it does not. So inline
  // rendering here is app-level and deliberately shallow -- enough that a
  // rendered paragraph reads as prose, and honest about not being a parse. The
  // raw block is always one keystroke away and is always the truth.
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_|\[([^\]]+)\]\(([^)]+)\)/g;
  let at = 0;
  for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) {
    if (m.index > at) into.append(document.createTextNode(text.slice(at, m.index)));
    if (m[1] !== undefined) {
      const code = document.createElement("code");
      code.className = "md-code";
      code.style.display = "inline";
      code.textContent = m[1];
      into.append(code);
    } else if (m[2] !== undefined) {
      const b = document.createElement("strong");
      b.textContent = m[2];
      into.append(b);
    } else if (m[3] !== undefined || m[4] !== undefined) {
      const i = document.createElement("em");
      i.textContent = m[3] ?? m[4];
      into.append(i);
    } else {
      const a = document.createElement("a");
      a.href = m[6];
      a.textContent = m[5];
      a.rel = "noreferrer";
      into.append(a);
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) into.append(document.createTextNode(text.slice(at)));
}

/**
 * A pipe table as a real table, with the cell under the cursor left raw.
 *
 * Every other block goes raw whole when the cursor enters it. A table must not,
 * and the measurement says why: of 3,860 tables wider than 100 columns under
 * `~/w`, 3,601 are still wider than 100 with every pad byte removed, and 1,535
 * have one cell that alone exceeds it. The width is the content, so there is no
 * layout change that makes the source narrow -- only drawing it as a grid does,
 * and a table that reverted to source the moment you tried to edit it would
 * hand the width back exactly when it mattered.
 *
 * Returns null when the block is not a table any more, which is what a
 * half-typed row is; the caller then renders it the ordinary way.
 */
function renderTable(text, cursor, draw) {
  const table = tableSlots(text);
  if (table === null) return null;
  const total = table.rows.at(-1).cells.at(-1).end;
  // The cursor may sit one past the last byte, which is a position no range
  // contains; the final cell is where it belongs.
  const holds = (range) =>
    cursor !== null &&
    cursor >= range.start &&
    (cursor < range.end || (range.end === total && cursor === total));

  const node = document.createElement("table");
  node.className = "md-rendered md-table";
  const head = document.createElement("thead");
  const body = document.createElement("tbody");
  let drewCursor = false;

  for (const [index, row] of table.rows.entries()) {
    // The delimiter row is the ruler -- layout, not content -- so it is drawn
    // only while the caret is in it, which is the only time it is being edited.
    if (row.delimiter && !holds(row)) continue;
    const tr = document.createElement("tr");
    for (const [column, cell] of row.cells.entries()) {
      const el = document.createElement(index === 0 ? "th" : "td");
      const align = table.aligns[column];
      if (align !== null && align !== undefined) el.style.textAlign = align;
      if (!drewCursor && holds(cell)) {
        el.className = "md-cell-raw";
        // Without its newline: the caret can sit on that newline, and
        // `drawText` already draws an end-of-text caret as a space.
        draw(el, cell.text.replace(/\n$/, ""), cursor - cell.start);
        drewCursor = true;
      } else if (row.delimiter) {
        el.textContent = cell.content;
      } else {
        inline(cell.content, el);
      }
      tr.append(el);
    }
    (index === 0 ? head : body).append(tr);
  }
  if (head.childElementCount > 0) node.append(head);
  if (body.childElementCount > 0) node.append(body);
  return { node, drewCursor };
}

/** One block's rendered form. `spans` colour a fence's body; see `paint`. */
function renderBlock(block, spans = []) {
  const text = block.text.replace(/\n+$/, "");
  const node = document.createElement("div");
  node.className = "md-rendered";

  if (block.type === "atx_heading") {
    const hashes = /^(#{1,6})\s*/.exec(text);
    const level = hashes ? hashes[1].length : 1;
    node.classList.add(`md-h${level}`);
    inline(hashes ? text.slice(hashes[0].length) : text, node);
    return node;
  }
  if (block.type === "fenced_code_block" || block.type === "indented_code_block") {
    const opener = /^```[^\n]*\n?/.exec(text)?.[0] ?? "";
    const body = text.slice(opener.length).replace(/\n?```$/, "");
    const pre = document.createElement("pre");
    pre.className = "md-code";
    paint(pre, body, block.start + encoder.encode(opener).length, spans);
    node.append(pre);
    return node;
  }
  if (block.type === "block_quote") {
    node.classList.add("md-quote");
    inline(text.replace(/^>\s?/gm, ""), node);
    return node;
  }
  if (block.type === "thematic_break") {
    node.classList.add("md-rule");
    node.append(document.createElement("hr"));
    return node;
  }
  if (block.type === "list") {
    const ordered = /^\s*\d+[.)]/.test(text);
    const list = document.createElement(ordered ? "ol" : "ul");
    for (const line of text.split("\n")) {
      const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (item) {
        const li = document.createElement("li");
        inline(item[1], li);
        list.append(li);
      } else if (list.lastElementChild && line.trim() !== "") {
        list.lastElementChild.append(document.createTextNode(" " + line.trim()));
      }
    }
    node.append(list);
    return node;
  }
  // paragraph, html_block, and anything the grammar adds later. A table
  // is handled by `renderTable`, which needs the cursor and so is called by
  // `render` rather than from here.
  inline(text, node);
  return node;
}

/** `string.escape` paints as both `hl-string` and `hl-string-escape`. */
function scopeClass(scope) {
  const parts = scope.split(".");
  return parts.map((_, i) => `hl-${parts.slice(0, i + 1).join("-")}`).join(" ");
}

/**
 * Append `text`, which starts at document byte `base`, with each highlight
 * span wrapped in a scope-classed element. `plain(into, text, cursor)` draws
 * an unpainted run, the caret included when `cursor` is not null, so the
 * caret logic stays `drawText`'s alone.
 *
 * Spans come from the last real parse, shifted by every edit since, so they
 * can be stale. A span that no longer falls on character boundaries would
 * split a character; then the run is drawn plain, as it is between parses
 * anyway, rather than as replacement characters.
 */
function paint(into, text, base, spans, cursor = null, plain = (el, t) => el.append(document.createTextNode(t))) {
  const bytes = encoder.encode(text);
  const end = base + bytes.length;
  const pieces = [];
  let at = base;
  for (const span of spans) {
    const from = Math.max(span.start, base);
    const to = Math.min(span.end, end);
    if (to <= from || from < at) continue;
    if (from > at) pieces.push([at, from, null]);
    pieces.push([from, to, span.scope]);
    at = to;
  }
  if (pieces.length === 0) return plain(into, text, cursor);
  if (at < end) pieces.push([at, end, null]);
  const texts = pieces.map(([from, to]) => decoder.decode(bytes.subarray(from - base, to - base)));
  if (texts.join("") !== text) return plain(into, text, cursor);
  pieces.forEach(([from, to, scope], i) => {
    const local = from - base;
    const last = i === pieces.length - 1;
    const here = cursor !== null && cursor >= local && (cursor < to - base || (last && cursor === to - base));
    let target = into;
    if (scope !== null) {
      target = document.createElement("span");
      target.className = scopeClass(scope);
      into.append(target);
    }
    plain(target, texts[i], here ? cursor - local : null);
  });
}

/**
 * Highlight spans carried across one edit (see `editRegion`).
 *
 * A span before the change stays, a span after it slides by the size change,
 * and a span touching it is dropped until the next reparse colours it again --
 * unlike `shift`, a leaf span never grows, since new text inside a token is
 * not known to be part of it. The result stays sorted. Following the cursor
 * instead slid deleted spans back onto earlier text (Neon paint review P2.1).
 */
function editedSpans(spans, edit) {
  const { prefix, changedEnd, delta } = edit;
  const out = [];
  for (const span of spans) {
    if (span.end <= prefix) out.push(span);
    else if (span.start >= changedEnd) out.push({ start: span.start + delta, end: span.end + delta, scope: span.scope });
  }
  return out;
}

/**
 * Where one edit changed the buffer, from `old` bytes to `now` bytes: the old
 * bytes `[prefix, changedEnd)` became `delta` more (or fewer) bytes. Found as
 * the common prefix and suffix, so it is exact whatever the cursor did; an
 * ambiguous edit (`ll` to `lll`) lands at the rightmost place, which yields the
 * same text either way. Null when nothing changed.
 */
function editRegion(old, now) {
  const limit = Math.min(old.length, now.length);
  let prefix = 0;
  while (prefix < limit && old[prefix] === now[prefix]) prefix++;
  let suffix = 0;
  while (suffix < limit - prefix && old[old.length - 1 - suffix] === now[now.length - 1 - suffix]) suffix++;
  const changedEnd = old.length - suffix;
  if (prefix === changedEnd && old.length === now.length) return null;
  const delta = now.length - old.length;
  return {
    prefix,
    changedEnd,
    delta,
    // For an insertion: whether it ends a line, and whether it follows one.
    insertsLine: prefix === changedEnd && now[prefix + delta - 1] === 10,
    afterLine: prefix > 0 && old[prefix - 1] === 10,
  };
}

/**
 * Scopes left unwrapped in fences: `editor.css` paints them `currentcolor`
 * unless a host sets their `--editor-hl-*` variables, and wrapping them would
 * add DOM nodes (31% of spans on a Python-heavy page; Neon paint review P2.2).
 * So in a fence they stay unpainted even when a host does set them; the README
 * says so.
 */
const UNPAINTED = new Set(["variable", "parameter", "property"]);

/**
 * The paintable spans overlapping `[start, end)`, read from `spans` (sorted by
 * start) from index `from`. Returns the spans and the index the next, later
 * block can start from, so a draw walks the list once.
 */
function spansIn(spans, from, start, end) {
  let i = from;
  while (i < spans.length && spans[i].end <= start) i++;
  const next = i;
  const out = [];
  for (; i < spans.length && spans[i].start < end; i++) {
    if (!UNPAINTED.has(spans[i].scope)) out.push(spans[i]);
  }
  return { spans: out, next };
}

/**
 * Every injected region, innermost last, with the language it was parsed as.
 *
 * A node carries `language` only if `ts_inject.mjs` put it there, which it does
 * exactly when it reparsed that region with a guest grammar. So this is not a
 * guess about what the fence said -- it is the range the guest parser actually
 * covered, which is why "inside the fence" and "parsed as ruby" cannot drift
 * apart.
 */
function guestsOf(root) {
  const out = [];
  const walk = (node) => {
    if (node.language !== undefined) {
      out.push({ start: node.start, end: node.end, language: node.language });
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return out;
}

/** Every non-container block, in document order, with its byte range. */
function flatten(root) {
  const out = [];
  const walk = (node) => {
    if (CONTAINERS.has(node.type)) {
      for (const child of node.children ?? []) walk(child);
    } else {
      out.push({ type: node.type, start: node.start, end: node.end });
    }
  };
  walk(root);
  return out;
}

const encoder = new TextEncoder();
// `ignoreBOM` keeps a leading U+FEFF, as `ts_doc.mjs`'s decoder now does --
// otherwise a slice beginning at byte 0 of a document that opens with one
// would lose it.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Carry block or guest ranges across one edit (see `editRegion`).
 *
 * A range wholly before the change stays and one wholly after it slides. A
 * range that encloses the change grew or shrank, so it absorbs the delta --
 * tested per range, because guest regions nest: a json fence inside a markdown
 * fence is inside its parent's range too. A range the change cut into is
 * dropped until the reparse: its text is drawn plain, never sliced at stale
 * offsets.
 *
 * An insertion exactly at a boundary is the hard case. Blocks end in their
 * newline, so text typed at a block's start is that block's first line and
 * grows it -- unless the insertion itself ends a line (`o`, `<CR>`, a pasted
 * line), which is a new line before the block and slides it. A range ending
 * at the insertion grows only when it has no final newline (typing at the
 * end of a last line); after a newline the text is on the next line, in the
 * gap, and stays plain until the reparse rather than hiding inside a heading
 * or a rule (Neon paint review round 3, P2.3). At most one range grows, so
 * neighbours never overlap.
 *
 * That newline rule is for blocks, which blank-line gaps separate. A guest
 * region sits between its fence lines, so a line opened at its first or last
 * line (`O`, `o`) is still inside it: pass `{ gaps: false }` and an insertion
 * at either end grows it (round 4, P2.1).
 *
 * This used to follow the cursor, which after `dd` or `4dd` is not where the
 * bytes changed, so the deleted range slid back over the block before it
 * (Neon paint review round 2, P2.2).
 *
 * Shared by the block list and the guest list because they are the same shape
 * and the same edit moved both; a second copy that drifted would put the caret
 * in one block and the syntax rules of another.
 */
function shift(ranges, edit, { gaps = true } = {}) {
  const { prefix, changedEnd, delta } = edit;
  const insertsLine = gaps && edit.insertsLine;
  const afterLine = gaps && edit.afterLine;
  const insertion = prefix === changedEnd;
  const growsStart = insertion && !insertsLine;
  const startsHere = growsStart && ranges.some((range) => range.start === prefix);
  const out = [];
  for (const range of ranges) {
    const encloses = insertion
      ? (range.start < prefix && prefix < range.end) ||
        (range.start === prefix && growsStart && range.end > prefix) ||
        (range.end === prefix && range.start < prefix && !afterLine && !startsHere)
      : range.start <= prefix && range.end >= changedEnd;
    if (encloses) {
      if (range.end + delta > range.start) out.push({ ...range, end: range.end + delta });
    } else if (range.end <= prefix) {
      out.push(range);
    } else if (range.start >= changedEnd) {
      out.push({ ...range, start: range.start + delta, end: range.end + delta });
    }
  }
  return out;
}

/** The blocks whose guests are coloured, raw or rendered alike. */
const PAINTED = new Set(["fenced_code_block", "indented_code_block"]);

/**
 * Whether the caret at `cursor` is inside the block `[start, end)`. A block
 * that ends with its newline does not hold the offset after it: that is the
 * first column of the next line, which belongs to the next block or gap. One
 * that ends without a newline (at the end of the text, or before a newline it
 * leaves out) holds its end, the end of its last line (Neon paint review
 * round 6).
 */
function holds(bytes, start, end, cursor) {
  if (cursor < start || cursor > end) return false;
  if (cursor < end) return true;
  // At the end: only the end of a line. A block that stops mid-line (an HTML
  // element followed by another, a heading just joined to the next line) leaves
  // that column to what follows (Neon paint review round 7, P2.1).
  const atLineEnd = end === bytes.length || bytes[end] === 10 || bytes[end] === 13;
  return bytes[end - 1] !== 10 && atLineEnd;
}

/**
 * Resolve a draw's plan against `parent`'s current children and put the
 * result in place. Each plan entry is `{ slot, node }` (a caret node, built)
 * or `{ slot, key, make }`; `seen` maps each child to the `{ slot, key }` it
 * was drawn for. Returns the map for the next draw.
 *
 * The slot says what a node draws, raw or rendered, so the two lists are
 * aligned by slot: the longest run of equal slots at the start, then at the
 * end, pairs those children, and what is left in the middle is paired index
 * for index when its lengths agree -- every cursor move, and every edit that
 * keeps the block count. A pair reuses the old node only when both are
 * rendered with the same key (text and colours); anything unpaired is built
 * fresh. So an edit rebuilds only the blocks between its first and last
 * change, however many, and no node is handed to a different occurrence of
 * the same text (Neon paint review rounds 5 and 6).
 */
function place(parent, plan, seen) {
  const old = [...parent.childNodes];
  const was = (node) => seen.get(node) ?? {};
  const nodes = new Array(plan.length).fill(null);
  const pair = (i, j) => {
    const entry = plan[i];
    const before = was(old[j]);
    if (entry.key !== undefined && before.key === entry.key) nodes[i] = old[j];
  };
  // An entry with no slot (the caret past the last line) has no counterpart,
  // so each run steps over one on its own side.
  let lo = 0;
  let oldLo = 0;
  for (let i = 0, j = 0; i < plan.length; ) {
    if (plan[i].slot === undefined) i++;
    else if (j < old.length && was(old[j]).slot === undefined) j++;
    else if (j < old.length && was(old[j]).slot === plan[i].slot) {
      pair(i++, j++);
      [lo, oldLo] = [i, j];
    } else break;
  }
  let newHi = plan.length;
  let oldHi = old.length;
  for (let i = newHi, j = oldHi; i > lo; ) {
    if (plan[i - 1].slot === undefined) i--;
    else if (j > oldLo && was(old[j - 1]).slot === undefined) j--;
    else if (j > oldLo && was(old[j - 1]).slot === plan[i - 1].slot) {
      pair(--i, --j);
      [newHi, oldHi] = [i, j];
    } else break;
  }
  if (newHi - lo === oldHi - oldLo) {
    for (let i = lo; i < newHi; i++) pair(i, oldLo + i - lo);
  }
  const next = new WeakMap();
  plan.forEach((entry, i) => {
    nodes[i] = entry.node ?? nodes[i] ?? entry.make();
    next.set(nodes[i], { slot: entry.slot, key: entry.key });
  });
  reconcile(parent, nodes);
  return next;
}

/**
 * Make `parent`'s children exactly `nodes`, in order, leaving any node that is
 * already in the right place untouched so the browser need not restyle it.
 */
function reconcile(parent, nodes) {
  const keep = new Set(nodes);
  let current = parent.firstChild;
  for (const node of nodes) {
    while (current !== null && current !== node && !keep.has(current)) {
      const after = current.nextSibling;
      current.remove();
      current = after;
    }
    if (current === node) current = current.nextSibling;
    else parent.insertBefore(node, current);
  }
  while (current !== null) {
    const after = current.nextSibling;
    current.remove();
    current = after;
  }
}

/**
 * A markdown editor: everything `VimEditor` does, drawn as blocks.
 *
 * The editing core, the ex line, `<leader>F` and autoindent are inherited.
 * Block drawing goes through the same `render` guard as the base editor.
 */
export class MarkdownEditor extends VimEditor {
  constructor(host, options) {
    if (options?.input != null) throw new TypeError("MarkdownEditor requires vi input");
    super(host, options);
    /** Block ranges from the last real parse, patched by every edit since. */
    this.blocks = null;
    /** Injected regions from the same parse, patched the same way. */
    this.guests = [];
    /** Highlight spans for guest regions, from the same parse, patched the same way. */
    this.spans = [];
    /** Indent width and comment marker per guest language, fetched once each. */
    this.syntaxes = new Map();
    this.reparseTimer = null;
    /** Bumped by every scheduled reparse, so a slower, older one can't install its result. */
    this.generation = 0;
    this.scheduleReparse(0);
  }

  /** Re-derive block ranges from a real parse, after `delay` ms of quiet. */
  scheduleReparse(delay = 150) {
    clearTimeout(this.reparseTimer);
    const generation = ++this.generation;
    this.reparseTimer = setTimeout(async () => {
      const text = this.editor.text();
      let blocks = null; // fall back to plain text rather than to a wrong shape
      let guests = [];
      let spans = [];
      try {
        const tree = await parse(text, "markdown");
        blocks = flatten(tree.root);
        guests = guestsOf(tree.root);
        for (const guest of guests) {
          if (this.syntaxes.has(guest.language)) continue;
          this.syntaxes.set(guest.language, await syntaxOf(guest.language));
        }
        // Only guests a draw paints -- inside a top-level code block -- need
        // colour rules; an HTML block's guest is routed for syntax but never
        // painted, so fetching its rules only held the parse up (Astra review).
        const painted = blocks.filter((block) => PAINTED.has(block.type));
        const inPainted = (guest) => painted.some((block) => guest.start >= block.start && guest.end <= block.end);
        spans = await guestSpans(tree, guests.filter(inPainted));
      } catch {
        blocks = null;
        guests = [];
        spans = [];
      }
      // Every await above can outlast an edit or a newer reparse. A result for
      // text the buffer no longer holds would be sliced against the wrong
      // bytes, so only the newest parse of the current text is installed, all
      // three lists at once (Neon paint review P1.1).
      if (generation !== this.generation || this.editor.text() !== text) return;
      this.blocks = blocks;
      this.guests = guests;
      this.spans = spans;
      this.render();
    }, delay);
  }

  /**
   * Markdown, unless the cursor is inside a fence that routed to a guest --
   * then that guest's, which is what Dave asked for: a ```ruby block should
   * behave as if it were a ruby file, right up to the closing fence.
   *
   * Innermost wins, so a json fence inside a markdown fence answers json. The
   * ranges are the guest *content*, not the whole `fenced_code_block`, so the
   * fence lines themselves are still markdown -- which is right, because that
   * is where the info string is edited.
   *
   * A guest with no package (`indent: null`) keeps the host's width rather
   * than inheriting a null; only what the guest actually declares overrides.
   */
  syntax() {
    const host = super.syntax();
    const cursor = this.editor.cursor;
    let best = null;
    for (const guest of this.guests ?? []) {
      if (cursor < guest.start || cursor >= guest.end) continue;
      if (best === null || guest.end - guest.start <= best.end - best.start) best = guest;
    }
    if (best === null) return host;
    const rules = this.syntaxes?.get(best.language);
    return {
      language: best.language,
      indent: rules?.indent ?? host.indent,
      lineComment: rules?.lineComment ?? null,
    };
  }

  /**
   * The table block holding `cursor`, with its cells, or null.
   *
   * Derived from the block's text rather than kept as state, for the same
   * reason `renderTable` is: between two parses the block's range is patched
   * but its interior is not, and the interior is exactly what is being typed
   * in. A table is small, so re-deriving it per keystroke is free.
   */
  tableAt(cursor) {
    const bytes = encoder.encode(this.editor.text());
    for (const block of this.blocks ?? []) {
      if (block.type !== "pipe_table") continue;
      const start = Math.min(block.start, bytes.length);
      const end = Math.min(block.end, bytes.length);
      if (!holds(bytes, start, end, cursor)) continue;
      const table = tableSlots(decoder.decode(bytes.subarray(start, end)));
      if (table !== null) return { table, base: start };
    }
    return null;
  }

  /**
   * Move to the next or previous cell's content. Returns false when there is
   * no table, or no cell that way -- the key then does whatever it usually
   * does, which for `<Tab>` in normal mode is nothing.
   *
   * The delimiter row is skipped: it is the ruler, and the formatter redraws
   * it on `:w` from the alignment colons, so tabbing into it would offer to
   * edit the one row whose content is not content.
   */
  moveCell(direction) {
    const found = this.tableAt(this.editor.cursor);
    if (found === null) return false;
    const cells = found.table.rows.flatMap((row) => (row.delimiter ? [] : row.cells));
    const cursor = this.editor.cursor - found.base;
    let index = cells.findIndex((cell) => cursor >= cell.start && cursor < cell.end);
    if (index === -1) index = cursor < cells[0].start ? 0 : cells.length - 1;
    const next = cells[index + direction];
    if (next === undefined) return false;
    this.editor.jumpTo(found.base + next.contentStart);
    return true;
  }

  /**
   * `<Tab>` and `<S-Tab>` step between cells, and are intercepted here rather
   * than bound in vici because vici's bindings are data and cannot call this.
   *
   * Normal mode only. vici binds `<Tab>` in insert mode to insert a tab, and
   * shadowing a documented binding of the editing core is not this host's to
   * do -- the four host-side behaviours are the ones vici cannot own, not the
   * ones we would spell differently.
   */
  handle(key) {
    const stepping = key === "<Tab>" || key === "<S-Tab>";
    if (stepping && this.ex === null && this.editor.pendingKeys().length === 0 && this.mode === "normal") {
      this.message = "";
      if (this.moveCell(key === "<Tab>" ? 1 : -1)) return this.render();
    }
    super.handle(key);
  }

  draw() {
    if (!this.code) return; // called from the base constructor, before blocks exist
    const text = this.editor.text();
    const bytes = encoder.encode(text);
    const cursor = this.editor.cursor;
    const blocks = this.blocks;

    if (!blocks || blocks.length === 0) {
      this.rendered = null; // super.draw() replaces every node
      super.draw();
      return;
    }

    // The blocks are byte ranges from a possibly-stale parse; clamp them and
    // drop any that no longer fit, so a stale list degrades to less rendering
    // rather than to wrong text.
    //
    // The nodes are collected, then reconciled into the view: a block that is
    // not holding the caret and whose text and colours are unchanged reuses
    // last draw's node, which stays in place. Rebuilding every node on every
    // keystroke cost a full style and layout pass over the page -- 24 ms of a
    // 33 ms draw on a 2,000-line page with 125 fences (Neon paint review
    // round 2, P2.1).
    //
    // A reused node is matched by position, not just by key: identical blocks
    // (every blank-line gap, a repeated `---`) share a key, and handing a node
    // to a different occurrence moves it, which moved hundreds of nodes a
    // keystroke and carried a selection to the wrong copy (Neon paint review
    // rounds 3 to 5). So the draw first plans its nodes and `place` matches
    // the plan against the current children from both ends; see there. Every
    // entry names its slot (what it draws, raw or rendered); a caret node is
    // pushed as built, every other one as a key and how to make it.
    const parts = [];
    const cached = (slot, key, make) => parts.push({ slot, key, make });
    const built = (slot, node) => parts.push({ slot, node });
    let at = 0;
    let drewCursor = false;
    const slice = (from, to) => decoder.decode(bytes.subarray(from, to));

    // The whitespace between two blocks belongs to neither, and the cursor can
    // sit in it -- on the blank line between two paragraphs. It is drawn as
    // plain text, with the caret in it when that is where the caret is.
    const gap = (from, to) => {
      if (to <= from) return;
      const text = slice(from, to);
      if (!drewCursor && cursor >= from && cursor < to) {
        const span = document.createElement("span");
        this.drawText(span, text, cursor - from);
        built(`gap\0${text}`, span);
        drewCursor = true;
      } else {
        cached(`gap\0${text}`, `gap\0${text}`, () => document.createTextNode(text));
      }
    };

    const draw = (into, text, offset) => this.drawText(into, text, offset);
    // One pass over the sorted spans for the whole draw; only fences and the
    // raw block can use them.
    let spanAt = 0;
    const spansFor = (start, end) => {
      const found = spansIn(this.spans, spanAt, start, end);
      spanAt = found.next;
      return found.spans;
    };

    for (const block of blocks) {
      const start = Math.min(block.start, bytes.length);
      const end = Math.min(block.end, bytes.length);
      if (end <= start || start < at) continue;
      gap(at, start);
      const text = slice(start, end);
      const slot = `${block.type}\0${text}`;
      const inBlock = !drewCursor && holds(bytes, start, end, cursor);
      // A table draws itself even while the caret is in it. If it declined to
      // hold the caret it cannot be used, or the caret would vanish -- so the
      // ordinary raw path takes over, which is also what a stale block range
      // and a half-typed row land on.
      if (block.type === "pipe_table" && !inBlock) {
        // A stale range may no longer hold a table; then it renders as a
        // plain block below (Neon paint review round 3, P1.2).
        if (tableSlots(text) !== null) {
          cached(slot, `table\0${text}`, () => renderTable(text, null, draw).node);
          at = end;
          continue;
        }
      }
      const table = block.type === "pipe_table" && inBlock ? renderTable(text, cursor - start, draw) : null;
      if (table !== null && table.drewCursor) {
        built(slot, table.node);
        drewCursor = true;
      } else if (inBlock) {
        const span = document.createElement("span");
        span.className = "md-block-raw";
        // Only code blocks are coloured, raw or rendered alike: an HTML block
        // holds guest spans too, but its rendered form is prose (Neon paint
        // review P3.2).
        paint(span, text, start, PAINTED.has(block.type) ? spansFor(start, end) : [], cursor - start, draw);
        built(slot, span);
        drewCursor = true;
      } else {
        const spans = PAINTED.has(block.type) ? spansFor(start, end) : [];
        const colours = spans.map((span) => `${span.start - start},${span.end - start},${span.scope}`).join(";");
        cached(slot, `${slot}\0${colours}`, () => renderBlock({ type: block.type, text, start }, spans));
      }
      at = end;
    }
    gap(at, bytes.length);
    // A cursor past everything the stale block list covers still has to be
    // drawn, or the caret vanishes until the next parse lands.
    if (!drewCursor) built(undefined, this.caret(" "));
    this.rendered = place(this.code, parts, this.rendered ?? new WeakMap());
    this.drawStatus();
  }

  /**
   * `dispatch`, not `handle`: the base class renders once at the end of
   * `handle`, so patching the block ranges here means that single render
   * already sees them shifted. Overriding `handle` instead would draw the
   * document twice on every keystroke that changed it.
   */
  dispatch(key, options) {
    const before = this.editor.text();
    this.patched = before;
    try {
      const toRun = super.dispatch(key, options);
      this.catchUp();
      return toRun;
    } finally {
      this.patched = undefined;
    }
  }

  /**
   * Patch cached block/guest/span ranges on edits from outside the keys too:
   * completion's `replaceRange`, a format, a server's edits (Finding 2.2).
   */
  applyEdits(edits, options) {
    const own = this.patched === undefined;
    if (own) this.patched = this.editor.text();
    try {
      const applied = super.applyEdits(edits, options);
      this.catchUp();
      return applied;
    } finally {
      if (own) this.patched = undefined;
    }
  }

  onEdited(edits, origin) {
    this.catchUp();
    this.scheduleReparse();
    super.onEdited(edits, origin);
  }

  /**
   * Carry the ranges up to the current text. Auto-indent asks `syntax()`
   * mid-key, after the key opened a line but before `dispatch` finishes; on a
   * fence's last line the new line is past the guest's old end, so without
   * this it continued markdown's rules there (Neon paint review round 5, P2.2).
   */
  catchUp() {
    const now = this.editor.text();
    if (this.patched === undefined || now === this.patched) return;
    this.patch(this.patched, now);
    this.patched = now;
  }

  autoIndent(edit, edits) {
    this.catchUp();
    super.autoIndent(edit, edits);
  }

  forgetView() {
    this.rendered = null;
  }

  /** A whole-buffer replacement invalidates every cached range. */
  replaceAll(text) {
    this.rendered = null;
    this.blocks = null;
    this.guests = [];
    this.spans = [];
    super.replaceAll(text);
    this.scheduleReparse(0);
  }

  /**
   * Carry cached block, guest and span ranges across one edit, so the render
   * before the reparse lands is drawn from ranges that still fit the text.
   */
  patch(before, after) {
    if (!this.blocks) return;
    const edit = editRegion(encoder.encode(before), encoder.encode(after));
    if (edit === null) return;
    this.blocks = shift(this.blocks, edit);
    this.guests = shift(this.guests, edit, { gaps: false });
    this.spans = editedSpans(this.spans, edit);
  }
}
