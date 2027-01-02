// Layer tests, for the seams the 481 editor cases cannot see: key notation
// errors, buffer geometry, history bracketing, and the row index's pending
// shift — which no small fixture would ever stress.

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

import { bindingHelp, objectDoes, plainHelp, B_HOST, L_VISUAL, Editor, EditError, editsBetween, TextBuffer, Document, keys, key, render, vim, Keymap, L_NORMAL, Plain, MAX_INDENT_WIDTH, Surface, PAST_END, viKey, inputKey, shift, NORMAL, VISUAL, VISUAL_LINE } from '../src/index.js';
import { noteCheckpoint, walkDocumentHistory } from '../src/document.js';
import { KeyError } from '../src/keys.js';
import * as C from '../src/command.js';
import * as M from '../src/motion.js';
import { anchored, stripCuts, utf8Length } from '../src/diff.js';
import { parseCases } from './oracle.js';

test('aliases parse to their canonical keys', () => {
  for (const [spec, expected] of [
    ['<Esc>', '<Esc>'],
    ['<Enter>', '<CR>'],
    ['<Return>', '<CR>'],
    ['<Space>', '<Space>'],
    ['<lt>', '<lt>'],
    ['<gt>', '>'],
    ['<F12>', '<F12>'],
    ['<C-->', '<C-->'],
    ['<C-A-x>', '<C-M-x>'],
  ]) {
    assert.equal(key(spec), expected, spec);
  }
});

test('shift normalises characters but not key codes', () => {
  assert.equal(key('<S-a>'), 'A');
  assert.equal(key('A'), 'A');
  assert.equal(key('<S-Tab>'), '<S-Tab>');
});

test('<C-i> is <Tab> however it arrives', () => {
  // A terminal sends one byte for both, so a binding written either way has to
  // answer both — and one interned spelling has to win.
  assert.equal(key('<C-i>'), '<Tab>');
  assert.equal(key('<C-I>'), '<Tab>');
  assert.equal(key('<C-S-i>'), '<Tab>');
  assert.equal(render([key('<C-i>')]), '<Tab>');
  // A second modifier is a key the terminal is not collapsing, so the fold must
  // not reach it.
  assert.equal(key('<C-M-i>'), '<C-M-i>');
  // Keys are strings, so a host can hand-write one without parsing it. The
  // editor's own door has to fold it too, or the binding is unreachable.
  for (const spelling of ['<C-i>', '<C-I>', '<C-S-i>', '<S-C-I>']) {
    assert.equal(key(spelling), '<Tab>');
    const editor = new Editor('a\nb\nc');
    editor.handleKeys(keys('G<C-o>'));
    editor.handleKey(spelling);
    assert.equal(editor.cursorPoint().row, 2, spelling);
  }
});

test('<C-[> is <Esc> however it arrives', () => {
  assert.equal(key('<C-[>'), '<Esc>');
  assert.equal(key('<C-S-[>'), '<Esc>');
  assert.equal(render([key('<C-[>')]), '<Esc>');
  // Extra modifiers keep the chord distinct from bare Esc.
  assert.equal(key('<C-M-[>'), '<C-M-[>');
  // Direct string key via handleKey (as a browser host emits) works in every mode.
  for (const spelling of ['<C-[>', '<C-S-[>', '<S-C-[>']) {
    assert.equal(key(spelling), '<Esc>');
    const insert = new Editor('login');
    insert.handleKeys(['2', 'i', '#', spelling]);
    assert.equal(insert.text(), '##login', spelling);
    assert.equal(insert.mode, 0, spelling);
  }
  const alt = new Editor('login');
  alt.handleKeys(['i', '<C-M-[>']);
  assert.equal(alt.mode, C.INSERT);

  const replace = new Editor('abcdef');
  replace.handleKeys(['R', 'X', '<C-[>']);
  assert.equal(replace.text(), 'Xbcdef');
  assert.equal(replace.mode, 0);

  const visual = new Editor('hello world');
  visual.handleKeys(['v', 'l', '<C-[>']);
  assert.equal(visual.mode, 0);
  assert.equal(visual.selection(), null);

  const pending = new Editor('hello world');
  pending.handleKeys(['d', '<C-[>', 'l']);
  assert.equal(pending.text(), 'hello world');
  assert.equal(pending.cursor, 1);
});

test('malformed notation reports parse errors', () => {
  assert.throws(() => keys('<C-d'), KeyError);
  assert.throws(() => keys('<Nope>'), KeyError);
  assert.throws(() => keys('<'), KeyError);
});

test('a key sequence round-trips through its rendering', () => {
  for (const spec of ['2dw', 'cwSELECT<Esc>', '<C-r>u', 'qa~jq200@a', '/needle<CR>n', 'ds(']) {
    assert.equal(render(keys(spec)), spec, spec);
  }
});

test('rows are counted by LF only', () => {
  const buffer = new TextBuffer('a\rb\nc');
  assert.equal(buffer.rowCount, 2);
  assert.equal(buffer.textIn(buffer.rowStart(0), buffer.rowContentEnd(0)), 'a\rb');
  assert.deepEqual(buffer.pointAt(4), { row: 1, col: 0 });
});

test('crlf is preserved as a single terminator', () => {
  const buffer = new TextBuffer('a\r\nb');
  assert.equal(buffer.rowStart(0), 0);
  assert.equal(buffer.rowEnd(0), 3);
  assert.equal(buffer.rowContentEnd(0), 1);
  assert.equal(buffer.toString(), 'a\r\nb');
});

test('lone CR at EOF is excluded from row content', () => {
  const buffer = new TextBuffer('a\r');
  assert.equal(buffer.rowStart(0), 0);
  assert.equal(buffer.rowEnd(0), 2);
  assert.equal(buffer.rowContentEnd(0), 1);
  assert.equal(buffer.textIn(buffer.rowStart(0), buffer.rowContentEnd(0)), 'a');
});

test('an empty buffer has one empty row', () => {
  const buffer = new TextBuffer();
  assert.equal(buffer.length, 0);
  assert.equal(buffer.rowCount, 1);
  assert.equal(buffer.rowContentEnd(0), 0);
  assert.deepEqual(buffer.pointAt(0), { row: 0, col: 0 });
});

test('byte offsets are UTF-8, and columns are byte offsets within a row', () => {
  const buffer = new TextBuffer('-- café\nx');
  assert.equal(buffer.length, 10);
  // `é` occupies bytes 6 and 7, so the position after it is column 8, not 7 —
  // the whole point of byte columns.
  assert.deepEqual(buffer.pointAt(8), { row: 0, col: 8 });
  assert.deepEqual(buffer.pointAt(9), { row: 1, col: 0 });
  assert.equal(buffer.charAt(6), 'é'.codePointAt(0));
  assert.equal(buffer.nextChar(6), 8);
  assert.equal(buffer.prevChar(8), 6);
});

test('nested groups are one undo step', () => {
  const document = new Document('');
  document.beginGroup(0);
  document.beginGroup(0);
  document.replace(0, 0, 'a');
  document.endGroup(1);
  document.replace(1, 1, 'b');
  document.endGroup(2);
  assert.equal(document.undoDepth, 1);
  document.undo();
  assert.equal(document.buffer.toString(), '');
});

test('a new change truncates the redo tail', () => {
  const document = new Document('a');
  document.replace(1, 1, 'b');
  document.undo();
  assert.equal(document.redoDepth, 1);
  document.replace(1, 1, 'c');
  assert.equal(document.redoDepth, 0);
  assert.equal(document.buffer.toString(), 'ac');
});

test('a limit discards the oldest steps', () => {
  const document = new Document('');
  document.setLimit(2);
  for (const [at, text] of [[0, 'a'], [1, 'b'], [2, 'c']]) {
    document.replace(at, at, /** @type {string} */ (text));
  }
  assert.equal(document.undoDepth, 2);
  document.undo();
  document.undo();
  assert.equal(document.buffer.toString(), 'a');
  assert.equal(document.undo().changes.length, 0);
});

// Kimi review 2: each undone step redoes onto the one before it, so a limit
// that cuts into the redo tail keeps its near end. Applied steps go first, as
// the oldest. Appending makes a wrong kept step land out of range; prepending
// makes it apply cleanly to the wrong text. Mirrors Rust's
// `a_limit_cuts_the_redo_tail_from_its_far_end`.

test('a limit cuts the redo tail from its far end', () => {
  for (const append of [true, false]) {
    /** The text after the first `n` inserts. @param {number} n */
    const text = (n) => {
      const made = 'abcd'.slice(0, n);
      return append ? made : [...made].reverse().join('');
    };
    for (const [undone, limit, kept, redone] of [
      [4, 1, 0, 1],
      [4, 2, 0, 2],
      [3, 1, 1, 2],
      [2, 1, 2, 3],
      [1, 2, 3, 4],
    ]) {
      const document = new Document('');
      ['a', 'b', 'c', 'd'].forEach((letter, at) => {
        const start = append ? at : 0;
        document.replace(start, start, letter);
      });
      for (let i = 0; i < undone; i++) document.undo();
      document.setLimit(limit);
      const label = `append ${append}, undone ${undone}, limit ${limit}`;
      assert.equal(document.buffer.toString(), text(kept), label);
      assert.equal(document.undoDepth + document.redoDepth, limit, label);
      while (document.redo().changes.length > 0);
      assert.equal(document.buffer.toString(), text(redone), label);
    }
  }
});

test('groups record directed selection before and after', () => {
  const document = new Document('hello world');
  document.beginGroup(6, { anchor: 11, cursor: 6 });
  document.replace(6, 11, 'there');
  document.endGroup(11, null);

  const undone = document.undo();
  assert.deepEqual(
    [undone.cursor, undone.selection],
    [6, { anchor: 11, cursor: 6 }],
  );
  const redone = document.redo();
  assert.deepEqual([redone.cursor, redone.selection], [11, null]);
});

test('checkpoints are recorded on the first actual change', () => {
  const document = new Document('abcdefgh');
  document.beginGroup(null);
  noteCheckpoint(document, 7);
  document.replace(0, 1, 'a'); // No-op: it does not start the step.
  document.replace(7, 8, ''); // First actual change had no checkpoint.
  document.beginGroup(0);
  noteCheckpoint(document, 7);
  document.replace(0, 2, '');
  document.endGroup(0);
  document.endGroup(null);
  /** @type {unknown} */
  let saved = 'unwalked';
  const undone = walkDocumentHistory(document, 'undo', (checkpoint) => (saved = checkpoint));
  assert.equal(document.buffer.toString(), 'abcdefgh');
  assert.deepEqual([undone.cursor, saved], [null, undefined]);
});

test('walks hand over the checkpoint and keep what the walk returns', () => {
  const document = new Document('');
  noteCheckpoint(document, 1);
  document.replace(0, 0, 'a');
  /** @type {unknown[]} */
  const seen = [];
  walkDocumentHistory(document, 'undo', (checkpoint) => (seen.push(checkpoint), 2));
  walkDocumentHistory(document, 'redo', (checkpoint) => (seen.push(checkpoint), checkpoint));
  // The public walk leaves the checkpoint alone.
  document.undo();
  walkDocumentHistory(document, 'redo', (checkpoint) => (seen.push(checkpoint), null));
  // Returning nothing drops it.
  walkDocumentHistory(document, 'undo', (checkpoint) => (seen.push(checkpoint), checkpoint));
  assert.deepEqual(seen, [1, 2, 2, undefined]);
});

// A walk runs interpreter code and may throw. It runs before the history
// moves, so a caught throw leaves the history matching the buffer.

test('a walk that throws leaves the history where it was', () => {
  const document = new Document('');
  document.replace(0, 0, 'a');
  document.replace(1, 1, 'b');
  const boom = () => {
    throw new Error('walk');
  };
  assert.throws(() => walkDocumentHistory(document, 'undo', boom), /walk/);
  assert.deepEqual([document.buffer.toString(), document.undoDepth], ['ab', 2]);
  document.undo();
  assert.equal(document.buffer.toString(), 'a');
  assert.throws(() => walkDocumentHistory(document, 'redo', boom), /walk/);
  assert.deepEqual([document.buffer.toString(), document.redoDepth], ['a', 1]);
  document.redo();
  assert.equal(document.buffer.toString(), 'ab');
});

test('public Document history keeps interpreter checkpoints private', () => {
  const editor = new Editor('abcdefgh');
  editor.typeKeys('lvld');
  const document = editor.doc;
  assert.equal('nextCheckpoint' in document, false);
  assert.equal('openCheckpoint' in document, false);
  assert.equal('visual' in document.groups[0], false);
  assert.equal('checkpoint' in document.groups[0], false);
  // Even a caller passing an extra argument to public undo cannot exchange
  // the saved marks with its own. Only vi's history entry point can do so.
  const other = { anchor: { row: 0, col: 4 }, cursor: { row: 0, col: 5 }, linewise: false };
  assert.equal('visual' in Reflect.apply(document.undo, document, [other]), false);
  /** @type {unknown} */
  let saved = null;
  walkDocumentHistory(document, 'redo', (checkpoint) => (saved = checkpoint));
  assert.deepEqual(saved, {
    anchor: { row: 0, col: 1 },
    cursor: { row: 0, col: 2 },
    linewise: false,
  });
});

test('Document.depth tracks open undo group nesting', () => {
  const document = new Document('abc');
  assert.equal(document.depth, 0);
  document.beginGroup(0);
  assert.equal(document.depth, 1);
  document.beginGroup(0);
  assert.equal(document.depth, 2);
  document.endGroup(0);
  assert.equal(document.depth, 1);
  document.endGroup(0);
  assert.equal(document.depth, 0);
  document.endGroup(0);
  assert.equal(document.depth, 0);
});

/**
 * The row index answers from a pending shift rather than rewriting every entry
 * after an edit. This walks it against a from-scratch recomputation, which is
 * the only way to catch a pivot that drifts.
 */
test('the row index survives edits in any order', () => {
  let state = 12345;
  const next = () => {
    state = (state * 1103515245 + 12345) >>> 0;
    return state / 0x100000000;
  };
  const document = new Document('one\ntwo\nthree\nfour\nfive\n');
  for (let step = 0; step < 400; step += 1) {
    const buffer = document.buffer;
    const at = Math.floor(next() * (buffer.length + 1));
    const end = Math.min(at + Math.floor(next() * 4), buffer.length);
    const text = ['', 'x', '\n', 'ab\ncd', '\n\n', 'héllo\n'][Math.floor(next() * 6)];
    // Only edit on character boundaries, as every caller above this layer does.
    const start = buffer.rowStart(buffer.rowOf(at));
    document.replace(start, Math.max(start, buffer.rowStart(buffer.rowOf(end))), text);

    const expected = [0];
    const whole = buffer.toString();
    for (let i = 0; i < whole.length; i += 1) {
      if (whole[i] === '\n' && i + 1 <= whole.length) expected.push(Buffer.byteLength(whole.slice(0, i + 1)));
    }
    const actual = [];
    for (let row = 0; row < buffer.rowCount; row += 1) actual.push(buffer.rowStart(row));
    assert.deepEqual(actual, expected, `after step ${step}`);
    assert.equal(buffer.rowCount, expected.length);
    for (let row = 0; row < buffer.rowCount; row += 1) {
      assert.equal(buffer.rowOf(buffer.rowStart(row)), row, `row ${row} after step ${step}`);
    }
  }
});

test('the gap grows without losing text', () => {
  const document = new Document('');
  let expected = '';
  for (let i = 0; i < 500; i += 1) {
    const text = i % 7 === 0 ? '\n' : String.fromCharCode(97 + (i % 26));
    document.replace(0, 0, text);
    expected = text + expected;
    if (i % 50 === 0) assert.equal(document.buffer.toString(), expected);
  }
  assert.equal(document.buffer.toString(), expected);
  assert.equal(document.buffer.length, expected.length);
});

test('the register decodes only when asked, and yanks whole rows linewise', () => {
  const editor = new Editor('one\ntwo\nthree');
  editor.typeKeys('yy');
  assert.equal(editor.register.linewise, true);
  assert.equal(editor.register.text, 'one\n');
  editor.typeKeys('Gyy');
  // The final row has no terminator; a linewise yank still ends in one.
  assert.equal(editor.register.text, 'three\n');
});

test('a rebound key changes behaviour end to end', () => {
  const keymap = vim();
  keymap.bind(L_NORMAL, 'j', { b: 2, motion: { k: M.UP } });
  keymap.bind(L_NORMAL, 'k', { b: 2, motion: { k: M.DOWN } });
  const editor = new Editor('one\ntwo\nthree', keymap);
  editor.typeKeys('k');
  assert.deepEqual(editor.cursorPoint(), { row: 1, col: 0 });
  editor.typeKeys('gg');
  editor.typeKeys('dk');
  assert.equal(editor.text(), 'three');
});

test('host jumps clamp to a grapheme, and the list is capped', () => {
  const editor = new Editor('a🇦🇺');
  for (let i = 0; i <= 100; i += 1) editor.jumpTo(Number.MAX_SAFE_INTEGER);
  assert.equal(editor.cursor, 1);
  assert.equal(editor.jumps.length, 100);
  assert.ok(editor.jumps.every((jump) => jump === 1));
  editor.setText('new');
  assert.equal(editor.jumps.length, 0);
  assert.equal(editor.mark('a'), null);
});

test('setText ends an open insert session', () => {
  // [keys before, keys after, text then, what `.` repeats]
  for (const [before, after, text, change] of [
    ['i', 'ix<Esc>u', 'new', 'ix<Esc>'],
    ['iab', 'u', 'abone a b c', ''],
    ['iab', 'uu', 'one a b c', ''],
    ['iab', 'xu', 'new', 'x'],
    ['iab', 'x.', 'w', 'x'],
    ['Rab', 'xu', 'new', 'x'],
    ['cwab', 'xu', 'new', 'x'],
    // The count and the unfinished change go with the session.
    ['x3iab', '<Esc>', 'new', 'x'],
    ['x3iab', 'iy<Esc>', 'ynew', 'iy<Esc>'],
  ]) {
    const editor = new Editor('one a b c');
    editor.typeKeys(before);
    editor.setText('new');
    assert.equal(editor.mode, 0);
    assert.equal(editor.mark('^'), null);
    editor.typeKeys(after);
    assert.equal(editor.text(), text, `${before} ${after}`);
    assert.equal(render(editor.lastChange), change, `${before} ${after}`);
  }
});

test('effects carry edits in tree-sitter shape', () => {
  const editor = new Editor('select id, name\nfrom users');
  const effects = editor.typeKeys('cwSELECT<Esc>');
  assert.equal(editor.text(), 'SELECT id, name\nfrom users');
  const edits = effects.filter((effect) => effect.type === 'edit');
  assert.ok(edits.length > 0);
  for (const effect of edits) {
    const edit = /** @type {{ type: 'edit', edit: any }} */ (effect).edit;
    assert.ok(edit.startByte <= edit.oldEndByte);
    assert.deepEqual(Object.keys(edit).sort(), [
      'newEndByte',
      'newEndPoint',
      'oldEndByte',
      'oldEndPoint',
      'startByte',
      'startPoint',
    ]);
  }
});

test('every refusal is an EditError with its kind and ranges, and changes nothing', () => {
  // The fixtures pin the messages; this pins what a host matches on. Each
  // batch starts with a valid edit, so applying as it checks would leave
  // "Cart" behind. `Malformed` is the one kind Rust's types rule out.
  const valid = { from: 0, to: 1, text: 'C' };
  /** @type {[any, any, Record<string, unknown>][]} */
  const cases = [
    ['not an array', undefined, { kind: 'Malformed', index: null }],
    [[valid, null], undefined, { kind: 'Malformed', index: 1 }],
    [[valid, { from: 1.5, to: 2, text: 'x' }], undefined, { kind: 'Malformed', index: 1 }],
    [[valid, { from: '4', to: 4, text: 'x' }], undefined, { kind: 'Malformed', index: 1 }],
    [[valid, { from: -1, to: 0, text: 'x' }], undefined, { kind: 'Malformed', index: 1 }],
    [[valid, { from: 4, to: 4, text: undefined }], undefined, { kind: 'Malformed', index: 1 }],
    [[valid, { from: 6, to: 4, text: 'x' }], undefined, { kind: 'Reversed', edit: { from: 6, to: 4 } }],
    [[valid, { from: 13, to: 13, text: '!' }], undefined, { kind: 'PastEnd', edit: { from: 13, to: 13 }, len: 12 }],
    // Only the end is inside `é`: a check of the start alone passes it.
    [[valid, { from: 5, to: 11, text: 'e' }], undefined, { kind: 'SplitsChar', edit: { from: 5, to: 11 }, at: 11 }],
    [
      [valid, { from: 5, to: 9, text: 'x' }, { from: 2, to: 6, text: 'y' }],
      undefined,
      { kind: 'Overlap', first: { from: 2, to: 6 }, second: { from: 5, to: 9 } },
    ],
    [[valid], { cursorAfter: 1 }, { kind: 'NoSuchEdit', index: 1, count: 1 }],
    [[valid], { cursorAfter: 0.5 }, { kind: 'NoSuchEdit', index: 0.5, count: 1 }],
    [[valid], { cursorAfter: '0' }, { kind: 'NoSuchEdit', index: '0', count: 1 }],
  ];
  for (const [edits, options, expected] of cases) {
    const editor = new Editor('cart totalé');
    /** @type {any} */
    let caught = null;
    try {
      editor.applyEdits(edits, options);
    } catch (thrown) {
      caught = thrown;
    }
    assert.ok(caught instanceof EditError);
    assert.equal(caught.name, 'EditError');
    for (const [field, value] of Object.entries(expected)) assert.deepEqual(caught[field], value, field);
    assert.equal(editor.text(), 'cart totalé');
    assert.equal(editor.doc.undoDepth, 0);
  }
});

test('the caret never takes a fractional or string offset', () => {
  const editor = new Editor('hello world');
  for (const bad of [2.5, '3', -1, NaN, null]) {
    assert.throws(() => editor.jumpTo(/** @type {any} */ (bad)), TypeError);
  }
  assert.equal(editor.cursor, 0);
  assert.deepEqual(editor.jumps, []);
  editor.typeKeys('ll');
  assert.equal(editor.cursor, 2);
});

test('editsBetween rebuilds the new text and keeps unchanged rows out of its edits', () => {
  const pairs = [
    ['', ''],
    ['', 'a\n'],
    ['a\n', ''],
    ['a\nb\nc\n', 'a\nc\n'],
    ['a\nb', 'a\nb\n'],
    ['one\ntwo\nthree\n', 'zero\none\nthree\nfour\n'],
    ['é\nx\n', 'è\nx\ny'],
    ['a\nb\na\nb\n', 'b\na\nb\na\n'],
    ['🇦🇺 x=1\n', '🇦🇺 x = 1\n'],
  ];
  for (const [before, after] of pairs) {
    const editor = new Editor(before);
    editor.applyEdits(editsBetween(before, after));
    assert.equal(editor.text(), after, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  }
  // é and è share their first byte: a byte-wise trim would split it.
  assert.deepEqual(editsBetween('café\n', 'cafè\n'), [{ from: 3, to: 5, text: 'è' }]);
  // Past the limit (D = 2400), a run that kept its line count still pairs line
  // to line, so the caret keeps its row; one whose count changed and that shares
  // no token is one edit.
  const rows = (/** @type {number} */ count, /** @type {string} */ tail) =>
    Array.from({ length: count }, (_, i) => `${i}${tail}\n`).join('');
  for (const [count, edited] of [
    [1200, 1200],
    [1201, 1],
  ]) {
    const before = `head\n${rows(1200, '')}tail\n`;
    const after = `head\n${rows(count, 'x')}tail\n`;
    const edits = editsBetween(before, after);
    assert.equal(edits.length, edited);
    const editor = new Editor(before);
    editor.typeKeys('500G');
    editor.applyEdits(edits);
    assert.equal(editor.text(), after);
    assert.equal(editor.cursorPoint().row, count === 1200 ? 499 : 1);
  }
  // Every line gains a `;` and one is re-wrapped: lines, tokens and the
  // whitespace-blind pass all pass the limit and the count changed, so the run
  // is diffed by token anchored on the names found once on each side.
  const before = rows(1200, '').replace(/(\d+)\n/g, 'let v$1 = $1\n');
  const after = before.replace(/(\d+)\n/g, '$1;\n').replace('let v2 = 2;', 'let v2 =\n  2;');
  const edits = editsBetween(before, after);
  assert.equal(edits.length, 1201);
  const editor = new Editor(before);
  editor.typeKeys('500Gw');
  editor.applyEdits(edits);
  assert.equal(editor.text(), after);
  assert.deepEqual(editor.cursorPoint(), { row: 500, col: 4 });
});

test('utf8Length agrees with TextEncoder, lone surrogates included', () => {
  const encoder = new TextEncoder();
  for (const text of ['', 'abc', 'é', '€', '🇦🇺', 'a\ud800b', '\udc00', 'x\ud83d']) {
    assert.equal(utf8Length(text), encoder.encode(text).length, JSON.stringify(text));
  }
});

test('anchoring scans a bounded number of ids however many levels it finds', () => {
  // Sol's family: each level's pad differs and holds the next level's id, so
  // anchoring finds one new anchor per level and would rescan what is left each
  // time (about 48 million ids at 4000 levels); 501 differing tails keep every
  // level past the limit. The budget caps the scan at 4 times what lies
  // between the common ends (the 50,000 shared ids in front buy nothing), and
  // the strips after it still find the minimal script.
  /** @type {number[]} */
  const a = Array(50_000).fill(4);
  /** @type {number[]} */
  const b = Array(50_000).fill(4);
  for (let i = 0; i < 4000; i += 1) {
    a.push(0);
    b.push(1);
    if (i + 1 < 4000) {
      a.push(10 + i + 1);
      b.push(10 + i + 1);
    }
    a.push(10 + i);
    b.push(10 + i);
  }
  for (let i = 0; i < 501; i += 1) {
    a.push(2);
    b.push(3);
  }
  const { hunks, work } = anchored(a, b, null);
  assert.ok(work <= 4 * (a.length + b.length - 100_000), String(work));
  assert.equal(hunks.length, 4001);
  assert.equal(
    hunks.reduce((sum, h) => sum + h.oldEnd - h.oldStart, 0),
    4000 + 501,
  );
  let x = 0;
  let y = 0;
  for (const hunk of [...hunks, { oldStart: a.length, oldEnd: a.length, newStart: b.length, newEnd: b.length }]) {
    assert.deepEqual(a.slice(x, hunk.oldStart), b.slice(y, hunk.newStart));
    x = hunk.oldEnd;
    y = hunk.newEnd;
  }
});

test('anchoring runs in a small stack however many levels it finds', async () => {
  // The family above as text, 600 levels deep, then 220,000 lines both sides
  // share so the budget has room for every level. Each level is found only
  // once the level above it is anchored; diffed by recursion, each would be a
  // stack frame, and a 0.3 MB stack holds about 250 of them (f3f90e2 throws
  // RangeError here from 300 levels). The worker drives the public API.
  const levels = 600;
  /** @type {string[]} */
  const old = [];
  /** @type {string[]} */
  const next = [];
  for (let i = 0; i < levels; i += 1) {
    old.push('oldPad');
    next.push('newPad');
    for (const side of [old, next]) {
      if (i + 1 < levels) side.push(`u${i + 1}`);
      side.push(`u${i}`);
    }
  }
  old.push(...Array(501).fill('oldTail'));
  next.push(...Array(501).fill('newTail'));
  for (let i = 0; i < 220_000; i += 1) for (const side of [old, next]) side.push(`k${i}`);
  old.push('oldEnd');
  next.push('newEnd');
  const source = `
    const { workerData, parentPort } = require('node:worker_threads');
    import(workerData.index).then(({ Editor, editsBetween }) => {
      try {
        const edits = editsBetween(workerData.old, workerData.next);
        const editor = new Editor(workerData.old);
        editor.applyEdits(edits);
        parentPort.postMessage({ edits: edits.length, rebuilt: editor.text() === workerData.next });
      } catch (error) {
        parentPort.postMessage({ error: String(error) });
      }
    });
  `;
  const worker = new Worker(source, {
    eval: true,
    workerData: { index: new URL('../src/index.js', import.meta.url).href, old: lines(old), next: lines(next) },
    resourceLimits: { stackSizeMb: 0.3 },
  });
  const [answer] = await once(worker, 'message');
  await worker.terminate();
  assert.deepEqual(answer, { edits: levels + 502, rebuilt: true });
});

/**
 * `i` spelled in `width` words of `x` and `y`: lines that are unique while
 * their words repeat, so only line anchors can align them.
 * @param {number} i
 * @param {number} width
 */
const spell = (i, width) => Array.from({ length: width }, (_, bit) => ((i >> bit) & 1 ? 'x' : 'y')).join(' ');
const lines = (/** @type {string[]} */ rows) => rows.map((row) => `${row}\n`).join('');
/**
 * @param {string} old
 * @param {string} next
 */
const rebuilt = (old, next) => {
  const edits = editsBetween(old, next);
  const editor = new Editor(old);
  editor.applyEdits(edits);
  assert.equal(editor.text(), next);
  return edits;
};

test('past the limit unique lines anchor a run whose words repeat', () => {
  // The first 550 lines gain three `;`, later ones one in fifty gain one, and
  // line 900 goes. The drift is uneven and no word is unique, so without line
  // anchors the run is diffed in misaligned strips.
  const old = lines(Array.from({ length: 1200 }, (_, i) => spell(i, 11)));
  const next = lines(
    Array.from({ length: 1200 }, (_, i) => i)
      .filter((i) => i !== 900)
      .map((i) => spell(i, 11) + (i < 550 ? ' ; ; ;' : i % 50 === 0 ? ' ;' : '')),
  );
  const edits = rebuilt(old, next);
  assert.equal(edits.length, 563);
  const replacing = edits.filter((edit) => edit.from !== edit.to);
  assert.equal(replacing.length, 1);
  assert.equal(old.slice(replacing[0].from, replacing[0].to).trim(), spell(900, 11));
});

test('past the limit an id unique only between anchors anchors too', () => {
  // Two gaps each hold a line `r` and a block `q` of 300 lines, both found in
  // each gap, so neither anchors the whole; the unique lines around the gaps
  // split them, and inside each gap `r` and `q` are unique. Each gap's 1500
  // `tick()` lines become 100 different ones, so without that second look
  // strips cut `q` apart and replace it.
  /** @type {string[]} */
  const old = [];
  /** @type {string[]} */
  const next = [];
  let unique = 0;
  const both = (/** @type {number} */ count) => {
    for (let i = 0; i < count; i += 1) {
      old.push(spell(2048 + unique, 12));
      next.push(spell(2048 + unique, 12));
      unique += 1;
    }
  };
  both(100);
  for (let gap = 0; gap < 2; gap += 1) {
    for (let i = 0; i < 1500; i += 1) old.push('tick()');
    for (let i = 0; i < 100; i += 1) next.push('tick(); ;');
    old.push('x x x x x x x x x x x x x');
    next.push('x x x x x x x x x x x x x');
    for (let i = 0; i < 300; i += 1) {
      old.push(spell(i, 11));
      next.push(spell(i, 11) + (i % 40 === 0 ? ' ;' : ''));
    }
    next.push(spell(299, 11));
    both(100);
  }
  const before = lines(old);
  for (const edit of rebuilt(before, lines(next))) {
    const gone = before.slice(edit.from, edit.to);
    assert.match(gone, /^[tick();\n]*$/, `${JSON.stringify(edit)} replaces ${JSON.stringify(gone)}`);
  }
});

test('past the limit sections of repeated lines keep every word', () => {
  // Unique headers, then bodies of `tick()` that each gain `;`, uneven in size,
  // some gaining a line: every edit is an insertion.
  /** @type {string[]} */
  const old = [];
  /** @type {string[]} */
  const next = [];
  for (let s = 0; s < 60; s += 1) {
    old.push(`${spell(s, 11)} {`);
    next.push(`${spell(s, 11)} {`);
    const body = s % 7 === 3 ? 120 : 6;
    for (let i = 0; i < body; i += 1) {
      old.push('  tick()');
      next.push('  tick();');
    }
    if (s % 5 === 1) next.push('  tick();');
    old.push('}');
    next.push('}');
  }
  const edits = rebuilt(lines(old), lines(next));
  assert.equal(edits.length, 1386);
  assert.deepEqual(
    edits.filter((edit) => edit.from !== edit.to),
    [],
  );
});

/**
 * @param {string[]} rows
 * @returns {number[]}
 */
const lineStarts = (rows) => {
  /** @type {number[]} */
  const at = [];
  let byte = 0;
  for (const row of rows) {
    at.push(byte);
    byte += utf8Length(row) + 1;
  }
  return at;
};

/**
 * @param {string[]} oldRows
 * @param {string[]} newRows
 * @param {number} step
 * @param {(row: number) => number} align
 */
const assertCarets = (oldRows, newRows, step, align) => {
  const old = lines(oldRows);
  const next = lines(newRows);
  const edits = editsBetween(old, next);
  const oldAt = lineStarts(oldRows);
  const newAt = lineStarts(newRows);
  let checked = 0;
  for (let row = 0; row < oldRows.length; row += step) {
    const editor = new Editor(old);
    editor.jumpTo(oldAt[row] + oldRows[row].search(/\w/));
    editor.applyEdits(edits);
    if (checked === 0) assert.equal(editor.text(), next);
    const want = align(row);
    assert.equal(editor.cursor, newAt[want] + newRows[want].search(/\w/), `row ${row} -> expected row ${want}`);
    checked += 1;
  }
  assert.ok(checked > 0);
};

const repeatedBlock = () => {
  const old = Array.from({ length: 3000 }, (_, i) => (i % 4 === 0 ? '  value()' : i % 4 === 1 ? 'A()' : i % 4 === 2 ? 'B()' : 'C()'));
  const next = old.map((row) => row.replace('  value', '    value')).toSpliced(1500, 0, ...Array(600).fill(''));
  return { old, next };
};

test('repeated rows keep every caret through a re-indent and blank insertion', () => {
  // 750 repeats of four rows, re-indenting `value()` and inserting 600 blank
  // lines at row 1500: no line is unique, so without the whitespace-blind
  // alignment before strips, proportional cuts shift carets off their
  // occurrence (f3f90e2 kept 62/429).
  const { old, next } = repeatedBlock();
  assertCarets(old, next, 7, (row) => (row < 1500 ? row : row + 600));
});

test('budget-exhausted re-indent with uneven insertion keeps every caret', () => {
  // Embed the repeated block at row 9,000 of the nested indent family:
  // anchoring exhausts its budget on the outer levels with uneven lengths
  // remaining (15,488 vs 16,088), and whitespace-blind alignment still keeps
  // every sampled caret on its exact occurrence (f3f90e2: 338/419).
  /** @type {string[]} */
  const old = [];
  /** @type {string[]} */
  const next = [];
  for (let i = 0; i < 4000; i += 1) {
    old.push('oldPad');
    next.push('  oldPad');
    for (const side of [old, next]) {
      if (i + 1 < 4000) side.push(`u${i + 1}`);
      side.push(`u${i}`);
    }
  }
  old.push(...Array(501).fill('oldTail'));
  next.push(...Array(501).fill('  oldTail'));
  const flat = repeatedBlock();
  const middle = 9000;
  old.splice(middle, 0, ...flat.old);
  next.splice(middle, 0, ...flat.next);
  assertCarets(old, next, 370, (row) => (row < middle + 1500 ? row : row + 600));
});

test('stripCuts matches exact floor past 2^53 without precision loss', () => {
  // Includes Astra's 32-bit overflow parameters and Number.MAX_SAFE_INTEGER - 3,
  // where naive Math.floor((c * len) / count) loses precision past 2^53.
  for (const [len, count] of [
    [0, 5],
    [3, 5],
    [100, 1],
    [2_100_000, 2105],
    [1_500_002, 3007],
    [Number.MAX_SAFE_INTEGER - 3, 3007],
  ]) {
    const next = stripCuts(len, count);
    const bigLen = BigInt(len);
    const bigCount = BigInt(count);
    for (let c = 0; c < count; c += 1) {
      const start = Number((BigInt(c) * bigLen) / bigCount);
      const end = Number((BigInt(c + 1) * bigLen) / bigCount);
      assert.deepEqual(next(), [start, end], `len=${len} count=${count} c=${c}`);
    }
  }
});

test('fixture reader accepts uppercase unicode escapes and rejects surrogates', () => {
  const parsed = parseCases('case upper\ntext \\u{FEFF}a\\u{1f600}\\u{1F600}\nkeys l\n');
  assert.equal(parsed[0].text, '\uFEFFa\u{1f600}\u{1f600}');
  for (const bad of ['\\u{d800}', '\\u{DFFF}', '\\u{110000}', '\\u{+41}', '\\u{}']) {
    assert.throws(() => parseCases(`case bad\ntext ${bad}\nkeys l\n`), /malformed/, bad);
  }
});

test('a host jump ends an insert count, and what it left behind was not entered', () => {
  const editor = new Editor('one two');
  editor.typeKeys('3ix');
  editor.jumpTo(5);
  editor.typeKeys('y<Esc>');
  assert.equal(editor.text(), 'xone ytwo');

  // A jump to before the session's text: what is typed there is what `<C-u>`
  // takes.
  const back = new Editor('one two');
  back.typeKeys('wix');
  back.jumpTo(1);
  back.typeKeys('ab<C-u><Esc>');
  assert.equal(back.text(), 'one xtwo');

  // Jumping to where the caret already is moves nothing.
  const still = new Editor('abc');
  still.typeKeys('3ix');
  still.jumpTo(1);
  still.typeKeys('<Esc>');
  assert.equal(still.text(), 'xxxabc');
});

// The Rust crate has the same table.
test('a host selects from any mode', () => {
  for (const [before, start, end, want, caret] of /** @type {[string, number, number, [number, number] | null, number][]} */ ([
    ['', 4, 8, [4, 8], 6],
    ['i', 4, 8, [4, 8], 6],
    ['R', 4, 8, [4, 8], 6],
    ['V', 4, 8, [4, 8], 6],
    ['vj', 4, 8, [4, 8], 6],
    ['2d', 4, 8, [4, 8], 6],
    ['/on', 4, 8, [4, 8], 6],
    // Backwards, past the end, and with nothing in between.
    ['', 8, 4, [4, 8], 4],
    ['', 9, 99, [9, 14], 13],
    ['', 14, 20, null, 13],
    ['i', 4, 4, null, 4],
    ['v', 4, 4, null, 4],
  ])) {
    const editor = new Editor('one twé three');
    editor.typeKeys(before);
    const { mode } = editor;
    const effects = editor.select(start, end);
    const message = `${before} ${start} ${end}`;
    assert.deepEqual([editor.selection(), editor.cursor], [want, caret], message);
    assert.equal(editor.mode, want === null ? NORMAL : VISUAL, message);
    assert.deepEqual(effects, editor.mode === mode ? [] : [{ type: 'mode', mode: editor.mode }], message);
    assert.deepEqual(editor.pendingKeys(), [], message);
  }
  const empty = new Editor('');
  assert.deepEqual([empty.select(0, 5), empty.mode], [[], NORMAL]);
  // An empty range inside a character, a grapheme or a CRLF selects nothing.
  for (const [text, at, caret] of [['é', 1, 0], ['e\u0301', 1, 0], ['a\r\nb', 2, 0], ['a\r', 5, 0]]) {
    const inside = new Editor(text);
    assert.deepEqual([inside.select(at, at), inside.mode, inside.cursor], [[], NORMAL, caret], JSON.stringify(text));
  }
  // The end of a row's text is no character, so it selects nothing outside the range.
  for (const [text, start, end, want] of /** @type {[string, number, number, [number, number] | null][]} */ ([
    ['ab\ncd', 2, 3, null],
    ['ab\ncd', 3, 2, null],
    ['ab\ncd', 2, 4, [3, 4]],
    ['ab\ncd', 4, 2, [3, 4]],
    ['ab\ncd', 0, 3, [0, 2]],
    ['ab\ncd', 1, 4, [1, 4]],
    ['ab\n', 2, 3, null],
    ['ab\r\ncd', 3, 4, null],
    ['ab\r\ncd', 2, 5, [4, 5]],
    ['ab\r\ncd', 0, 3, [0, 2]],
    ['a\n\nb', 2, 3, null],
    ['a\n\nb', 1, 3, null],
    ['a\n\nb', 1, 4, [2, 4]],
    ['a\n\nb', 0, 3, [0, 2]],
    ['a\n\n\nb', 1, 4, null],
    ['a\n\n\nb', 4, 1, null],
    ['a\n\n\nb', 2, 4, null],
    ['a\n\n\nb', 1, 5, [2, 5]],
    ['a\n\n\nb', 5, 1, [2, 5]],
    ['a\n\n\nb', 0, 4, [0, 3]],
    ['a\n\n\n', 1, 4, null],
    ['a\r\n\r\n\r\nb', 1, 7, null],
    ['ab\r\n\r\ncd', 5, 7, [6, 7]],
    ['ab\r\n\r\ncd', 7, 5, [6, 7]],
    ['ab\r\n\r\ncd', 3, 5, null],
  ])) {
    const rows = new Editor(text);
    rows.select(start, end);
    assert.deepEqual([rows.selection(), rows.mode], [want, want === null ? NORMAL : VISUAL], JSON.stringify([text, start, end]));
  }
  assert.throws(() => empty.select(-1, 0), TypeError);
  assert.throws(() => Editor.plain('a').select(0, 1), TypeError);
});

test('a host selection leaves keys, macros and `.` alone', () => {
  const editor = new Editor('one two three');
  editor.typeKeys('qq3ix');
  editor.select(1, 4);
  // The count's copies were not made, but `.` still makes them.
  assert.equal(editor.text(), 'xone two three');
  editor.typeKeys('dq');
  assert.equal(editor.text(), 'x two three');
  editor.typeKeys('w.');
  assert.equal(editor.text(), 'x  three');
  editor.typeKeys('uu');
  assert.equal(editor.text(), 'xone two three');
  editor.typeKeys('u');
  assert.equal(editor.text(), 'one two three');

  const typed = new Editor('a');
  typed.typeKeys('3ix');
  typed.select(0, 0);
  typed.typeKeys('$.');
  assert.deepEqual([typed.text(), typed.mode], ['xxxxa', NORMAL]);
});

test('dot repeats an edit made on a selection no keys shaped', () => {
  for (const shaped of ['', '<Esc>gv']) {
    const editor = new Editor('one two three');
    editor.select(0, 3);
    editor.typeKeys(`${shaped}d`);
    editor.select(1, 4);
    assert.equal(editor.typeKeys('.').length, 2);
    assert.equal(editor.text(), '  three', shaped);
  }
  const jumped = new Editor('one two three');
  jumped.select(4, 7);
  jumped.typeKeys('<Esc><C-o>');
  assert.equal(jumped.cursor, 0);
});

test('replaying the edits of a counted insert rebuilds the buffer', () => {
  for (const [text, script] of [
    ['abc', '3ix<CR>é<Esc>u<C-r>'],
    ['abc', '3Ox<Esc>u<C-r>'],
    ['a\r\nb', '3o🇦🇺<Esc>u<C-r>'],
    ['hello\nworld', 'j3iab<C-u><C-u><C-u><Esc>'],
  ]) {
    const editor = new Editor(text);
    // What reaches the buffer, with its bytes: the effects carry only geometry.
    /** @type {import('../src/buffer.js').Change[]} */
    const changes = [];
    const apply = editor.buffer.apply.bind(editor.buffer);
    editor.buffer.apply = (change) => {
      changes.push(change);
      apply(change);
    };
    // Never read back from the buffer, so a byte that went wrong stays wrong.
    let mirror = Buffer.from(text);
    for (const k of keys(script)) {
      changes.length = 0;
      const edits = editor.handleKey(k).flatMap((effect) => (effect.type === 'edit' ? [effect.edit] : []));
      assert.deepEqual(edits, changes.map((change) => change.edit), `${script} at ${k}`);
      for (const { edit, removedBytes, insertedBytes } of changes) {
        assert.deepEqual(mirror.subarray(edit.startByte, edit.oldEndByte), Buffer.from(removedBytes));
        mirror = Buffer.concat([
          mirror.subarray(0, edit.startByte),
          insertedBytes,
          mirror.subarray(edit.oldEndByte),
        ]);
      }
      assert.equal(mirror.toString(), editor.text(), `${script} at ${k}`);
    }
  }
});

// The shared fixtures say what a refusal looks like; this says where it starts,
// and that the limit is one for the keystroke. Rust has the same two tests.
test('a keystroke may repeat sixteen mebibytes', () => {
  const row = `${'x'.repeat(2 ** 20 - 1)}\n`;
  for (const [script, copies] of /** @type {[string, number][]} */ ([
    ['yy16p', 16],
    ['yy17p', 0],
    // A replay's copies come out of one limit, along with its keys.
    ['yyqa4pqu3@a', 12],
    ['yyqa4pqu5@a', 12],
    // Doubling the buffer each time: 2 + 4 + 8 rows, then no more.
    ['qaggyGGpq40@a', 15],
  ])) {
    const editor = new Editor(row);
    editor.typeKeys(script);
    assert.equal(editor.buffer.length / row.length - 1, copies, script);
  }
});

// The extra copies of an insert are never a direct put: the first of them counts
// too. A completion is how an insert session gets this large.
test('the one extra copy of a count of two is limited', () => {
  const limit = 2 ** 24;
  for (const [script, size, copies] of /** @type {[string, number, number][]} */ ([
    ['2i', limit, 2],
    ['2i', limit + 1, 1],
    ['2a', limit + 1, 1],
    // The copy of an opened row has its newline as well.
    ['2o', limit - 1, 2],
    ['2o', limit, 1],
  ])) {
    const editor = new Editor('');
    editor.typeKeys(script);
    const opened = editor.buffer.length;
    const at = editor.cursor;
    editor.applyEdits([{ from: at, to: at, text: 'y'.repeat(size) }], { joinInsert: true });
    const effects = editor.typeKeys('<Esc>');
    assert.equal(editor.buffer.length, (size + opened) * copies, `${script} ${size}`);
    assert.equal(effects.some((effect) => effect.type === 'bell'), copies === 1, `${script} ${size}`);
  }
  // One put typed directly is no repetition, whatever its size.
  const editor = new Editor('y'.repeat(limit + 1));
  editor.typeKeys('yyp');
  assert.equal(editor.buffer.length, 2 * limit + 3);
});

// Shifting counts what every row gets, so many rows reach the limit with no count
// on the width. A refusal leaves everything where it was. Rendered as tabs, the
// megabyte a row gets is one byte here.
test('a shift is limited by what all its rows get', () => {
  for (const [script, shifted] of /** @type {[string, boolean][]} */ ([
    ['16>>', true],
    ['l17>>', false],
    ['l>16G', true],
    ['l>G', false],
    ['Vj8>', true],
    ['lVj9>', false],
  ])) {
    const editor = new Editor('ab\n'.repeat(16) + 'ab');
    editor.setIndent({ shiftWidth: 2 ** 20, tabWidth: 2 ** 20, useTabs: true });
    editor.typeKeys('ix<Esc>');
    const before = editor.text();
    const effects = editor.typeKeys(script);
    assert.equal(editor.text() !== before, shifted, script);
    assert.equal(effects.some((effect) => effect.type === 'bell'), !shifted, script);
    if (shifted) continue;
    assert.equal(editor.lastChange.join(''), 'ix<Esc>', script);
    assert.equal(editor.cursorPoint().col, 1, script);
    assert.equal(C.isVisual(editor.mode), script.includes('V'), script);
  }
});

test('a macro that plays itself twice stops', () => {
  // Two plays inside each play: 2^64 of them at the deepest nesting.
  const editor = new Editor('ab\n');
  editor.typeKeys('qaox<Esc>@a@aq@a');
  // Seven keys a play, in an allowance of 131,072.
  assert.equal(editor.buffer.rowCount, 18_728);
  assert.equal(editor.mode, C.NORMAL);
});

// Astra round 5, #1: every change of one live begin's share went to `push` as
// an argument, past the engine's limit. The document stays one byte long, so
// only the number of changes can trip it; an odd count makes the text after
// redo differ from the text after undo.
test('undo and redo of one huge open group while its begin is live', () => {
  const document = new Document('x');
  document.beginGroup(0);
  for (let i = 0; i < 139999; i += 1) document.replace(0, 1, i % 2 ? 'x' : 'y');
  assert.equal(document.buffer.toString(), 'y');
  document.undo();
  assert.deepEqual([document.buffer.toString(), document.depth], ['x', 1]);
  document.redo();
  assert.deepEqual([document.buffer.toString(), document.depth, document.undoDepth], ['y', 1, 1]);
});

// Astra round 5, #4: an unchecked limit was stored, then trimmed with.
test('setLimit refuses a limit that is not a nonnegative integer, and changes nothing', () => {
  for (const limit of [1.5, -1, NaN, Infinity, 2 ** 53]) {
    const editor = new Editor('');
    editor.typeKeys('ia<Esc>ab<Esc>');
    const { doc } = editor;
    assert.throws(() => doc.setLimit(limit), RangeError, String(limit));
    assert.deepEqual([doc.limit, doc.groups.length, doc.at], [null, 2, 2], String(limit));
    editor.typeKeys('u');
    assert.equal(editor.text(), 'a', String(limit));
  }
  const empty = new Document('');
  assert.throws(() => empty.setLimit(-1), RangeError);
  assert.equal(empty.limit, null);
  empty.setLimit(0);
  assert.equal(empty.limit, 0);
});

// Astra round 5, #5: redo handed back the history's own changes array, and
// undo's inverses shared its bytes, so changing a result changed what the
// next walk applied.
test('undo and redo results share nothing writable with the history', () => {
  const document = new Document('a');
  document.replace(0, 1, 'b');
  document.undo();
  document.redo().changes.length = 0;
  document.undo();
  assert.deepEqual([document.buffer.toString(), document.undoDepth], ['a', 0]);
  document.redo();
  const undone = document.undo();
  undone.changes[0].insertedBytes.fill(0x7a);
  undone.changes[0].removedBytes.fill(0x7a);
  const redone = document.redo();
  redone.changes[0].insertedBytes.fill(0x7a);
  assert.throws(() => { redone.changes[0].edit.startByte = 1; }, TypeError);
  document.undo();
  assert.equal(document.buffer.toString(), 'a');
  document.redo();
  assert.equal(document.buffer.toString(), 'b');
  // An exhausted walk's empty step is the caller's own as well.
  document.redo().changes.push(undone.changes[0]);
  assert.deepEqual(document.redo().changes, []);
  // Undo's inverse edits are as read-only as the recorded ones.
  assert.throws(() => { document.undo().changes[0].edit.startByte = 1; }, TypeError);
});

// Astra round 6, #1: the history kept the selections a caller offered, and
// undo and redo returned its own, so writing to either rewrote the next walk.
test('undo and redo selections are copies on the way in and out', () => {
  const document = new Document('ab');
  const before = { anchor: 0, cursor: 1 };
  const after = { anchor: 1, cursor: 0 };
  document.beginGroup(0, before);
  document.replace(0, 1, 'X');
  before.anchor = 40;
  document.endGroup(1, after);
  after.anchor = 41;
  /** @type {any} */ (document.undo().selection).anchor = 42;
  /** @type {any} */ (document.redo().selection).anchor = 43;
  assert.deepEqual(document.undo().selection, { anchor: 0, cursor: 1 });
  assert.deepEqual(document.redo().selection, { anchor: 1, cursor: 0 });
  // Inspection hands out the history's own, which is frozen.
  assert.throws(() => { /** @type {any} */ (document.groups[0].beforeSelection).anchor = 44; }, TypeError);
  assert.deepEqual(document.undo().selection, { anchor: 0, cursor: 1 });
});

// The same records reach hosts as edit effects, which editor-js matches by
// identity, so they are frozen rather than copied.
test('an edit effect is the frozen history record', () => {
  const editor = new Editor('abc');
  const [effect] = editor.typeKeys('x');
  assert.ok(effect.type === 'edit');
  assert.throws(() => { effect.edit.startByte = 2; }, TypeError);
  assert.throws(() => { effect.edit.startPoint.col = 2; }, TypeError);
  editor.typeKeys('u');
  assert.equal(editor.text(), 'abc');
});

// Astra round 7, #1: a selection whose getter throws was read after the group
// had already ended, so the history lost its begin but kept the changes open.
test('a group call whose selection throws changes nothing', () => {
  const throwing = { get anchor() { throw new Error('host'); }, cursor: 0 };
  const document = new Document('ab');
  assert.throws(() => document.beginGroup(0, /** @type {any} */ (throwing)), /host/);
  assert.equal(document.depth, 0);
  document.beginGroup(1);
  document.replace(0, 1, 'X');
  assert.throws(() => document.endGroup(0, /** @type {any} */ (throwing)), /host/);
  assert.equal(document.depth, 1);
  assert.equal(document.open.length, 1);
  document.endGroup(0);
  assert.equal(document.undoDepth, 1);
  assert.equal(document.undo().changes.length, 1);
});

/**
 * Have `surface` answer `indent`, getters and all, where `setIndent` keeps a
 * copy: a throw from inside a command. Returns what puts its own back.
 */
function fakeIndent(surface, indent) {
  Object.defineProperty(surface, 'indent', { configurable: true, value: indent });
  return () => delete surface.indent;
}

// Astra round 7, #2: a replayed key that threw left vi one level deep in
// replay, so `q` no longer stopped a recording and nothing was recorded.
test('a replay that throws comes back out of replay', () => {
  const editor = new Editor('abc\nabc\nabc');
  // Deeper in replay, `q` would not stop a recording.
  const assertRecords = () => assert.deepEqual(editor.typeKeys('qbq'), [
    { type: 'recordingStarted', register: 'b' },
    { type: 'recordingStopped', register: 'b' },
  ]);
  editor.typeKeys('qa>>q');
  const restore = fakeIndent(editor.surface, { useTabs: false, tabWidth: 8, get shiftWidth() { throw new Error('host'); } });
  assert.throws(() => editor.typeKeys('@a'), /host/);
  assertRecords();
  restore();
  // A visual `.` replays through its own path.
  editor.typeKeys('vl<Esc>gv>');
  let reads = 0;
  fakeIndent(editor.surface, {
    useTabs: false,
    tabWidth: 8,
    get shiftWidth() {
      reads += 1;
      if (reads > 1) throw new Error('host');
      return 2;
    },
  });
  assert.throws(() => editor.typeKeys('2.'), /host/);
  editor.typeKeys('<Esc>');
  assertRecords();
});

// Astra final review, least verified: a counted `.` of a reselected visual
// change that throws after its first application must leave `.` the same
// edit and shape, so the next `.` shifts two rows again. One application
// reads `shiftWidth` six times, so a throw on read 7 or 12 is inside the
// second, before and after its first row. Infinity is the control.
test('a shaped repeat that throws keeps its edit and shape', () => {
  for (const reads of [Infinity, 6, 11]) {
    const editor = new Editor('a\nb\nc\nd\ne\nf\ng\nh');
    editor.setIndent({ shiftWidth: 2, tabWidth: 8, useTabs: false });
    editor.typeKeys('Vj<Esc>gv>2j');
    const change = editor.lastChange;
    let read = 0;
    const restore = fakeIndent(editor.surface, {
      useTabs: false,
      tabWidth: 8,
      get shiftWidth() {
        read += 1;
        if (read > reads) throw new Error('host');
        return 2;
      },
    });
    if (reads === Infinity) editor.typeKeys('2.');
    else assert.throws(() => editor.typeKeys('2.'), /host/);
    restore();
    const rows = editor.text().split('\n');
    assert.ok(rows[2].startsWith('  ') && rows[3].startsWith('  '), `${reads}: the first application landed`);
    assert.deepEqual(editor.lastChange, change, String(reads));
    // A throw leaves vi where it stopped, inside the reselection.
    assert.equal(editor.mode, reads === Infinity ? NORMAL : VISUAL_LINE, String(reads));
    editor.typeKeys('<Esc>7G.');
    assert.ok(editor.text().endsWith('\ne\nf\n  g\n  h'), `${reads}: ${JSON.stringify(editor.text())}`);
  }
});

// Astra round 7, #3: Plain rendered a dedent at the widest tab stop unweighed,
// and 513 tabs of a mebibyte each is more than a string can hold.
test('a Plain shift is limited by what its rows render to', () => {
  for (const [tabs, shifted] of [[15, true], [17, false], [513, false]]) {
    const text = `${'\t'.repeat(/** @type {number} */ (tabs))}x`;
    const editor = Editor.withInput(text, new Plain());
    editor.setIndent({ tabWidth: MAX_INDENT_WIDTH, shiftWidth: 1, useTabs: false });
    const effects = editor.performPlain({ op: 'dedent' });
    assert.equal(editor.text() !== text, shifted, String(tabs));
    assert.equal(effects.length === 0, !shifted, String(tabs));
    assert.equal(editor.undoGroupId, null, String(tabs));
    assert.equal(editor.surface.doc.undoDepth, shifted ? 1 : 0, String(tabs));
  }
  const editor = Editor.withInput('x\n'.repeat(17), new Plain());
  editor.setIndent({ tabWidth: 8, shiftWidth: MAX_INDENT_WIDTH, useTabs: false });
  editor.performPlain({ op: 'selectAll' });
  assert.deepEqual(editor.performPlain({ op: 'indent' }), []);
  assert.equal(editor.surface.doc.undoDepth, 0);
});

// Astra final review, #2, mirrored: Rust's column overflowed a 32-bit usize
// here. A double holds 2^32 exactly, but a long enough row would pass 2^53,
// so JS carries the column modulo a period as Rust does. 2^32 is one past a
// multiple of three: two spaces reach the next stop.
test('a Plain Tab aligns from a column past 2^32', () => {
  const editor = Editor.withInput('\t'.repeat(4096), new Plain());
  editor.setIndent({ tabWidth: MAX_INDENT_WIDTH, shiftWidth: 3, useTabs: false });
  editor.jumpTo(4096);
  editor.performPlain({ op: 'indent' });
  assert.equal(editor.text(), `${'\t'.repeat(4096)}  `);
  for (const [text, tabWidth, shiftWidth, spaces] of [['a\tb\t', 2, 3, 2], ['a\tb\t', 3, 2, 2], ['\t\tab', 4, 3, 2], ['é\t', 5, 7, 2]]) {
    const plain = Editor.withInput(/** @type {string} */ (text), new Plain());
    plain.setIndent({ tabWidth: /** @type {number} */ (tabWidth), shiftWidth: /** @type {number} */ (shiftWidth), useTabs: false });
    plain.jumpTo(plain.surface.buffer.length);
    plain.performPlain({ op: 'indent' });
    assert.equal(plain.text(), `${text}${' '.repeat(/** @type {number} */ (spaces))}`, `${text} ${tabWidth} ${shiftWidth}`);
  }
});

// Astra round 7, #4, mirrored: a viewport row that is NaN or a fraction put
// the caret at no byte, and a range that is not one corrupted the buffer.
test('host numbers are whole, or refused before they change anything', () => {
  const editor = new Editor('a\n\tb\nc\nd\ne');
  for (const viewport of [{ topRow: NaN, height: 5 }, { topRow: 0, height: 2.5 }, { topRow: -1, height: 2 }, { topRow: 0, height: Infinity }]) {
    assert.throws(() => editor.setViewport(viewport), RangeError, JSON.stringify(viewport));
  }
  assert.deepEqual(editor.viewport, { topRow: 0, height: 0 });
  const max = Number.MAX_SAFE_INTEGER;
  for (const [topRow, height] of [[0, max], [max, max], [max, 1], [1, max - 1]]) {
    editor.setViewport({ topRow, height });
    for (const spec of ['4G<C-f>', 'gg<C-f>', 'G<C-b>', '<C-d>', '<C-u>', 'H', 'M', 'L', '3H', '3L', '999999999j', 'V<C-f>>', '<lt><lt>']) {
      editor.typeKeys(spec);
      editor.typeKeys('<Esc>');
      assert.ok(Number.isSafeInteger(editor.surface.cursor), `${topRow} ${height} ${spec}`);
    }
    const plain = Editor.withInput('a\nb\nc', new Plain());
    plain.setViewport({ topRow, height });
    plain.performPlain({ op: 'pageDown', extend: false });
    plain.performPlain({ op: 'pageUp', extend: true });
    assert.ok(Number.isSafeInteger(plain.surface.cursor));
  }
  const document = new Document('aé');
  for (const [start, end] of [[NaN, NaN], [1.5, 1.5], [2, 1], [0, 9], [-1, 0], [2, 2]]) {
    assert.throws(() => document.replace(start, end, 'x'), RangeError, `${start}..${end}`);
  }
  assert.equal(document.buffer.length, 3);
  assert.equal(document.undoDepth, 0);
});

// Round 7 sweep: a key or text that was not a string got as far as the
// recorder, an insert group or Plain's reset bracket before it threw.
test('a key or text that is not a string is refused before anything moves', () => {
  const vi = new Editor('abc');
  vi.typeKeys('qaix');
  for (const bad of [5, null, undefined]) {
    assert.throws(() => vi.handleKey(/** @type {any} */ (bad)), TypeError);
    assert.throws(() => vi.setText(/** @type {any} */ (bad)), TypeError);
  }
  assert.deepEqual(vi.recording?.script, ['i', 'x']);
  assert.deepEqual(vi.pendingKeys(), []);
  assert.notEqual(vi.undoGroupId, null);
  vi.typeKeys('y<Esc>q');
  assert.equal(vi.text(), 'xyabc');
  const plain = Editor.withInput('abc', new Plain());
  plain.performPlain({ op: 'insertText', text: 'z' });
  for (const op of ['insertText', 'commitText']) {
    assert.throws(() => plain.performPlain(/** @type {any} */ ({ op, text: 5 })), TypeError);
  }
  assert.throws(() => plain.setText(/** @type {any} */ (5)), TypeError);
  assert.equal(plain.surface.doc.depth, 1);
  assert.equal(plain.surface.doc.undoDepth, 0);
  plain.performPlain({ op: 'breakGroup' });
  assert.equal(plain.surface.doc.depth, 0);
  assert.equal(plain.surface.doc.undoDepth, 1);
});

// Astra final review, #1: vi reopened the insert group a host had closed
// before it checked the key's type, so a refused key left a group open that
// the host's next edit joined, and vi's next undo took the edit with it.
test('a refused key does not reopen an insert group a host closed', () => {
  for (const refused of [false, true]) {
    const editor = new Editor('Z');
    editor.typeKeys('ia');
    editor.surface.endGroup(editor.cursor);
    if (refused) assert.throws(() => editor.handleKey(/** @type {any} */ (5)), TypeError);
    assert.equal(editor.surface.doc.depth, 0, String(refused));
    editor.surface.replace(1, 1, 'H');
    editor.typeKeys('b<Esc>u');
    assert.equal(editor.text(), 'aHZ', String(refused));
  }
});

// Round 4 of the merge review: these coerced a non-string through
// TextEncoder (`replace(0, 0, 5)` gave "5ab"), or parsed it as no keys.
test('replace, reset, bind and typeKeys refuse text or keys that are not strings', () => {
  for (const bad of [5, {}, null, undefined]) {
    const document = new Document('ab');
    assert.throws(() => document.replace(0, 0, /** @type {any} */ (bad)), TypeError);
    assert.equal(document.buffer.toString(), 'ab');
    assert.equal(document.undoDepth, 0);
    const surface = new Surface('ab');
    surface.place(1, PAST_END);
    assert.throws(() => surface.replace(0, 0, /** @type {any} */ (bad)), TypeError);
    assert.throws(() => surface.reset(/** @type {any} */ (bad)), TypeError);
    assert.equal(surface.buffer.toString(), 'ab');
    assert.equal(surface.cursor, 1);
    assert.equal(surface.doc.undoDepth, 0);
    const keymap = vim();
    assert.throws(() => keymap.bind(L_NORMAL, /** @type {any} */ (bad), { b: 2 }), TypeError);
    assert.equal(keymap.entries(L_NORMAL).length, vim().entries(L_NORMAL).length);
    assert.throws(() => new Editor('ab').typeKeys(/** @type {any} */ (bad)), TypeError);
    assert.throws(() => keys(/** @type {any} */ (bad)), TypeError);
  }
  const keymap = vim();
  assert.throws(() => keymap.bind(L_NORMAL, '', { b: 2 }), KeyError);
  assert.equal(keymap.entries(L_NORMAL).length, vim().entries(L_NORMAL).length);
  // Typing nothing is still typing nothing.
  assert.deepEqual(new Editor('ab').typeKeys(''), []);
});

test('Plain reads an unknown op once, to refuse it', () => {
  let reads = 0;
  const action = { get op() { reads += 1; return 'nope'; } };
  assert.throws(() => Editor.plain('ab').performPlain(/** @type {any} */ (action)), /unknown plain op: nope/);
  assert.equal(reads, 1);
});

test('an options getter that edits the document leaves no group open', () => {
  const p = Editor.plain('abc');
  p.applyEdits([{ from: 0, to: 0, text: 'x' }], {
    get joinInsert() {
      p.setText('ABC');
      return false;
    },
  });
  // The getter ran before the batch was read, so the batch lands on its text.
  assert.equal(p.text(), 'xABC');
  assert.equal(p.doc.depth, 0);
  p.applyEdits([{ from: 0, to: 0, text: 'y' }]);
  assert.equal(p.doc.depth, 0);
  assert.equal(p.doc.undoDepth, 3);
});

test('applyEdits reads each host field once and applies what it checked', () => {
  /** @type {Record<string, number>} */
  const reads = {};
  /** @param {string} name @param {number[]} answers */
  const field = (name, answers) => () => answers[Math.min((reads[name] = (reads[name] ?? 0) + 1) - 1, answers.length - 1)];
  const to = field('to', [0, 9]);
  const after = field('cursorAfter', [0, 7]);
  const join = field('joinInsert', [0, 1]);
  const p = Editor.plain('abc');
  const edits = [
    { from: 0, get to() { return to(); }, text: 'z' },
    { from: 2, to: 2, text: 'Y' },
  ];
  const options = { get cursorAfter() { return after(); }, get joinInsert() { return join() === 1; } };
  p.applyEdits(edits, options);
  assert.equal(p.text(), 'zabYc');
  assert.equal(p.cursor, 1);
  assert.deepEqual(reads, { to: 1, cursorAfter: 1, joinInsert: 1 });
  assert.equal(p.doc.depth, 0);
  // An array whose length or elements answer differently per read.
  let lengthReads = 0;
  const shifty = new Proxy([{ from: 0, to: 0, text: 'q' }], {
    get(target, key, receiver) {
      if (key === 'length') return ++lengthReads === 1 ? 1 : 2;
      if (key === '1') return { from: 0, to: 99, text: '' };
      return Reflect.get(target, key, receiver);
    },
  });
  p.applyEdits(shifty);
  assert.equal(p.text(), 'qzabYc');
  assert.equal(lengthReads, 1);
  assert.throws(() => p.applyEdits([], { joinInsert: 1 }), TypeError);
  assert.throws(() => p.applyEdits([], 5), TypeError);
});

test('jumpTo remembers nothing when the interpreter cannot say where the caret may go', () => {
  const e = Editor.withInput('abc', {
    bound() { throw new Error('no bound'); },
    handleInput() { return []; },
    status() { return { name: 'x' }; },
  });
  assert.throws(() => e.jumpTo(1), /no bound/);
  assert.deepEqual(e.jumps, []);
  assert.equal(e.cursor, 0);
});

test('every public offset is a whole number, and inside the buffer where it names a byte', () => {
  const NOT = [NaN, -1, 0.5, Infinity, 2 ** 53];
  for (const bad of NOT) {
    const s = new Surface('abc');
    assert.throws(() => s.beginGroup(bad), TypeError);
    assert.throws(() => s.endGroup(bad), TypeError);
    assert.throws(() => s.place(bad, PAST_END), TypeError);
    assert.throws(() => s.carry(bad, 0, PAST_END), TypeError);
    assert.throws(() => s.carry(0, bad, PAST_END), TypeError);
    assert.equal(s.cursor, 0);
    assert.equal(s.doc.depth, 0);
    const d = new Document('abc');
    assert.throws(() => d.beginGroup(bad), RangeError);
    assert.throws(() => d.beginGroup(0, { anchor: bad, cursor: 0 }), RangeError);
    assert.equal(d.depth, 0);
    const b = new TextBuffer('abc');
    for (const read of [
      () => b.byteAt(bad), () => b.rowOf(bad), () => b.pointAt(bad), () => b.charAt(bad),
      () => b.nextChar(bad), () => b.prevChar(bad), () => b.textIn(0, bad), () => b.textIn(bad, 3),
      () => b.slice(bad, 3), () => b.slice(0, bad), () => b.rowStart(bad), () => b.rowEnd(bad),
      () => b.rowContentEnd(bad), () => b.asciiRow(bad), () => new TextBuffer('é').asciiRow(bad), () => b.byteOfPoint({ row: bad, col: 0 }), () => b.byteOfPoint({ row: 0, col: bad }),
    ]) {
      assert.throws(read, RangeError, `${read} with ${bad}`);
    }
  }
  // A group opened at NaN used to hand NaN back to undo.
  const s = new Surface('abc');
  s.place(1, PAST_END);
  assert.throws(() => s.place(0, 7), TypeError);
  assert.throws(() => s.undoWithSelection(7), TypeError);
  const b = new TextBuffer('abc');
  assert.throws(() => b.slice(0, 1024), RangeError);
  assert.throws(() => b.slice(2, 1), RangeError);
  assert.throws(() => b.pointAt(4), RangeError);
  assert.throws(() => new TextBuffer(/** @type {any} */ (5)), TypeError);
  // Past the end where the method says what that means.
  assert.equal(b.byteAt(3), -1);
  assert.equal(b.byteAt(99), -1);
  assert.equal(b.rowStart(99), 0);
  assert.equal(b.textIn(2, 1), '');
  // A place past the buffer clamps, as Rust's does.
  s.place(99, PAST_END);
  assert.equal(s.cursor, 3);
  const e = Editor.withInput('abc', {
    bound() { return /** @type {any} */ (7); },
    handleInput() { return []; },
    status() { return { name: 'x' }; },
  });
  assert.throws(() => e.jumpTo(1), TypeError);
  assert.throws(() => e.applyEdits([{ from: 0, to: 0, text: 'x' }]), TypeError);
  assert.deepEqual(e.jumps, []);
  assert.equal(e.text(), 'abc');
});

test('a host object handed to the keymap, key spelling or shift is read once', () => {
  let reads = 0;
  const keymap = vim();
  const motion = { get k() { reads += 1; return reads === 1 ? M.LAST_COLUMN : M.FIRST_COLUMN; } };
  keymap.bind(L_NORMAL, 'Q', { b: 2, motion });
  const e = new Editor('abc', keymap);
  e.typeKeys('Q');
  e.typeKeys('0Q');
  assert.equal(e.cursor, 2);
  assert.equal(reads, 1);
  assert.throws(() => keymap.bind(9, 'Q', { b: 2, motion: { k: M.UP } }), RangeError);
  assert.throws(() => keymap.bind(L_NORMAL, 'Q', { b: 2, motion: { k: () => 0 } }), TypeError);
  assert.throws(() => new Editor('abc', /** @type {any} */ ({})), TypeError);
  let keyReads = 0;
  const shifty = { get key() { keyReads += 1; return keyReads === 1 ? 'Tab' : 'x'; }, shift: true, ctrl: false, alt: false, meta: false };
  assert.equal(viKey(shifty), '<S-Tab>');
  assert.equal(keyReads, 1);
  assert.throws(() => Editor.plain('abc').handleInput(/** @type {any} */ ({ key: 5 })), TypeError);
  assert.throws(() => inputKey(/** @type {any} */ (5)), TypeError);
  let edgeReads = 0;
  const edit = { get startByte() { edgeReads += 1; return edgeReads === 1 ? 2 : 0; }, oldEndByte: 4, newEndByte: 6 };
  assert.equal(shift(/** @type {any} */ (edit), 3), 2);
  assert.throws(() => editsBetween(/** @type {any} */ (5), 'x'), TypeError);
});

test('patterns are JavaScript regexes, whose own syntax the Rust engine may not have', () => {
  for (const [text, script, want] of [
    ['ab ac', ':s/a(?=c)/x/<CR>', 'ab xc'],
    ['ab ac', ':s/(?<lt>!^)a/x/<CR>', 'ab xc'],
    ['abab aab', ':s/(a)\\1/x/<CR>', 'abab xb'],
    ['é1', ':s/\\w/x/<CR>', 'éx'],
  ]) {
    const editor = new Editor(text);
    const line = keys(script).slice(1, -1).map((k) => (k === '<lt>' ? '<' : k === '<Space>' ? ' ' : k)).join('');
    const done = editor.substitute(line);
    assert.ok(done !== null && 'count' in done, line);
    assert.equal(editor.text(), want, line);
  }
  const outcome = new Editor('a').substitute('s/[/x/');
  assert.ok(outcome !== null && 'error' in outcome);
  assert.match(outcome.error, /^invalid pattern: [^/]+$/);
  const boxed = /** @type {any} */ (new String('s/a/b/'));
  assert.throws(() => new Editor('a').substitute(boxed), TypeError);
});

test('a substitution needs an idle normal mode, and says so', () => {
  for (const script of ['i', 'v', 'd', '2']) {
    const editor = new Editor('aaa');
    editor.typeKeys(script);
    assert.deepEqual(editor.substitute('s/a/b/'), { error: 'a substitution runs in normal mode' }, script);
    assert.equal(editor.substitute('w'), null);
    assert.equal(editor.text(), 'aaa');
  }
});

test('search and :s stay linear in the matches of a row and of the text', () => {
  /** @param {number} size */
  const time = (size) => {
    let best = Infinity;
    for (let run = 0; run < 5; run += 1) {
      const row = new Editor('é'.repeat(size));
      const rows = new Editor('é\n'.repeat(size));
      const start = performance.now();
      row.typeKeys('/é<CR>n');
      row.substitute('%s/é/e/g');
      rows.typeKeys('/é<CR>n');
      rows.substitute('%s/é/e/g');
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  time(1000);
  const [small, large] = [time(2000), time(16000)];
  // Eight times the text: 64 times the work if anything rescans.
  assert.ok(large < small * 32, `${small} ms then ${large} ms`);
});

test('every default key says what it does, as Rust says it', () => {
  const keymap = vim();
  const lines = ['normal', 'operator', 'visual', 'insert'].flatMap((name, layer) =>
    keymap.entries(layer).map(({ keys: path, binding }) => {
      const { does, group } = bindingHelp(binding);
      return `${name} ${render(path)} | ${group} | ${does}`;
    }),
  );
  const objects = keymap.objects().sort(([a], [b]) => (a < b ? -1 : 1));
  lines.push(...objects.map(([k, object]) => `object ${k} | ${objectDoes(object)}`));
  /** @param {import('../src/input-key.js').InputKey} k */
  const renderInputKey = (k) =>
    `${k.ctrl ? 'Ctrl-' : ''}${k.meta ? 'Meta-' : ''}${k.alt ? 'Alt-' : ''}${k.shift ? 'Shift-' : ''}${k.key}`;
  lines.push(
    ...plainHelp().map(
      (entry) => `plain ${renderInputKey(entry.key)} | ${entry.group} | ${entry.does}${entry.extends ? ' | extends' : ''}`,
    ),
  );
  const fixture = new URL('../../crates/vici/tests/fixtures/help.txt', import.meta.url);
  assert.equal(`${lines.join('\n')}\n`, readFileSync(fixture, 'utf8'));
});

test('plainHelp keys are claimed, match their words, and agree with binding both ways', () => {
  const entries = plainHelp();
  assert.ok(entries.length > 0);
  // Mutating a returned entry must not affect future calls.
  entries[0].key.key = 'X';
  assert.equal(plainHelp()[0].key.key, 'Left');

  const fresh = plainHelp();
  for (const entry of fresh) {
    const ed = Editor.plain('one two\nthree four\nfive six');
    ed.setViewport({ topRow: 0, height: 3 });
    ed.jumpTo(11);
    if (entry.key.key === 'Tab') {
      assert.equal(ed.claimsPlainKey(entry.key), false, 'Tab needs a selection');
      ed.performPlain({ op: 'select', anchor: 8, cursor: 13 });
    }
    assert.equal(ed.claimsPlainKey(entry.key), true, JSON.stringify(entry.key));
    if (entry.extends) {
      const shifted = { ...entry.key, shift: true };
      assert.equal(ed.claimsPlainKey(shifted), true, `${JSON.stringify(entry.key)} with Shift`);
      ed.handleInput(shifted);
      assert.notEqual(ed.plainSelection(), null, `${JSON.stringify(entry.key)} with Shift selects`);
    }

    const act = Editor.plain('  r0\n  r1\n  r2\n  three four\n  r4\n  r5');
    act.setViewport({ topRow: 0, height: 4 });
    act.jumpTo(20); // "  thr|ee four" on row 3
    if (entry.does === 'indent the selected lines') {
      act.performPlain({ op: 'select', anchor: 15, cursor: 27 });
      act.handleInput(entry.key);
      assert.ok(act.text().includes('\n      three four\n'));
    } else if (entry.does === 'unindent the selected lines') {
      act.performPlain({ op: 'select', anchor: 15, cursor: 27 });
      act.handleInput(entry.key);
      assert.ok(act.text().includes('\nthree four\n'));
    } else if (entry.does === 'undo') {
      act.performPlain({ op: 'insertText', text: 'X' });
      act.handleInput(entry.key);
      assert.equal(act.text().includes('X'), false);
    } else if (entry.does === 'redo') {
      act.performPlain({ op: 'insertText', text: 'X' });
      act.performPlain({ op: 'undo' });
      act.handleInput(entry.key);
      assert.equal(act.text().includes('X'), true);
    } else {
      act.handleInput(entry.key);
      switch (entry.does) {
        case 'left': assert.equal(act.cursor, 19); break;
        case 'right': assert.equal(act.cursor, 21); break;
        case 'up': assert.equal(act.cursorPoint().row, 2); break;
        case 'down': assert.equal(act.cursorPoint().row, 4); break;
        case 'previous word': assert.equal(act.cursor, 17); break;
        case 'next word': assert.equal(act.cursor, 22); break;
        case 'start of the line': assert.equal(act.cursor, 15); break;
        case 'end of the line': assert.equal(act.cursor, 27); break;
        case 'start of the text': assert.equal(act.cursor, 0); break;
        case 'end of the text': assert.equal(act.cursor, act.buffer.length); break;
        case 'page up': assert.equal(act.cursorPoint().row, 1); break;
        case 'page down': assert.equal(act.cursorPoint().row, 5); break;
        case 'select all': assert.deepEqual(act.plainSelection(), [0, act.buffer.length]); break;
        case 'delete the character before': assert.ok(act.text().includes('\n  thee four\n')); break;
        case 'delete the character': assert.ok(act.text().includes('\n  thre four\n')); break;
        case 'delete the word before': assert.ok(act.text().includes('\n  ee four\n')); break;
        case 'delete the word after': assert.ok(act.text().includes('\n  thr four\n')); break;
        case 'a new line': assert.ok(act.text().includes('\n  thr\n  ee four\n')); break;
        default: assert.fail(`untested Plain help description: ${entry.does}`);
      }
    }
  }

  // Reverse: every claimed non-typing key across all codes, mods and selection states is listed.
  const names = [
    'Esc', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert',
    'Left', 'Right', 'Up', 'Down', 'Home', 'End', 'PageUp', 'PageDown',
    'F1', 'F12', ' ', '0', '\x01', 'é',
  ];
  for (let c = 97; c <= 122; c += 1) {
    const ch = String.fromCharCode(c);
    names.push(ch, ch.toUpperCase());
  }
  for (const selected of [false, true]) {
    const ed = Editor.plain('abc');
    if (selected) ed.performPlain({ op: 'selectAll' });
    for (const name of names) {
      for (let bits = 0; bits < 16; bits += 1) {
        const k = inputKey(name, {
          ctrl: (bits & 1) !== 0,
          alt: (bits & 2) !== 0,
          shift: (bits & 4) !== 0,
          meta: (bits & 8) !== 0,
        });
        if (!ed.claimsPlainKey(k)) continue;
        if (!k.ctrl && !k.meta && !k.alt && /^[^\p{Cc}\p{Cs}]$/u.test(k.key)) continue;
        const normKey = /^[a-zA-Z]$/.test(k.key) ? k.key.toLowerCase() : k.key;
        const listed = fresh.some((entry) =>
          (entry.key.key === normKey
            && entry.key.ctrl === k.ctrl
            && entry.key.alt === k.alt
            && entry.key.meta === k.meta
            && (entry.key.shift === k.shift
              || (entry.extends && k.shift)
              || (entry.key.key === 'Enter' && k.shift))),
        );
        assert.ok(listed, `claimed Plain key ${JSON.stringify(k)} (selected=${selected}) is missing from plainHelp()`);
      }
    }
  }
});

test('a host binding needs its words, and lists only in its own layer', () => {
  const keymap = vim();
  const fix = { b: B_HOST, id: 'fix', does: 'apply the fix', group: 'Code' };
  for (const missing of ['id', 'does', 'group']) {
    assert.throws(() => keymap.bind(L_NORMAL, 'gra', { ...fix, [missing]: undefined }), TypeError);
  }
  keymap.bind(L_NORMAL, 'gra', fix);
  const at = (/** @type {number} */ layer) => keymap.entries(layer).find((entry) => render(entry.keys) === 'gra');
  assert.deepEqual(bindingHelp(/** @type {any} */ (at(L_NORMAL)).binding), { does: 'apply the fix', group: 'Code' });
  assert.equal(at(L_VISUAL), undefined);
  keymap.bind(L_VISUAL, 'g', fix);
  assert.ok(!keymap.entries(L_VISUAL).some((entry) => render(entry.keys) === 'gg'));
});

test('the keys of a half-typed binding leave out its count and what follows an operator', () => {
  for (const [script, path] of [['', ''], ['2', ''], ['2g', 'g'], ['z', 'z'], ['dg', ''], ['d', ''], ['f', ''], ['/g', ''], ['gg', '']]) {
    const editor = new Editor('one two');
    editor.typeKeys(script);
    assert.equal(render(editor.pendingPath()), path, script);
  }
});

test('a new keymap drops a half-typed binding it does not hold', () => {
  const bound = vim().bind(L_NORMAL, '<Space>f', { b: B_HOST, id: 'format', does: 'format', group: 'Code' });
  // The third column is what is still pending under vim's own keys.
  for (const [script, dropped, pending] of [['', false, ''], ['2<Space>', true, ''], ['2g', false, '2g'], ['d', false, 'd'], ['f', false, 'f']]) {
    const editor = new Editor('one two', bound);
    editor.typeKeys(script);
    assert.equal(editor.setKeymap(vim()), dropped, script);
    assert.equal(render(editor.pendingKeys()), pending, script);
  }
  for (const [script, dropped] of /** @type {const} */ ([['dg', true], ['2d', false], ['di', false]])) {
    const editor = new Editor('one two');
    editor.typeKeys(script);
    assert.equal(editor.setKeymap(new Keymap()), dropped, script);
  }
  assert.throws(() => new Editor('').setKeymap(/** @type {any} */ ({})), TypeError);
});

test('a text object can be bound to a key', () => {
  const quoted = vim().object('"');
  const editor = new Editor('say "one two" now', vim().bindObject('q', /** @type {any} */ (quoted)));
  editor.typeKeys('fodiq');
  assert.equal(editor.text(), 'say "" now');
  assert.throws(() => vim().bindObject('qq', /** @type {any} */ (quoted)), KeyError);
  for (const object of [null, {}, { o: 9 }, { o: '1', big: false }, { o: 1 }, { o: 1, big: 0 }, { o: 2 }, { o: 2, open: '(' },
    { o: 3, quote: '' }, { o: 3, quote: 'ab' }, { o: 3, quote: 'e\u0301' }, { o: 3, quote: '\ud800' }]) {
    assert.throws(() => vim().bindObject('q', /** @type {any} */ (object)), TypeError, JSON.stringify(object));
  }
  const plain = { o: M.OBJ_PARAGRAPH, other: {} };
  assert.deepEqual(vim().bindObject('q', plain).object('q'), { o: M.OBJ_PARAGRAPH }, 'only what the kind needs is kept');
});

// The Rust crate has the same table.
test('a text object can have delimiters outside ASCII', () => {
  const map = vim()
    .bindObject('g', { o: M.OBJ_DELIMITED, open: '«', close: '»' })
    .bindObject('q', { o: M.OBJ_QUOTED, quote: '\u{1f600}' });
  for (const [keys, want] of [
    ['dig', 'a «» 😀c😀'],
    ['dag', 'a  😀c😀'],
    ['dsg', 'a b 😀c😀'],
    ['csg)', 'a (b) 😀c😀'],
    ['$diq', 'a «b» 😀😀'],
    ['$dsq', 'a «b» c'],
  ]) {
    const editor = new Editor('a «b» 😀c😀', map);
    editor.typeKeys(`fb${keys}`);
    assert.equal(editor.text(), want, keys);
  }
});

test('what an editor hands out is a copy', () => {
  const editor = new Editor('abc');
  editor.typeKeys('yld');
  editor.pendingKeys().length = 0;
  editor.register.bytes[0] = 0;
  editor.buffer.slice(0, 1)[0] = 10;
  editor.typeKeys('<Esc>p');
  assert.equal(editor.text(), 'aabc');
  assert.equal(editor.buffer.textIn(0, 4), 'aabc');
});

test('a line-comment marker that is empty or holds space is refused', () => {
  const editor = new Editor('one');
  editor.setLineComment('#');
  for (const marker of ['', ' ', '# ', '/ /', '#\n', undefined]) {
    assert.throws(() => editor.setLineComment(/** @type {any} */ (marker)), RangeError);
    assert.equal(editor.lineComment, '#');
  }
  editor.setLineComment(null);
  assert.equal(editor.lineComment, null);
});

test('commenting is limited by what it writes, and uncommenting is not', () => {
  const marker = '#'.repeat(6 * 2 ** 20);
  const editor = new Editor('a\nb\nc');
  editor.setLineComment(marker);
  editor.typeKeys('VGgc');
  assert.equal(editor.text(), 'a\nb\nc');
  assert.equal(editor.mode, VISUAL_LINE);

  const commented = new Editor(['a', 'b', 'c'].map((row) => `${marker} ${row}`).join('\n'));
  commented.setLineComment(marker);
  commented.typeKeys('gcG');
  assert.equal(commented.text(), 'a\nb\nc');
});

test('undoPath gives each applied undo step one object, and redo brings the same one back', () => {
  const editor = new Editor('one two');
  const [opened, ...none] = editor.undoPath();
  assert.deepEqual(none, []);
  editor.handleKey('x');
  const [, first] = editor.undoPath();
  editor.handleKey('i');
  assert.equal(editor.undoPath().length, 2, 'an insert session that has typed nothing is no step');
  editor.handleKey('a');
  const typing = editor.undoPath().at(-1);
  editor.handleKey('b');
  editor.handleKey('<Esc>');
  const path = editor.undoPath();
  assert.equal(path.length, 3);
  assert.ok(path[0] === opened && path[1] === first && path[2] === typing, 'closing the session keeps its object');
  editor.handleKey('u');
  assert.deepEqual(editor.undoPath().map((step, at) => step === path[at]), [true, true]);
  editor.handleKey('<C-r>');
  assert.ok(editor.undoPath().at(-1) === typing);
  editor.handleKey('u');
  editor.handleKey('x');
  assert.ok(editor.undoPath().at(-1) !== typing, 'another change is another step');
  assert.ok(new Editor('one two').undoPath()[0] !== opened);
  // They say which step, and nothing of what is in it.
  assert.ok(editor.undoPath().every((step) => Object.isFrozen(step) && Object.keys(step).length === 0));
});

test('the oldest object of undoPath stands for the text undo can no longer go before', () => {
  const editor = new Editor('one two three');
  editor.typeKeys('xxx');
  const path = editor.undoPath();
  editor.doc.setLimit(2);
  const same = (/** @type {readonly object[]} */ want) =>
    assert.deepEqual(editor.undoPath().map((step, at) => step === want[at]), want.map(() => true));
  same(path.slice(1));
  editor.typeKeys('uu');
  same([path[1]]);
  editor.typeKeys('<C-r>');
  same([path[1], path[2]]);
  editor.doc.setLimit(1);
  same([path[2]]);
  // Only a step undone is left, and no text stands on it.
  editor.doc.setLimit(0);
  same([path[2]]);
});
