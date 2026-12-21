import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { Editor } from '../src/index.js';
import { parsePlainCases, plainCases, plainSnapshot, runPlainCase } from './oracle.js';

const all = plainCases();
const expected = plainSnapshot();

test('the plain fixture file still holds every case', () => {
  assert.equal(all.length, 163);
});

test('Plain select rejects invalid byte offsets before changing selection or history', () => {
  const editor = Editor.plain('abcd');
  editor.performPlain({ op: 'insertText', text: 'A' });
  const group = editor.undoGroupId;
  assert.notEqual(group, null);
  for (const invalid of [NaN, Infinity, -1, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => editor.performPlain({ op: 'select', anchor: invalid, cursor: 0 }), TypeError);
    assert.throws(() => editor.performPlain({ op: 'select', anchor: 0, cursor: invalid }), TypeError);
    assert.equal(editor.cursor, 1);
    assert.equal(editor.plainSelection(), null);
    assert.equal(editor.undoGroupId, group);
  }
  editor.performPlain({ op: 'insertText', text: 'B' });
  assert.equal(editor.text(), 'ABabcd');
  editor.performPlain({ op: 'undo' });
  assert.equal(editor.text(), 'abcd');
});

test('Plain select fixtures accept two decimal offsets in the shared range', () => {
  /** @param {string} offsets */
  const fixture = (offsets) => `input plain\ncase offsets\ntext abc\ndo select ${offsets}\n`;
  const [entry] = parsePlainCases(fixture('001 2147483647'));
  assert.match(runPlainCase(entry), /cursor: 3 .*selection: 1\.\.3/);
  for (const bad of ['0x1 2', ' 2', '1  2', '+1 2', '1e0 2', '1\t2', '1 9007199254740992']) {
    assert.throws(() => parsePlainCases(fixture(bad)), /select needs/);
  }
});

test('every plain case matches the Rust snapshot in order', () => {
  const blocks = expected.split('\n== ');
  /** @type {Map<string, string>} */
  const want = new Map();
  /** @type {string[]} */
  const snapshotOrder = [];
  blocks.forEach((block, index) => {
    const body = index === 0 ? block : `== ${block}`;
    const name = body.slice(3, body.indexOf(' ==', 3));
    snapshotOrder.push(name);
    want.set(name, body);
  });

  assert.deepEqual(
    all.map((entry) => entry.name),
    snapshotOrder,
  );

  /** @type {string[]} */
  const failures = [];
  /** @type {string[]} */
  const rendered = [];
  for (const entry of all) {
    const raw = runPlainCase(entry);
    rendered.push(raw);
    const actual = raw.trimEnd();
    const oracle = (want.get(entry.name) ?? '<missing>').trimEnd();
    if (actual !== oracle) failures.push(`--- want ---\n${oracle}\n--- got ---\n${actual}`);
  }
  assert.equal(
    failures.length,
    0,
    `${failures.length}/${all.length} plain cases diverge:\n\n${failures.slice(0, 6).join('\n\n')}`,
  );
  assert.equal(rendered.join('').trimEnd(), expected.trimEnd());
});

/**
 * @param {Editor} editor
 * @param {string} context
 */
function checkPlainInvariants(editor, context) {
  const buf = editor.buffer;
  const len = buf.length;
  /** @param {number} pos @param {string} label */
  const checkPos = (pos, label) => {
    assert.ok(Number.isSafeInteger(pos) && pos >= 0 && pos <= len, `${context}: ${label} ${pos} out of 0..=${len}`);
    assert.ok(
      !(pos > 0 && pos < len && buf.byteAt(pos - 1) === 0x0d && buf.byteAt(pos) === 0x0a),
      `${context}: ${label} ${pos} sits between CR and LF in ${JSON.stringify(editor.text())}`,
    );
  };
  const cursor = editor.cursor;
  checkPos(cursor, 'cursor');
  if (editor.surface.anchor !== null) {
    checkPos(editor.surface.anchor, 'surface.anchor');
    assert.notEqual(editor.surface.anchor, cursor, `${context}: collapsed anchor retained`);
  }
  const anchor = editor.plainAnchor();
  if (anchor !== null) {
    checkPos(anchor, 'anchor');
    assert.deepEqual(editor.plainSelection(), [Math.min(anchor, cursor), Math.max(anchor, cursor)], context);
  } else {
    assert.equal(editor.plainSelection(), null, `${context}: unexpected selection`);
  }
}

test('short CR/LF/CRLF buffers keep valid caret and anchor across Plain operations', () => {
  const atoms = ['a', '\r', '\n', '\r\n'];
  let state = 0x5eed1234;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  let digest = 0x811c9dc5;
  /** @param {number} value */
  const mix = (value) => {
    digest = Math.imul((digest ^ value) >>> 0, 0x01000193) >>> 0;
  };
  /** @param {Editor} editor */
  const mixEditor = (editor) => {
    const buf = editor.buffer;
    for (let i = 0; i < buf.length; i += 1) mix(buf.byteAt(i));
    mix(0xff);
    mix(editor.cursor);
    mix(editor.plainAnchor() ?? 0xffffffff);
    mix(editor.doc.undoDepth);
    mix(editor.doc.redoDepth);
  };

  for (let c = 0; c < 300; c += 1) {
    const count = next() % 5;
    let initial = '';
    for (let i = 0; i < count; i += 1) initial += atoms[next() % atoms.length];
    const editor = Editor.plain(initial);
    editor.setViewport({ topRow: 0, height: 3 });
    checkPlainInvariants(editor, `case ${c} init`);
    mixEditor(editor);

    for (let step = 0; step < 24; step += 1) {
      const ctx = `case ${c} step ${step}`;
      const extend = (next() & 1) === 0;
      const op = next() % 27;
      if (op === 0) editor.performPlain({ op: 'moveLeft', extend });
      else if (op === 1) editor.performPlain({ op: 'moveRight', extend });
      else if (op === 2) editor.performPlain({ op: 'moveUp', extend });
      else if (op === 3) editor.performPlain({ op: 'moveDown', extend });
      else if (op === 4) editor.performPlain({ op: 'moveWordLeft', extend });
      else if (op === 5) editor.performPlain({ op: 'moveWordRight', extend });
      else if (op === 6) editor.performPlain({ op: 'moveRowStart', extend });
      else if (op === 7) editor.performPlain({ op: 'moveRowEnd', extend });
      else if (op === 8) editor.performPlain({ op: 'moveDocStart', extend });
      else if (op === 9) editor.performPlain({ op: 'moveDocEnd', extend });
      else if (op === 10) editor.performPlain({ op: 'pageUp', extend });
      else if (op === 11) editor.performPlain({ op: 'pageDown', extend });
      else if (op === 12) editor.performPlain({ op: 'selectAll' });
      else if (op === 13) editor.performPlain({ op: 'insertText', text: atoms[next() % atoms.length] });
      else if (op === 14) editor.performPlain({ op: 'insertNewline' });
      else if (op === 15) editor.performPlain({ op: 'deleteBack' });
      else if (op === 16) editor.performPlain({ op: 'deleteForward' });
      else if (op === 17) editor.performPlain({ op: 'deleteWordBack' });
      else if (op === 18) editor.performPlain({ op: 'deleteWordForward' });
      else if (op === 19) editor.performPlain({ op: 'indent' });
      else if (op === 20) editor.performPlain({ op: 'dedent' });
      else if (op === 21) editor.performPlain({ op: 'breakGroup' });
      else if (op === 22) editor.performPlain({ op: 'undo' });
      else if (op === 23) editor.performPlain({ op: 'redo' });
      else if (op === 24) editor.jumpTo(next() % (editor.buffer.length + 2));
      else if (op === 25) {
        const len = editor.buffer.length;
        const a = next() % (len + 1);
        const b = next() % (len + 1);
        const from = Math.min(a, b);
        const to = Math.max(a, b);
        const text = next() % 3 === 0 ? '' : atoms[next() % atoms.length];
        const options = (next() & 1) === 0 ? { cursorAfter: 0 } : {};
        editor.applyEdits([{ from, to, text }], options);
      } else {
        editor.setText(atoms[next() % atoms.length]);
      }
      checkPlainInvariants(editor, ctx);
      mixEditor(editor);
    }

    for (let u = 0; u < 64; u += 1) {
      const depth = editor.doc.undoDepth;
      editor.performPlain({ op: 'undo' });
      checkPlainInvariants(editor, `case ${c} unwind ${u}`);
      mixEditor(editor);
      if (depth === 0 && editor.text() === initial) break;
    }
    assert.equal(editor.text(), initial, `case ${c}: full undo did not restore initial buffer`);
  }
  assert.equal(digest, 0x14bdeae5, 'Rust and JS Plain EOF fuzz digests must agree');
});
