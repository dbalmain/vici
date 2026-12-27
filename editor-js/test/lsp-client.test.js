// Pure Node tests for `src/lsp-client.js` (no DOM, no language runtime).

import test from "node:test";
import assert from "node:assert/strict";
import {
  LspClient,
  byteOffsetToIndex,
  indexToByteOffset,
  byteOffsetToPosition,
  positionToByteOffset,
  rangeToByteSpan,
  textEditsToByteEdits,
  decodeSemanticTokens,
  diagnosticsToByteSpans,
} from "../src/lsp-client.js";
import { attachToyLspServer } from "../../languages/web/js/lsp-demo-worker.js";

test("byteOffsetToPosition and positionToByteOffset round-trip across ASCII, CJK, and emoji", () => {
  // Line 0: "a日本😀b" -> UTF-8 bytes: a(1) + 日(3) + 本(3) + 😀(4) + b(1) = 12 bytes
  // UTF-16 code units: a(1) + 日(1) + 本(1) + 😀(2) + b(1) = 6 units
  const text = "a日本😀b\nsecond";
  const cases = [
    [0, { line: 0, character: 0 }],
    [1, { line: 0, character: 1 }],
    [4, { line: 0, character: 2 }],
    [7, { line: 0, character: 3 }],
    [11, { line: 0, character: 5 }],
    [12, { line: 0, character: 6 }],
    [13, { line: 1, character: 0 }],
    [19, { line: 1, character: 6 }],
  ];
  for (const [byte, pos] of cases) {
    assert.deepEqual(byteOffsetToPosition(text, byte), pos, `byte ${byte}`);
    assert.equal(positionToByteOffset(text, pos), byte, `pos ${JSON.stringify(pos)}`);
  }
  // Out-of-bounds positions clamp safely without throwing.
  assert.equal(positionToByteOffset(text, { line: 99, character: 99 }), 19);
  assert.equal(positionToByteOffset(text, { line: -1, character: -5 }), 0);
  // Mid-surrogate character offset (4 lands inside 😀 at UTF-16 3..5) stops before 😀.
  assert.equal(positionToByteOffset(text, { line: 0, character: 4 }), 7);
});

test("textEditsToByteEdits converts to byte edits, puts an insertion before a replacement at its start, and keeps inserts at one spot in order", () => {
  const at = (line, a, b, newText) => ({ range: { start: { line, character: a }, end: { line, character: b } }, newText });
  // "é" is 1 UTF-16 unit and 2 bytes, so line 1's offsets differ by one.
  const text = "cart  total\nqté 2";
  assert.deepEqual(
    textEditsToByteEdits(text, [at(1, 3, 4, " "), at(0, 4, 6, " "), at(0, 4, 4, "\n"), at(0, 4, 4, "\t"), at(1, 0, 0, "")]),
    [
      { from: 4, to: 4, text: "\n" },
      { from: 4, to: 4, text: "\t" },
      { from: 4, to: 6, text: " " },
      { from: 12, to: 12, text: "" },
      { from: 16, to: 17, text: " " },
    ],
  );
});

test("positions at or past the last line resolve to EOF, not the last line's start (Finding 2.1.1)", () => {
  const text = "foo\nbar"; // 7 bytes, lines 0 and 1
  assert.equal(positionToByteOffset(text, { line: 2, character: 0 }), 7);
  assert.equal(positionToByteOffset(text, { line: 99, character: 0 }), 7);
  assert.deepEqual(
    rangeToByteSpan(text, { start: { line: 1, character: 0 }, end: { line: 2, character: 0 } }),
    { start: 4, end: 7 },
  );
  assert.deepEqual(
    rangeToByteSpan(text, { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } }),
    { start: 0, end: 7 },
  );
  // Trailing newline: line 1 is the empty last line, EOF is its start.
  assert.equal(positionToByteOffset("foo\n", { line: 2, character: 0 }), 4);
  assert.equal(positionToByteOffset("foo\n", { line: 1, character: 0 }), 4);
});

test("rangeToByteSpan converts multi-line LSP ranges", () => {
  const text = "def foo\n  status:500\n";
  const span = rangeToByteSpan(text, {
    start: { line: 0, character: 4 },
    end: { line: 1, character: 8 },
  });
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(text).subarray(span.start, span.end)), "foo\n  status");
});

test("decodeSemanticTokens decodes delta-encoded tokens across lines and Unicode", () => {
  const text = 'def 日本 = "😀"\n# note';
  const legend = { tokenTypes: ["keyword", "string", "comment", "variable"], tokenModifiers: ["readonly"] };
  // Line 0: "def" at 0 len 3 (keyword), "\"😀\"" at 9 len 4 UTF-16 units (string)
  // Line 1: "# note" at 0 len 6 (comment)
  const data = [
    0, 0, 3, 0, 0,
    0, 9, 4, 1, 0,
    1, 0, 6, 2, 1,
  ];
  const spans = decodeSemanticTokens(text, data, legend);
  const bytes = new TextEncoder().encode(text);
  const dec = new TextDecoder();
  assert.deepEqual(
    spans.map((s) => [s.scope, dec.decode(bytes.subarray(s.start, s.end))]),
    [
      ["keyword", "def"],
      ["string", '"😀"'],
      ["comment", "# note"],
    ],
  );

  // Custom function scopeMap receives decoded modifier names.
  const custom = decodeSemanticTokens(text, data, legend, (type, mods) =>
    mods.includes("readonly") ? `${type}.readonly` : null,
  );
  assert.equal(custom.length, 1);
  assert.equal(custom[0].scope, "comment.readonly");
});

test("diagnosticsToByteSpans widens zero-width ranges by one code point safely", () => {
  const text = "a😀b\n";
  const diags = diagnosticsToByteSpans(text, [
    { range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } }, severity: 1, message: "here" },
    { range: { start: { line: 0, character: 4 }, end: { line: 0, character: 4 } }, severity: 2, message: "eol" },
  ]);
  // Zero-width at 😀 widens across all 4 UTF-8 bytes of 😀.
  assert.equal(diags[0].start, 1);
  assert.equal(diags[0].end, 5);
  assert.equal(diags[0].severity, 1);
  // Zero-width at EOL stays zero-width without crossing newline.
  assert.equal(diags[1].start, 6);
  assert.equal(diags[1].end, 6);
});

test("diagnosticsToByteSpans never splits an astral character on a mid-surrogate range (Finding 2.1.2)", () => {
  // "a😀b": UTF-16 a(0), 😀(1..3), b(3); bytes a(1) 😀(4) b(1).
  // character 2 lands on 😀's low surrogate; widening must cover all 4
  // bytes of 😀, not 3 (which would split the character and, in the
  // editor, silently drop every decoration in the buffer).
  const diags = diagnosticsToByteSpans("a😀b", [
    { range: { start: { line: 0, character: 2 }, end: { line: 0, character: 2 } }, severity: 1, message: "mid" },
  ]);
  assert.deepEqual([diags[0].start, diags[0].end], [1, 5]);

  // Out-of-bounds lines stay at EOF (or 0) and are not widened over a
  // character of the clamped line.
  const oob = diagnosticsToByteSpans("hello\nworld", [
    { range: { start: { line: 99, character: 0 }, end: { line: 99, character: 0 } }, severity: 1, message: "oob" },
    { range: { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } }, severity: 1, message: "eof" },
    { range: { start: { line: -1, character: 0 }, end: { line: -1, character: 0 } }, severity: 1, message: "neg" },
  ]);
  assert.deepEqual([oob[0].start, oob[0].end], [11, 11]);
  assert.deepEqual([oob[1].start, oob[1].end], [11, 11]);
  assert.deepEqual([oob[2].start, oob[2].end], [0, 0]);
});

test("LspClient speaks initialize, didOpen/didChange, completion, publishDiagnostics, and semanticTokens/full", async () => {
  const channel = new MessageChannel();
  const detachServer = attachToyLspServer(channel.port2);
  const diagnosticsLog = [];
  const client = new LspClient(channel.port1, {
    onDiagnostics: (params) => diagnosticsLog.push(params),
  });

  try {
    const init = await client.initialize();
    assert.equal(client.initialized, true);
    assert.equal(init.serverInfo.name, "toy-lsp-worker");
    assert.ok(client.semanticTokensLegend.tokenTypes.includes("keyword"));

    const uri = "file:///test.kk";
    const text1 = "def q = status:500 # TODO\n";
    client.didOpen(uri, "demo-lsp", text1);

    // Wait for published diagnostics from didOpen
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(diagnosticsLog.length, 1);
    assert.equal(diagnosticsLog[0].uri, uri);
    assert.equal(diagnosticsLog[0].diagnostics.length, 1);
    assert.match(diagnosticsLog[0].diagnostics[0].message, /TODO/);

    // Semantic tokens. Span offsets are UTF-8 bytes: decode through the
    // encoded bytes, never by slicing the UTF-16 string (Finding 4.1.6).
    const tokens = await client.semanticTokensFull(uri);
    const spans = decodeSemanticTokens(text1, tokens.data, client.semanticTokensLegend);
    const textBytes = new TextEncoder().encode(text1);
    const textAt = (s) => new TextDecoder().decode(textBytes.subarray(s.start, s.end));
    assert.ok(spans.some((s) => s.scope === "keyword" && textAt(s) === "def"));
    assert.ok(spans.some((s) => s.scope === "number" && textAt(s) === "500"));
    assert.ok(spans.some((s) => s.scope === "comment"));

    // Completions
    const comp1 = await client.completion(uri, { line: 0, character: 2 });
    assert.ok(comp1.items.some((item) => item.label === "status"));

    // didChange updates document and triggers fresh diagnostics & status: completions
    const text2 = "unknown status:";
    const version = client.didChange(uri, text2);
    assert.equal(version, 2);

    const comp2 = await client.completion(uri, { line: 0, character: text2.length }, { triggerKind: 2, triggerCharacter: ":" });
    assert.deepEqual(
      comp2.items.map((item) => item.label),
      ["200", "404", "500", "503"],
    );

    await new Promise((r) => setTimeout(r, 20));
    const latest = diagnosticsLog.at(-1);
    assert.equal(latest.version, 2);
    assert.ok(latest.diagnostics.some((d) => d.severity === 1 && /unknown/.test(d.message)));

    // Unknown method rejects with JSON-RPC error code
    await assert.rejects(() => client.request("textDocument/nonExistent", {}), (err) => err.code === -32601);

    await client.shutdown();
  } finally {
    client.dispose();
    detachServer();
    channel.port1.close();
    channel.port2.close();
  }
});

test("LspClient tracks document versions for stale-diagnostic checks (Finding 2.2.1)", async () => {
  const channel = new MessageChannel();
  const client = new LspClient(channel.port1);
  try {
    const uri = "file:///versions.kk";
    assert.equal(client.documentVersion(uri), undefined);
    client.didOpen(uri, "demo", "hi");
    assert.equal(client.documentVersion(uri), 1);
    assert.equal(client.didChange(uri, "hi!"), 2);
    assert.equal(client.documentVersion(uri), 2);
    client.didClose(uri);
    assert.equal(client.documentVersion(uri), undefined);
  } finally {
    client.dispose();
    channel.port1.close();
    channel.port2.close();
  }
});

function fakeServer(respond) {
  const channel = new MessageChannel();
  const seen = [];
  channel.port2.addEventListener("message", (event) => {
    seen.push(event.data);
    const reply = respond?.(event.data);
    if (reply) channel.port2.postMessage(reply);
  });
  channel.port2.start();
  return { channel, seen };
}

test("disposing during an async server request neither posts nor rejects unhandled (Finding 2.3.1)", async () => {
  const { channel, seen } = fakeServer(null);
  let release;
  const client = new LspClient(channel.port1, {
    onRequest: () => new Promise((resolve) => { release = resolve; }),
  });
  const unhandled = [];
  const onUnhandled = (error) => unhandled.push(error);
  process.on("unhandledRejection", onUnhandled);
  try {
    channel.port2.postMessage({ jsonrpc: "2.0", id: 7, method: "workspace/configuration", params: {} });
    await new Promise((r) => setTimeout(r, 20));
    client.dispose();
    release([{ tabSize: 2 }]);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(seen.some((m) => m.id === 7), false);
    assert.deepEqual(unhandled, []);
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
    channel.port1.close();
    channel.port2.close();
  }
});

test("a notification carrying id: undefined is not misrouted as a request (Finding 2.3.2)", async () => {
  const { channel, seen } = fakeServer(null);
  const diagnosticsLog = [];
  const client = new LspClient(channel.port1, {
    onDiagnostics: (params) => diagnosticsLog.push(params),
  });
  try {
    channel.port2.postMessage({
      jsonrpc: "2.0", id: undefined, method: "textDocument/publishDiagnostics",
      params: { uri: "file:///x.kk", diagnostics: [] },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(diagnosticsLog.length, 1);
    assert.equal(seen.length, 0, "no -32601 response was posted for a notification");
  } finally {
    client.dispose();
    channel.port1.close();
    channel.port2.close();
  }
});

test("unhandled and throwing server requests answer -32601 and -32603", async () => {
  for (const [onRequest, code] of [
    [null, -32601],
    [() => { throw new Error("boom"); }, -32603],
  ]) {
    const { channel, seen } = fakeServer(null);
    const client = new LspClient(channel.port1, onRequest ? { onRequest } : {});
    try {
      channel.port2.postMessage({ jsonrpc: "2.0", id: 5, method: "workspace/unknown", params: {} });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(seen.length, 1);
      assert.equal(seen[0].id, 5);
      assert.equal(seen[0].error.code, code);
    } finally {
      client.dispose();
      channel.port1.close();
      channel.port2.close();
    }
  }
});

test("initialize merges capabilities, omits absent params, and is concurrent-safe (Finding 2.3.3)", async () => {
  const { channel, seen } = fakeServer((msg) => {
    if (msg.method === "initialize") return { jsonrpc: "2.0", id: msg.id, result: { capabilities: {}, serverInfo: { name: "fake" } } };
    if (msg.method === "shutdown") return { jsonrpc: "2.0", id: msg.id, result: null };
    if (msg.method === "custom/echo") return { jsonrpc: "2.0", id: msg.id, result: "ok" };
    return null;
  });
  const client = new LspClient(channel.port1);
  try {
    const params = {
      capabilities: {
        workspace: { configuration: true },
        textDocument: { semanticTokens: { requests: { full: true } } },
      },
    };
    const [r1, r2] = await Promise.all([client.initialize(params), client.initialize()]);
    assert.equal(r1, r2);
    const inits = seen.filter((m) => m.method === "initialize");
    assert.equal(inits.length, 1);
    const caps = inits[0].params.capabilities;
    assert.equal(caps.workspace.configuration, true);
    assert.ok(caps.textDocument.completion, "default completion capabilities survive a partial override");
    assert.ok(caps.textDocument.synchronization, "default synchronization capabilities survive");
    assert.equal(caps.textDocument.semanticTokens.requests.full, true, "the caller's textDocument override applies");

    await client.initialize();
    assert.equal(seen.filter((m) => m.method === "initialize").length, 1, "a later initialize does not resend");

    assert.equal(await client.request("custom/echo"), "ok");
    const echo = seen.find((m) => m.method === "custom/echo");
    assert.equal(Object.hasOwn(echo, "params"), false, "params is omitted when not supplied");
    client.notify("custom/note");
    await new Promise((r) => setTimeout(r, 20));
    const note = seen.find((m) => m.method === "custom/note");
    assert.equal(Object.hasOwn(note, "params"), false);
  } finally {
    client.dispose();
    channel.port1.close();
    channel.port2.close();
  }
});

test("shutdown sends shutdown then exit once, then refuses requests (Findings 2.3.3, 4.1.5)", async () => {
  const { channel, seen } = fakeServer((msg) => {
    if (msg.method === "shutdown") return { jsonrpc: "2.0", id: msg.id, result: null };
    return null;
  });
  const client = new LspClient(channel.port1);
  try {
    await Promise.all([client.shutdown(), client.shutdown()]);
    await new Promise((r) => setTimeout(r, 20));
    const shutdowns = seen.filter((m) => m.method === "shutdown");
    const exits = seen.filter((m) => m.method === "exit");
    assert.equal(shutdowns.length, 1);
    assert.equal(exits.length, 1);
    assert.ok(seen.indexOf(shutdowns[0]) < seen.indexOf(exits[0]), "exit follows shutdown");
    assert.equal(Object.hasOwn(shutdowns[0], "params"), false, "shutdown carries no params: null");
    assert.equal(Object.hasOwn(exits[0], "params"), false, "exit carries no params: null");
    await assert.rejects(() => client.request("textDocument/hover", {}), /disposed/);
    await client.shutdown();
    assert.equal(seen.filter((m) => m.method === "shutdown").length, 1, "a second shutdown sends nothing");
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test("onNotification unsubscribe and didClose notification reach the server", async () => {
  const { channel, seen } = fakeServer(null);
  const seenParams = [];
  const client = new LspClient(channel.port1);
  try {
    const unsubscribe = client.onNotification("custom/ping", (params) => seenParams.push(params));
    channel.port2.postMessage({ jsonrpc: "2.0", method: "custom/ping", params: { n: 1 } });
    await new Promise((r) => setTimeout(r, 20));
    unsubscribe();
    channel.port2.postMessage({ jsonrpc: "2.0", method: "custom/ping", params: { n: 2 } });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(seenParams, [{ n: 1 }]);

    client.didOpen("file:///close.kk", "demo", "hi");
    client.didClose("file:///close.kk");
    await new Promise((r) => setTimeout(r, 20));
    const close = seen.find((m) => m.method === "textDocument/didClose");
    assert.deepEqual(close.params, { textDocument: { uri: "file:///close.kk" } });
  } finally {
    client.dispose();
    channel.port1.close();
    channel.port2.close();
  }
});

test("LspClient rejects in-flight requests on dispose and answers server requests", async () => {
  const channel = new MessageChannel();
  const seen = [];
  channel.port2.addEventListener("message", (event) => {
    seen.push(event.data);
  });
  channel.port2.start();

  const client = new LspClient(channel.port1, {
    onRequest: (method) => (method === "workspace/configuration" ? [{ tabSize: 2 }] : null),
  });
  try {
    // Server -> client request
    channel.port2.postMessage({ jsonrpc: "2.0", id: 99, method: "workspace/configuration", params: {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(seen[0], { jsonrpc: "2.0", id: 99, result: [{ tabSize: 2 }] });

    // Dispose rejects pending client request
    const inflight = client.request("textDocument/hover", {});
    client.dispose();
    await assert.rejects(() => inflight, /disposed/);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test("formatting sends textDocument/formatting, returns the edits, maps null to [], and rejects on an error", async () => {
  const edits = [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } }, newText: "cart" }];
  const answers = [edits, null, { code: -32603, message: "formatter crashed" }];
  const { channel, seen } = fakeServer((msg) => {
    if (msg.method === "initialize") return { jsonrpc: "2.0", id: msg.id, result: { capabilities: { documentFormattingProvider: true } } };
    if (msg.method !== "textDocument/formatting") return null;
    const answer = answers.shift();
    return answer && "code" in answer
      ? { jsonrpc: "2.0", id: msg.id, error: answer }
      : { jsonrpc: "2.0", id: msg.id, result: answer };
  });
  const client = new LspClient(channel.port1);
  try {
    await client.initialize();
    const init = seen.find((msg) => msg.method === "initialize");
    assert.deepEqual(init.params.capabilities.textDocument.formatting, { dynamicRegistration: false });

    const options = { tabSize: 2, insertSpaces: true, trimTrailingWhitespace: true };
    assert.deepEqual(await client.formatting("file:///checkout.kk", options), edits);
    const sent = seen.find((msg) => msg.method === "textDocument/formatting");
    assert.deepEqual(sent.params, { textDocument: { uri: "file:///checkout.kk" }, options });

    // `null` is LSP for "no edits"; an error is not, and must not read as one.
    assert.deepEqual(await client.formatting("file:///checkout.kk", options), []);
    await assert.rejects(() => client.formatting("file:///checkout.kk", options), /formatter crashed/);
  } finally {
    client.dispose();
    channel.port1.close();
    channel.port2.close();
  }
});

test("byteOffsetToIndex and indexToByteOffset are inverses, clamped to the text and its characters", () => {
  const text = "aé😀b";
  assert.deepEqual([0, 1, 2, 3, 4, 6, 7, 8, 99].map((byte) => byteOffsetToIndex(text, byte)), [0, 1, 1, 2, 2, 2, 4, 5, 5]);
  // An index inside a surrogate pair is in the middle of one character.
  assert.equal(indexToByteOffset(text, 3), 3);
  assert.equal(indexToByteOffset(text, -1), 0);
  assert.deepEqual([0, 1, 2, 4, 5, 99].map((index) => indexToByteOffset(text, index)), [0, 1, 3, 7, 8, 8]);
});

test("codeActions sends the range and context, and maps null to []", async () => {
  const answers = [[{ title: "fix" }], null];
  const { channel, seen } = fakeServer((msg) => {
    if (msg.method === "initialize") return { jsonrpc: "2.0", id: msg.id, result: { capabilities: { codeActionProvider: true } } };
    return msg.method === "textDocument/codeAction" ? { jsonrpc: "2.0", id: msg.id, result: answers.shift() } : null;
  });
  const client = new LspClient(channel.port1);
  const range = { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } };
  const context = { diagnostics: [], only: ["quickfix"] };
  try {
    await client.initialize();
    assert.deepEqual(await client.codeActions("file:///q", range, context), [{ title: "fix" }]);
    assert.deepEqual(seen.at(-1).params, { textDocument: { uri: "file:///q" }, range, context });
    assert.deepEqual(await client.codeActions("file:///q", range, context), []);
  } finally {
    client.dispose();
    channel.port1.close();
    channel.port2.close();
  }
});
