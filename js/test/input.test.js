// A second interpreter behind the `Input` seam, built from the package's
// exports alone: printable keys type, Ctrl+Z undoes and Ctrl+Y redoes. The
// mirror of crates/vici/tests/input_seam.rs; it proves the editor's host
// operations and the surface's history work for an input that is not vi.

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { readFileSync } from 'node:fs';

import { Editor, HostView, INSERT, MAX_INDENT_WIDTH, NORMAL, PAST_END, Plain, Surface, Vi, inputKey, coreKey, key, keys, viKey, vim, L_INSERT, L_NORMAL } from '../src/index.js';
import * as M from '../src/motion.js';
import { viHandleKey } from '../src/vi.js';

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

// -- interpreters are driven only through an editor --------------------
//
// Round 4 retired every route that moved a live interpreter between
// documents. What a host could call before, and can no longer reach:

test('the built-in interpreters expose nothing that takes a surface or a view', () => {
  const plain = new Plain();
  const vi = new Vi();
  // What is left on each is a query a host may make of an idle interpreter.
  assert.deepEqual(Object.getOwnPropertyNames(Plain.prototype).sort(), ['bound', 'constructor', 'eofIncludesCr', 'status']);
  for (const name of [
    'handleKey', 'handleInput', 'selection', 'insertGroupEdits', 'undoGroupId', 'insertGroup', 'attach',
    'beforeHostEdit', 'afterHostEdit', 'beforeReset', 'afterReset', 'onJump',
  ]) {
    assert.equal(name in vi, false, `Vi.${name}`);
  }
  for (const name of ['perform', 'breakGroup', 'breakIdleGroup', 'insertText', 'undo', 'selection', 'anchor', 'claimsKey']) {
    assert.equal(name in plain, false, `Plain.${name}`);
  }
});

test('the package does not export the editor\'s doors into its interpreters', async () => {
  const pkg = await import('../src/index.js');
  for (const name of ['plainDriver', 'performPlain', 'plainUndoGroupId', 'viDriver', 'viHandleKey', 'viSelection', 'beginGroupAt', 'surfaceOf']) {
    assert.equal(name in pkg, false, name);
  }
});

test('installing is one-way, even for an interpreter mid-insert with a count', () => {
  // Rust's round-4 P1 was a copy of this vi in a new editor, whose Escape
  // copied the counted insertion from the old text's offsets. JS has no
  // copy of an interpreter; the route is installing the same one twice.
  const a = new Editor('012345');
  a.typeKeys('3Ax');
  assert.throws(() => Editor.withInput('', a.input), TypeError);
  assert.throws(() => Editor.withInput('', /** @type {any} */ (a).vi), TypeError);
  a.typeKeys('<Esc>');
  assert.equal(a.text(), '012345xxx');
});

test('an attach that throws leaves its interpreter free to install, and holds it while it runs', () => {
  let calls = 0;
  /** @type {Editor | null} */
  let inner = null;
  /** @type {import('../src/input.js').Input} */
  const input = {
    handleInput: () => [],
    status: () => ({ name: 'custom' }),
    bound: () => PAST_END,
    attach() {
      calls += 1;
      if (calls === 1) throw new Error('first attach fails');
      if (calls === 2) {
        assert.throws(() => { inner = Editor.withInput('', input); }, TypeError, 'reserved during attach');
      }
    },
  };
  assert.throws(() => Editor.withInput('', input), /first attach fails/);
  const editor = Editor.withInput('ok', input);
  assert.deepEqual([editor.text(), editor.input === input, calls, inner], ['ok', true, 2, null]);
  assert.throws(() => Editor.withInput('', input), TypeError);
  assert.equal(calls, 2, 'a refused install calls no hook');
});

test('installing a vi starts its document state over and keeps its configuration', () => {
  const vi = new Vi();
  // Only an editor drives a vi, so its driver is what gives one a past.
  const used = new Surface('abcdef abcdef');
  for (const key of keys('maylqayyqfe/def<CR>xvlqbii')) viHandleKey(vi, used, key);
  assert.notEqual(vi.mark('a'), null);
  assert.deepEqual([vi.lastChange, vi.recording?.register], [['x'], 'b']);
  const { keymap, register } = vi;
  const editor = Editor.withInput('abcdef', vi);
  assert.deepEqual([editor.mode, editor.mark('a'), editor.selection(), editor.recording], [NORMAL, null, null, null]);
  assert.deepEqual([editor.lastChange, editor.pendingKeys()], [[], []]);
  assert.equal(vi.keymap, keymap);
  assert.equal(vi.register, register);
  const after = (script) => {
    editor.typeKeys(script);
    return editor.cursor;
  };
  assert.deepEqual([after(';'), after('0n'), after('0/<Up><CR>')], [4, 3, 3]);
  editor.typeKeys('@a');
  assert.equal(editor.register.text, 'abcdef\n');
});

// Astra round 4, #3: a host's group around an interpreter's, then the
// innermost level closed (2 -> 1). That ends the interpreter's begin, not the
// host's, so the host's bracket stays around everything it covered.

test("closing the inner level ends Plain's begin, not the host's", () => {
  const editor = Editor.plain('');
  editor.surface.beginGroup(0);
  editor.performPlain({ op: 'insertText', text: 'a' });
  assert.equal(editor.doc.depth, 2);
  editor.surface.endGroup(1);
  assert.equal(editor.undoGroupId, null);
  editor.performPlain({ op: 'breakGroup' });
  assert.equal(editor.doc.depth, 1, "the host's level is still open");
  editor.surface.replace(1, 1, 'H');
  editor.surface.endGroup(2);
  editor.performPlain({ op: 'undo' });
  assert.deepEqual([editor.text(), editor.doc.depth], ['', 0]);
});

test("closing the inner level ends vi's insert begin, not the host's", () => {
  const editor = new Editor('');
  editor.surface.beginGroup(0);
  editor.typeKeys('ia');
  editor.surface.endGroup(1);
  // The session goes on in a group of its own, inside the host's.
  editor.typeKeys('b<Esc>');
  editor.surface.replace(2, 2, 'H');
  editor.surface.endGroup(1);
  editor.typeKeys('u');
  assert.deepEqual([editor.text(), editor.doc.depth], ['', 0]);
});

/**
 * A third-party interpreter that types into one group of its own, held open
 * until Esc. It ends its begin by token, and checks the token before typing
 * into a group a host may have closed behind it.
 */
class Holding {
  /** @type {number | null} */
  mine = null;

  /**
   * @param {Surface} surface
   * @param {import('../src/input-key.js').InputKey} input
   */
  handleInput(surface, { key }) {
    if (key === 'Escape') {
      if (this.mine !== null) surface.endOwnedGroup(this.mine, surface.cursor);
      this.mine = null;
      return [];
    }
    const at = surface.cursor;
    if (this.mine === null || !surface.holdsGroup(this.mine)) this.mine = surface.beginGroup(at);
    const edit = surface.replace(at, at, key);
    surface.place(edit.newEndByte, PAST_END);
    return [{ type: 'edit', edit }];
  }

  status() {
    return { name: 'holding' };
  }

  bound() {
    return PAST_END;
  }

  attach() {
    this.mine = null;
  }
}

// Astra round 5: a custom interpreter had only positional group ends, so
// the round-4 nesting failure reached it. Host begin, the interpreter's
// begin inside it, the host ends the inner level (2 -> 1): the
// interpreter's Esc used to end the host's begin, so the host's later edit
// was a step of its own and undo left "a" behind.
test("closing the inner level ends a custom interpreter's begin, not the host's", () => {
  const editor = Editor.withInput('', new Holding());
  editor.surface.beginGroup(0);
  editor.handleInput(inputKey('a'));
  assert.equal(editor.doc.depth, 2);
  editor.surface.endGroup(1);
  editor.handleInput(inputKey('Escape'));
  assert.equal(editor.doc.depth, 1, "the host's level is still open");
  editor.surface.replace(1, 1, 'H');
  editor.surface.endGroup(2);
  editor.surface.undo();
  assert.deepEqual([editor.text(), editor.doc.depth], ['', 0]);
});

// The reverse nesting: the interpreter's begin is the outer one. Its Esc,
// while a host level is open inside it, ends its own begin and leaves the
// host's, so the group closes at the host's end.
test("a custom interpreter's end leaves a host level open inside it", () => {
  const editor = Editor.withInput('', new Holding());
  editor.handleInput(inputKey('a'));
  const host = editor.surface.beginGroup(1);
  editor.handleInput(inputKey('Escape'));
  assert.equal(editor.surface.holdsGroup(host), true);
  editor.surface.replace(1, 1, 'H');
  editor.surface.endOwnedGroup(host, 2);
  assert.deepEqual([editor.doc.depth, editor.doc.undoDepth], [0, 1]);
  editor.surface.undo();
  assert.equal(editor.text(), '');
});

// Astra round 5: a host group open across two insert sessions holds both,
// but completion asks for the current session's edits only. With the first
// session's typing included, a completion replayed <BS> over it, so `.`
// deleted text its keys never typed.
test('insert group edits are the current session\'s inside a host group', () => {
  const editor = new Editor('x');
  editor.surface.beginGroup(0);
  editor.typeKeys('ia<Esc>');
  editor.applyEdits([{ from: 0, to: 0, text: 'H' }]);
  editor.typeKeys('clb');
  assert.equal(editor.text(), 'Hbx');
  assert.deepEqual(
    editor.insertGroupEdits().map(({ startByte, oldEndByte, newEndByte }) => [startByte, oldEndByte, newEndByte]),
    [[1, 2, 1], [1, 1, 2]],
  );
  editor.typeKeys('<Esc>');
  assert.deepEqual(editor.insertGroupEdits(), []);
  editor.surface.endGroup(1);
  editor.typeKeys('u');
  assert.equal(editor.text(), 'x');
});

/** @param {Editor} editor */
const spans = (editor) =>
  editor.insertGroupEdits().map(({ startByte, oldEndByte, newEndByte }) => [startByte, oldEndByte, newEndByte]);

// Kimi review 1, P2: undo inside an insert session commits its typing as a
// step; redo puts it back, and it is the session's again. Completion replays
// the session's edits as keys, so edits missing here are typing `.` never
// repeats. Mirrors Rust's insert_group_edits_include_typing_restored_by_redo.
test('insert group edits include typing restored by redo', () => {
  const editor = new Editor('a\nb');
  const undo = editor.keymap.walk(L_NORMAL, ['u']);
  const redo = editor.keymap.walk(L_NORMAL, ['<C-r>']);
  editor.keymap.bind(L_INSERT, '<C-z>', undo).bind(L_INSERT, '<C-y>', redo);
  editor.typeKeys('A s<C-z>');
  assert.deepEqual(spans(editor), []);
  editor.typeKeys('<C-y><Right>t');
  assert.equal(editor.text(), 'a st\nb');
  assert.deepEqual(spans(editor), [[1, 1, 2], [2, 2, 3], [3, 3, 4]]);
});

// Kimi review 1, P3: undo commits the open group, so a begin that came after
// some of its changes must start again from the new step's end. Without that
// Rust indexes past what is left open, and JS drops the next edit. Mirrors
// Rust's undo_restarts_a_later_begins_share_of_the_open_group.
test("undo restarts a later begin's share of the open group", () => {
  const editor = new Editor('x');
  editor.surface.beginGroup(0);
  editor.typeKeys('ia<Esc>ib');
  editor.surface.undo();
  assert.equal(editor.text(), 'x');
  assert.deepEqual(spans(editor), []);
  editor.typeKeys('c');
  // Host undo leaves the caret where it was, after the undone `b`.
  assert.equal(editor.text(), 'xc');
  assert.deepEqual(spans(editor), [[1, 1, 2]]);
});

// Kimi review 2: undo inside an open group commits its changes as a step,
// and a zero limit evicts that step at once. Its changes are still applied,
// so they stay every begin's, and every begin's share of the open group
// restarts, including a begin made after earlier changes. Mirrors Rust's
// `a_zero_limit_keeps_the_open_groups_shares_across_undo`.

test('a zero limit keeps the open group\'s shares across undo', () => {
  let editor = new Editor('');
  editor.doc.setLimit(0);
  editor.typeKeys('ia');
  assert.equal(editor.surface.undo().changes.length, 0);
  assert.equal(editor.text(), 'a');
  assert.deepEqual(spans(editor), [[0, 0, 1]]);

  editor = new Editor('x');
  editor.doc.setLimit(0);
  editor.surface.beginGroup(0);
  editor.typeKeys('ia<Esc>ib');
  assert.equal(editor.surface.undo().changes.length, 0);
  assert.equal(editor.text(), 'bax');
  assert.deepEqual(spans(editor), [[0, 0, 1]]);
  editor.typeKeys('c');
  assert.equal(editor.text(), 'bcax');
  assert.deepEqual(spans(editor), [[0, 0, 1], [1, 1, 2]]);
});

// A limit of one evicts a shared step that is still applied when the next
// one commits. The evicted step can no longer be undone, so its changes stay
// the session's; only the surviving step walks.

test('a limit evicting an applied shared step keeps its changes', () => {
  const editor = new Editor('x');
  editor.doc.setLimit(1);
  editor.surface.beginGroup(0);
  editor.typeKeys('ia<Esc>ib');
  editor.surface.undo();
  assert.equal(editor.text(), 'x');
  editor.surface.redo();
  assert.equal(editor.text(), 'bax');
  assert.deepEqual(spans(editor), [[0, 0, 1]]);
  editor.typeKeys('c');
  const typed = spans(editor);
  assert.equal(typed.length, 2, JSON.stringify(typed));
  editor.surface.undo();
  assert.equal(editor.text(), 'bax');
  assert.deepEqual(spans(editor), [[0, 0, 1]]);
  assert.equal(editor.surface.undo().changes.length, 0);
  assert.deepEqual(spans(editor), [[0, 0, 1]]);
  editor.surface.redo();
  assert.deepEqual(spans(editor), typed);
});

// Astra round 4, #4: reading the selection is a read. It used to reopen an
// insert group the host had closed, so a repaint decided what undo removed.

test("reading vi's selection does not touch the history", () => {
  for (const read of [false, true]) {
    const editor = new Editor('');
    editor.typeKeys('ia');
    editor.surface.endGroup(1);
    if (read) {
      assert.equal(editor.selection(), null);
      assert.equal(editor.undoGroupId, null);
      assert.deepEqual(editor.insertGroupEdits(), []);
    }
    assert.equal(editor.doc.depth, 0, `read ${read}`);
    editor.surface.replace(1, 1, 'H');
    editor.typeKeys('b<Esc>u');
    assert.equal(editor.text(), 'aH', `read ${read}`);
  }
});

test("a group the surface closed behind Plain is forgotten", () => {
  const a = Editor.plain('');
  a.performPlain({ op: 'insertText', text: 'a' });
  a.surface.endGroup(1);
  assert.equal(a.undoGroupId, null);
  a.performPlain({ op: 'insertText', text: 'b' });
  a.performPlain({ op: 'insertText', text: 'c' });
  a.performPlain({ op: 'undo' });
  assert.deepEqual([a.text(), a.doc.depth], ['a', 0]);
});

test("an insert group the surface closed behind vi is replaced", () => {
  const a = new Editor('');
  a.typeKeys('ia');
  a.surface.endGroup(1);
  assert.equal(a.undoGroupId, null);
  a.typeKeys('bc<Esc>u');
  assert.deepEqual([a.text(), a.doc.undoDepth, a.doc.depth], ['a', 1, 0]);
});

// Astra round 5, #2: `handleKey` paired the overridable public `vi` getter with
// the editor's own surface, so B's Escape closed A's session against B's
// history and stranded A's group.
test("an Editor subclass's vi getter cannot drive another editor's vi", () => {
  const a = new Editor();
  a.typeKeys('ia');
  class B extends Editor {
    get vi() {
      return a.vi;
    }
  }
  const b = new B();
  b.typeKeys('<Esc>');
  b.selection();
  b.insertGroupEdits();
  assert.equal(a.mode, INSERT);
  a.typeKeys('ix<Esc>');
  assert.deepEqual([a.text(), a.mode, a.undoGroupId, a.doc.depth, a.doc.undoDepth], ['aix', NORMAL, null, 0, 1]);
  a.typeKeys('u');
  assert.equal(a.text(), '');
});

// Astra round 5, #3: a command that threw left its begin open, and the edits
// after it joined the orphan group.
// setIndent now validates a copy, so the throw comes from a register instead.
test('a command that throws ends its own undo group', () => {
  const editor = new Editor('abc');
  editor.typeKeys('yl');
  Object.defineProperty(editor.register, 'text', { get() { throw Error('register unavailable'); } });
  assert.throws(() => editor.typeKeys('p'), /register unavailable/);
  assert.equal(editor.doc.depth, 0);
  editor.typeKeys('x');
  assert.deepEqual([editor.text(), editor.doc.depth, editor.doc.undoDepth], ['bc', 0, 1]);
  editor.typeKeys('u');
  assert.equal(editor.text(), 'abc');
});

// A command that hands its begin to insert keeps the hand-over: the session
// still owns the group after the command returns.
test('a command entering insert still hands its group to the session', () => {
  const editor = new Editor('abc');
  editor.typeKeys('cwx');
  assert.equal(editor.doc.depth, 1);
  editor.typeKeys('<Esc>u');
  assert.deepEqual([editor.text(), editor.doc.depth], ['abc', 0]);
});

// Astra round 5, #7: vi's mode and session are vi's to change; its buffer
// exists only during a call.
test('a surface is written only through its methods', () => {
  const surface = new Surface('  ab');
  for (const field of ['cursor', 'sticky', 'anchor', 'indent', 'lineComment', 'viewport', 'jumps']) {
    assert.throws(() => { /** @type {any} */ (surface)[field] = NaN; }, TypeError, field);
  }
  assert.throws(() => surface.setIndent({ shiftWidth: NaN, tabWidth: 8, useTabs: false }), RangeError);
  assert.throws(() => surface.setViewport({ topRow: -1, height: 2 }), RangeError);
  assert.throws(() => surface.setLineComment(''), RangeError);
  surface.pushJump();
  surface.jumps.length = 0;
  assert.deepEqual(surface.jumps, [0]);
});

test("vi's document state is read-only from outside", () => {
  const editor = new Editor('a');
  editor.typeKeys('ia');
  const vi = editor.vi;
  assert.throws(() => { /** @type {any} */ (vi).mode = NORMAL; }, TypeError);
  assert.throws(() => { /** @type {any} */ (vi).session = null; }, TypeError);
  assert.equal('buffer' in vi, false);
  const session = /** @type {any} */ (vi.session);
  assert.throws(() => { session.start = 5; }, TypeError);
  editor.typeKeys('x<Esc>');
  assert.deepEqual([editor.text(), editor.doc.depth], ['axa', 0]);
});

// Astra round 6, #2: the editor asked Plain's overridable bound and EOF rule
// inside the group Plain opens around a host batch, so an override that threw
// stranded that group, and the next batch's begin replaced Plain's token.
test("Plain's host batch does not consult overridable geometry", () => {
  let calls = 0;
  class Moody extends Plain {
    bound() {
      calls += 1;
      if (calls === 1) throw Error('bound unavailable');
      return super.bound();
    }
    eofIncludesCr() {
      calls += 1;
      throw Error('eof rule unavailable');
    }
  }
  const editor = Editor.withInput('abc', new Moody());
  editor.applyEdits([{ from: 0, to: 1, text: 'X' }]);
  editor.applyEdits([{ from: 0, to: 1, text: 'Y' }]);
  editor.jumpTo(2);
  assert.deepEqual([editor.text(), editor.doc.depth, editor.doc.undoDepth, calls], ['Ybc', 0, 2, 0]);
});

// Astra round 6, #7: a subclass's status label reaches the editor, for vi as
// for Plain.
test('a status override reaches editor.status() for vi and Plain', () => {
  class LabelledVi extends Vi {
    status() { return { name: 'mine' }; }
  }
  class LabelledPlain extends Plain {
    status() { return { name: 'mine' }; }
  }
  assert.equal(Editor.withInput('', new LabelledVi()).status().name, 'mine');
  assert.equal(Editor.withInput('', new LabelledPlain()).status().name, 'mine');
});

// Astra round 6, #5: a standalone Surface clamped against its virtual buffer
// getter and restored the selection from its virtual undo, so a subclass could
// place the caret past its own text or skip the walk it restored after.
test("a Surface's own geometry ignores its overridable getters and walks", () => {
  const six = new Surface('abcdef');
  class Short extends Surface {
    get buffer() { return six.buffer; }
    get doc() { return six.doc; }
    undo() { return { changes: [], cursor: null, selection: null }; }
  }
  const short = new Short('a');
  short.place(5, PAST_END);
  assert.equal(short.cursor, 1);
  const own = new HostView(short);
  short.replace(0, 1, 'bb');
  short.undoWithSelection(PAST_END);
  assert.deepEqual([own.text(), own.undoDepth, own.redoDepth, short.cursor], ['a', 0, 1, 0]);
  short.redoWithSelection(PAST_END);
  assert.deepEqual([own.text(), short.cursor], ['bb', 0]);
});

// Astra round 6, #3, mirrored: indent widths beyond any display are refused
// when set, and the editor keeps its own frozen copy, so a host cannot change
// the policy around the check.
test('setIndent refuses absurd widths and keeps a frozen copy', () => {
  const editor = new Editor('\tx');
  for (const [shiftWidth, tabWidth] of [[1, Number.MAX_SAFE_INTEGER], [MAX_INDENT_WIDTH + 1, 8], [1, -1], [1.5, 8], [1, NaN]]) {
    assert.throws(() => editor.setIndent({ shiftWidth, tabWidth, useTabs: false }), RangeError);
    assert.deepEqual(editor.indent, { shiftWidth: 4, tabWidth: 8, useTabs: false });
  }
  const indent = { shiftWidth: 2, tabWidth: 8, useTabs: false };
  editor.setIndent(indent);
  indent.tabWidth = Number.MAX_SAFE_INTEGER;
  assert.throws(() => { /** @type {any} */ (editor.indent).tabWidth = 3; }, TypeError);
  editor.typeKeys('<lt><lt>');
  assert.equal(editor.text(), '      x');
});

// Mirrors Rust's a_left_shift_is_limited_by_what_its_tabs_expand_to.
test('a left shift is limited by what its tabs expand to', () => {
  for (const [tabs, shifted] of [[15, true], [17, false]]) {
    const text = `${'\t'.repeat(tabs)}x`;
    const editor = new Editor(text);
    editor.setIndent({ shiftWidth: 1, tabWidth: MAX_INDENT_WIDTH, useTabs: false });
    const effects = editor.typeKeys('<lt><lt>');
    assert.equal(editor.text() !== text, shifted, String(tabs));
    assert.equal(effects.some((effect) => effect.type === 'bell'), !shifted, String(tabs));
  }
});
