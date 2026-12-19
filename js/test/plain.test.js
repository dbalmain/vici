import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { plainCases, plainSnapshot, runPlainCase } from './oracle.js';

const all = plainCases();
const expected = plainSnapshot();

test('the plain fixture file still holds every case', () => {
  assert.equal(all.length, 94);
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
