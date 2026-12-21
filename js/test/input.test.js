// A second interpreter behind the `Input` seam, built from the package's
// exports alone: printable keys type, Ctrl+Z undoes and Ctrl+Y redoes. The
// mirror of crates/vici/tests/input_seam.rs; it proves the editor's host
// operations and the surface's history work for an input that is not vi.

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { readFileSync } from 'node:fs';

import { Editor, HostView, PAST_END, Plain, Surface, Vi, inputKey, coreKey, key, viKey, vim, L_NORMAL } from '../src/index.js';
import * as M from '../src/motion.js';

/** @typedef {import('../src/surface.js').Surface} Surface */
/** @typedef {import('../src/surface.js').HostView} HostView */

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
    // The core column is written out, so it pins the canonical spelling
    // itself, and that spelling must read back as the same key.
    assert.equal(coreKey(input), core, line);
    if (core !== null) assert.equal(key(core), core, `the spelling reads back: ${line}`);
  }
});

test('vi folds Ctrl+I at the generic dispatch boundary', () => {
  const editor = new Editor('ab');
  editor.handleInput(inputKey('End'));
  assert.equal(editor.cursor, 1, 'End moves to the last character');
  editor.handleInput(inputKey('i', { ctrl: true, shift: true }));
  assert.equal(editor.cursor, 1, 'Ctrl+Shift+I is Tab, which normal mode leaves alone');
  editor.handleInput(inputKey('A', { shift: true }));
  editor.handleInput(inputKey('i', { ctrl: true }));
  assert.equal(editor.text(), 'ab\t', 'Ctrl+I types a tab in insert mode');
});

test('reported terminal keys reach the same vi bindings as key notation', () => {
  const keymap = vim();
  const keys = [
    ['<F5>', inputKey('F5')],
    ['<M-x>', inputKey('x', { alt: true })],
    ['<S-Right>', inputKey('Right', { shift: true })],
  ];
  for (const [spec] of keys) keymap.bind(L_NORMAL, spec, { b: 2, motion: { k: M.LAST_COLUMN } });
  for (const [spec, input] of keys) {
    const direct = new Editor('abc', keymap);
    const generic = new Editor('abc', keymap);
    direct.typeKeys(spec);
    generic.handleInput(input);
    assert.equal(direct.cursor, 2, `${spec} is bound`);
    assert.deepEqual([generic.text(), generic.cursor], [direct.text(), direct.cursor], spec);
  }
});

test('a custom input can restore directed selection across host and key edits', () => {
  const editor = Editor.withInput('abécd\r', {
    status: () => ({ name: 'selecting typist' }),
    bound: () => PAST_END,
    eofIncludesCr: () => true,
    beforeHostEdit(view, batch) {
      if (batch.changes.length > 0) view.beginGroup(view.cursor);
    },
    afterHostEdit(view, done) {
      if (done.edits.length > 0) view.endGroup(view.cursor);
    },
    handleInput(surface, input) {
      if (input.key === 'Left' && input.shift) {
        surface.placeSelection(surface.buffer.length, 1, PAST_END, true);
        return [];
      }
      if (!input.ctrl && input.key === 'X') {
        const at = surface.cursor;
        surface.beginGroup(at);
        const edit = surface.replace(at, surface.anchor, 'X');
        surface.placeSelection(null, edit.newEndByte, PAST_END, true);
        surface.endGroup(surface.cursor);
        return [{ type: 'edit', edit }];
      }
      const step = input.key === 'z'
        ? surface.undoWithSelection(PAST_END, true)
        : surface.redoWithSelection(PAST_END, true);
      return step.changes.map(({ edit }) => ({ type: 'edit', edit }));
    },
  });
  const state = () => [editor.text(), editor.surface.anchor, editor.cursor];
  editor.handleInput(inputKey('Left', { shift: true }));
  const before = state();
  assert.deepEqual(before, ['abécd\r', 7, 1]);
  editor.applyEdits([{ from: 0, to: 0, text: 'Ω' }]);
  const mapped = state();
  assert.deepEqual(mapped, ['Ωabécd\r', 9, 3]);
  editor.handleInput(inputKey('X'));
  const typed = state();
  assert.deepEqual(typed, ['ΩaX', null, 4]);
  for (const [key, expected] of [['z', mapped], ['z', before], ['y', mapped], ['y', typed]]) {
    assert.equal(edits(editor.handleInput(inputKey(key, { ctrl: true }))).length, 1);
    assert.deepEqual(state(), expected);
  }
});

test('a host hook cannot apply a saved batch to another document or revision', () => {
  const target = new Editor('XYZ');
  const editor = Editor.withInput('abc', {
    status: () => ({ name: 'batch reader' }),
    bound: () => PAST_END,
    handleInput: () => [],
    beforeHostEdit(_view, batch) {
      assert.equal(batch.changes[0].from, 2);
      assert.equal(target.surface.applyBatch, undefined, 'only the editor applies a prepared batch');
      editor.setText('');
    },
  });
  assert.throws(() => editor.applyEdits([{ from: 2, to: 3, text: 'z' }]), /document changed/);
  assert.equal(editor.text(), '');
  assert.equal(editor.doc.undoDepth, 1, 'only the reset changed history');
  assert.equal(target.text(), 'XYZ');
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

/**
 * Types characters into one undo group held open until Esc, as vi's insert
 * session does, and logs what its hooks read. With `split`, its hooks close
 * the group around a host batch and reopen it after. `tamper` has the before
 * hook try to change the batch and the surface, and logs what refused.
 */
class Session {
  /** @param {{ split: boolean, tamper?: boolean }} options */
  constructor({ split, tamper = false }) {
    this.split = split;
    this.tamper = tamper;
    this.open = false;
    this.reopen = false;
    /** @type {string[]} */
    this.seen = [];
  }

  /**
   * @param {Surface} surface
   * @param {import('../src/input-key.js').InputKey} input
   */
  handleInput(surface, { key }) {
    if (key === 'Esc' && this.open) {
      surface.endGroup(surface.cursor);
      this.open = false;
      return [];
    }
    if ([...key].length !== 1) return [{ type: 'bell' }];
    const at = surface.cursor;
    if (!this.open) {
      surface.beginGroup(at);
      this.open = true;
    }
    const edit = surface.replace(at, at, key);
    surface.place(edit.newEndByte, PAST_END);
    return [{ type: 'edit', edit }];
  }

  status() {
    return { name: 'session' };
  }

  bound() {
    return PAST_END;
  }

  /**
   * @param {HostView} view
   * @param {import('../src/surface.js').EditBatch} batch
   */
  beforeHostEdit(view, batch) {
    this.seen.push(`before ${JSON.stringify(view.text())} at ${view.cursor} changes ${batch.changes.length > 0}`);
    if (this.tamper) {
      /** @type {[string, () => void][]} */
      const attempts = [
        ['rewrite a change', () => { /** @type {any} */ (batch.changes[0]).text = 'Z'; }],
        ['drop the changes', () => { /** @type {any} */ (batch.changes).length = 0; }],
        ['swap the batch', () => { /** @type {any} */ (batch).changes = []; }],
        ['move the caret', () => { /** @type {any} */ (view).cursor = 0; }],
        ['replace text', () => /** @type {any} */ (view).replace(0, 0, 'Z')],
        ['undo', () => /** @type {any} */ (view).undo()],
        ['write the buffer', () => {
          const buffer = /** @type {any} */ (view).buffer;
          buffer.apply(buffer.stage(0, 0, 'Z'));
        }],
      ];
      for (const [what, attempt] of attempts) {
        assert.throws(attempt, TypeError, what);
      }
      assert.deepEqual(
        [view.length, view.rowCount, view.textIn(2, 3), view.pointAt(2), view.rowStart(0), view.rowContentEnd(0), view.byteAt(0)],
        [3, 1, 'b', { row: 0, col: 2 }, 0, 3, 0x78],
        'the buffer reads through the view',
      );
    }
    if (this.split && this.open && batch.changes.length > 0) {
      view.endGroup(view.cursor);
      this.open = false;
      this.reopen = true;
    }
  }

  /**
   * @param {HostView} view
   * @param {import('../src/input.js').HostEdit} edit
   */
  afterHostEdit(view, edit) {
    this.seen.push(`after ${JSON.stringify(view.text())} at ${view.cursor} edits ${edit.edits.length}`);
    if (this.tamper) assert.throws(() => /** @type {any} */ (edit.edits).push(edit.edits[0]), TypeError);
    if (this.reopen) {
      this.reopen = false;
      view.beginGroup(view.cursor);
      this.open = true;
    }
  }
}

test('a host batch is its own undo step only if the hooks close the open group', () => {
  for (const [split, depth] of /** @type {[boolean, number][]} */ ([[true, 3], [false, 1]])) {
    const session = new Session({ split });
    const editor = Editor.withInput('', session);
    editor.handleInput(inputKey('x'));
    assert.equal(edits(editor.applyEdits([{ from: 0, to: 0, text: 'H' }])).length, 1);
    editor.handleInput(inputKey('y'));
    editor.handleInput(inputKey('Esc'));
    assert.equal(editor.text(), 'Hxy');
    assert.equal(editor.doc.undoDepth, depth, `split ${split}`);
    assert.deepEqual(session.seen, ['before "x" at 1 changes true', 'after "Hx" at 2 edits 1'], `split ${split}`);
  }
});

test('a hook reads the surface and the batch but cannot change either', () => {
  const session = new Session({ split: true, tamper: true });
  const editor = Editor.withInput('ab', session);
  editor.handleInput(inputKey('x'));
  const applied = edits(editor.applyEdits([{ from: 2, to: 3, text: 'Q' }]));
  assert.equal(editor.text(), 'xaQ', 'the batch applies as validated');
  assert.deepEqual(
    applied.map((e) => [e.startByte, e.oldEndByte, e.newEndByte]),
    [[2, 3, 3]],
    'the effects are the edits the document took',
  );
  assert.equal(editor.cursor, 1);
});

test("an after hook's edits are copies, so rewriting one changes neither the effect nor undo", () => {
  /** @type {string[]} */
  const refused = [];
  const editor = Editor.withInput('abc', {
    handleInput: () => [],
    status: () => ({ name: 'tamper' }),
    bound: () => PAST_END,
    /**
     * @param {HostView} _view
     * @param {import('../src/input.js').HostEdit} done
     */
    afterHostEdit(_view, done) {
      const edit = /** @type {any} */ (done.edits[0]);
      /** @type {[string, () => void][]} */
      const attempts = [
        ['newEndByte', () => { edit.newEndByte = 2; }],
        ['oldEndByte', () => { edit.oldEndByte = 3; }],
        ['newEndPoint', () => { edit.newEndPoint.col = 2; }],
      ];
      for (const [what, attempt] of attempts) {
        try {
          attempt();
        } catch (e) {
          if (e instanceof TypeError) refused.push(what);
          else throw e;
        }
      }
    },
  });
  const applied = edits(editor.applyEdits([{ from: 1, to: 2, text: 'ZZ' }]));
  assert.equal(editor.text(), 'aZZc');
  assert.deepEqual(
    applied.map((e) => [e.startByte, e.oldEndByte, e.newEndByte, e.newEndPoint.col]),
    [[1, 2, 3, 3]],
    'the effect is the edit the document took',
  );
  assert.deepEqual(refused, ['newEndByte', 'oldEndByte', 'newEndPoint']);
  editor.surface.undo();
  assert.equal(editor.text(), 'abc', 'undo reverses the edit the document took');
});

test('an interpreter drives one editor, and two editors keep their insert groups apart', () => {
  const vi = new Vi();
  const a = Editor.withInput('one', vi);
  assert.throws(() => Editor.withInput('two', vi), TypeError, 'a Vi already driving an editor');
  assert.throws(() => Editor.withInput('two', new Editor('x').input), TypeError, "a vi editor's own Vi");
  assert.throws(() => Editor.withInput('two', a.input), TypeError);

  // Each with its own Vi, an Escape in one leaves the other's group open.
  const b = Editor.withInput('two', new Vi());
  a.typeKeys('ix');
  b.typeKeys('iy<Esc>');
  a.typeKeys('z<Esc>u');
  b.typeKeys('u');
  assert.deepEqual([a.text(), b.text()], ['one', 'two']);
});

test("an editor's interpreter cannot be swapped for another editor's", () => {
  const a = new Editor('one');
  const b = new Editor('two');
  const own = b.input;
  assert.throws(() => { /** @type {any} */ (b).input = a.input; }, TypeError);
  assert.equal(b.input, own);
  a.typeKeys('ix');
  b.typeKeys('iy<Esc>');
  a.typeKeys('z<Esc>u');
  b.typeKeys('u');
  assert.deepEqual([a.text(), b.text()], ['one', 'two']);
});

test('a Plain editor keeps its surface while an undo group is open', () => {
  const editor = Editor.plain('one');
  const other = new Editor('two');
  editor.performPlain({ op: 'insertText', text: 'A' });
  assert.throws(() => { /** @type {any} */ (editor).surface = other.surface; }, TypeError);
  editor.applyEdits([{ from: 4, to: 4, text: 'B' }]);
  editor.performPlain({ op: 'undo' });
  assert.equal(editor.text(), 'Aone');
  editor.performPlain({ op: 'undo' });
  assert.equal(editor.text(), 'one');
  assert.equal(other.text(), 'two');
});

test("a Plain cannot close its editor's typing group on another editor's surface", () => {
  const plain = new Plain();
  const editor = Editor.withInput('', plain);
  const other = Editor.plain('two');
  editor.performPlain({ op: 'insertText', text: 'a' });
  const group = plain.undoGroupId;
  assert.throws(() => plain.breakGroup(other.surface), TypeError);
  assert.throws(() => plain.undo(other.surface), TypeError);
  assert.throws(() => plain.insertText(other.surface, 'x'), TypeError);
  assert.throws(() => plain.moveLeft(other.surface), TypeError);
  assert.equal(plain.undoGroupId, group, 'the group stays open');
  assert.deepEqual([other.text(), other.cursor, other.doc.depth], ['two', 0, 0]);
  editor.applyEdits([{ from: 1, to: 1, text: 'H' }]);
  editor.performPlain({ op: 'undo' });
  assert.deepEqual([editor.text(), editor.doc.depth], ['a', 0]);
  editor.performPlain({ op: 'undo' });
  assert.equal(editor.text(), '');
});

test("a surface's document cannot be swapped for another editor's", () => {
  const editor = Editor.plain('');
  const other = Editor.plain('two');
  const own = editor.doc;
  editor.performPlain({ op: 'insertText', text: 'a' });
  assert.throws(() => { /** @type {any} */ (editor.surface).doc = other.doc; }, TypeError);
  assert.equal(editor.surface.doc, own);
  editor.performPlain({ op: 'breakGroup' });
  editor.applyEdits([{ from: 1, to: 1, text: 'H' }]);
  editor.performPlain({ op: 'undo' });
  assert.deepEqual([editor.text(), own.depth, other.doc.depth], ['a', 0, 0]);
});

test("vi cannot type into another editor's surface while its insert group is open", () => {
  const vi = new Vi();
  const editor = Editor.withInput('', vi);
  const other = new Editor('two');
  editor.typeKeys('ia');
  assert.throws(() => vi.handleKey(other.surface, key('<Esc>')), TypeError);
  assert.throws(() => vi.insertGroupEdits(other.surface), TypeError);
  assert.deepEqual([vi.mode, vi.insertGroup, other.text(), other.doc.depth], [editor.input.mode, true, 'two', 0]);
  editor.typeKeys('b<Esc>u');
  assert.deepEqual([editor.text(), editor.doc.depth], ['', 0]);
});

// -- one document per interpreter -------------------------------------
//
// Each route reached an interpreter's undo group from a document that did
// not own it, through the public API alone.

test("an idle attached Plain cannot start a group on another editor", () => {
  const a = Editor.plain('');
  const b = Editor.plain('');
  b.performPlain({ op: 'insertText', text: 'b' });
  assert.throws(() => /** @type {Plain} */ (a.input).insertText(b.surface, 'x'), TypeError);
  assert.deepEqual([b.text(), b.doc.depth], ['b', 1]);
  a.performPlain({ op: 'insertText', text: 'a' });
  assert.equal(a.text(), 'a');
  b.applyEdits([{ from: 1, to: 1, text: 'H' }]);
  b.performPlain({ op: 'undo' });
  assert.deepEqual([b.text(), b.doc.depth], ['b', 0]);
});

test("an idle attached vi cannot enter insert on another editor", () => {
  const a = new Editor('');
  const b = new Editor('');
  const normal = a.mode;
  assert.throws(() => /** @type {Vi} */ (a.input).handleKey(b.surface, key('i')), TypeError);
  assert.deepEqual([b.doc.depth, a.mode, b.mode], [0, normal, normal]);
  a.typeKeys('ia<Esc>');
  b.typeKeys('ib<Esc>u');
  assert.deepEqual([a.text(), b.text(), b.doc.depth], ['a', '', 0]);
});

test("Plain's host hooks refuse another editor's view", () => {
  const a = Editor.plain('');
  const b = Editor.plain('');
  a.performPlain({ op: 'insertText', text: 'a' });
  b.performPlain({ op: 'insertText', text: 'b' });
  const plain = /** @type {Plain} */ (a.input);
  assert.throws(() => plain.afterReset(new HostView(b.surface)), TypeError);
  assert.throws(() => plain.afterHostEdit(new HostView(b.surface), { edits: [], placed: false, carried: 0 }), TypeError);
  b.performPlain({ op: 'insertText', text: 'c' });
  b.performPlain({ op: 'undo' });
  assert.deepEqual([b.text(), b.doc.depth], ['', 0]);
});

test("vi's afterReset refuses another editor's view", () => {
  const a = new Editor('');
  const b = new Editor('');
  a.typeKeys('ia');
  const insert = a.mode;
  assert.throws(() => /** @type {Vi} */ (a.input).afterReset(new HostView(b.surface)), TypeError);
  assert.equal(a.mode, insert);
  a.typeKeys('b<Esc>u');
  assert.deepEqual([a.text(), a.doc.depth], ['', 0]);
});

test("a document's buffer is fixed for its life", () => {
  const a = Editor.plain('');
  const b = Editor.plain('Z');
  a.performPlain({ op: 'insertText', text: 'a' });
  const own = a.doc.buffer;
  assert.throws(() => { /** @type {any} */ (a.doc).buffer = b.doc.buffer; }, TypeError);
  assert.equal(a.doc.buffer, own);
  for (const field of ['at', 'groups', 'open', 'openCursor', 'limit']) {
    assert.throws(() => { /** @type {any} */ (a.doc)[field] = /** @type {any} */ (b.doc)[field]; }, TypeError, field);
  }
  a.performPlain({ op: 'undo' });
  assert.deepEqual([a.text(), b.text()], ['', 'Z']);
});

test("a group the surface closed behind Plain is forgotten", () => {
  const a = Editor.plain('');
  a.performPlain({ op: 'insertText', text: 'a' });
  a.surface.endGroup(1);
  assert.equal(/** @type {Plain} */ (a.input).undoGroupId, null);
  a.performPlain({ op: 'insertText', text: 'b' });
  a.performPlain({ op: 'insertText', text: 'c' });
  a.performPlain({ op: 'undo' });
  assert.deepEqual([a.text(), a.doc.depth], ['a', 0]);
});

test("attaching an active standalone Plain starts it without a group", () => {
  const plain = new Plain();
  const loose = new Surface('');
  plain.insertText(loose, 'a');
  const editor = Editor.withInput('', plain);
  editor.performPlain({ op: 'insertText', text: 'b' });
  editor.performPlain({ op: 'insertText', text: 'c' });
  editor.performPlain({ op: 'undo' });
  assert.deepEqual([editor.text(), editor.doc.depth], ['', 0]);
  assert.throws(() => plain.breakGroup(loose), TypeError);
});

test("an insert group the surface closed behind vi is replaced", () => {
  const a = new Editor('');
  a.typeKeys('ia');
  a.surface.endGroup(1);
  assert.equal(/** @type {Vi} */ (a.input).insertGroup, false);
  a.typeKeys('bc<Esc>u');
  assert.deepEqual([a.text(), a.doc.undoDepth, a.doc.depth], ['a', 1, 0]);
});

test("attaching a standalone vi mid-insert gives the session a new group", () => {
  const vi = new Vi();
  const loose = new Surface('');
  vi.handleKey(loose, key('i'));
  vi.handleKey(loose, key('a'));
  const carried = vi.undoGroupId;
  const editor = Editor.withInput('', vi);
  assert.notEqual(vi.undoGroupId, carried);
  assert.deepEqual(vi.insertGroupEdits(editor.surface), []);
  editor.typeKeys('bc<Esc>u');
  assert.deepEqual([editor.text(), editor.doc.depth], ['', 0]);
  assert.throws(() => vi.handleKey(loose, key('<Esc>')), TypeError);
});
