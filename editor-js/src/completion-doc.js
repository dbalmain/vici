// Documentation text parsing and side-box geometry for the completion popup.
// No DOM, so both can be unit-tested directly in Node.

/**
 * @typedef {{ type: "text", text: string } | { type: "code", text: string } | { type: "break" }} DocRun
 * @typedef {{ type: "paragraph", runs: DocRun[] } | { type: "code", text: string }} DocBlock
 * @typedef {{ kind: "plaintext", value: string } | { kind: "markdown", blocks: DocBlock[] }} ParsedDoc
 */

/**
 * Parse inline backtick code spans in one paragraph line.
 * Supports multi-backtick spans (CommonMark) so literal backticks survive.
 * @param {string} line
 * @returns {DocRun[]}
 */
function parseInline(line) {
  /** @type {DocRun[]} */
  const runs = [];
  let text = "";
  let i = 0;
  const flush = () => {
    if (text !== "") {
      runs.push({ type: "text", text });
      text = "";
    }
  };
  while (i < line.length) {
    if (line[i] !== "`") {
      text += line[i++];
      continue;
    }
    let ticks = 0;
    while (line[i + ticks] === "`") ticks++;
    // Find the next run of the exact same number of backticks.
    let end = -1;
    let j = i + ticks;
    while (j < line.length) {
      if (line[j] !== "`") {
        j++;
        continue;
      }
      let run = 0;
      while (line[j + run] === "`") run++;
      if (run === ticks) {
        end = j;
        break;
      }
      j += run;
    }
    if (end === -1) {
      text += line.slice(i, i + ticks);
      i += ticks;
      continue;
    }
    flush();
    let code = line.slice(i + ticks, end);
    if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") {
      code = code.slice(1, -1);
    }
    runs.push({ type: "code", text: code });
    i = end + ticks;
  }
  flush();
  return runs;
}

/**
 * Parse a tiny safe subset of Markdown: paragraphs, inline `code`, and fenced
 * code blocks. Everything is plain text for DOM text nodes, never HTML.
 * @param {string} source
 * @returns {DocBlock[]}
 */
function parseMarkdown(source) {
  const lines = source.split("\n");
  /** @type {DocBlock[]} */
  const blocks = [];
  /** @type {string[]} */
  let para = [];
  const flushPara = () => {
    if (para.length === 0) return;
    /** @type {DocRun[]} */
    const runs = [];
    for (let k = 0; k < para.length; k++) {
      if (k > 0) runs.push({ type: "break" });
      runs.push(...parseInline(para[k]));
    }
    blocks.push({ type: "paragraph", runs });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      flushPara();
      const char = fence[1][0];
      const len = fence[1].length;
      const close = new RegExp(`^${char}{${len},}\\s*$`);
      /** @type {string[]} */
      const code = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) code.push(lines[i++]);
      if (i < lines.length) i++;
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    if (line.trim() === "") {
      flushPara();
      i++;
      continue;
    }
    para.push(line);
    i++;
  }
  flushPara();
  return blocks;
}

/**
 * Normalise LSP `CompletionItem.documentation` (`string | MarkupContent`).
 * Returns `null` when absent or blank, so the box stays hidden.
 * @param {unknown} documentation
 * @returns {ParsedDoc|null}
 */
export function parseDocumentation(documentation) {
  let kind = "plaintext";
  let value = "";
  if (typeof documentation === "string") {
    value = documentation;
  } else if (documentation && typeof documentation === "object") {
    const obj = /** @type {{ kind?: unknown, value?: unknown }} */ (documentation);
    if (typeof obj.value !== "string") return null;
    value = obj.value;
    if (obj.kind === "markdown") kind = "markdown";
  } else {
    return null;
  }
  const normalized = value.replace(/\r\n?/g, "\n");
  if (normalized.trim() === "") return null;
  if (kind === "markdown") {
    const blocks = parseMarkdown(normalized);
    return blocks.length === 0 ? null : { kind: "markdown", blocks };
  }
  return { kind: "plaintext", value: normalized };
}

/**
 * Decide whether the doc box fits beside the menu (right, then left) or must
 * stack above/below it, and return its maximum width in pixels.
 * @param {{
 *   menu: { left: number, right: number },
 *   viewport: { width: number },
 *   margin?: number,
 *   gap?: number,
 *   minSideWidth?: number,
 *   maxSideWidth?: number,
 *   maxStackWidth?: number,
 * }} args
 * @returns {{ side: "right"|"left"|"stack", maxWidth: number }}
 */
export function chooseDocHorizontal({
  menu,
  viewport,
  margin = 4,
  gap = 4,
  minSideWidth = 200,
  maxSideWidth = 352,
  maxStackWidth = 448,
}) {
  const cap = Math.max(0, viewport.width - margin * 2);
  const rightSpace = viewport.width - margin - (menu.right + gap);
  const leftSpace = menu.left - gap - margin;
  if (rightSpace >= minSideWidth) {
    return { side: "right", maxWidth: Math.min(maxSideWidth, rightSpace) };
  }
  if (leftSpace >= minSideWidth) {
    return { side: "left", maxWidth: Math.min(maxSideWidth, leftSpace) };
  }
  return { side: "stack", maxWidth: Math.min(maxStackWidth, cap) };
}

/**
 * Place the doc box relative to the menu and caret, once measured at its
 * `maxWidth`. Never covers the menu or the caret's line, never leaves the
 * viewport, and never moves the menu.
 * @param {{
 *   side: "right"|"left"|"stack",
 *   menu: { left: number, top: number, right: number, bottom: number },
 *   caret: { top: number, bottom: number },
 *   doc: { width: number, height: number },
 *   viewport: { width: number, height: number },
 *   margin?: number,
 *   gap?: number,
 *   maxHeight?: number,
 * }} args
 * @returns {{ left: number, top: number, maxHeight: number, placement: "right"|"left"|"below"|"above" }}
 */
export function placeDocBox({
  side,
  menu,
  caret,
  doc,
  viewport,
  margin = 4,
  gap = 4,
  maxHeight = 288,
}) {
  const cap = Math.max(0, viewport.width - margin * 2);
  const menuBelowCaret = menu.top >= caret.bottom - 1;

  if (side === "right" || side === "left") {
    const left =
      side === "right"
        ? Math.min(menu.right + gap, Math.max(margin, viewport.width - margin - doc.width))
        : Math.max(margin, menu.left - gap - doc.width);
    if (menuBelowCaret) {
      const top = Math.max(margin, menu.top);
      const available = Math.max(0, viewport.height - margin - top);
      return { left, top, maxHeight: Math.min(maxHeight, available), placement: side };
    }
    const ceiling = Math.min(caret.top - 2, viewport.height - margin);
    const available = Math.max(0, ceiling - margin);
    const capped = Math.min(maxHeight, available);
    const height = Math.min(doc.height, capped);
    const top = Math.max(margin, Math.min(menu.top, ceiling - height));
    return { left, top, maxHeight: capped, placement: side };
  }

  const left = Math.max(margin, Math.min(menu.left, margin + cap - Math.min(doc.width, cap)));
  if (menuBelowCaret) {
    const belowSpace = Math.max(0, viewport.height - margin - (menu.bottom + gap));
    const aboveSpace = Math.max(0, caret.top - gap - margin);
    if (belowSpace >= Math.min(doc.height, maxHeight) || belowSpace >= aboveSpace) {
      return {
        left,
        top: menu.bottom + gap,
        maxHeight: Math.min(maxHeight, belowSpace),
        placement: "below",
      };
    }
    const capped = Math.min(maxHeight, aboveSpace);
    const height = Math.min(doc.height, capped);
    return {
      left,
      top: Math.max(margin, caret.top - gap - height),
      maxHeight: capped,
      placement: "above",
    };
  }

  const aboveSpace = Math.max(0, menu.top - gap - margin);
  const belowSpace = Math.max(0, viewport.height - margin - (caret.bottom + gap));
  if (aboveSpace >= Math.min(doc.height, maxHeight) || aboveSpace >= belowSpace) {
    const capped = Math.min(maxHeight, aboveSpace);
    const height = Math.min(doc.height, capped);
    return {
      left,
      top: Math.max(margin, menu.top - gap - height),
      maxHeight: capped,
      placement: "above",
    };
  }
  return {
    left,
    top: caret.bottom + gap,
    maxHeight: Math.min(maxHeight, belowSpace),
    placement: "below",
  };
}
