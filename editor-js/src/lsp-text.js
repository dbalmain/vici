// Conversions between where LSP says something is, a line and a UTF-16 column,
// and where the editor does, a UTF-8 byte offset. They are pure and need no DOM.

/** UTF-8 byte length of one Unicode code point. */
function utf8BytesOf(code) {
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

/**
 * Convert a UTF-16 code-unit offset within `line` to a UTF-8 byte offset.
 * Never splits a surrogate pair or UTF-8 character boundary.
 */
function utf16ToUtf8(line, charOffset) {
  if (charOffset <= 0) return 0;
  const limit = Math.min(charOffset, line.length);
  let bytes = 0;
  for (let i = 0; i < limit; ) {
    const code = line.codePointAt(i);
    const units = code > 0xffff ? 2 : 1;
    if (i + units > limit) break;
    bytes += utf8BytesOf(code);
    i += units;
  }
  return bytes;
}

/** A text's lines, and the byte each starts at. Only LF ends a line, as in vici's own buffer. */
export class LineIndex {
  #lines;
  #starts = [];
  #end;

  constructor(text) {
    this.#lines = text.split("\n");
    let bytes = 0;
    for (const line of this.#lines) {
      this.#starts.push(bytes);
      bytes += utf16ToUtf8(line, line.length) + 1;
    }
    // The last line has no LF after it.
    this.#end = bytes - 1;
  }

  /**
   * The byte offset of an LSP position. One past the last line, which is how
   * servers often write the end of a document, is the end of the text.
   */
  byteAt(position) {
    const line = position?.line ?? 0;
    if (line < 0) return 0;
    if (line >= this.#lines.length) return this.#end;
    return this.#starts[line] + utf16ToUtf8(this.#lines[line], position?.character ?? 0);
  }

  /** The byte offset after the character at an LSP position: the position's own where its line has none. */
  afterCharacter(position) {
    const start = this.byteAt(position);
    const line = this.#lines[position?.line ?? 0] ?? "";
    // A column inside a surrogate pair is the pair's start, so go by the byte.
    const index = byteOffsetToIndex(line, start - (this.#starts[position?.line ?? 0] ?? start));
    return index < line.length ? start + utf8BytesOf(line.codePointAt(index)) : start;
  }

  /** The `{ start, end }` bytes of an LSP range. */
  span(range) {
    const start = this.byteAt(range?.start);
    return { start, end: Math.max(start, this.byteAt(range?.end)) };
  }
}

/**
 * Convert a UTF-8 byte offset in `text` to an LSP 0-based `{ line, character }`
 * position (UTF-16 code units).
 */
export function byteOffsetToPosition(text, byteOffset) {
  const target = Math.max(0, byteOffset);
  let line = 0;
  let character = 0;
  let bytes = 0;
  for (let i = 0; i < text.length && bytes < target; ) {
    const code = text.codePointAt(i);
    const units = code > 0xffff ? 2 : 1;
    const step = utf8BytesOf(code);
    if (bytes + step > target) break;
    bytes += step;
    if (code === 0x0a) {
      line += 1;
      character = 0;
    } else {
      character += units;
    }
    i += units;
  }
  return { line, character };
}

/** The index in the string `text` of a UTF-8 byte offset, clamped to it and to a character. */
export function byteOffsetToIndex(text, byteOffset) {
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index);
    bytes += utf8BytesOf(code);
    if (bytes > byteOffset) break;
    index += code > 0xffff ? 2 : 1;
  }
  return index;
}

/** The UTF-8 byte offset of an index in the string `text`, clamped to it and to a character. */
export function indexToByteOffset(text, index) {
  return utf16ToUtf8(text, index);
}

/**
 * Convert an LSP 0-based `{ line, character }` position (UTF-16 code units)
 * into a clamped UTF-8 byte offset in `text`.
 */
export function positionToByteOffset(text, position) {
  return new LineIndex(text).byteAt(position);
}

/** Convert an LSP `{ start, end }` range to `{ start, end }` UTF-8 byte offsets. */
export function rangeToByteSpan(text, range) {
  return new LineIndex(text).span(range);
}

/**
 * Convert LSP `TextEdit`s against `text` into the `{ from, to, text }` byte
 * edits `VimEditor#applyEdits` takes, ordered by start and then by end. LSP
 * lets an insertion share its start with a replacement, and a server may
 * list the replacement first; applyEdits needs the insertion first, which is
 * also the order VS Code applies them in. The sort is stable, so insertions
 * at one position keep the server's order, as LSP requires.
 */
export function textEditsToByteEdits(text, edits) {
  const lines = new LineIndex(text);
  return edits
    .map(({ range, newText }) => {
      const { start, end } = lines.span(range);
      return { from: start, to: end, text: newText ?? "" };
    })
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

/**
 * Convert LSP `Diagnostic[]` (`{ range, severity, message, ... }`) into UTF-8
 * byte-offset diagnostics suitable for `VimEditor.setDiagnostics()`.
 *
 * An empty range is widened over the character after it, if its line has one,
 * so that there is something to underline.
 */
export function diagnosticsToByteSpans(text, diagnostics) {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) return [];
  const lines = new LineIndex(text);
  return diagnostics
    .filter((diagnostic) => diagnostic?.range)
    .map(({ range, severity, message, source, code }) => {
      const { start, end } = lines.span(range);
      return {
        start,
        end: start === end ? lines.afterCharacter(range.start) : end,
        severity: severity ?? 1,
        message: message ?? "",
        source,
        code,
        range,
      };
    });
}
