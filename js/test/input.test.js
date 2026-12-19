// A second interpreter behind the `Input` seam, built from the package's
// exports alone: printable keys type, Ctrl+Z undoes and Ctrl+Y redoes. The
// mirror of crates/vici/tests/input_seam.rs; it proves the editor's host
// operations and the surface's history work for an input that is not vi.

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { readFileSync } from 'node:fs';

import { Editor, PAST_END, inputKey, coreKey, key, viKey, vim, L_NORMAL } from '../src/index.js';
import * as M from '../src/motion.js';

/** @typedef {import('../src/surface.js').Surface} Surface */

/** Types characters, each as an undo step of its own. */
const typist = {
  /**
   * @param {Surface} surface
   * @param {import('../src/input-key.js').InputKey} input
   */
  handleInput(surface, { key, ctrl, alt, meta }) {
    if (ctrl && key === 'z') return typist.step(surface, surface.undo());
    if (ctrl && key === 'y') return typist.step(surface, surface.redo());
    if (ctrl || alt || meta || [...key].length !== 1) return [{ type: 'bell' }];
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

  const typed = edits(editor.handleInput(inputKey('x')));
  assert.deepEqual([editor.text(), editor.cursor], ['abx', 3]);
  assert.deepEqual([editor.doc.undoDepth, editor.doc.redoDepth], [2, 0]);

  const undone = edits(editor.handleInput(inputKey('z', { ctrl: true })));
  assert.deepEqual([editor.text(), editor.cursor], ['ab', 2]);
  assert.equal(undone.length, 1);
  assert.deepEqual(
    [undone[0].startByte, undone[0].oldEndByte, undone[0].newEndByte],
    [2, 3, 2],
    'undo reports the inverse of the typed edit',
  );

  const redone = edits(editor.handleInput(inputKey('y', { ctrl: true })));
  assert.deepEqual([editor.text(), editor.cursor], ['abx', 3]);
  assert.deepEqual(redone, typed, 'redo reports the edit typing did');

  editor.handleInput(inputKey('z', { ctrl: true }));
  editor.handleInput(inputKey('z', { ctrl: true }));
  assert.equal(editor.text(), 'a', 'the host edit undoes as its own step');
  assert.deepEqual([editor.doc.undoDepth, editor.doc.redoDepth], [0, 2]);
});

/** The rows of the projection table both runtimes check. */
function projections() {
  const table = readFileSync(new URL('../../crates/vici/tests/fixtures/input-keys.txt', import.meta.url), 'utf8');
  return table
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => {
      const [name, mods, spelling, core] = line.trim().split(/\s+/);
      const flags = { ctrl: mods.includes('C'), alt: mods.includes('A'), shift: mods.includes('S'), meta: mods.includes('M') };
      return { line, input: inputKey(name, flags), spelling: spelling === '-' ? null : spelling, core: core === '-' ? null : core };
    });
}

test("viKey spells each reported key as vi's hosts always have, and coreKey is the key vi reads", () => {
  const rows = projections();
  assert.ok(rows.length >= 30, `the table has ${rows.length} rows`);
  for (const { line, input, spelling, core } of rows) {
    assert.equal(viKey(input), spelling, line);
    assert.equal(coreKey(input), core === null ? null : key(core), line);
  }
});

test('vi reads a reported key through its projection, and ignores one it has no name for', () => {
  const editor = new Editor('ab');
  editor.handleInput(inputKey('End', { shift: true }));
  assert.equal(editor.cursor, 1, 'Shift+End moves as End does');
  editor.handleInput(inputKey('i', { ctrl: true, shift: true }));
  assert.equal(editor.cursor, 1, 'Ctrl+Shift+I is Tab, which normal mode leaves alone');
  editor.handleInput(inputKey('A', { shift: true }));
  editor.handleInput(inputKey('i', { ctrl: true }));
  assert.equal(editor.text(), 'ab\t', 'Ctrl+I types a tab in insert mode');
  assert.deepEqual(editor.handleInput(inputKey('F5')), [], 'a function key does nothing');
});

test('vi dispatches a reported Space, Ctrl+< and Ctrl+İ as the keys its keymap binds', () => {
  const keymap = vim();
  keymap.bind(L_NORMAL, '<C-lt>', { b: 2, motion: { k: M.LAST_COLUMN } });
  keymap.bind(L_NORMAL, '<C-İ>', { b: 2, motion: { k: M.FIRST_COLUMN } });
  const editor = new Editor('abc', keymap);
  editor.handleInput(inputKey(' '));
  assert.equal(editor.cursor, 1, 'Space moves right');
  editor.handleInput(inputKey('<', { ctrl: true }));
  assert.equal(editor.cursor, 2, 'Ctrl+< is <C-lt>');
  editor.handleInput(inputKey('İ', { ctrl: true, shift: true }));
  assert.equal(editor.cursor, 0, 'Ctrl+İ is <C-İ>');
});
