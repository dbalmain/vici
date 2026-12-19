// A second interpreter behind the `Input` seam, built from the package's
// exports alone: printable keys type, Ctrl+Z undoes and Ctrl+Y redoes. The
// mirror of crates/vici/tests/input_seam.rs; it proves the editor's host
// operations and the surface's history work for an input that is not vi.

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { Editor, PAST_END } from '../src/index.js';

/** @typedef {import('../src/surface.js').Surface} Surface */

/** Types characters, each as an undo step of its own. */
const typist = {
  /**
   * @param {Surface} surface
   * @param {string} key
   */
  handleKey(surface, key) {
    if (key === '<C-z>') return typist.step(surface, surface.undo());
    if (key === '<C-y>') return typist.step(surface, surface.redo());
    if ([...key].length !== 1) return [{ type: 'bell' }];
    const at = surface.cursor;
    surface.beginGroup(at);
    const edit = surface.replace(at, at, key);
    surface.place(edit.newEndByte, PAST_END);
    surface.endGroup(surface.cursor);
    return [{ type: 'edit', edit }];
  },
  /**
   * @param {Surface} surface
   * @param {import('../src/document.js').Step} step
   */
  step(surface, step) {
    if (step.cursor !== null) surface.place(step.cursor, PAST_END);
    return step.changes.map((change) => ({ type: 'edit', edit: change.edit }));
  },
  status: () => ({ name: 'typing' }),
  bound: () => PAST_END,
};

/** @param {import('../src/editor.js').Effect[]} effects */
function edits(effects) {
  return effects.map((effect) => {
    assert.equal(effect.type, 'edit', `expected only edits, got ${JSON.stringify(effect)}`);
    return /** @type {{ edit: import('../src/buffer.js').Edit }} */ (effect).edit;
  });
}

test('a non-vi input types, undoes and redoes through the surface', () => {
  const editor = Editor.withInput('a', typist);
  assert.equal(editor.status().name, 'typing');
  assert.throws(() => editor.mode, TypeError, "vi's queries are vi's alone");

  // A host edit is a committed step of its own, and leaves the caret where it
  // asked.
  editor.applyEdits([{ from: 1, to: 1, text: 'b' }], { cursorAfter: 0 });
  assert.deepEqual([editor.text(), editor.cursor], ['ab', 2]);

  const typed = edits(editor.handleKey('x'));
  assert.deepEqual([editor.text(), editor.cursor], ['abx', 3]);
  assert.deepEqual([editor.doc.undoDepth, editor.doc.redoDepth], [2, 0]);

  const undone = edits(editor.handleKey('<C-z>'));
  assert.deepEqual([editor.text(), editor.cursor], ['ab', 2]);
  assert.equal(undone.length, 1);
  assert.deepEqual(
    [undone[0].startByte, undone[0].oldEndByte, undone[0].newEndByte],
    [2, 3, 2],
    'undo reports the inverse of the typed edit',
  );

  const redone = edits(editor.handleKey('<C-y>'));
  assert.deepEqual([editor.text(), editor.cursor], ['abx', 3]);
  assert.deepEqual(redone, typed, 'redo reports the edit typing did');

  editor.handleKey('<C-z>');
  editor.handleKey('<C-z>');
  assert.equal(editor.text(), 'a', 'the host edit undoes as its own step');
  assert.deepEqual([editor.doc.undoDepth, editor.doc.redoDepth], [0, 2]);
});
