#!/usr/bin/env node
// Route one fenced block's info string through the real `ts_inject.mjs` path,
// for `test_injection_whitespace.py` to compare against `injection.region_for`
// deciding on the identical bytes.
//
//     node harness/probe_injection_words.mjs <info-string-base64>
//
// Prints the guest alias found (e.g. "json"), or the literal string "null".

import { pendingGuests } from "../../lang-js/src/ts_inject.mjs";

const info = Buffer.from(process.argv[2], "base64");
const prefix = Buffer.from("```");
const suffix = Buffer.from("\n");
const source = Buffer.concat([prefix, info, suffix]);

// One synthetic host site: a "fence" node whose first child, "info", carries
// the info string -- the same shape `ts_injections.py`'s config gives a real
// markdown host, just with made-up node names so no grammar table is needed.
const doc = {
  language: "host",
  root: {
    type: "fence",
    start: 0,
    end: source.length,
    children: [{ type: "info", start: prefix.length, end: prefix.length + info.length }],
  },
};
const config = {
  aliases: { json: "json" },
  sites: {
    host: [{ node: "fence", info: "info", content: null, guest: null, format: true }],
  },
};

const pending = pendingGuests(doc, source, config, new Map());
process.stdout.write(pending.size > 0 ? [...pending][0] : "null");
