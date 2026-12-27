// The hand-written declarations in `types/` against the modules they describe:
// the same exports, members, required parameters and parameter names. `pnpm
// check` type-checks a consumer of them.

import test from "node:test";
import assert from "node:assert/strict";
import { declared, paramNames } from "../../editor-js/test/declared.mjs";
import * as bundle from "../src/bundle.js";
import * as highlight from "../src/highlight.js";
import * as lang from "../src/lang.js";
import * as parse from "../src/ts_doc.mjs";

for (const [name, runtime] of Object.entries({ index: lang, format: bundle, highlight, parse })) {
  test(`types/${name}.d.ts declares what its module exports`, () => {
    const { values, members, arity, params } = declared(new URL(`../types/${name}.d.ts`, import.meta.url));
    assert.deepEqual(Object.keys(runtime).sort(), values);
    const found = (key) => {
      const [owner, method] = key.split("#");
      return method ? runtime[owner].prototype[method] : runtime[owner];
    };
    assert.deepEqual(Object.fromEntries(Object.keys(arity).map((key) => [key, found(key).length])), arity);
    assert.deepEqual(Object.fromEntries(Object.keys(params).map((key) => [key, paramNames(found(key))])), params);
    if (members.LanguageService === undefined) return;
    const methods = Object.getOwnPropertyNames(lang.LanguageService.prototype).filter((key) => key !== "constructor");
    assert.deepEqual(methods.sort(), members.LanguageService.sort());
  });
}
