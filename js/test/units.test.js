// Layer tests, for the seams the 481 editor cases cannot see: key notation
// errors, buffer geometry, history bracketing, and the row index's pending
// shift — which no small fixture would ever stress.

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { Editor, EditError, editsBetween, TextBuffer, Document, keys, key, render, vim, L_NORMAL } from '../src/index.js';
import { KeyError } from '../src/keys.js';
import * as M from '../src/motion.js';
import { utf8Length } from '../src/diff.js';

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
  const editor = new Editor('a\nb\nc');
  editor.handleKeys(keys('G<C-o>'));
  editor.handleKey('<C-i>');
  assert.equal(editor.cursorPoint().row, 2);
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
  // to line, so the caret keeps its row; one whose count changed is one edit.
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
});

test('utf8Length agrees with TextEncoder, lone surrogates included', () => {
  const encoder = new TextEncoder();
  for (const text of ['', 'abc', 'é', '€', '🇦🇺', 'a\ud800b', '\udc00', 'x\ud83d']) {
    assert.equal(utf8Length(text), encoder.encode(text).length, JSON.stringify(text));
  }
});
