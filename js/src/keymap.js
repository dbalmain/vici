// The keymap: bindings indexed by key sequence.
//
// Layered the way vi's own `:map` commands are, because the ambiguity is real:
// `i` enters insert mode in normal mode but means *inner* while an operator is
// pending. One flat table cannot express that. Operator and visual layers fall
// back to normal, so a motion bound once is available everywhere a motion
// makes sense.
//
// Each layer is a trie of `Map`s: a `Map` value is a subtree, anything else is
// a binding. Two-key sequences are the deepest vi goes, so a probe is one or
// two hash lookups.

import * as C from './command.js';
import * as M from './motion.js';
import { KeyError, key, keys } from './keys.js';

/** @typedef {import('./keys.js').Key} Key */
/** @typedef {{ b: number, [field: string]: any }} Binding */

/**
 * A frozen copy of a binding's data, every field read exactly once: plain
 * objects and arrays are copied all the way down, and anything else that is
 * not a primitive (a function, a class instance) is refused with a
 * `TypeError`, since a binding is data.
 * @param {unknown} value
 * @returns {unknown}
 */
function snapshotBinding(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol') {
      throw new TypeError('a binding holds only data');
    }
    return value;
  }
  if (Array.isArray(value)) {
    const count = value.length;
    const copy = [];
    for (let i = 0; i < count; i += 1) copy.push(snapshotBinding(value[i]));
    return Object.freeze(copy);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new TypeError('a binding holds only plain objects');
  /** @type {Record<string, unknown>} */
  const copy = {};
  for (const field of Object.keys(value)) copy[field] = snapshotBinding(/** @type {Record<string, unknown>} */ (value)[field]);
  return Object.freeze(copy);
}

/** Layers. */
export const L_NORMAL = 0;
export const L_OPERATOR = 1;
export const L_VISUAL = 2;
export const L_INSERT = 3;

/** Walk outcomes. */
export const UNBOUND = 0;
export const PREFIX = 1;

/**
 * The layer a mode uses when no operator is pending. Replace shares insert.
 * @param {number} mode
 * @returns {number}
 */
export const layerOf = (mode) =>
  mode === C.NORMAL ? L_NORMAL : mode >= C.VISUAL ? L_VISUAL : L_INSERT;

/** @param {import('./motion.js').Motion} motion @returns {Binding} */
const move = (motion) => ({ b: C.B_MOTION, motion });
/** @param {object} command @returns {Binding} */
const cmd = (command) => ({ b: C.B_COMMAND, command });

/**
 * Every path to a binding in a trie.
 * @param {Map<string, any>} node
 * @param {Key[]} before
 * @returns {Key[][]}
 */
function pathsIn(node, before) {
  return [...node].flatMap(([key, next]) => {
    const path = [...before, key];
    return next instanceof Map ? pathsIn(next, path) : [path];
  });
}

/** @param {readonly Key[]} a @param {readonly Key[]} b @returns {number} */
function comparePaths(a, b) {
  for (let i = 0; i < a.length && i < b.length; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * What `path` reaches in a layer that another falls back to.
 * @param {Map<string, any>} layer
 * @param {readonly Key[]} path
 * @param {number} from
 * @returns {Binding | number}
 */
function inherited(layer, path, from) {
  /** @type {any} */
  let node = layer;
  for (let i = from; i < path.length; i += 1) {
    if (!(node instanceof Map)) return UNBOUND;
    node = node.get(path[i]);
  }
  if (node === undefined || !holdsBuiltIn(node)) return UNBOUND;
  return node instanceof Map ? PREFIX : node;
}

/** Whether `node` is, or leads to, a binding that isn't a host's. @param {any} node @returns {boolean} */
function holdsBuiltIn(node) {
  return node instanceof Map ? [...node.values()].some(holdsBuiltIn) : node.b !== C.B_HOST;
}

/**
 * `object`, copied with what its kind needs and frozen, if it is a text object.
 * @param {unknown} object
 * @returns {import('./motion.js').TextObject}
 */
function checkedObject(object) {
  const { o, big, open, close, quote } = /** @type {Record<string, unknown>} */ (Object(object));
  switch (o) {
    case M.OBJ_WORD:
      if (typeof big !== 'boolean') throw new TypeError('a word object says whether it is `big`');
      return Object.freeze({ o, big });
    case M.OBJ_DELIMITED:
      return Object.freeze({ o, open: delimiter('open', open), close: delimiter('close', close) });
    case M.OBJ_QUOTED:
      return Object.freeze({ o, quote: delimiter('quote', quote) });
    case M.OBJ_PARAGRAPH:
      return Object.freeze({ o });
    default:
      throw new TypeError('a text object is an object whose `o` says which kind');
  }
}

/** `value`, if it is one character, as a Rust `char` is. @param {string} name @param {unknown} value @returns {string} */
function delimiter(name, value) {
  if (typeof value === 'string' && /^\P{Cs}$/su.test(value)) return value;
  throw new TypeError(`a text object's \`${name}\` is one character`);
}

export class Keymap {
  /** @type {Map<string, any>[]} */
  #layers = [new Map(), new Map(), new Map(), new Map()];
  /** @type {Map<Key, import('./motion.js').TextObject>} */
  #objects = new Map();

  /**
   * Bind a key sequence written in vi notation. Overwrites whatever occupied
   * that path, including a whole subtree: binding `g` discards any existing
   * `gg`. A `KeyError` refuses an empty sequence, as Rust's `bind` panics.
   * @param {number} layer
   * @param {string} spec
   * @param {Binding} binding
   * @returns {this}
   */
  bind(layer, spec, binding) {
    if (!(layer === L_NORMAL || layer === L_OPERATOR || layer === L_VISUAL || layer === L_INSERT)) {
      throw new RangeError(`not a keymap layer: ${String(layer)}`);
    }
    const path = keys(spec);
    if (path.length === 0) throw new KeyError('cannot bind an empty key sequence');
    // Read once, here: vi reads a binding's fields many times per key, and a
    // getter could answer each read differently.
    const owned = snapshotBinding(binding);
    if (owned === null || typeof owned !== 'object' || !Number.isSafeInteger(/** @type {Binding} */ (owned).b)) {
      throw new TypeError('a binding is an object with an integer `b`');
    }
    const { b, id, does, group } = /** @type {Binding} */ (owned);
    if (b === C.B_HOST && [id, does, group].some((word) => typeof word !== 'string')) {
      throw new TypeError('a host binding needs an `id`, a `does` and a `group`');
    }
    let node = this.#layers[layer];
    for (let i = 0; i < path.length - 1; i += 1) {
      let next = node.get(path[i]);
      if (!(next instanceof Map)) {
        next = new Map();
        node.set(path[i], next);
      }
      node = next;
    }
    node.set(path[path.length - 1], owned);
    return this;
  }

  /**
   * Walk `path` through `layer`, applying its fallback rules. A host binding
   * is not inherited, nor a prefix that leads only to those: a host that asked
   * for normal mode must not be called in the middle of a selection.
   * @param {number} layer
   * @param {readonly Key[]} path
   * @param {number} [from] first index of `path` to consider
   * @returns {Binding | number} a binding, or `PREFIX` / `UNBOUND`
   */
  walk(layer, path, from = 0) {
    let node = this.#layers[layer];
    for (let i = from; i < path.length; i += 1) {
      const next = node.get(path[i]);
      if (next === undefined) {
        // A layer that produces neither a binding nor a prefix defers to its
        // fallback, so visual inherits every normal-mode motion while still
        // being able to shadow individual keys.
        if (layer !== L_OPERATOR && layer !== L_VISUAL) return UNBOUND;
        return inherited(this.#layers[L_NORMAL], path, from);
      }
      if (!(next instanceof Map)) return i + 1 === path.length ? next : UNBOUND;
      node = next;
    }
    return PREFIX;
  }

  /**
   * Every key sequence that `walk` finds a binding for in `layer`, its
   * fallback's included, ordered by how the keys are written. This is what the
   * keymap holds: the operator layer includes commands that an operator refuses
   * as a target.
   * @param {number} layer
   * @returns {{ keys: Key[], binding: Binding }[]}
   */
  entries(layer) {
    const paths = pathsIn(this.#layers[layer], []);
    if (layer === L_OPERATOR || layer === L_VISUAL) paths.push(...pathsIn(this.#layers[L_NORMAL], []));
    /** @type {{ keys: Key[], binding: Binding }[]} */
    const found = [];
    for (const path of paths.sort(comparePaths)) {
      const last = found.at(-1);
      if (last !== undefined && comparePaths(last.keys, path) === 0) continue;
      const binding = this.walk(layer, path);
      if (typeof binding === 'object') found.push({ keys: path, binding });
    }
    return found;
  }

  /**
   * The text object a key selects after `i` or `a`.
   * @param {Key} k
   * @returns {import('./motion.js').TextObject | undefined}
   */
  object(k) {
    return this.#objects.get(k);
  }

  /** The keys that select text objects, first bound first, and what each selects. @returns {[Key, import('./motion.js').TextObject][]} */
  objects() {
    return [...this.#objects];
  }

  /**
   * Have the key written `spec` select `object` after `i` or `a`.
   * @param {string} spec
   * @param {import('./motion.js').TextObject} object
   * @returns {this}
   */
  bindObject(spec, object) {
    this.#objects.set(key(spec), checkedObject(object));
    return this;
  }
}

/**
 * The default scheme: modes, motions, operators, text objects, counts,
 * dot-repeat, macros, marks, undo, jump navigation, surround and ex prompts.
 * No named registers.
 * @returns {Keymap}
 */
export function vim() {
  const map = new Keymap();

  // -- motions, shared by every command layer --------------------------------
  /** @type {[string, number][]} */
  const motions = [
    ['h', M.LEFT],
    ['l', M.RIGHT],
    ['<Space>', M.RIGHT],
    ['j', M.DOWN],
    ['k', M.UP],
    ['<Left>', M.LEFT],
    ['<Right>', M.RIGHT],
    ['<Down>', M.DOWN],
    ['<Up>', M.UP],
    ['0', M.FIRST_COLUMN],
    ['<Home>', M.FIRST_COLUMN],
    ['^', M.FIRST_NON_BLANK],
    ['$', M.LAST_COLUMN],
    ['<End>', M.LAST_COLUMN],
    ['{', M.PARAGRAPH],
    ['}', M.PARAGRAPH],
    ['G', M.GOTO_ROW],
    ['gg', M.GOTO_FIRST_ROW],
    ['%', M.MATCH_PAIR],
    ['H', M.SCREEN_TOP],
    ['M', M.SCREEN_MIDDLE],
    ['L', M.SCREEN_BOTTOM],
  ];
  for (const [spec, k] of motions) {
    map.bind(L_NORMAL, spec, move(spec === '{' ? { k, backward: true } : { k }));
  }
  /** @type {[string, boolean][]} */
  const words = [['w', false], ['W', true]];
  for (const [spec, big] of words) {
    map.bind(L_NORMAL, spec, move({ k: M.WORD_FORWARD, big }));
  }
  /** @type {[string, boolean][]} */
  const backs = [['b', false], ['B', true]];
  for (const [spec, big] of backs) {
    map.bind(L_NORMAL, spec, move({ k: M.WORD_BACKWARD, big }));
  }
  /** @type {[string, boolean][]} */
  const ends = [['e', false], ['E', true]];
  for (const [spec, big] of ends) {
    map.bind(L_NORMAL, spec, move({ k: M.WORD_END, big }));
  }
  map.bind(L_NORMAL, ';', move({ k: M.REPEAT_FIND, reverse: false }));
  map.bind(L_NORMAL, ',', move({ k: M.REPEAT_FIND, reverse: true }));
  map.bind(L_NORMAL, 'n', move({ k: M.REPEAT_SEARCH, reverse: false }));
  map.bind(L_NORMAL, 'N', move({ k: M.REPEAT_SEARCH, reverse: true }));
  /** @type {[string, boolean, boolean][]} */
  const lookups = [['*', false, true], ['#', true, true], ['g*', false, false], ['g#', true, false]];
  for (const [spec, backward, whole] of lookups) map.bind(L_NORMAL, spec, move({ k: M.SEARCH_WORD, backward, whole }));
  map.bind(L_NORMAL, '/', { b: C.B_SEARCH, backward: false });
  map.bind(L_NORMAL, '?', { b: C.B_SEARCH, backward: true });

  // `f`/`t` and friends need one more key before they mean anything.
  /** @type {[string, boolean, boolean][]} */
  const finds = [
    ['f', false, false],
    ['F', true, false],
    ['t', false, true],
    ['T', true, true],
  ];
  for (const [spec, backward, till] of finds) {
    map.bind(L_NORMAL, spec, { b: C.B_AWAIT, await: C.AWAIT_FIND, backward, till });
  }
  map.bind(L_NORMAL, 'm', { b: C.B_AWAIT, await: C.AWAIT_SET_MARK });
  map.bind(L_NORMAL, '`', { b: C.B_AWAIT, await: C.AWAIT_GOTO_MARK, exact: true });
  map.bind(L_NORMAL, "'", { b: C.B_AWAIT, await: C.AWAIT_GOTO_MARK, exact: false });

  // -- operators -------------------------------------------------------------
  /** @type {[string, number][]} */
  const operators = [
    ['d', C.DELETE],
    ['c', C.CHANGE],
    ['y', C.YANK],
    ['>', C.SHIFT_RIGHT],
    // `<` starts bracketed key names in the notation parser, so its spelling
    // here must be `<lt>`.
    ['<lt>', C.SHIFT_LEFT],
    ['gu', C.LOWER],
    ['gU', C.UPPER],
    ['g~', C.SWAP],
    ['gc', C.COMMENT],
  ];
  for (const [spec, operator] of operators) {
    map.bind(L_NORMAL, spec, { b: C.B_OPERATOR, operator });
  }
  // The bare keys, so the doubled row forms work: an operator is doubled when
  // the same operator arrives twice, and vi accepts the short second half —
  // `gUU` as well as `gUgU`. With an operator pending these keys were a syntax
  // error anyway, so shadowing `u` here costs nothing. `gcc` has no binding
  // here, as `c` must stay the second half of `cc`: see `pending.js`.
  map.bind(L_OPERATOR, 'u', { b: C.B_OPERATOR, operator: C.LOWER });
  map.bind(L_OPERATOR, 'U', { b: C.B_OPERATOR, operator: C.UPPER });
  map.bind(L_OPERATOR, '~', { b: C.B_OPERATOR, operator: C.SWAP });

  // `D` and `C` are `d$` and `c$` pre-applied. Binding them as whole commands
  // rather than as an operator awaiting a target is what lets them take a
  // count: `2D` clears to the end of the following row, as in vi.
  /** @type {[string, number][]} */
  const shorthands = [['D', C.DELETE], ['C', C.CHANGE]];
  for (const [spec, operator] of shorthands) {
    map.bind(
      L_NORMAL,
      spec,
      cmd({ c: C.OPERATE, operator, target: { t: C.T_MOTION, motion: { k: M.LAST_COLUMN } } }),
    );
  }

  // -- mode changes ----------------------------------------------------------
  /** @type {[string, number][]} */
  const entries = [
    ['i', C.AT_CURSOR],
    ['a', C.AT_AFTER],
    ['I', C.AT_FIRST_NON_BLANK],
    ['A', C.AT_END_OF_ROW],
    ['o', C.AT_ROW_BELOW],
    ['O', C.AT_ROW_ABOVE],
  ];
  for (const [spec, at] of entries) {
    map.bind(L_NORMAL, spec, cmd({ c: C.ENTER_INSERT, at }));
  }
  map.bind(L_NORMAL, 'v', cmd({ c: C.ENTER_VISUAL, kind: C.VISUAL }));
  map.bind(L_NORMAL, 'V', cmd({ c: C.ENTER_VISUAL, kind: C.VISUAL_LINE }));
  map.bind(L_NORMAL, 'gv', cmd({ c: C.RESELECT_VISUAL }));
  map.bind(L_NORMAL, 'R', cmd({ c: C.ENTER_REPLACE }));
  map.bind(L_NORMAL, '<Esc>', cmd({ c: C.ENTER_NORMAL }));

  // -- simple edits ----------------------------------------------------------
  map.bind(L_NORMAL, 'x', cmd({ c: C.DELETE_CHAR, before: false }));
  map.bind(L_NORMAL, '<Del>', cmd({ c: C.DELETE_CHAR, before: false }));
  map.bind(L_NORMAL, 'X', cmd({ c: C.DELETE_CHAR, before: true }));
  map.bind(L_NORMAL, 'J', cmd({ c: C.JOIN_ROWS }));
  map.bind(L_NORMAL, 'p', cmd({ c: C.PUT, before: false }));
  map.bind(L_NORMAL, 'P', cmd({ c: C.PUT, before: true }));
  map.bind(L_NORMAL, '~', cmd({ c: C.SWAP_CASE }));
  map.bind(L_NORMAL, 'r', { b: C.B_AWAIT, await: C.AWAIT_REPLACE_CHAR });

  // -- history and repetition ------------------------------------------------
  map.bind(L_NORMAL, 'u', cmd({ c: C.UNDO }));
  map.bind(L_NORMAL, '<C-r>', cmd({ c: C.REDO }));
  // Normal-layer bindings. Insert-mode `<C-o>` remains deliberately unbound.
  map.bind(L_NORMAL, '<C-o>', cmd({ c: C.JUMP_BACK }));
  // Parses to `<Tab>`: one key, whichever way a host spells it.
  map.bind(L_NORMAL, '<C-i>', cmd({ c: C.JUMP_FORWARD }));
  map.bind(L_NORMAL, '.', cmd({ c: C.REPEAT }));
  map.bind(L_NORMAL, 'q', { b: C.B_AWAIT, await: C.AWAIT_RECORD });
  map.bind(L_NORMAL, '@', { b: C.B_AWAIT, await: C.AWAIT_PLAY });

  // -- viewport and prompts --------------------------------------------------
  /** @type {[string, number][]} */
  const scrolls = [
    ['<C-d>', C.HALF_PAGE_DOWN],
    ['<C-u>', C.HALF_PAGE_UP],
    ['<C-f>', C.PAGE_DOWN],
    ['<C-b>', C.PAGE_UP],
    ['zz', C.CENTER],
    ['zt', C.TOP],
    ['zb', C.BOTTOM],
  ];
  for (const [spec, scroll] of scrolls) {
    map.bind(L_NORMAL, spec, cmd({ c: C.SCROLL, scroll }));
  }
  map.bind(L_NORMAL, ':', cmd({ c: C.COMMAND_PROMPT }));

  // -- operator-pending: `i`/`a` become object scopes ------------------------
  map.bind(L_OPERATOR, 'i', { b: C.B_SCOPE, around: false });
  map.bind(L_OPERATOR, 'a', { b: C.B_SCOPE, around: true });
  map.bind(L_OPERATOR, 's', { b: C.B_AWAIT, await: C.AWAIT_SURROUND_TARGET });

  // -- visual ----------------------------------------------------------------
  map.bind(L_VISUAL, 'i', { b: C.B_SCOPE, around: false });
  map.bind(L_VISUAL, 'a', { b: C.B_SCOPE, around: true });
  map.bind(L_VISUAL, 'x', { b: C.B_OPERATOR, operator: C.DELETE });
  map.bind(L_VISUAL, '<Del>', { b: C.B_OPERATOR, operator: C.DELETE });
  map.bind(L_VISUAL, 's', { b: C.B_OPERATOR, operator: C.CHANGE });
  // Over a selection these are case changes, not undo and not a one-character
  // swap. `gu`/`gU`/`g~` reach the same operators through the normal layer.
  map.bind(L_VISUAL, 'u', { b: C.B_OPERATOR, operator: C.LOWER });
  map.bind(L_VISUAL, 'U', { b: C.B_OPERATOR, operator: C.UPPER });
  map.bind(L_VISUAL, '~', { b: C.B_OPERATOR, operator: C.SWAP });
  map.bind(L_VISUAL, 'J', cmd({ c: C.JOIN_SELECTION }));
  map.bind(L_VISUAL, 'S', { b: C.B_AWAIT, await: C.AWAIT_SURROUND_SELECTION });
  map.bind(L_VISUAL, 'v', cmd({ c: C.ENTER_VISUAL, kind: C.VISUAL }));
  map.bind(L_VISUAL, 'V', cmd({ c: C.ENTER_VISUAL, kind: C.VISUAL_LINE }));

  // -- insert ----------------------------------------------------------------
  map.bind(L_INSERT, '<Esc>', cmd({ c: C.ENTER_NORMAL }));
  map.bind(L_INSERT, '<C-c>', cmd({ c: C.ABORT_INSERT }));
  map.bind(L_INSERT, '<CR>', cmd({ c: C.INSERT_NEWLINE }));
  map.bind(L_INSERT, '<BS>', cmd({ c: C.DELETE_BACK }));
  map.bind(L_INSERT, '<C-h>', cmd({ c: C.DELETE_BACK }));
  map.bind(L_INSERT, '<C-w>', cmd({ c: C.DELETE_WORD_BACK }));
  map.bind(L_INSERT, '<C-u>', cmd({ c: C.DELETE_LINE_BACK }));
  map.bind(L_INSERT, '<Tab>', cmd({ c: C.INSERT_TEXT, text: '\t' }));
  map.bind(L_INSERT, '<Left>', cmd({ c: C.MOVE, motion: { k: M.LEFT } }));
  map.bind(L_INSERT, '<Right>', cmd({ c: C.MOVE, motion: { k: M.RIGHT } }));
  map.bind(L_INSERT, '<Up>', cmd({ c: C.MOVE, motion: { k: M.UP } }));
  map.bind(L_INSERT, '<Down>', cmd({ c: C.MOVE, motion: { k: M.DOWN } }));

  // -- text objects ----------------------------------------------------------
  map.bindObject('w', { o: M.OBJ_WORD, big: false });
  map.bindObject('W', { o: M.OBJ_WORD, big: true });
  map.bindObject('p', { o: M.OBJ_PARAGRAPH });
  /** @type {[string, string, string | null][]} */
  const pairs = [
    ['(', ')', 'b'],
    ['{', '}', 'B'],
    ['[', ']', null],
    ['<', '>', null],
  ];
  for (const [open, close, alias] of pairs) {
    /** @type {import('./motion.js').TextObject} */
    const object = { o: M.OBJ_DELIMITED, open, close };
    map.bindObject(open === '<' ? '<lt>' : open, object);
    map.bindObject(close, object);
    if (alias) map.bindObject(alias, object);
  }
  for (const quote of ['"', "'", '`']) map.bindObject(quote, { o: M.OBJ_QUOTED, quote });

  return map;
}
