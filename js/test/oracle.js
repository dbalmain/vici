// The oracle harness: run the Rust crate's own fixture cases through this
// engine and render each one in the Rust snapshot's exact format.
//
// `crates/vici/tests/fixtures/editor.vici` and its insta snapshot are the
// contract. Rendering the same state block character for character means a
// divergence in *any* observable — text, cursor, register, marks, jumps,
// pending keys, effects — fails the suite, not just the ones a hand-written
// assertion happened to check.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Editor, EditError, editsBetween, inputKey } from '../src/index.js';
import * as C from '../src/command.js';
import { keys, keyText, render } from '../src/keys.js';

const ROOT = fileURLToPath(new URL('../../crates/vici/tests/', import.meta.url));

export const FIXTURE = `${ROOT}fixtures/editor.vici`;
export const SNAPSHOT = `${ROOT}snapshots/editor_cases__editor_cases.snap`;
export const PLAIN_FIXTURE = `${ROOT}fixtures/plain.vici`;
export const PLAIN_SNAPSHOT = `${ROOT}snapshots/plain_cases__plain_cases.snap`;

/**
 * A step after a case's first key script: more keys, outside edits, a whole
 * new text to diff against, or a full `setText` reset.
 * @typedef {{ keys: string } | { diff: string } | { setText: string } | { edits: import('../src/editor.js').TextEdit[], options: { cursorAfter?: number, joinInsert?: boolean } }} Step
 */
/** @typedef {{ name: string, text: string, keys: string, then?: Step[], viewport: any, indent: any, comment?: string, binds?: { layer: number, keys: string, id: string }[] }} Case */

/**
 * @param {string} value
 * @param {string} name
 * @returns {string}
 */
function unescape(value, name) {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= value.length) throw new Error(`${name}: unsupported trailing backslash`);
    i += 1;
    const esc = value[i];
    if (esc === 'u') {
      const rest = value.slice(i + 1);
      const match = /^\{([0-9a-fA-F]+)\}/.exec(rest);
      if (match === null) throw new Error(`${name}: malformed \\u{…} escape`);
      const code = Number.parseInt(match[1], 16);
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        throw new Error(`${name}: malformed \\u{…} escape`);
      }
      out += String.fromCodePoint(code);
      i += match[0].length;
      continue;
    }
    const mapped = { n: '\n', r: '\r', t: '\t', s: ' ', '\\': '\\' }[esc];
    if (mapped === undefined) throw new Error(`${name}: unsupported escape \\${esc}`);
    out += mapped;
  }
  return out;
}

/**
 * `[join] [after=N] from..to=text;from..to=text`, after the `apply` prefix.
 * @param {string} value
 * @param {string} name
 * @returns {Step}
 */
function parseApply(value, name) {
  if (value !== '' && !value.startsWith(' ')) throw new Error(`${name}: malformed apply`);
  /** @type {{ cursorAfter?: number, joinInsert?: boolean }} */
  const options = {};
  const words = value.slice(1).split(' ');
  while (words.length > 0) {
    if (words[0] === 'join') options.joinInsert = true;
    else if (words[0].startsWith('after=')) options.cursorAfter = Number(words[0].slice(6));
    else break;
    words.shift();
  }
  const rest = words.join(' ');
  const edits = rest === ''
    ? []
    : rest.split(';').map((edit) => {
        const match = /^(\d+)\.\.(\d+)=(.*)$/s.exec(edit);
        if (match === null) throw new Error(`${name}: edit needs from..to=text: ${edit}`);
        return { from: Number(match[1]), to: Number(match[2]), text: unescape(match[3], name) };
      });
  return { edits, options };
}

/**
 * Settings are space-separated, their values comma-separated:
 * `with viewport=0,6 indent=4,8,spaces`. `bind=normal:gra:fix` binds keys to a
 * host command: the keys may hold a `:`, and the id may not.
 * @param {string} value
 * @param {Case} into
 * @param {string} name
 */
function parseSettings(value, into, name) {
  for (const setting of value.split(/\s+/).filter(Boolean)) {
    const bind = /^bind=(normal|operator|visual|insert):(.+):([^:]+)$/.exec(setting);
    if (bind !== null) {
      const layer = ['normal', 'operator', 'visual', 'insert'].indexOf(bind[1]);
      (into.binds ??= []).push({ layer, keys: bind[2], id: bind[3] });
      continue;
    }
    const [key, values] = setting.split('=');
    const parts = (values ?? '').split(',');
    if (key === 'viewport' && parts.length === 2) {
      into.viewport = { topRow: Number(parts[0]), height: Number(parts[1]) };
    } else if (key === 'comment' && parts.length === 1) {
      into.comment = parts[0];
    } else if (key === 'indent' && parts.length === 3) {
      into.indent = {
        shiftWidth: Number(parts[0]),
        tabWidth: Number(parts[1]),
        useTabs: parts[2] === 'tabs',
      };
    } else {
      throw new Error(`${name}: unsupported setting ${setting}`);
    }
  }
}

/**
 * @param {string} fixture
 * @returns {Case[]}
 */
export function parseCases(fixture) {
  /** @type {Case[]} */
  const cases = [];
  const seen = new Set();
  for (const chunk of fixture.split('\n---\n')) {
    const lines = chunk.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
    if (lines.length === 0) continue;
    const name = lines[0].startsWith('case ') ? lines[0].slice(5) : null;
    if (name === null || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
      throw new Error('<unknown>: case must be first and kebab-case');
    }
    if (seen.has(name)) throw new Error(`${name}: duplicate case name`);
    seen.add(name);
    /** @type {Case} */
    /** @type {Step[]} */
    const then = [];
    /** @type {Case} */
    const entry = { name, text: '', keys: '', then, viewport: null, indent: null };
    let text = false;
    let keys = false;
    for (const line of lines.slice(1)) {
      if (line === 'text' || line.startsWith('text ')) {
        if (text) throw new Error(`${name}: duplicate text`);
        text = true;
        entry.text = unescape(line.slice(5), name);
      } else if (line.startsWith('keys ')) {
        if (keys) then.push({ keys: line.slice(5) });
        else entry.keys = line.slice(5);
        keys = true;
      } else if (line.startsWith('apply')) {
        if (!keys) throw new Error(`${name}: apply before keys`);
        then.push(parseApply(line.slice(5), name));
      } else if (line === 'diff' || line.startsWith('diff ')) {
        if (!keys) throw new Error(`${name}: diff before keys`);
        then.push({ diff: unescape(line.slice(5), name) });
      } else if (line === 'set-text' || line.startsWith('set-text ')) {
        if (!keys) throw new Error(`${name}: set-text before keys`);
        then.push({ setText: unescape(line.slice(9), name) });
      } else if (line.startsWith('with ')) {
        parseSettings(line.slice(5), entry, name);
      } else {
        throw new Error(`${name}: unknown fixture prefix: ${line}`);
      }
    }
    if (!text) throw new Error(`${name}: missing text`);
    if (!keys) throw new Error(`${name}: missing keys`);
    cases.push(entry);
  }
  if (cases.length === 0) throw new Error('<unknown>: fixture has no cases');
  return cases;
}

// Rust's `Debug for str`: escape the four short forms, then anything
// unprintable or grapheme-extended as `\u{...}`.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Zs}]|\P{Assigned}/u;
const EXTENDED = /\p{Grapheme_Extend}/u;
const SHORT = { '\t': '\\t', '\r': '\\r', '\n': '\\n', '\\': '\\\\', '"': '\\"' };

/**
 * @param {string} text
 * @returns {string}
 */
export function debugString(text) {
  let out = '"';
  for (const ch of text) {
    const short = SHORT[ch];
    if (short !== undefined) out += short;
    else if (ch === ' ' || (!UNPRINTABLE.test(ch) && !EXTENDED.test(ch))) out += ch;
    else out += `\\u{${/** @type {number} */ (ch.codePointAt(0)).toString(16)}}`;
  }
  return `${out}"`;
}

const MODES = ['Normal', 'Insert', 'Replace', 'Visual(Char)', 'Visual(Line)'];
const SCROLLS = ['HalfPageDown', 'HalfPageUp', 'PageDown', 'PageUp', 'Center', 'Top', 'Bottom'];

/**
 * @param {import('../src/editor.js').Effect} effect
 * @returns {string}
 */
function renderEffect(effect) {
  switch (effect.type) {
    case 'edit': {
      const e = effect.edit;
      return (
        `edit ${e.startByte}..${e.oldEndByte} -> ${e.newEndByte}; ` +
        `(${e.startPoint.row},${e.startPoint.col})..(${e.oldEndPoint.row},${e.oldEndPoint.col})` +
        ` -> (${e.newEndPoint.row},${e.newEndPoint.col})`
      );
    }
    case 'mode':
      return `mode ${MODES[effect.mode]}`;
    case 'scroll':
      return `scroll ${SCROLLS[effect.scroll]}`;
    case 'prompt':
      return `command prompt :${effect.text}`;
    case 'searchFailed':
      // Each engine words a syntax error its own way.
      return effect.message.startsWith('invalid pattern') ? 'invalid pattern' : effect.message;
    case 'host':
      return `host ${effect.id}${effect.count === null ? '' : ` x${effect.count}`}`;
    case 'recordingStarted':
      return `recording @${effect.register}`;
    case 'recordingStopped':
      return `recorded @${effect.register}`;
    default:
      return 'bell';
  }
}

const MARK_NAMES = [...'abcdefghijklmnopqrstuvwxyz<>[]^'];

/**
 * @param {string} name
 * @param {Editor} editor
 * @param {string[]} events the case's effects already rendered, with any refusals among them
 * @returns {string}
 */
export function renderCase(name, editor, events) {
  const selection = editor.selection();
  const point = editor.cursorPoint();
  // The automatic marks are as much state as the named ones; leaving them out
  // would mean a regression in `'[`/`']` never showed up in a case block.
  const marks = MARK_NAMES.map((mark) => [mark, editor.mark(mark)])
    .filter(([, offset]) => offset !== null)
    .map(([mark, offset]) => `${mark}:${offset}`);
  const lines = [
    `== ${name} ==`,
    `text: ${debugString(editor.text())}`,
    `cursor: ${editor.cursor} @ ${point.row}:${point.col}`,
    `mode: ${MODES[editor.mode]}; selection: ${selection === null ? '-' : `${selection[0]}..${selection[1]}`}`,
    `register: ${editor.register.linewise ? 'line' : 'char'} ${debugString(editor.register.text)}`,
    `history: undo=${editor.doc.undoDepth} redo=${editor.doc.redoDepth}`,
    `jumps: [${editor.jumps.join(', ')}]`,
    `marks: [${marks.join(', ')}]`,
    `pending: ${debugString(render(editor.pendingKeys()))}; last-change: ${debugString(
      render(editor.lastChange),
    )}; recording: ${editor.recording === null ? '-' : editor.recording.register}`,
    'effects:',
  ];
  for (const event of events) lines.push(`  ${event}`);
  return `${lines.join('\n')}\n\n`;
}

/**
 * The host's half of the `:` prompt: once the keys open one, collect the keys
 * up to `<CR>` as the line and offer it to `editor.substitute`. Mirrors
 * `Host` in `fixtures.rs`.
 * @param {Editor} editor
 * @returns {(spec: string) => string[]}
 */
function promptHost(editor) {
  /** @type {string | null} */
  let prompt = null;
  return (spec) => {
    const events = [];
    for (const key of keys(spec)) {
      if (prompt === null) {
        for (const effect of editor.handleKey(key)) {
          if (effect.type === 'prompt') prompt = effect.text;
          events.push(renderEffect(effect));
        }
      } else if (key === '<CR>') {
        const line = prompt;
        prompt = null;
        events.push(...renderSubstitution(editor.substitute(line)));
      } else if (key === '<Esc>') {
        prompt = null;
      } else if (key === '<BS>') {
        prompt = prompt === '' ? null : Array.from(prompt).slice(0, -1).join('');
      } else {
        prompt += keyText(key) ?? '';
      }
    }
    return events;
  };
}

/**
 * @param {ReturnType<Editor['substitute']>} outcome
 * @returns {string[]}
 */
function renderSubstitution(outcome) {
  if (outcome === null) return ['not a substitution'];
  if ('error' in outcome) {
    // Why a pattern is invalid is worded by each engine's own regexes.
    return [outcome.error.startsWith('invalid pattern') ? 'invalid pattern' : `error: ${outcome.error}`];
  }
  return [...outcome.effects.map(renderEffect), `substituted ${outcome.count} on ${outcome.rows} rows`];
}

/**
 * @param {Case} entry
 * @returns {string}
 */
export function runCase(entry) {
  const editor = new Editor(entry.text);
  if (entry.viewport) editor.setViewport(entry.viewport);
  if (entry.indent) editor.setIndent(entry.indent);
  if (entry.comment) editor.setLineComment(entry.comment);
  for (const { layer, keys: spec, id } of entry.binds ?? []) {
    editor.keymap.bind(layer, spec, { b: C.B_HOST, id, does: id, group: 'Host' });
  }
  const typeKeys = promptHost(editor);
  const events = typeKeys(entry.keys);
  for (const step of entry.then ?? []) {
    if ('keys' in step) {
      events.push(...typeKeys(step.keys));
      continue;
    }
    if ('diff' in step) {
      events.push(...editor.applyEdits(editsBetween(editor.text(), step.diff)).map(renderEffect));
      continue;
    }
    if ('setText' in step) {
      events.push(renderEffect({ type: 'edit', edit: editor.setText(step.setText) }));
      continue;
    }
    try {
      events.push(...editor.applyEdits(step.edits, step.options).map(renderEffect));
    } catch (error) {
      if (!(error instanceof EditError)) throw error;
      events.push(`refused: ${error.message}`);
    }
  }
  return renderCase(entry.name, editor, events);
}

/** @returns {Case[]} */
export function cases() {
  return parseCases(readFileSync(FIXTURE, 'utf8'));
}

/** The insta snapshot with its YAML header stripped. @returns {string} */
export function snapshot() {
  const raw = readFileSync(SNAPSHOT, 'utf8');
  return raw.slice(raw.indexOf('\n---\n') + 5);
}

// ---------------------------------------------------------------------------
// Plain fixtures (`plain.vici`)
// ---------------------------------------------------------------------------

/** @typedef {import('../src/plain.js').PlainOp} PlainOp */
/**
 * @typedef {{ action: PlainOp, count: number } | { diff: string } | { jump: number } |
 *   { setText: string } | { key: import('../src/input-key.js').InputKey, claimed: boolean } |
 *   { idle: 'arm' | 'fire' } |
 *   { edits: import('../src/editor.js').TextEdit[], options: { cursorAfter?: number, joinInsert?: boolean } }} PlainStep
 */
/** @typedef {{ name: string, text: string, steps: PlainStep[], viewport: any, indent: any }} PlainCase */

/** @type {Record<string, PlainOp>} */
const PLAIN_OPS = {
  left: { op: 'moveLeft', extend: false },
  'select-left': { op: 'moveLeft', extend: true },
  right: { op: 'moveRight', extend: false },
  'select-right': { op: 'moveRight', extend: true },
  up: { op: 'moveUp', extend: false },
  'select-up': { op: 'moveUp', extend: true },
  down: { op: 'moveDown', extend: false },
  'select-down': { op: 'moveDown', extend: true },
  'word-left': { op: 'moveWordLeft', extend: false },
  'select-word-left': { op: 'moveWordLeft', extend: true },
  'word-right': { op: 'moveWordRight', extend: false },
  'select-word-right': { op: 'moveWordRight', extend: true },
  home: { op: 'moveRowStart', extend: false },
  'select-home': { op: 'moveRowStart', extend: true },
  end: { op: 'moveRowEnd', extend: false },
  'select-end': { op: 'moveRowEnd', extend: true },
  'doc-start': { op: 'moveDocStart', extend: false },
  'select-doc-start': { op: 'moveDocStart', extend: true },
  'doc-end': { op: 'moveDocEnd', extend: false },
  'select-doc-end': { op: 'moveDocEnd', extend: true },
  'page-up': { op: 'pageUp', extend: false },
  'select-page-up': { op: 'pageUp', extend: true },
  'page-down': { op: 'pageDown', extend: false },
  'select-page-down': { op: 'pageDown', extend: true },
  'select-all': { op: 'selectAll' },
  enter: { op: 'insertNewline' },
  cut: { op: 'cut' },
  backspace: { op: 'deleteBack' },
  delete: { op: 'deleteForward' },
  'delete-word-back': { op: 'deleteWordBack' },
  'delete-word-forward': { op: 'deleteWordForward' },
  indent: { op: 'indent' },
  dedent: { op: 'dedent' },
  undo: { op: 'undo' },
  redo: { op: 'redo' },
};

/**
 * @param {string} value
 * @param {string} name
 * @returns {PlainStep}
 */
function parsePlainDo(value, name) {
  if (value === 'commit') return { action: { op: 'commitText', text: '' }, count: 1 };
  if (value.startsWith('commit ')) {
    return { action: { op: 'commitText', text: unescape(value.slice(7), name) }, count: 1 };
  }
  if (value === 'insert') return { action: { op: 'insertText', text: '' }, count: 1 };
  if (value.startsWith('insert ')) {
    return { action: { op: 'insertText', text: unescape(value.slice(7), name) }, count: 1 };
  }
  if (value.startsWith('select ')) {
    const offsets = value.slice(7).split(' ');
    if (offsets.length !== 2 || offsets.some((s) => s === '' || /[^0-9]/.test(s) || !Number.isSafeInteger(Number(s)))) {
      throw new Error(`${name}: select needs two decimal safe integer offsets`);
    }
    const [anchor, cursor] = offsets.map(Number);
    return { action: { op: 'select', anchor, cursor }, count: 1 };
  }
  const space = value.indexOf(' ');
  const word = space < 0 ? value : value.slice(0, space);
  const count = space < 0 ? 1 : Number(value.slice(space + 1));
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`${name}: invalid repeat count in do ${value}`);
  }
  const action = PLAIN_OPS[word];
  if (action === undefined) throw new Error(`${name}: unknown plain op: ${word}`);
  return { action, count };
}

/**
 * @param {string} fixture
 * @returns {PlainCase[]}
 */
export function parsePlainCases(fixture) {
  /** @type {PlainCase[]} */
  const out = [];
  const seen = new Set();
  let fileInputPlain = false;
  for (const chunk of fixture.split('\n---\n')) {
    const lines = chunk.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
    if (lines.length === 0) continue;
    if (lines[0] === 'input plain') {
      fileInputPlain = true;
      lines.shift();
      if (lines.length === 0) continue;
    }
    const name = lines[0].startsWith('case ') ? lines[0].slice(5) : null;
    if (name === null || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
      throw new Error('<unknown>: case must be first and kebab-case');
    }
    if (seen.has(name)) throw new Error(`${name}: duplicate case name`);
    seen.add(name);
    let hasInput = fileInputPlain;
    let hasText = false;
    /** @type {PlainStep[]} */
    const steps = [];
    /** @type {PlainCase} */
    const entry = { name, text: '', steps, viewport: null, indent: null };
    for (const line of lines.slice(1)) {
      if (line === 'input plain') {
        hasInput = true;
      } else if (line === 'text' || line.startsWith('text ')) {
        if (hasText) throw new Error(`${name}: duplicate text`);
        hasText = true;
        entry.text = unescape(line.slice(5), name);
      } else if (line.startsWith('with ')) {
        parseSettings(line.slice(5), /** @type {any} */ (entry), name);
      } else if (line === 'break') {
        steps.push({ action: { op: 'breakGroup' }, count: 1 });
      } else if (line === 'arm-idle' || line === 'idle') {
        steps.push({ idle: line === 'arm-idle' ? 'arm' : 'fire' });
      } else if (line.startsWith('key ') || line.startsWith('pass ')) {
        const [directive, ...words] = line.split(/ +/);
        const key = words.pop();
        if (key === undefined) throw new Error(`${name}: missing key`);
        if (words.some((mod) => !['ctrl', 'alt', 'shift', 'meta'].includes(mod))) {
          throw new Error(`${name}: invalid key modifier`);
        }
        steps.push({
          key: inputKey(key === 'Space' ? ' ' : key, Object.fromEntries(words.map((mod) => [mod, true]))),
          claimed: directive === 'key',
        });
      } else if (line.startsWith('do ')) {
        steps.push(parsePlainDo(line.slice(3), name));
      } else if (line.startsWith('apply')) {
        steps.push(/** @type {PlainStep} */ (parseApply(line.slice(5), name)));
      } else if (line === 'diff' || line.startsWith('diff ')) {
        steps.push({ diff: unescape(line.slice(5), name) });
      } else if (line.startsWith('jump ')) {
        steps.push({ jump: Number(line.slice(5)) });
      } else if (line === 'set-text' || line.startsWith('set-text ')) {
        steps.push({ setText: unescape(line.slice(9), name) });
      } else {
        throw new Error(`${name}: unknown plain fixture prefix: ${line}`);
      }
    }
    if (!hasInput) throw new Error(`${name}: missing \`input plain\` directive`);
    if (!hasText) throw new Error(`${name}: missing text`);
    if (steps.length === 0) throw new Error(`${name}: case has no steps`);
    out.push(entry);
  }
  if (out.length === 0) throw new Error('<unknown>: fixture has no cases');
  return out;
}

/**
 * @param {string} name
 * @param {Editor} editor
 * @param {string[]} events
 * @returns {string}
 */
export function renderPlainCase(name, editor, events) {
  const anchor = editor.plainAnchor();
  const selection = editor.plainSelection();
  const point = editor.cursorPoint();
  const lines = [
    `== ${name} ==`,
    `text: ${debugString(editor.text())}`,
    `cursor: ${editor.cursor} @ ${point.row}:${point.col}; anchor: ${anchor === null ? '-' : anchor}; selection: ${
      selection === null ? '-' : `${selection[0]}..${selection[1]}`
    }`,
    `history: undo=${editor.doc.undoDepth} redo=${editor.doc.redoDepth}`,
    `jumps: [${editor.jumps.join(', ')}]`,
    'effects:',
  ];
  for (const event of events) lines.push(`  ${event}`);
  return `${lines.join('\n')}\n\n`;
}

/**
 * @param {PlainCase} entry
 * @returns {string}
 */
export function runPlainCase(entry) {
  const editor = Editor.plain(entry.text);
  if (entry.viewport) editor.setViewport(entry.viewport);
  if (entry.indent) editor.setIndent(entry.indent);
  /** @type {string[]} */
  const events = [];
  let armed = null;
  for (const step of entry.steps) {
    if ('action' in step) {
      for (let i = 0; i < step.count; i += 1) {
        events.push(...editor.performPlain(step.action).map(renderEffect));
      }
      continue;
    }
    if ('key' in step) {
      if (editor.claimsPlainKey(step.key) !== step.claimed) {
        throw new Error(`${entry.name}: unexpected claim for ${JSON.stringify(step.key)}`);
      }
      events.push(...editor.handleInput(step.key).map(renderEffect));
      continue;
    }
    if ('idle' in step) {
      if (step.idle === 'arm') {
        armed = editor.undoGroupId;
        if (armed === null) throw new Error(`${entry.name}: no open group`);
      } else {
        if (armed === null) throw new Error(`${entry.name}: idle break was not armed`);
        editor.breakPlainIdleGroup(armed);
        armed = null;
      }
      continue;
    }
    if ('diff' in step) {
      events.push(...editor.applyEdits(editsBetween(editor.text(), step.diff)).map(renderEffect));
      continue;
    }
    if ('setText' in step) {
      events.push(renderEffect({ type: 'edit', edit: editor.setText(step.setText) }));
      continue;
    }
    if ('jump' in step) {
      editor.jumpTo(step.jump);
      continue;
    }
    try {
      events.push(...editor.applyEdits(step.edits, step.options).map(renderEffect));
    } catch (error) {
      if (!(error instanceof EditError)) throw error;
      events.push(`refused: ${error.message}`);
    }
  }
  return renderPlainCase(entry.name, editor, events);
}

/** @returns {PlainCase[]} */
export function plainCases() {
  return parsePlainCases(readFileSync(PLAIN_FIXTURE, 'utf8'));
}

/** The Plain insta snapshot with its YAML header stripped. @returns {string} */
export function plainSnapshot() {
  const raw = readFileSync(PLAIN_SNAPSHOT, 'utf8');
  return raw.slice(raw.indexOf('\n---\n') + 5);
}
