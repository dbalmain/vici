import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { plainCases, plainSnapshot, runPlainCase } from './oracle.js';

const all = plainCases();
const expected = plainSnapshot();

test('the plain fixture file still holds every case', () => {
  assert.equal(all.length, 92);
});

test('every plain case matches the Rust snapshot', () => {
  const blocks = expected.split('\n== ');
  /** @type {Map<string, string>} */
  const want = new Map();
  blocks.forEach((block, index) => {
    const body = index === 0 ? block : `== ${block}`;
    const name = body.slice(3, body.indexOf(' ==', 3));
    want.set(name, body);
  });

  /** @type {string[]} */
  const failures = [];
  for (const entry of all) {
    const actual = runPlainCase(entry).trimEnd();
    const oracle = (want.get(entry.name) ?? '<missing>').trimEnd();
    if (actual !== oracle) failures.push(`--- want ---\n${oracle}\n--- got ---\n${actual}`);
  }
  assert.equal(
    failures.length,
    0,
    `${failures.length}/${all.length} plain cases diverge:\n\n${failures.slice(0, 6).join('\n\n')}`,
  );
});

test('the whole plain snapshot matches, block for block', () => {
  const actual = all.map((entry) => runPlainCase(entry)).join('');
  assert.equal(actual.trimEnd(), expected.trimEnd());
});
