import { sliceToByte } from "./host.js";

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


/** The bytes inserted by replayable keys and still present in this undo group. */
function typedRanges(edits, quiet) {
  let ranges = [];
  for (const edit of edits) {
    const { startByte, oldEndByte, newEndByte } = edit;
    ranges = shiftInserted(ranges, startByte, oldEndByte, newEndByte);
    if (!quiet.has(edit) && newEndByte > startByte) ranges = addInserted(ranges, startByte, newEndByte);
  }
  return ranges;
}

/** Replay only the part of the replacement that vi could reproduce from keys. */
export function applyViCompletion(editor, from, to, newText, edits, quiet) {
  const cursor = editor.cursor;
  const text = editor.text();
  function quietReplace(from, to, text, placeAfter) {
    try {
      if (placeAfter) editor.replaceRange(from, to, text);
      else editor.applyEdits([{ from, to, text }], { joinInsert: true });
    } catch (error) {
      if (error?.name !== "EditError") throw error;
      return false;
    }
    return true;
  }

  const buf = editor.editor.buffer;
  const rowStart = buf.rowStart(buf.rowOf(cursor));
  const existing = buf.textIn(from, to);
  // What is already there and stays: usually the whole prefix.
  const kept = commonPrefix(existing, newText);
  const keptEnd = from + utf8Length(kept);
  if (to === cursor && keptEnd >= rowStart) {
    // <BS> only for graphemes this insert session typed and still has,
    // so `.` on another line cannot delete more than those keys would.
    // A suffix already in the buffer, and a grapheme the session did
    // not type, is replaced without keys (Finding 2.6, B8).
    const typed = typedRanges(edits, quiet);
    const limit = backspaceLimit(buf, cursor, keptEnd, typed);
    const sessionHas = limit < cursor || overlapsRanges(typed, from, to);
    if (!sessionHas && keptEnd < cursor) {
      quietReplace(from, to, newText, true);
    } else if (limit > keptEnd && !quietReplace(keptEnd, limit, "", false)) {
      quietReplace(from, to, newText, true);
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
    quietReplace(from, to, newText, true);
  }
}
