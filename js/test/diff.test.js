// editsBetween against the Rust engine on seeded random text pairs.
//
// `crates/vici/tests/diff_cases.rs` generates the same pairs with the same
// generator, checks the same properties and pins its edits in an insta
// snapshot. This file regenerates the pairs, checks the properties through this
// engine's own applyEdits, and must reproduce that snapshot line for line.

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Editor, editsBetween } from '../src/index.js';

const SNAPSHOT = fileURLToPath(
  new URL('../../crates/vici/tests/snapshots/diff_cases__diff_cases.snap', import.meta.url),
);

const CASES = 600;

const ATOMS = ['a', 'b', 'c', '\n', '\n', '\r\n', 'é', 'è', '©', '😀', ' ', '  ', '\t', ';', 'ab\n', 'x'];

/** A 31-bit LCG, the Rust test's `Rng`. */
class Rng {
  /** @param {number} seed */
  constructor(seed) {
    this.state = seed;
  }

  next() {
    this.state = (Math.imul(this.state, 1103515245) + 12345) & 0x7fffffff;
    return this.state;
  }

  /** @param {number} bound */
  below(bound) {
    return this.next() % bound;
  }
}

/** @param {Rng} rng @param {number} count */
function atoms(rng, count) {
  let out = '';
  for (let i = 0; i < count; i += 1) out += ATOMS[rng.below(ATOMS.length)];
  return out;
}

/** Rust's `split_inclusive('\n')`. @param {string} text */
function lines(text) {
  return text.match(/[^\n]*\n|[^\n]+/g) ?? [];
}

/** @param {Rng} rng @param {string} old */
function mutate(rng, old) {
  let text = old;
  const ops = 1 + rng.below(3);
  for (let n = 0; n < ops; n += 1) {
    const chars = Array.from(text);
    const op = rng.below(6);
    const at = rng.below(chars.length + 1);
    if (op === 0) {
      const count = 1 + rng.below(3);
      chars.splice(at, 0, ...Array.from(atoms(rng, count)));
      text = chars.join('');
    } else if (op === 1) {
      const end = Math.min(at + rng.below(4), chars.length);
      chars.splice(at, end - at);
      text = chars.join('');
    } else if (op === 2) {
      const end = Math.min(at + rng.below(3), chars.length);
      const count = 1 + rng.below(3);
      chars.splice(at, end - at, ...Array.from(atoms(rng, count)));
      text = chars.join('');
    } else if (op === 3) {
      text = lines(text)
        .map((line) => `  ${line}`)
        .join('');
    } else if (op === 4) {
      text = lines(text)
        .map((line) => (line.endsWith('\n') ? `${line.slice(0, -1)};\n` : `${line};`))
        .join('');
    } else if (text.includes('\r\n')) {
      text = text.replaceAll('\r\n', '\n');
    } else {
      text = text.replaceAll('\n', '\r\n');
    }
  }
  return text;
}

/** @param {string} text */
function hex(text) {
  return Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The Rust test's `check`, through this engine's own applyEdits. */
function check(
  /** @type {number} */ index,
  /** @type {string} */ old,
  /** @type {string} */ next,
  /** @type {import('../src/editor.js').TextEdit[]} */ edits,
) {
  for (let i = 1; i < edits.length; i += 1) {
    assert.ok(edits[i - 1].to < edits[i].from, `${index}: edits must be ordered and apart`);
  }
  for (const edit of edits) assert.ok(edit.from < edit.to || edit.text !== '', `${index}: empty edit`);
  const editor = new Editor(old);
  const effects = editor.applyEdits(edits);
  assert.equal(editor.text(), next, `${index}: wrong text`);
  assert.equal(effects.length, edits.length, `${index}: trimmed again`);
}

test('editsBetween matches the Rust engine on seeded random pairs', () => {
  const rng = new Rng(1);
  const out = [];
  for (let index = 0; index < CASES; index += 1) {
    const old = rng.below(10) === 0 ? '' : atoms(rng, rng.below(40));
    let next;
    if (rng.below(20) === 0) next = '';
    else if (rng.below(5) === 0) next = atoms(rng, rng.below(40));
    else next = mutate(rng, old);
    const edits = editsBetween(old, next);
    check(index, old, next, edits);
    out.push(`${index}:${edits.map((edit) => ` ${edit.from}..${edit.to}=${hex(edit.text)}`).join('')}`);
  }
  const raw = readFileSync(SNAPSHOT, 'utf8');
  const want = raw.slice(raw.indexOf('\n---\n') + 5).trimEnd().split('\n');
  assert.equal(out.length, want.length);
  const diverged = out.flatMap((line, i) => (line === want[i] ? [] : [`want ${want[i]}\n got ${line}`]));
  assert.deepEqual(diverged, []);
});
