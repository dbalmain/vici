// The single-pane markdown surface: the block under the cursor is raw, and
// every other block is rendered.
//
// This file is the editor. `ranges.js` says where the blocks are, `blocks.js`
// draws one, and `place.js` puts them in the view.
//
// # Why the block list is cached and patched rather than re-parsed
//
// A 40 KB document parses in about 81 ms, which is fine on `:w` and much too
// slow on a keystroke. But an edit only ever changes the block the cursor is
// in, so the other blocks' text is still exactly what the last parse said it
// was: shifting their offsets by the edit's delta is not an approximation, it
// is the same answer sooner. A real parse follows on idle, which is what
// notices a block that has just split in two.

import { VimEditor } from "@dbalmain/vici-editor";
import { PAINTED, paint, renderBlock, renderTable, spansIn } from "./blocks.js";
import { place } from "./place.js";
import { editedSpans, editRegion, flatten, guestsOf, holds, shift } from "./ranges.js";
import { tableSlots } from "./table.js";

const encoder = new TextEncoder();
// `ignoreBOM` keeps a leading U+FEFF, as `ts_doc.mjs`'s decoder now does --
// otherwise a slice beginning at byte 0 of a document that opens with one
// would lose it.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** @typedef {import("../types/index.d.ts").MarkdownEditorOptions} MarkdownEditorOptions */
/** @typedef {import("./ranges.js").Block} Block */
/** @typedef {import("./ranges.js").Guest} Guest */
/** @typedef {NonNullable<ReturnType<typeof renderTable>>} Table */

/**
 * A markdown editor: everything `VimEditor` does, drawn as blocks.
 *
 * The editing core, the ex line, `<leader>F` and autoindent are inherited.
 * Block drawing goes through the same `render` guard as the base editor.
 */
export class MarkdownEditor extends VimEditor {
  /** Parses the text and its fences; the host's `options.languages`. */
  #languages;

  /**
   * @param {HTMLElement} host
   * @param {MarkdownEditorOptions & { input?: never }} options
   */
  constructor(host, options) {
    if (options?.input != null) throw new TypeError("MarkdownEditor requires vi input");
    if (typeof options?.languages?.parse !== "function") {
      throw new TypeError("MarkdownEditor requires options.languages, a LanguageService");
    }
    super(host, options);
    this.#languages = options.languages;
    // `VimEditor`'s constructor draws, before any of these is set, so what a
    // draw reads copes without them.
    /**
     * Block ranges from the last real parse, patched by every edit since.
     * @type {Block[] | null}
     */
    this.blocks = null;
    /** The text those ranges fit; see `catchUp`. */
    this.fits = "";
    /**
     * Injected regions from the same parse, patched the same way.
     * @type {Guest[]}
     */
    this.guests = [];
    /** Highlight spans for guest regions, from the same parse, patched the same way. */
    this.spans = [];
    /** Indent width and comment marker per guest language, fetched once each. */
    this.syntaxes = new Map();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.reparseTimer = undefined;
    /** Bumped by every scheduled reparse, so a slower, older one can't install its result. */
    this.generation = 0;
    this.addHook({
      onKey: (key) => this.stepCell(key),
      onEdit: (_text, edits) => {
        // A whole new text leaves nothing to carry over.
        if (edits === null) this.forgetParse();
        this.scheduleReparse(edits === null ? 0 : undefined);
      },
      onDestroy: () => {
        clearTimeout(this.reparseTimer);
        this.generation += 1;
      },
    });
    this.scheduleReparse(0);
  }

  /** Re-derive block ranges from a real parse, after `delay` ms of quiet. */
  scheduleReparse(delay = 150) {
    clearTimeout(this.reparseTimer);
    const generation = ++this.generation;
    this.reparseTimer = setTimeout(async () => {
      const text = this.editor.text();
      // Every await below can outlast an edit, a newer reparse or the editor.
      // A result for text the buffer no longer holds would be sliced against
      // the wrong bytes, so only the newest parse of the current text goes on.
      const stale = () => generation !== this.generation || this.editor.text() !== text;
      let blocks = null; // fall back to plain text rather than to a wrong shape
      let guests = [];
      let spans = [];
      try {
        const tree = await this.#languages.parse(text, "markdown");
        if (stale()) return;
        blocks = flatten(tree.root);
        guests = guestsOf(tree.root);
        for (const guest of guests) {
          if (this.syntaxes.has(guest.language)) continue;
          const syntax = await this.#languages.syntaxOf(guest.language);
          if (stale()) return;
          this.syntaxes.set(guest.language, syntax);
        }
        // Only guests a draw paints -- inside a top-level code block -- need
        // colour rules; an HTML block's guest is routed for syntax but never
        // painted, so fetching its rules only held the parse up.
        const painted = blocks.filter((block) => PAINTED.has(block.type));
        const inPainted = (guest) => painted.some((block) => guest.start >= block.start && guest.end <= block.end);
        spans = await this.#languages.guestSpans(tree, guests.filter(inPainted));
      } catch {
        blocks = null;
        guests = [];
        spans = [];
      }
      if (stale()) return;
      // All three lists at once, so that each fits the others.
      this.blocks = blocks;
      this.guests = guests;
      this.spans = spans;
      this.fits = text;
      this.render();
    }, delay);
  }

  /**
   * Markdown, unless the cursor is inside a fence that routed to a guest --
   * then that guest's: a ```ruby block behaves as if it were a ruby file, right
   * up to the closing fence.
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
    this.catchUp();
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
    this.catchUp();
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
   * does.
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
   * `<Tab>` and `<S-Tab>` step between cells. A hook rather than a binding,
   * because outside a table `<Tab>` is still vici's jump forward.
   *
   * Normal mode only: in insert mode `<Tab>` inserts a tab.
   */
  stepCell(key) {
    if (key !== "<Tab>" && key !== "<S-Tab>") return false;
    if (this.mode !== "normal" || this.editor.pendingKeys().length > 0) return false;
    if (!this.moveCell(key === "<Tab>" ? 1 : -1)) return false;
    this.render();
    return true;
  }

  draw(revealCaret = true) {
    this.catchUp();
    const text = this.editor.text();
    const bytes = encoder.encode(text);
    const cursor = this.editor.cursor;
    const blocks = this.blocks;

    if (!blocks || blocks.length === 0) {
      this.rendered = null; // super.draw() replaces every node
      super.draw(revealCaret);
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
    // 33 ms draw on a 2,000-line page with 125 fences.
    //
    // A reused node is matched by position, not just by key: identical blocks
    // (every blank-line gap, a repeated `---`) share a key, and handing a node
    // to a different occurrence moves it, which moved hundreds of nodes a
    // keystroke and carried a selection to the wrong copy. So the draw first
    // plans its nodes and `place` matches the plan against the current children
    // from both ends; see there. Every entry names its slot (what it draws, raw
    // or rendered); a caret node is pushed as built, every other one as a key
    // and how to make it.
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
        // plain block below.
        if (tableSlots(text) !== null) {
          cached(slot, `table\0${text}`, () => /** @type {Table} */ (renderTable(text, null, draw)).node);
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
        // holds guest spans too, but its rendered form is prose.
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
    if (!drewCursor) built(undefined, this.caret(""));
    this.rendered = place(this.code, parts, this.rendered ?? new WeakMap());
    this.drawStatus(revealCaret);
  }

  forgetView() {
    this.rendered = null;
  }

  forgetParse() {
    this.blocks = null;
    this.guests = [];
    this.spans = [];
  }

  /**
   * Carry the block, guest and span ranges over to the current text, so that
   * what reads them before the next parse gets ranges that still fit. Whatever
   * reads them calls this first, so it doesn't matter what made the edit. That
   * can be the middle of a key: auto-indent asks for `syntax()` once `o` has
   * opened a line, and on a fence's last line the new line is past the guest's
   * old end.
   */
  catchUp() {
    if (!this.blocks) return;
    const now = this.editor.text();
    if (now === this.fits) return;
    const edit = editRegion(encoder.encode(this.fits), encoder.encode(now));
    this.fits = now;
    this.blocks = shift(this.blocks, edit);
    this.guests = shift(this.guests, edit, { gaps: false });
    this.spans = editedSpans(this.spans, edit);
  }
}
