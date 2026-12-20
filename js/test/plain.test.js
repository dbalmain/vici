import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { Editor, Plain } from '../src/index.js';
import { plainCases, plainSnapshot, runPlainCase } from './oracle.js';

const all = plainCases();
const expected = plainSnapshot();

test('the plain fixture file still holds every case', () => {
  assert.equal(all.length, 109);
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
 * @param {Plain} plain
 * @param {string} context
 */
function checkPlainInvariants(editor, plain, context) {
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
  if (editor.surface.anchor !== null) checkPos(editor.surface.anchor, 'surface.anchor');
  const anchor = plain.anchor(editor.surface);
  if (anchor !== null) {
    checkPos(anchor, 'anchor');
    assert.notEqual(anchor, cursor, `${context}: uncollapsed anchor == cursor (${cursor})`);
    assert.deepEqual(plain.selection(editor.surface), [Math.min(anchor, cursor), Math.max(anchor, cursor)], context);
  } else {
    assert.equal(plain.selection(editor.surface), null, `${context}: unexpected selection`);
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
  /** @param {Editor} editor @param {Plain} plain */
  const mixEditor = (editor, plain) => {
    const buf = editor.buffer;
    for (let i = 0; i < buf.length; i += 1) mix(buf.byteAt(i));
    mix(0xff);
    mix(editor.cursor);
    mix(plain.anchor(editor.surface) ?? 0xffffffff);
    mix(editor.doc.undoDepth);
    mix(editor.doc.redoDepth);
  };

  for (let c = 0; c < 300; c += 1) {
    const count = next() % 5;
    let initial = '';
    for (let i = 0; i < count; i += 1) initial += atoms[next() % atoms.length];
    const plain = new Plain();
    const editor = Editor.withInput(initial, plain);
    editor.setViewport({ topRow: 0, height: 3 });
    checkPlainInvariants(editor, plain, `case ${c} init`);
    mixEditor(editor, plain);

    for (let step = 0; step < 24; step += 1) {
      const ctx = `case ${c} step ${step}`;
      const extend = (next() & 1) === 0;
      const op = next() % 27;
      if (op === 0) plain.moveLeft(editor.surface, extend);
      else if (op === 1) plain.moveRight(editor.surface, extend);
      else if (op === 2) plain.moveUp(editor.surface, extend);
      else if (op === 3) plain.moveDown(editor.surface, extend);
      else if (op === 4) plain.moveWordLeft(editor.surface, extend);
      else if (op === 5) plain.moveWordRight(editor.surface, extend);
      else if (op === 6) plain.moveRowStart(editor.surface, extend);
      else if (op === 7) plain.moveRowEnd(editor.surface, extend);
      else if (op === 8) plain.moveDocStart(editor.surface, extend);
      else if (op === 9) plain.moveDocEnd(editor.surface, extend);
      else if (op === 10) plain.pageUp(editor.surface, extend);
      else if (op === 11) plain.pageDown(editor.surface, extend);
      else if (op === 12) plain.selectAll(editor.surface);
      else if (op === 13) plain.insertText(editor.surface, atoms[next() % atoms.length]);
      else if (op === 14) plain.insertNewline(editor.surface);
      else if (op === 15) plain.deleteBack(editor.surface);
      else if (op === 16) plain.deleteForward(editor.surface);
      else if (op === 17) plain.deleteWordBack(editor.surface);
      else if (op === 18) plain.deleteWordForward(editor.surface);
      else if (op === 19) plain.indent(editor.surface);
      else if (op === 20) plain.dedent(editor.surface);
      else if (op === 21) plain.breakGroup(editor.surface);
      else if (op === 22) plain.undo(editor.surface);
      else if (op === 23) plain.redo(editor.surface);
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
      checkPlainInvariants(editor, plain, ctx);
      mixEditor(editor, plain);
    }

    for (let u = 0; u < 64; u += 1) {
      const depth = editor.doc.undoDepth;
      plain.undo(editor.surface);
      checkPlainInvariants(editor, plain, `case ${c} unwind ${u}`);
      mixEditor(editor, plain);
      if (depth === 0 && editor.text() === initial) break;
    }
    assert.equal(editor.text(), initial, `case ${c}: full undo did not restore initial buffer`);
  }
  assert.equal(digest, 0x1b7db4a0, 'Rust and JS Plain EOF fuzz digests must agree');
});
