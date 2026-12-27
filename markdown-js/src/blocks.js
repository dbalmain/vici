// One markdown block as elements: rendered, or raw with the caret in it.

import { highlightRuns } from "@dbalmain/vici-editor";
import { tableSlots } from "./table.js";

/** @typedef {import("@dbalmain/vici-editor").Span} Span */
/** @typedef {(into: Node, text: string, cursor?: number | null) => void} DrawText */

const encoder = new TextEncoder();

/** The blocks whose guests are coloured, raw or rendered alike. */
export const PAINTED = new Set(["fenced_code_block", "indented_code_block"]);

/**
 * Scopes left unwrapped in fences: `editor.css` paints them `currentcolor`
 * unless a host sets their `--editor-hl-*` variables, and wrapping them would
 * add DOM nodes (31% of spans on a Python-heavy page).
 * So in a fence they stay unpainted even when a host does set them; the README
 * says so.
 */
const UNPAINTED = new Set(["variable", "parameter", "property"]);

/**
 * The paintable spans overlapping `[start, end)`, read from `spans` (sorted by
 * start) from index `from`. Returns the spans and the index the next, later
 * block can start from, so a draw walks the list once.
 *
 * @param {readonly Span[]} spans
 * @param {number} from
 * @param {number} start
 * @param {number} end
 */
export function spansIn(spans, from, start, end) {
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
 * Inline markdown, rendered by hand.
 * @param {string} text
 * @param {HTMLElement} into
 */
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
 *
 * @param {string} text
 * @param {number | null} cursor its byte in `text`, or null when it is elsewhere
 * @param {DrawText} draw
 */
export function renderTable(text, cursor, draw) {
  const table = tableSlots(text);
  if (table === null) return null;
  const total = table.rows.at(-1)?.cells.at(-1)?.end;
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
      if (cursor !== null && !drewCursor && holds(cell)) {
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

/**
 * One block's rendered form. `spans` colour a fence's body; see `paint`.
 * @param {{ type: string, text: string, start: number }} block
 * @param {readonly Span[]} spans
 */
export function renderBlock(block, spans = []) {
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

/**
 * Append `text`, which starts at document byte `base`, with each highlight
 * span wrapped in a scope-classed element. `plain(into, text, cursor)` draws
 * an unpainted run, the caret included when `cursor` is not null, so the
 * caret logic stays `drawText`'s alone.
 *
 * Spans come from the last real parse, shifted by every edit since, so they
 * can be stale. If one would split a character, `highlightRuns` gives the text
 * back as one unpainted run, which is how it is drawn between parses anyway.
 *
 * @param {Node} into
 * @param {string} text
 * @param {number} base
 * @param {readonly Span[]} spans
 * @param {number | null} cursor
 * @param {DrawText} plain
 */
export function paint(into, text, base, spans, cursor = null, plain = (el, t) => el.appendChild(document.createTextNode(t))) {
  const local = spans.map(({ start, end, scope }) => ({ start: start - base, end: end - base, scope }));
  const runs = highlightRuns(text, local);
  let at = 0;
  runs.forEach((run, i) => {
    const end = at + encoder.encode(run.text).length;
    const last = i === runs.length - 1;
    const here = cursor !== null && cursor >= at && (cursor < end || (last && cursor === end));
    let target = into;
    if (run.className !== "") {
      const span = document.createElement("span");
      span.className = run.className;
      target = into.appendChild(span);
    }
    plain(target, run.text, here ? cursor - at : null);
    at = end;
  });
}
