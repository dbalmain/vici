// The host-side policy vici does not own, with no DOM.
//
// vici stops where a host has to make a decision, and these are the
// decisions that are pure functions rather than drawing: how a browser
// `KeyboardEvent` becomes a key, what indentation a new line inherits, and
// when a blur might be a keyboard extension's Escape. They live apart from
// `editor.js` so they can be tested without a DOM.

import { viKey } from "@dbalmain/vici";

const encoder = new TextEncoder();

/** How many bytes `text` is, as vici counts. */
export const utf8Length = (text) => encoder.encode(text).length;

/** `text` with every line ending as vici has it. */
export const unixLines = (text) => text.replace(/\r\n?/g, "\n");

// `ignoreBOM` keeps a leading U+FEFF in `text` when `offset` lands past it --
// otherwise `sliceToByte` would return a string one character short of what a
// byte offset into the re-encoded `text` should slice.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** Browser key names and the `InputKey` name of each. */
const NAMED = {
  Escape: "Esc",
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
};

/**
 * One `KeyboardEvent` as vici's lossless `InputKey`, every modifier kept, or
 * null for a key with no name (a bare modifier, a media key) and for one an
 * IME is composing with.
 */
export function inputKeyOf(event) {
  // A key the IME is composing with belongs to the composition, not to vici.
  // Chrome reports it as `Process` with keyCode 229; some platforms send the
  // real key with `isComposing` set. The composed text arrives at
  // `compositionend` instead. Before the view was editable no IME engaged on
  // it, so this never fired; see `EDITABLE`.
  if (event.isComposing || event.keyCode === 229) return null;
  const key = Object.hasOwn(NAMED, event.key)
    ? NAMED[event.key]
    : /^F([1-9]|1[0-9]|2[0-4])$/.test(event.key) || [...event.key].length === 1
      ? event.key
      : null;
  if (key === null) return null;
  return {
    key,
    ctrl: Boolean(event.ctrlKey),
    alt: Boolean(event.altKey),
    shift: Boolean(event.shiftKey),
    meta: Boolean(event.metaKey),
  };
}

/** Resolve Plain's editor shortcuts when a layout supplies a non-ASCII key. */
export function plainInputKeyOf(event) {
  const input = inputKeyOf(event);
  if (input !== null && (input.ctrl || input.meta) && !input.alt
      && /^[^\x00-\x7F]$/u.test(input.key) && /^Key[AYZ]$/.test(event.code)) {
    return { ...input, key: event.code[3] };
  }
  return input;
}

/**
 * One `KeyboardEvent` as vi spells it, or null for a key vi has no name for.
 * This is vici's `viKey` over `inputKeyOf`, so its rules are vici's: Ctrl is
 * the only modifier read, and Shift only as `<S-Tab>`. Alt is left alone
 * because a browser gives us the composed character for it and vici's `<M-x>`
 * expects the base one; getting that wrong silently would be worse than not
 * binding it.
 */
export function keyOf(event) {
  const input = inputKeyOf(event);
  return input === null ? null : viKey(input);
}

/** Whether `key` is Escape, under either of its spellings: Ctrl-[ is the same key to vi. */
export const isEscape = (key) => key === "<Esc>" || key === "<C-[>";

/**
 * The attributes that make the view an editable element to the page, and the
 * ones that stop anything treating it as a text field it may write into.
 *
 * Why editable at all: keyboard extensions decide whether a keystroke is a
 * command or typing by asking whether focus is in an editable element. Vimium
 * (`DomUtils.isEditable`) counts an `<input>` of a text-like type, a
 * `<textarea>`, a `<select>` and anything `isContentEditable`; a focusable
 * `div` is none of those, so with the view as a plain `tabindex` element `o`
 * opened Vimium's Vomnibar instead of reaching vici.
 *
 * `contenteditable` rather than a hidden `<textarea>` taking the keys: the view
 * keeps focus, so its `:focus` styling, the caret drawn in it and a mouse
 * selection in it all behave as before, and Cmd-C still copies that selection
 * natively. A textarea would hold its own (empty) selection and copy that.
 * The price is that the browser now considers itself free to edit the view,
 * so `VimEditor` cancels browser edits and feeds standalone
 * text commits to vici. The browser draws live IME preedit until the editor
 * can redraw from the buffer at composition end.
 *
 * The rest keep other tools off it: no spellcheck squiggles, no mobile
 * autocorrect or capitalisation, and Grammarly's documented opt-outs, since
 * it attaches to editable elements.
 */
export const EDITABLE = {
  contenteditable: "true",
  spellcheck: "false",
  autocorrect: "off",
  autocapitalize: "off",
  translate: "no",
  "data-gramm": "false",
  "data-gramm_editor": "false",
  "data-enable-grammarly": "false",
};

/**
 * Whether a blur of the view is a candidate for a keyboard extension's Escape.
 *
 * Vimium's insert mode -- the mode it is in whenever focus is editable, which
 * `EDITABLE` now makes it -- passes every key through to the page except
 * Escape (and Ctrl-[ by default): those it suppresses in a capturing listener
 * that runs before ours and answers by calling `blur()` on the focused
 * element. So `<Esc>` never arrives as a keydown; it arrives as a blur, and
 * leaving insert mode would instead leave the editor. Surfingkeys does the
 * same.
 *
 * A blur with nowhere for focus to go (`relatedTarget` null), while the page
 * still has focus, the view is still in the document, and no pointer went
 * down just before, can be a script's `blur()`. A click elsewhere in the
 * document has a pointerdown, and tabbing away can name the target. The
 * editor rechecks after the event because focus can still move to a parent
 * document, window or tab.
 *
 * @param {object} blur
 * @param {boolean} blur.relatedTarget whether the blur names where focus went
 * @param {boolean} blur.documentHasFocus `document.hasFocus()` at the blur
 * @param {boolean} blur.connected whether the view is still in the document
 * @param {number} blur.sincePointer ms since the last pointerdown anywhere
 */
export function extensionEscape({ relatedTarget, documentHasFocus, connected, sincePointer }) {
  return !relatedTarget && documentHasFocus && connected && sincePointer > POINTER_WINDOW_MS;
}

/** How recent a pointerdown must be to own a blur. Generous: a press-to-blur is one task. */
export const POINTER_WINDOW_MS = 500;

/** Bytes 0..offset of `text`, decoded -- vici counts in UTF-8, the DOM in UTF-16. */
export function sliceToByte(text, offset) {
  return decoder.decode(encoder.encode(text).subarray(0, offset));
}

/**
 * The whitespace a new line inherits, plus a continued comment marker.
 *
 * Deliberately textual rather than tree-driven. This runs on every `<CR>` in
 * insert mode, and a parse per keystroke is exactly the cost Q1 measured and
 * chose not to pay; the previous line's own prefix is enough to be right in
 * every case a human would notice, and wrong only where they would have fixed
 * it with `<leader>F` anyway.
 */
export function continuation(previousLine, { indent, lineComment, openers = "([{" }) {
  const leading = /^[ \t]*/.exec(previousLine)?.[0] ?? "";
  const body = previousLine.slice(leading.length);
  if (lineComment && body.startsWith(lineComment)) {
    const gap = /^\s*/.exec(body.slice(lineComment.length))?.[0] ?? "";
    return leading + lineComment + (gap.startsWith(" ") ? " " : "");
  }
  const trimmed = body.trimEnd();
  const last = trimmed[trimmed.length - 1];
  if (last && openers.includes(last)) return leading + " ".repeat(indent);
  return leading;
}

// -- decorations (highlight spans and diagnostics) ---------------------
//
// Pure byte-range arithmetic shared by `VimEditor` when a host supplies
// external highlight spans or diagnostics. Kept here with no DOM and no
// imports so it is unit-tested in Node.

/** `string.escape` paints as both `hl-string` and `hl-string-escape`. */
export function scopeClass(scope) {
  if (!scope) return "";
  const parts = scope.split(".");
  return parts.map((_, i) => `hl-${parts.slice(0, i + 1).join("-")}`).join(" ");
}

const DIAG_CLASSES = new Map([
  [1, "vici-diag-error"],
  [2, "vici-diag-warning"],
  [3, "vici-diag-info"],
  [4, "vici-diag-hint"],
]);

/** What finds an underlined range, or an empty line's marker, in the view. */
export const DIAG_SELECTOR = [...DIAG_CLASSES.values()].map((name) => `.${name}`).join(", ");

/** CSS class for an LSP DiagnosticSeverity (1=Error, 2=Warning, 3=Info, 4=Hint). */
export function diagClass(severity) {
  return DIAG_CLASSES.get(severity) ?? "vici-diag-info";
}

/**
 * Shift sorted byte-offset spans across one vici edit `{ startByte, oldEndByte, newEndByte }`.
 *
 * A span wholly before the edit stays, a span wholly after it slides by the
 * byte delta, and any span overlapping or touching the edited region is dropped
 * until the host supplies fresh spans -- as `vici-markdown` does for its own.
 */
export function shiftSpans(spans, edit) {
  if (!spans || spans.length === 0) return [];
  const { startByte, oldEndByte, newEndByte } = edit;
  const delta = newEndByte - oldEndByte;
  const out = [];
  for (const span of spans) {
    const empty = span.start === span.end;
    if (empty ? span.end < startByte : span.end <= startByte) {
      out.push(span);
    } else if (empty ? span.start > oldEndByte : span.start >= oldEndByte) {
      out.push({ ...span, start: span.start + delta, end: span.end + delta });
    }
  }
  return out;
}

// Built on demand: constructing one costs milliseconds an ASCII buffer never needs.
let segmenter = null;

/**
 * Where to paint `diagnostics` (sorted, byte offsets into `bytes`, the UTF-8
 * text). A zero-width one ("expected a value here") covers nothing to
 * underline, so it is widened, for display only. A point on a boundary marks
 * the grapheme before it, or the first one when it is at the start of a
 * non-empty line. A point inside a multibyte character marks that character.
 * An empty line has neither: its offset goes in `marks`, for a marker of its own.
 */
export function displayDiagnostics(bytes, diagnostics) {
  if (!diagnostics.some((diag) => diag.start === diag.end)) return { ranges: diagnostics, marks: [] };
  const ranges = [];
  const severities = new Map();
  for (const diag of diagnostics) {
    if (diag.start !== diag.end) {
      ranges.push(diag);
      continue;
    }
    const origin = Math.max(0, Math.min(bytes.length, diag.start));
    // A continuation byte belongs to the character that starts at its lead.
    // Floor at 0: `lastIndexOf` treats a negative index as an offset from the end.
    let at = origin;
    while (at > 0 && (bytes[at] & 0xc0) === 0x80) at -= 1;
    const inside = at !== origin;
    const lineStart = at === 0 ? 0 : bytes.lastIndexOf(0x0a, at - 1) + 1;
    const newline = bytes.indexOf(0x0a, at);
    const line = bytes.subarray(lineStart, newline < 0 ? bytes.length : newline);
    if (line.length === 0) {
      const severity = diag.severity ?? 1;
      severities.set(at, Math.min(severity, severities.get(at) ?? severity));
      continue;
    }
    let start = inside ? at - lineStart : Math.max(0, at - lineStart - 1);
    let size = 1;
    if (line.some((byte) => byte >= 0x80)) {
      segmenter ??= new Intl.Segmenter();
      const text = decoder.decode(line);
      const upto = decoder.decode(line.subarray(0, at - lineStart)).length;
      const index = inside ? Math.min(upto, Math.max(0, text.length - 1)) : Math.max(0, upto - 1);
      const grapheme = segmenter.segment(text).containing(index);
      start = utf8Length(text.slice(0, grapheme.index));
      size = utf8Length(grapheme.segment);
    }
    // Invalid UTF-8 re-encodes longer than the line. Stay on this line.
    if (start > line.length) start = line.length;
    if (start + size > line.length) size = line.length - start;
    ranges.push({ ...diag, start: lineStart + start, end: lineStart + start + size });
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const marks = [...severities].map(([at, severity]) => ({ at, severity })).sort((a, b) => a.at - b.at);
  return { ranges, marks };
}

/**
 * The bytes the diagnostic drawn at byte `at` is drawn over: the most severe
 * one's, or the shortest of those.
 */
export function drawnDiagnosticAt(text, diagnostics, at) {
  const [range] = displayDiagnostics(encoder.encode(text), diagnostics)
    .ranges.filter(({ start, end }) => start <= at && at < end)
    .sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1) || a.end - a.start - (b.end - b.start));
  return range === undefined ? { start: at, end: at } : { start: range.start, end: range.end };
}

/**
 * Each piece of `text`, or null if one starts or ends inside a character, as a
 * stale decoration's can.
 */
export function pieceTexts(text, bytes, pieces) {
  const texts = pieces.map(({ start, end }) => decoder.decode(bytes.subarray(start, end)));
  return texts.join("") === text ? texts : null;
}

/**
 * Partition `[0, byteLength)` into disjoint pieces merging sorted highlight
 * `spans` (`{ start, end, scope }`) and `diagnostics` (`{ start, end, severity }`).
 *
 * Returns `null` when neither list produces any in-bounds range, so the caller
 * stays on the plain `drawText` fast path. When multiple diagnostics overlap a
 * piece, the most severe (lowest LSP severity number) wins.
 */
export function decorationPieces(byteLength, spans = [], diagnostics = []) {
  if (byteLength <= 0 || (spans.length === 0 && diagnostics.length === 0)) return null;
  const pts = new Set([0, byteLength]);
  let any = false;
  for (const span of spans) {
    if (!span.scope) continue;
    const from = Math.max(0, Math.min(byteLength, span.start));
    const to = Math.max(0, Math.min(byteLength, span.end));
    if (to > from) {
      pts.add(from);
      pts.add(to);
      any = true;
    }
  }
  for (const diag of diagnostics) {
    const from = Math.max(0, Math.min(byteLength, diag.start));
    const to = Math.max(0, Math.min(byteLength, diag.end));
    if (to > from) {
      pts.add(from);
      pts.add(to);
      any = true;
    }
  }
  if (!any) return null;
  const cuts = [...pts].sort((a, b) => a - b);
  const pieces = [];
  let si = 0;
  let di = 0;
  for (let i = 0; i < cuts.length - 1; i += 1) {
    const start = cuts[i];
    const end = cuts[i + 1];
    while (si < spans.length && spans[si].end <= start) si += 1;
    while (di < diagnostics.length && diagnostics[di].end <= start) di += 1;
    let scope = null;
    for (let k = si; k < spans.length && spans[k].start < end; k += 1) {
      if (spans[k].scope && spans[k].start <= start && spans[k].end >= end) {
        scope = spans[k].scope;
        break;
      }
    }
    let severity = null;
    for (let k = di; k < diagnostics.length && diagnostics[k].start < end; k += 1) {
      if (diagnostics[k].start <= start && diagnostics[k].end >= end) {
        const sev = diagnostics[k].severity ?? 1;
        if (severity === null || sev < severity) severity = sev;
      }
    }
    const prev = pieces[pieces.length - 1];
    if (prev && prev.scope === scope && prev.severity === severity) {
      prev.end = end;
    } else {
      pieces.push({ start, end, scope, severity });
    }
  }
  return pieces;
}

/**
 * `text` cut where its highlight changes, each part with the classes the view
 * paints it with, or "" for none. For a host's own code blocks.
 */
export function highlightRuns(text, spans) {
  const bytes = encoder.encode(text);
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const pieces = decorationPieces(bytes.length, sorted);
  const texts = pieces === null ? null : pieceTexts(text, bytes, pieces);
  if (pieces === null || texts === null) return text === "" ? [] : [{ text, className: "" }];
  return pieces.map(({ scope }, i) => ({ text: texts[i], className: scopeClass(scope) }));
}
