// Use Chromium's native editing and focus through the DevTools pipe.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { declared } from "./declared.mjs";

const ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
};

// The prefixes `languages/web/serve.py` answers. Serving only these here proves the
// demo pages need nothing else from the checkout.
const ALLOWED = (await readFile(join(ROOT, "languages/web/serve-allow.txt"), "utf8"))
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));

async function startWebServer() {
  const requests = [];
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    requests.push(pathname);
    // Check the path the file read will use, after decoding and resolving,
    // so an encoded `..%2F` cannot step out of an allowed prefix.
    const filePath = resolve(ROOT, "." + decodeURIComponent(pathname));
    const served = filePath.slice(ROOT.length);
    if (!filePath.startsWith(ROOT + "/") || !ALLOWED.some((prefix) => (served + "/").startsWith(prefix))) {
      res.writeHead(404).end();
      return;
    }
    try {
      const data = await readFile(filePath);
      res.writeHead(200, { "content-type": MIME_TYPES[extname(filePath)] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

const fixture = new URL("fixtures/editor-browser.html", import.meta.url);
const initial = "alpha bravo\ncharlie delta";
let profile;
let browser;
let closed;
let session;
let nextId = 0;
const pending = new Map();

function command(method, params = {}, target = session) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: target }) + "\0", (error) => {
      if (!error) return;
      pending.delete(id);
      reject(error);
    });
  });
}

async function page(expression, userGesture = false) {
  const { result, exceptionDetails } = await command("Runtime.evaluate", {
    expression, userGesture, returnByValue: true, awaitPromise: true, includeCommandLineAPI: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function waitFor(expression) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await page(expression)) return;
    await delay(25);
  }
  assert.fail(`Browser condition timed out: ${expression}`);
}

async function key(key, code, windowsVirtualKeyCode, text, modifiers = 0) {
  const event = { key, code, windowsVirtualKeyCode, modifiers };
  await command("Input.dispatchKeyEvent", { ...event, type: "keyDown", text });
  await command("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
}

/** The fixture is bare; a test about looks loads the stylesheet itself. */
async function loadSheet(href = "../../src/editor.css") {
  await page(`new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = ${JSON.stringify(href)};
    link.onload = resolve;
    link.onerror = () => reject(new Error(${JSON.stringify(href)} + " did not load"));
    document.head.append(link);
  })`);
}

async function click(selector) {
  const [x, y] = await page(`(() => {
    const { x, y, width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return [x + width / 2, y + height / 2];
  })()`);
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function assertState(focus, mode, buffer, expression = "state()") {
  assert.deepEqual(await page(expression), { focus, mode, buffer });
}

test.before(async () => {
  profile = await mkdtemp(join(tmpdir(), "editor-tools-chromium-"));
  browser = spawn(process.env.CHROMIUM ?? "chromium", [
    "--headless", "--no-sandbox", "--no-first-run", "--disable-background-networking",
    "--disable-gpu", "--no-default-browser-check", "--allow-file-access-from-files",
    "--password-store=basic",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  closed = new Promise((resolve) => browser.once("close", resolve));
  const deadline = setTimeout(() => browser.kill("SIGKILL"), 30_000);
  let stderr = "";
  browser.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8192);
  });
  const failPending = (error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  browser.once("error", failPending);
  browser.once("close", (code) => {
    clearTimeout(deadline);
    failPending(new Error(`Chromium closed with status ${code}\n${stderr}`));
  });

  let incoming = "";
  browser.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    incoming += chunk;
    let end;
    while ((end = incoming.indexOf("\0")) !== -1) {
      const reply = JSON.parse(incoming.slice(0, end));
      incoming = incoming.slice(end + 1);
      const request = pending.get(reply.id);
      if (!request) continue;
      pending.delete(reply.id);
      if (reply.error) request.reject(new Error(reply.error.message));
      else request.resolve(reply.result);
    }
  });

  await once(browser, "spawn");
  const { targetInfos } = await command("Target.getTargets");
  ({ sessionId: session } = await command("Target.attachToTarget", {
    targetId: targetInfos.find((info) => info.type === "page").targetId, flatten: true,
  }));
  await command("Page.bringToFront");
});

test.beforeEach(async () => {
  const url = new URL(fixture);
  url.searchParams.set("test", nextId);
  await command("Page.navigate", { url: url.href });
  await waitFor(`location.href === ${JSON.stringify(url.href)} && typeof mount === 'function'`);
});

test.after(async () => {
  if (browser) {
    browser.kill();
    await closed;
  }
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 3 });
});

test("the editable view keeps focus and drives the vi buffer through real keys", async () => {
  await page("editor.focus()");
  await assertState("editor", "normal", initial);
  assert.deepEqual(await page(`({
    editable: editor.view.isContentEditable,
    spellcheck: editor.view.spellcheck,
    grammarly: editor.view.dataset.gramm,
  })`), { editable: true, spellcheck: false, grammarly: "false" });

  const drawn = await page("editor.code.textContent");
  await command("Input.insertText", { text: "discard in normal mode" });
  await assertState("editor", "normal", initial);
  assert.equal(await page("editor.code.textContent"), drawn);

  await key("i", "KeyI", 73, "i");
  await assertState("editor", "insert", initial);
  await key("z", "KeyZ", 90, "z");
  await assertState("editor", "insert", "z" + initial);
  await key("Escape", "Escape", 27);
  await assertState("editor", "normal", "z" + initial);
});

test("Shift+Comma types a literal less-than key in insert mode", async () => {
  await page("editor.focus()");
  await key("i", "KeyI", 73, "i");
  await key("x", "KeyX", 88, "x");
  await key("<", "Comma", 188, "<", 8);
  await assertState("editor", "insert", "x<" + initial);

  await key("Escape", "Escape", 27);
  await key(":", "Semicolon", 186, ":", 8);
  await key("<", "Comma", 188, "<", 8);
  assert.equal(await page("editor.host.querySelector('.vici-ex').textContent"), ":<");
});

test("Shift+Comma arms a custom less-than leader", async () => {
  await page(`mount({ leader: "<" }); editor.focus()`);
  await key("<", "Comma", 188, "<", 8);
  assert.deepEqual(await page("editor.keysAfter().map((next) => next.keys)"), ["F"]);
  await assertState("editor", "normal", initial);
});

for (const [label, modifiers] of [["Alt", 1 | 8], ["Meta", 4 | 8]]) {
  test(`${label}+Shift+Comma is left to the browser as a shortcut`, async () => {
    await page(`editor.focus();
      window.prevented = [];
      window.addEventListener("keydown", (event) => prevented.push([event.key, event.defaultPrevented]))`);
    await key("<", "Comma", 188, "<", modifiers);
    assert.deepEqual(await page("prevented"), [["<", false]]);
    await assertState("editor", "normal", initial);
  });
}

// Modifier bits for Input.dispatchKeyEvent.
const ALT = 1, CTRL = 2, META = 4, SHIFT = 8;

test("an interpreter receives every modifier, while vi's hooks see the keys spelled as before", async () => {
  await page(`(() => {
    const { host, vici } = window.modules;
    // A second interpreter, fed what the browser reported, next to vi.
    window.received = [];
    const recorder = {
      handleInput(surface, key) {
        received.push(key);
        return [];
      },
      status: () => ({ name: "recording" }),
      bound: () => vici.PAST_END,
    };
    window.plain = vici.Editor.withInput("", recorder);
    editor.view.addEventListener("keydown", (event) => {
      const input = host.inputKeyOf(event);
      if (input !== null) plain.handleInput(input);
    }, { capture: true });
    // vi's side: an extension hook sees each key before the core, and
    // swallows it so nothing else changes.
    window.hooked = [];
    editor.addHook({ onKey(key) { hooked.push(key); return true; } });
    editor.focus();
  })()`);
  await key("ArrowLeft", "ArrowLeft", 37);
  await key("ArrowLeft", "ArrowLeft", 37, undefined, SHIFT);
  await key("z", "KeyZ", 90, undefined, CTRL);
  await key("Z", "KeyZ", 90, undefined, CTRL | SHIFT);
  await key("R", "KeyR", 82, undefined, CTRL | SHIFT);
  await key("i", "KeyI", 73, undefined, CTRL);
  await key("Tab", "Tab", 9);
  await key("Tab", "Tab", 9, undefined, SHIFT);
  await key("<", "Comma", 188, "<", SHIFT);
  await key("F5", "F5", 116);

  const up = { ctrl: false, alt: false, shift: false, meta: false };
  assert.deepEqual(await page("received"), [
    { key: "Left", ...up },
    { key: "Left", ...up, shift: true },
    { key: "z", ...up, ctrl: true },
    { key: "Z", ...up, ctrl: true, shift: true },
    { key: "R", ...up, ctrl: true, shift: true },
    { key: "i", ...up, ctrl: true },
    { key: "Tab", ...up },
    { key: "Tab", ...up, shift: true },
    { key: "<", ...up, shift: true },
    { key: "F5", ...up },
  ]);
  assert.deepEqual(await page("hooked"), [
    "<Left>", "<Left>", "<C-z>", "<C-z>", "<C-r>", "<C-i>", "<Tab>", "<S-Tab>", "<lt>",
  ]);
  await assertState("editor", "normal", initial);
});

test("Ctrl+> reaches a hook as <C->> and still fires a <C-gt> binding", async () => {
  // The hook keeps the spelling browser hosts have always had; the core reads
  // the canonical `<C-gt>` its keymap is bound on. Both on the same keydown.
  await page(`(() => {
    const { vici } = window.modules;
    mount({ text: "abc" });
    const moveRight = editor.editor.keymap.walk(vici.L_NORMAL, ["l"]);
    editor.editor.keymap.bind(vici.L_NORMAL, "<C-gt>", moveRight);
    window.hooked = [];
    editor.addHook({ onKey(key) { hooked.push(key); } });
    editor.focus();
  })()`);
  await key(">", "Period", 190, undefined, CTRL | SHIFT);
  assert.deepEqual(await page("hooked"), ["<C->>"]);
  assert.equal(await page("editor.editor.cursor"), 1);
});

test("Ctrl+I is not Tab to completion: it neither accepts an item nor opens the popup", async () => {
  await page(`(() => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "" });
    const items = [{ label: "status", kind: 5 }, { label: "count", kind: 14 }];
    window.comp = attachCompletion(editor, { debounceMs: 0, complete: () => items });
    editor.focus();
  })()`);
  await key("i", "KeyI", 73, "i");
  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  await page('editor.handle("<C-n>")');
  assert.equal(await page("comp.selectedIndex"), 0);
  // Tab would accept "status" here. vi reads Ctrl+I as Tab and types one.
  await key("i", "KeyI", 73, undefined, CTRL);
  await assertState("editor", "insert", "s\t");

  await key("c", "KeyC", 67, "c");
  await page('editor.handle("<C-e>")');
  // The control: Tab after a word opens the popup.
  await key("Tab", "Tab", 9);
  await waitFor("comp.isOpen");
  await page('editor.handle("<C-e>")');
  assert.equal(await page("comp.isOpen"), false);
  await key("i", "KeyI", 73, undefined, CTRL);
  await delay(100);
  assert.equal(await page("comp.isOpen"), false);
  await assertState("editor", "insert", "s\tc\t");
});

test("a :s line edits, reports and shifts like any other edit, and its errors show", async () => {
  await page(`
    window.changes = [];
    mount({ text: "one a1\\ntwo a2\\nthree\\n", lineComment: "#", onChange: (text) => window.changes.push(text) });
    window.keys = (...keys) => keys.forEach((key) => editor.handle(key));
    window.state = () => [editor.text(), editor.message, exLine(), editor.keysAfter().length > 0];
  `);
  // The leader is `\`, which is also how a pattern spells a digit.
  assert.deepEqual(await page(String.raw`keys("/", "\\", "d", "<CR>"), [...state(), editor.editor.cursor]`), ["one a1\ntwo a2\nthree\n", "", null, false, 5]);
  assert.deepEqual(await page(`keys("0", "V", "j", ":"), state()`), ["one a1\ntwo a2\nthree\n", "", "'<,'>", false]);
  assert.deepEqual(await page(String.raw`keys(..."s/a(\\d)/$1 ", "<CR>"), state()`), ["one 1 \ntwo 2 \nthree\n", "2 substitutions on 2 rows", null, false]);
  assert.deepEqual(await page("window.changes"), ["one 1 \ntwo 2 \nthree\n"]);
  assert.deepEqual(await page(`keys(..."u:1s/one/one/", "<CR>"), state()`), ["one a1\ntwo a2\nthree\n", "1 substitution on 1 row", null, false]);
  assert.equal(await page("window.changes.length"), 2);
  assert.deepEqual(await page(`keys(...":s/zzz/x/", "<CR>"), state()`), ["one a1\ntwo a2\nthree\n", "no match: zzz", null, false]);
  assert.match(await page(`keys("/", "[", "<CR>"), editor.message`), /^invalid pattern: /);
  assert.equal(await page(`keys(..."/zzz", "<CR>"), editor.message`), "no match: zzz");
  assert.equal(await page(`keys(...": 3 ", "<CR>"), editor.editor.cursorPoint().row`), 2);
  assert.equal(await page(`keys(...":set x", "<CR>"), editor.message`), "not an editor command: set x");
  // Highlights after a match move with it, and one the match overlaps goes.
  await page(`editor.setSpans([{ start: 0, end: 3, scope: "keyword" }, { start: 4, end: 6, scope: "string" }]);
    editor.setDiagnostics([{ start: 4, end: 6, severity: 1 }]);
    keys(...":1s/one/three/", "<CR>")`);
  assert.deepEqual(await page(`["hl-keyword", "hl-string", "vici-diag-error"].map((name) =>
    [...editor.code.querySelectorAll("." + name)].map((el) => el.textContent).join(""))`), ["", "a1", "a1"]);
});

test("a search is typed on the command line, with its own history", async () => {
  await page(`
    mount({ text: "one two one\\n" });
    window.keys = (...keys) => keys.forEach((key) => editor.handle(key));
    window.lines = () => ["ex", "pending"].map((name) => editor.host.querySelector(".vici-" + name).textContent);
  `);
  assert.deepEqual(await page(`keys("d"), lines()`), ["", "d"]);
  assert.deepEqual(await page(`keys(..."/tw"), lines()`), ["/tw", ""]);
  assert.deepEqual(await page(`keys("<Esc>"), lines()`), ["", ""]);
  assert.deepEqual(await page(`keys(..."/two", "<CR>"), [...lines(), editor.editor.cursor]`), ["", "", 4]);
  assert.deepEqual(await page(`keys("0", "*", "?", "<Up>", "<Up>"), [...lines(), editor.editor.cursor]`), ["?two", "", 8]);
  assert.deepEqual(await page(`keys("<CR>"), [...lines(), editor.editor.cursor]`), ["", "", 4]);
});

test("Up and Down on the command line walk the lines that were run (as Vim, by what was typed)", async () => {
  await page(`mount({ text: "one\\ntwo\\nthree\\n" }); editor.focus();
    window.keys = (...keys) => keys.forEach((key) => editor.handle(key));
    window.walk = (...keys) => keys.map((key) => (editor.handle(key), exLine()));`);
  assert.deepEqual(await page(`keys(":"), walk("<Up>", "<Down>", "<Esc>")`), ["", "", null]);
  await page(`keys(...":s/one/1/", "<CR>", ...":3", "<CR>", ...":s/three/3/", "<CR>", ...":nope", "<Esc>", ...": ", "<CR>")`);
  // Up stops at the oldest, and Down past the newest gives the typed text back.
  assert.deepEqual(await page(`keys(":"), walk("<Up>", "<Up>", "<Up>", "<Up>", "<Down>", "<Down>", "<Down>", "<Down>")`),
    ["s/three/3/", "3", "s/one/1/", "s/one/1/", "3", "s/three/3/", "", ""]);
  assert.deepEqual(await page(`walk("s", "<Up>", "<Up>", "<Down>", "<Down>")`), ["s", "s/three/3/", "s/one/1/", "s/three/3/", "s"]);
  // An edited line is new text to match, and a line run again is the newest.
  assert.deepEqual(await page(`walk("<Up>", "<Up>", "<BS>", "<Up>")`), ["s/three/3/", "s/one/1/", "s/one/1", "s/one/1/"]);
  await page(`keys("<CR>")`);
  assert.deepEqual(await page(`keys(":"), walk("<Up>", "<Up>", "<Up>", "<Up>", "<Esc>")`), ["s/one/1/", "s/three/3/", "3", "3", null]);
  await key(":", "Semicolon", 186, ":", 8);
  await key("ArrowUp", "ArrowUp", 38);
  assert.equal(await page("editor.host.querySelector('.vici-ex').textContent"), ":s/one/1/");
  await page(`keys("<Esc>")`);
});

test("Backspace on the command line deletes a whole character outside the BMP", async () => {
  await page("editor.focus()");
  await key(":", "Semicolon", 186, ":", 8);
  await key("a", "KeyA", 65, "a");
  await key("😀", "", 0, "😀");
  assert.equal(await page("exLine()"), "a😀");
  await key("Backspace", "Backspace", 8);
  assert.equal(await page("exLine()"), "a");
  assert.equal(await page("editor.host.querySelector('.vici-ex').textContent"), ":a");
});

for (const [surface, markdown, text] of [
  ["plain editor", false, "A\nB"],
  ["Markdown editor", true, "A\n    B"],
]) {
  test(`a multiline native text commit preserves text and undo in the ${surface}`, async () => {
    const source = "  abc";
    await page(`mount({ markdown: ${markdown}, text: ${JSON.stringify(source)} }); editor.focus()`);
    await key("A", "KeyA", 65, "A");
    await key("x", "KeyX", 88, "x");
    await command("Input.insertText", { text });
    await assertState("editor", "insert", source + "x" + text);
    await key("Escape", "Escape", 27);
    await key("u", "KeyU", 85, "u");
    await assertState("editor", "normal", source);
    await key("r", "KeyR", 82, undefined, 2);
    await assertState("editor", "normal", source + "x" + text);
  });

  // The control for the test above: skipping autoindent for committed text
  // must not skip it for a keyboard Enter.
  test(`a keyboard Enter still autoindents in the ${surface}`, async () => {
    const source = "  abc";
    await page(`mount({ markdown: ${markdown}, text: ${JSON.stringify(source)} }); editor.focus()`);
    await key("A", "KeyA", 65, "A");
    await key("Enter", "Enter", 13, "\r");
    await assertState("editor", "insert", source + "\n  ");
  });
}

async function preedit(text) {
  await command("Input.imeSetComposition", {
    text, selectionStart: text.length, selectionEnd: text.length,
  });
}

test("vi edit hooks can replay the newline and its autoindent", async () => {
  await page(`mount({ text: "  é" });
    window.report = null;
    editor.addHook({ onEdit(text, edits) { window.report = { text, edits }; } });
    editor.focus();`);
  await key("A", "KeyA", 65, "A");
  await key("Enter", "Enter", 13, "\r");
  const { text, edits } = await page("report");
  assert.equal(text, "  é\n  ");
  let end = new TextEncoder().encode("  é").length;
  for (const edit of edits) {
    assert.equal(edit.startByte, end);
    assert.equal(edit.oldEndByte, end);
    end = edit.newEndByte;
  }
  assert.equal(end, new TextEncoder().encode(text).length);
  assert.deepEqual(edits.map(({ newEndPoint }) => newEndPoint), [
    { row: 1, col: 0 }, { row: 1, col: 1 }, { row: 1, col: 2 },
  ]);
});

async function mountPlain(text = "") {
  await page(`mount({ text: ${JSON.stringify(text)}, input: new window.modules.vici.Plain() }); editor.focus()`);
}

test("Plain keeps lossless browser keys and leaves an unselected Tab to the browser", async () => {
  await mountPlain("ab");
  await key("End", "End", 35);
  await key("ArrowLeft", "ArrowLeft", 37, undefined, SHIFT);
  assert.deepEqual(await page("editor.editor.plainSelection()"), [1, 2]);
  await key("I", "KeyI", 73, "I", SHIFT);
  await assertState("editor", "plain", "aI");
  await key("i", "KeyI", 73, undefined, CTRL);
  await assertState("editor", "plain", "aI");
  const claimed = await page(`!editor.view.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Tab", bubbles: true, cancelable: true,
  }))`);
  assert.equal(claimed, false);
  await key("z", "KeyZ", 90, undefined, CTRL);
  assert.deepEqual(await page("editor.editor.plainSelection()"), [1, 2]);
  await key("Z", "KeyZ", 90, undefined, CTRL | SHIFT);
  await assertState("editor", "plain", "aI");
});

test("Plain draws a directed, decorated selection independently of native selection", async () => {
  const text = "a👩‍💻z";
  await mountPlain(text);
  await loadSheet();
  await page(`editor.host.style.setProperty('--editor-selection', 'rgb(207, 222, 240)');
    editor.setSpans([{ start: 0, end: 13, scope: 'keyword' }]);
    editor.setDiagnostics([{ start: 1, end: 12, severity: 2 }])`);
  await key("End", "End", 35);
  await key("ArrowLeft", "ArrowLeft", 37);
  await key("ArrowLeft", "ArrowLeft", 37, undefined, SHIFT);
  assert.deepEqual(await page(`(() => {
    const selected = editor.code.querySelector('.vici-selection.hl-keyword.vici-diag-warning');
    const caret = editor.code.querySelector('.vici-insertion-caret');
    const before = document.createRange();
    before.setStart(editor.code, 0);
    if (caret) before.setEndBefore(caret);
    return [editor.code.textContent, selected?.textContent,
      selected && getComputedStyle(selected).backgroundColor,
      caret && caret.getBoundingClientRect().width,
      before.toString(),
      getSelection().toString()];
  })()`), [text, "👩‍💻", "rgb(207, 222, 240)", 0, "a", ""]);
  // A host range splitting the emoji can't paint it, but the selection still can.
  await page(`editor.setSpans([{ start: 2, end: 12, scope: 'keyword' }])`);
  assert.equal(await page("editor.code.querySelector('.vici-selection')?.textContent"), "👩‍💻");
  await key("X", "KeyX", 88, "X", SHIFT);
  await assertState("editor", "plain", "aXz");
  assert.equal(await page("editor.code.querySelector('.vici-selection')"), null);
  await key("z", "KeyZ", 90, undefined, CTRL);
  assert.equal(await page("editor.code.querySelector('.vici-selection')?.textContent"), "👩‍💻");
  await key("Z", "KeyZ", 90, undefined, CTRL | SHIFT);
  assert.equal(await page("editor.code.querySelector('.vici-selection')"), null);
});

test("vi paints the visual selection up to and under the block cursor", async () => {
  await loadSheet();
  const painted = `[...editor.code.querySelectorAll('.vici-selection')].map(el => el.textContent)`;
  const breaks = `editor.code.querySelectorAll('.vici-selection-break').length`;
  const mount = (text) => page(`editor.setText(${JSON.stringify(text)}); editor.focus()`);
  const type = async (keys) => {
    for (const k of keys) await key(k, "", 0, k, /[A-Z]/.test(k) ? SHIFT : 0);
  };
  await mount("one two\n\nthree\n");
  await type("wv");
  assert.deepEqual(await page(`[${painted}, editor.mode]`), [["t"], "visual"]);
  await type("e");
  assert.deepEqual(await page(painted), ["two"]);
  await key("Escape", "Escape", 27);
  assert.deepEqual(await page(painted), []);
  // Backwards over a blank line, the cursor at the selection's start: the
  // line endings after it are painted too, except the one the block covers.
  await type("GggjV");
  assert.deepEqual(await page(`[${painted}, ${breaks}]`), [["  \n".slice(1)], 0]);
  await type("j");
  assert.deepEqual(await page(`[${painted}, ${breaks}]`), [["\nthree\n"], 2]);
  await type("kk");
  assert.deepEqual(await page(`[${painted}, ${breaks}]`), [["one two\n\n"], 2]);
  await key("Escape", "Escape", 27);
});

test("Plain paints selected CRLF and blank lines, with the caret on the trailing row", async () => {
  const text = "a\r\n\nz\n";
  await mountPlain(text);
  await loadSheet();
  await page(`editor.code.style.lineHeight = '20px';
    editor.setDiagnostics([{ start: 3, end: 3, severity: 1 }])`);
  await key("a", "KeyA", 65, undefined, CTRL);
  assert.deepEqual(await page(`(() => {
    const breaks = [...editor.code.querySelectorAll('.vici-selection-break')];
    const caret = editor.code.querySelector('.vici-insertion-caret');
    const top = node => node.getBoundingClientRect().top;
    return [editor.code.textContent, breaks.map(el => el.textContent),
      breaks.map(el => getComputedStyle(el, '::before').boxShadow.includes('rgb(199, 225, 213)')),
      caret && breaks[0] && Math.round((top(caret) - top(breaks[0])) / 20),
      editor.code.querySelectorAll('.vici-diag-mark').length];
  })()`), [text, ["\r\n", "\n", "\n"], [true, true, true], 3, 1]);
  await key("ArrowRight", "ArrowRight", 39);
  assert.deepEqual(await page(`[editor.code.textContent, editor.cursor,
    editor.code.querySelectorAll('.vici-selection-break').length]`), [text, text.length, 0]);
  await command("Input.insertText", { text: "Ω" });
  await assertState("editor", "plain", text + "Ω");
});

test("Plain claims editing shortcuts with non-Latin browser keys", async () => {
  await mountPlain("abc");
  await key("ф", "KeyA", 65, undefined, CTRL);
  assert.deepEqual(await page(`[
    editor.editor.plainSelection(), getSelection().toString(),
  ]`), [[0, 3], ""]);
  await key("я", "KeyZ", 90, "я");
  await assertState("editor", "plain", "я");
  await key("я", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "abc");
  await key("Я", "KeyZ", 90, undefined, CTRL | SHIFT);
  await assertState("editor", "plain", "я");
  await key("я", "KeyZ", 90, undefined, CTRL);
  await key("н", "KeyY", 89, undefined, CTRL);
  await assertState("editor", "plain", "я");
  await key("ф", "KeyA", 65, undefined, META);
  assert.deepEqual(await page("editor.editor.plainSelection()"), [0, 2]);
  await key("ArrowLeft", "ArrowLeft", 37);
  await key("a", "KeyQ", 65, undefined, CTRL);
  assert.deepEqual(await page("editor.editor.plainSelection()"), [0, 2]);
});

test("Plain keyboard paging uses the visible height to extend a selection", async () => {
  const text = Array.from({ length: 20 }, (_, n) => "r" + n).join("\n");
  await mountPlain(text);
  await loadSheet();
  await page(`editor.view.style.cssText = "height:100px; padding:0";
    editor.code.style.lineHeight = "20px"`);
  await key("PageDown", "PageDown", 34, undefined, SHIFT);
  assert.deepEqual(await page("editor.editor.plainSelection()"), [0, 9]);
  assert.equal(await page("editor.view.scrollTop"), 60);
  await key("PageDown", "PageDown", 34, undefined, SHIFT);
  assert.deepEqual(await page("editor.editor.plainSelection()"), [0, 18]);
  assert.equal(await page("editor.view.scrollTop"), 120);
  await key("PageUp", "PageUp", 33, undefined, SHIFT);
  assert.deepEqual(await page("editor.editor.plainSelection()"), [0, 9]);
  assert.equal(await page("editor.view.scrollTop"), 60);
  await key("PageUp", "PageUp", 33, undefined, SHIFT);
  assert.equal(await page("editor.editor.plainSelection()"), null);
  assert.equal(await page("editor.view.scrollTop"), 0);
});

test("Plain browser idle closes one typing group without issuing a change", async () => {
  await mountPlain();
  await page(`window.changes = []; editor.addHook({ onEdit: (text) => changes.push(text) });`);
  assert.equal(await page(`(() => {
    editor.view.dispatchEvent(new KeyboardEvent("keydown", {
      key: "a", bubbles: true, cancelable: true,
    }));
    return editor.editor.doc.undoDepth;
  })()`), 0);
  await waitFor("editor.editor.doc.undoDepth === 1");
  assert.deepEqual(await page("changes"), ["a"]);
  await key("b", "KeyB", 66, "b");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "a");
});

test("Plain rearms the 500 ms timeout and ignores a superseded callback", async () => {
  await mountPlain();
  const result = await page(`(() => {
    const timers = [];
    const set = window.setTimeout;
    const clear = window.clearTimeout;
    const cancelled = [];
    window.setTimeout = (callback, delay) => {
      timers.push({ callback, delay });
      return timers.length;
    };
    window.clearTimeout = (timer) => cancelled.push(timer);
    const type = (key) => editor.view.dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true,
    }));
    try {
      type("a");
      type("b");
      // The host already rearmed the same core group. Even a queued
      // callback from its original deadline cannot close it now.
      timers[0].callback();
      const afterStale = editor.editor.doc.undoDepth;
      timers[1].callback();
      return {
        delays: timers.map((timer) => timer.delay), cancelled, afterStale,
        afterIdle: editor.editor.doc.undoDepth,
      };
    } finally {
      window.setTimeout = set;
      window.clearTimeout = clear;
    }
  })()`);
  assert.deepEqual(result, { delays: [500, 500], cancelled: [1], afterStale: 0, afterIdle: 1 });
});

test("Plain copy, cut and paste use the core's directed selection", async () => {
  await mountPlain("abé");
  await key("End", "End", 35);
  await key("ArrowLeft", "ArrowLeft", 37, undefined, SHIFT);
  for (const type of ["copy", "cut"]) {
    const result = await page(`(() => {
      const clipboard = new DataTransfer();
      const event = new ClipboardEvent(${JSON.stringify(type)}, {
        bubbles: true, cancelable: true, clipboardData: clipboard,
      });
      editor.view.dispatchEvent(event);
      return [event.defaultPrevented, clipboard.getData("text/plain"), editor.text()];
    })()`);
    assert.deepEqual(result, [true, "é", type === "copy" ? "abé" : "ab"]);
  }
  await key("z", "KeyZ", 90, undefined, CTRL);
  assert.deepEqual(await page("[editor.editor.surface.anchor, editor.cursor]"), [4, 2]);
  await paste("X\r\nY");
  await assertState("editor", "plain", "abX\nY");
  await key("!", "Digit1", 49, "!", SHIFT);
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "abX\nY");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "abé");
  assert.deepEqual(await page("[editor.editor.surface.anchor, editor.cursor]"), [4, 2]);
});

test("Plain empty paste is a group break with no undo step of its own", async () => {
  await mountPlain();
  await key("a", "KeyA", 65, "a");
  await paste("");
  await key("b", "KeyB", 66, "b");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "a");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "");
});

test("Plain native composition is one undo step between typing groups", async () => {
  await mountPlain();
  await key("a", "KeyA", 65, "a");
  await page("getSelection().collapseToStart()");
  await preedit("日");
  assert.equal(await page("editor.composing"), true);
  await assertState("editor", "plain", "a");
  await command("Input.insertText", { text: "日本" });
  await assertState("editor", "plain", "a日本");
  assert.equal(await page("editor.composing"), false);
  await key("b", "KeyB", 66, "b");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "a日本");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "a");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "");
});

test("Plain gives a single-character composition its own undo step", async () => {
  await mountPlain();
  await command("Input.insertText", { text: "caf" });
  await key("Dead", "Quote", 222);
  await page("getSelection().collapseToStart()");
  await preedit("é");
  await command("Input.insertText", { text: "é" });
  await key("s", "KeyS", 83, "s");
  await assertState("editor", "plain", "cafés");
  for (const text of ["café", "caf", ""]) {
    await key("z", "KeyZ", 90, undefined, CTRL);
    await assertState("editor", "plain", text);
  }
});

test("Plain keeps a native IME insertion point at its caret across redraws and focus", async () => {
  await mountPlain("abc");
  await key("End", "End", 35);
  const nativeCaret = `(() => {
    const selection = getSelection();
    if (!selection.isCollapsed || !editor.view.contains(selection.anchorNode)) return null;
    const before = document.createRange();
    before.setStart(editor.code, 0);
    before.setEnd(selection.anchorNode, selection.anchorOffset);
    return before.toString();
  })()`;
  assert.equal(await page(nativeCaret), "abc");
  await key("ArrowLeft", "ArrowLeft", 37, undefined, SHIFT);
  assert.equal(await page(nativeCaret), "ab");
  // A host redraw while focus is elsewhere must leave that selection alone.
  await page(`document.querySelector('#outside').focus();
    getSelection().selectAllChildren(document.querySelector('#outside-text'));
    editor.render()`);
  assert.equal(await page("getSelection().toString()"), "Outside text");
  await page("editor.focus()");
  assert.equal(await page(nativeCaret), "ab");
  await preedit("日");
  assert.equal(await page("editor.composing"), true);
  await command("Input.insertText", { text: "日" });
  await assertState("editor", "plain", "ab日");
});

/**
 * A viewport point on the drawn text: the left or right edge of the UTF-16
 * unit at `index` in the code's text, at mid-line, nudged by `dx`.
 */
async function textPoint(index, side = "left", dx = 0) {
  return page(`(() => {
    const walker = document.createTreeWalker(editor.code, NodeFilter.SHOW_TEXT);
    let left = ${index};
    let node;
    while ((node = walker.nextNode()) && left >= node.data.length) left -= node.data.length;
    const range = document.createRange();
    range.setStart(node, left);
    range.setEnd(node, left + 1);
    const rect = range.getClientRects()[0];
    return [(${JSON.stringify(side)} === "left" ? rect.left + 1 : rect.right - 1) + ${dx},
      rect.top + rect.height / 2];
  })()`);
}

async function mouse(type, [x, y], { modifiers = 0, buttons = 1, clickCount = 1 } = {}) {
  const button = type === "mouseMoved" ? "none" : "left";
  await command("Input.dispatchMouseEvent", { type, x, y, button, buttons, clickCount, modifiers });
}

async function clickAt(point, modifiers = 0) {
  await mouse("mousePressed", point, { modifiers });
  await mouse("mouseReleased", point, { modifiers, buttons: 0 });
}

async function drag(from, to) {
  await mouse("mousePressed", from);
  await mouse("mouseMoved", to);
  await mouse("mouseReleased", to, { buttons: 0 });
}

const plainSelection = "editor.editor.plainSelection()";

test("Plain IME after a click commits where the preedit was drawn", async () => {
  await mountPlain("abcdef");
  assert.equal(await page("editor.cursor"), 0);
  await clickAt(await textPoint(5, "right", 20));
  assert.equal(await page("editor.cursor"), 6);
  await preedit("日");
  await command("Input.insertText", { text: "日" });
  await assertState("editor", "plain", "abcdef日");
});

test("Plain takes clicks, drags and Shift+clicks into its own caret and selection", async () => {
  await mountPlain("hello world\nsecond");
  await page(`document.querySelector('#outside').focus()`);
  await clickAt(await textPoint(14, "left"));
  assert.equal(await page("state().focus"), "editor");
  await key("X", "KeyX", 88, "X", SHIFT);
  await assertState("editor", "plain", "hello world\nseXcond");
  // Drag backwards over "world": the anchor stays where the press was.
  await drag(await textPoint(10, "right"), await textPoint(6, "left"));
  assert.deepEqual(await page(`[${plainSelection}, editor.editor.surface.anchor,
    editor.code.querySelector('.vici-selection')?.textContent, getSelection().isCollapsed]`),
  [[6, 11], 11, "world", true]);
  const copied = await page(`(() => {
    const clipboard = new DataTransfer();
    editor.view.dispatchEvent(new ClipboardEvent("copy", {
      bubbles: true, cancelable: true, clipboardData: clipboard,
    }));
    return clipboard.getData("text/plain");
  })()`);
  assert.equal(copied, "world");
  await key("Backspace", "Backspace", 8);
  await assertState("editor", "plain", "hello \nseXcond");
  await clickAt(await textPoint(0, "left"));
  await clickAt(await textPoint(4, "right"), SHIFT);
  assert.deepEqual(await page(plainSelection), [0, 5]);
  // A press below the text puts the caret at its end.
  const [x, bottom] = await page(`(() => {
    const rect = editor.view.getBoundingClientRect();
    return [rect.left + 4, rect.bottom - 2];
  })()`);
  await page(`editor.view.style.minHeight = "200px"`);
  await clickAt([x, bottom + 100]);
  assert.deepEqual(await page(`[${plainSelection}, editor.cursor]`), [null, "hello \nseXcond".length]);
});

test("Plain copy with nothing selected leaves the clipboard to the browser", async () => {
  await mountPlain("ab");
  assert.equal(await page(`(() => {
    const event = new ClipboardEvent("copy", {
      bubbles: true, cancelable: true, clipboardData: new DataTransfer(),
    });
    editor.view.dispatchEvent(event);
    return event.defaultPrevented;
  })()`), false);
});

test("Plain enables the browser's Copy and Cut commands only for a selection", async () => {
  await mountPlain("hello");
  const enabled = () => page(`[document.queryCommandEnabled('copy'), document.queryCommandEnabled('cut')]`, true);
  assert.deepEqual(await enabled(), [false, false]);
  await key("ArrowRight", "ArrowRight", 39, undefined, SHIFT);
  assert.deepEqual(await enabled(), [true, true]);
  assert.equal(await page("document.execCommand('copy')", true), true);
  await assertState("editor", "plain", "hello");
  assert.equal(await page("document.execCommand('cut')", true), true);
  await assertState("editor", "plain", "ello");
  assert.deepEqual(await enabled(), [false, false]);
});

test("Plain takes the browser's Select All into the buffer before typing or cutting", async () => {
  const text = "héllo\nworld\n";
  await mountPlain(text);
  assert.equal(await page("document.execCommand('selectAll')", true), true);
  await waitFor(`${plainSelection}?.[1] === ${Buffer.byteLength(text)}`);
  assert.equal(await page("document.getSelection().isCollapsed"), true);
  await key("x", "KeyX", 88, "x");
  await assertState("editor", "plain", "x");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", text);

  // Both commands can run before the queued selectionchange reaches the editor.
  await mountPlain(text);
  assert.deepEqual(await page(`[document.execCommand('selectAll'), document.execCommand('cut')]`, true), [true, true]);
  await assertState("editor", "plain", "");
  await ctrlV();
  await assertState("editor", "plain", text);
});

test("Plain collapsed Cut leaves the clipboard alone and splits typing", async () => {
  await mountPlain();
  await page(`editor.view.addEventListener("cut", (event) => { window.cutCancelled = event.defaultPrevented; })`);
  await key("a", "KeyA", 65, "a");
  assert.notEqual(await page("editor.editor.undoGroupId"), null);
  await key("x", "KeyX", 88, undefined, CTRL);
  assert.equal(await page("window.cutCancelled"), false);
  await key("b", "KeyB", 66, "b");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "a");
});

test("Plain dragging into the status line selects to the visible edge", async () => {
  const rows = Array.from({ length: 30 }, (_, i) => `row${i}`).join("\n");
  await mountPlain(rows);
  await loadSheet();
  await page(`editor.host.style.cssText = "width: 240px; height: 130px"`);
  const start = await textPoint(1);
  const bottom = await page("editor.view.getBoundingClientRect().bottom");
  await drag(start, [start[0], bottom + 5]);
  const [selection, scroll] = await page(`[${plainSelection}, editor.view.scrollTop]`);
  assert.ok(selection, "drag should extend the selection");
  assert.equal(selection[0], 1);
  assert.ok(selection[1] > rows.indexOf("row2") && selection[1] < rows.indexOf("row7"),
    `selection ended at byte ${selection[1]}`);
  assert.equal(scroll, 0);
});

test("Plain reveals the insertion line after moving and typing at the bottom of the viewport", async () => {
  const text = Array.from({ length: 30 }, (_, n) => `row ${n}`).join("\n");
  await mountPlain(text);
  await loadSheet();
  await page(`editor.host.style.cssText = "width:240px;height:130px"`);
  await key("End", "End", 35, undefined, CTRL);
  const visible = () => page(`(() => {
    const view = editor.view;
    const caret = editor.cursorEl.getBoundingClientRect();
    const viewport = view.getBoundingClientRect();
    const mid = (caret.top + caret.bottom) / 2;
    const halfLine = parseFloat(getComputedStyle(editor.code).lineHeight) / 2;
    return mid - halfLine >= viewport.top - 1 && mid + halfLine <= viewport.bottom + 1;
  })()`);
  assert.equal(await visible(), true, "the full caret stroke is in the scrollport after Ctrl+End");
  await key("X", "KeyX", 88, "X", SHIFT);
  assert.equal(await visible(), true, "the full caret stroke stays visible after an edit");
  await assertState("editor", "plain", text + "X");
});

test("Plain leaves both scrollbars to the browser without changing its selection", async () => {
  const text = Array.from({ length: 50 }, (_, n) => `row ${n} ${"x".repeat(120)}`).join("\n");
  await mountPlain(text);
  await loadSheet();
  const [vertical, horizontal] = await page(`(() => {
    editor.host.style.cssText = "width:240px;height:130px";
    const style = document.createElement('style');
    style.textContent = '.vici-view::-webkit-scrollbar { width: 16px; height: 16px; background: #eee }' +
      '.vici-view::-webkit-scrollbar-thumb { background: #999 }';
    document.head.append(style);
    editor.view.addEventListener('mousedown', (event) => { window.barPressCancelled = event.defaultPrevented; });
    const { left, top, right, bottom } = editor.view.getBoundingClientRect();
    return [[right - 8, top + 8], [left + 8, bottom - 8]];
  })()`);
  await drag(vertical, [vertical[0], vertical[1] + 40]);
  assert.deepEqual(await page(`[window.barPressCancelled ?? false, editor.cursor, ${plainSelection}]`), [false, 0, null]);
  await drag(horizontal, [horizontal[0] + 40, horizontal[1]]);
  assert.deepEqual(await page(`[window.barPressCancelled ?? false, editor.cursor, ${plainSelection}]`), [false, 0, null]);
  const moved = await page("editor.view.scrollTop");
  await clickAt([vertical[0], vertical[1] + 44]);
  await waitFor(`editor.view.scrollTop > ${moved}`);
  await clickAt([horizontal[0] + 122, horizontal[1]]);
  await waitFor("editor.view.scrollLeft > 0");
  assert.deepEqual(await page(`[editor.cursor, ${plainSelection}]`), [0, null]);
});

test("Plain keyboard movement reveals the caret even while the mouse is held down", async () => {
  const text = Array.from({ length: 40 }, (_, n) => `row ${n}`).join("\n");
  await mountPlain(text);
  await loadSheet();
  await page(`editor.host.style.cssText = "width:240px;height:130px"`);
  const press = await textPoint(1);
  await mouse("mousePressed", press);
  await key("End", "End", 35, undefined, CTRL);
  const position = await page("[editor.cursor, editor.view.scrollTop > 0]");
  await mouse("mouseReleased", press, { buttons: 0 });
  assert.deepEqual(position, [text.length, true]);
});

test("Plain ends a drag when release is over another control", async () => {
  await mountPlain("alpha beta\ngamma");
  await page(`(() => {
    const button = document.querySelector('#outside');
    editor.host.before(button);
    button.addEventListener('mouseup', (event) => event.stopPropagation());
    button.addEventListener('mousedown', (event) => event.preventDefault());
  })()`);
  const outside = await page(`(() => {
    const { left, top, height } = document.querySelector('#outside').getBoundingClientRect();
    return [left + 4, top + height / 2];
  })()`);
  await mouse("mousePressed", await textPoint(2));
  await mouse("mouseMoved", await textPoint(5));
  assert.deepEqual(await page(plainSelection), [2, 5]);
  await mouse("mouseReleased", outside, { buttons: 0 });
  // A press elsewhere can enter this document as a move with the button
  // down. The old release must already have detached the editor's listener.
  await mouse("mouseMoved", await textPoint(8));
  assert.deepEqual(await page(plainSelection), [2, 5]);
  await mouse("mousePressed", outside);
  await mouse("mouseMoved", [outside[0] + 4, outside[1]]);
  await mouse("mouseReleased", outside, { buttons: 0 });
  assert.deepEqual(await page(plainSelection), [2, 5]);
});

test("Plain applies a click during preedit once the composition commits", async () => {
  await mountPlain("abcdef");
  const end = await textPoint(5, "right", 20);
  await preedit("日");
  assert.equal(await page("editor.composing"), true);
  await clickAt(end);
  await command("Input.insertText", { text: "日" });
  await key("X", "KeyX", 88, "X", SHIFT);
  await assertState("editor", "plain", "日abcdefX");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "日abcdef");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "abcdef");

  await mountPlain("abcdef");
  const cancelEnd = await textPoint(5, "right", 20);
  await preedit("日");
  await clickAt(cancelEnd);
  await preedit("");
  await key("X", "KeyX", 88, "X", SHIFT);
  await assertState("editor", "plain", "abcdefX");
});

test("Plain's insertion caret does not reflow a wrapped word", async () => {
  await mountPlain("abcdefghijklmno");
  await loadSheet();
  await page(`editor.code.style.cssText = "white-space: pre-wrap; overflow-wrap: anywhere; width: 8ch; font: 20px/20px monospace"`);
  const height = "editor.code.getBoundingClientRect().height";
  const eighth = await textPoint(7);
  await key("End", "End", 35);
  assert.equal(await page(height), 40);
  assert.deepEqual(await textPoint(7), eighth);
  await key("Home", "Home", 36);
  assert.equal(await page(height), 40);
  await key("a", "KeyA", 65, undefined, CTRL);
  assert.equal(await page(height), 40);
  assert.deepEqual(await textPoint(7), eighth);
});

test("Plain's selected line ending changes neither layout nor scroll extent", async () => {
  await mountPlain("1234567890\nX");
  await loadSheet();
  const measure = `[editor.code.getBoundingClientRect().height, editor.view.scrollWidth]`;
  for (const wrap of ["pre-wrap", "pre"]) {
    await page(`editor.code.style.cssText = "white-space: ${wrap}; width: 10ch; font: 20px/20px monospace";
      editor.view.style.cssText = "width: 20ch; overflow: auto"`);
    await key("Home", "Home", 36, undefined, CTRL);
    await key("End", "End", 35);
    const before = await page(measure);
    await key("ArrowRight", "ArrowRight", 39, undefined, SHIFT);
    assert.equal(await page("editor.code.querySelectorAll('.vici-selection-break').length"), 1);
    assert.deepEqual(await page(measure), before, wrap);
    // The cell is still painted.
    assert.match(await page(`getComputedStyle(editor.code.querySelector('.vici-selection-break'), '::before')
      .boxShadow`), /rgb\(199, 225, 213\)/);
  }
});

test("Plain keeps the trailing empty row wherever the caret is", async () => {
  await mountPlain("a\n");
  await loadSheet();
  await page(`editor.code.style.cssText = "font: 20px/20px monospace"`);
  const height = "editor.code.getBoundingClientRect().height";
  await key("End", "End", 35, undefined, CTRL);
  const atEnd = await page(height);
  await key("Home", "Home", 36, undefined, CTRL);
  assert.equal(await page(height), atEnd);
  assert.equal(atEnd, 40);
  assert.equal(await page("editor.code.textContent"), "a\n");
});

test("Plain hides its caret while the editor is not focused", async () => {
  await mountPlain("ab");
  await loadSheet();
  const shown = `getComputedStyle(editor.code.querySelector('.vici-insertion-stroke')).visibility`;
  assert.equal(await page(shown), "visible");
  await page(`document.querySelector('#outside').focus()`);
  assert.equal(await page(shown), "hidden");
});

test("Plain inside a shadow root keeps the native insertion point and the Escape fallback works", async () => {
  await page(`(() => {
    const outer = document.createElement("div");
    document.body.append(outer);
    const shadow = outer.attachShadow({ mode: "open" });
    const host = document.createElement("div");
    shadow.append(host);
    window.shadowRootUnderTest = shadow;
    window.editor = new window.modules.index.VimEditor(host, { text: "abc", input: new window.modules.vici.Plain() });
    editor.focus();
  })()`);
  await key("End", "End", 35);
  assert.equal(await page(`(() => {
    const selection = shadowRootUnderTest.getSelection();
    const before = document.createRange();
    before.setStart(editor.code, 0);
    before.setEnd(selection.anchorNode, selection.anchorOffset);
    return before.toString();
  })()`), "abc");
  await clickAt(await textPoint(0, "right"));
  assert.equal(await page("editor.cursor"), 1);
  await page(`(() => {
    const host = document.createElement("div");
    shadowRootUnderTest.append(host);
    window.editor = new window.modules.index.VimEditor(host, { text: "abc", extensionEscapeFallback: true });
    editor.focus();
    editor.handle("i");
    editor.view.blur();
  })()`);
  await waitFor('editor.mode === "normal"');
});

test("Plain handles Shift+Enter as an atomic newline on keydown", async () => {
  await mountPlain("  ab");
  await key("End", "End", 35);
  await key("Enter", "Enter", 13, "\r", SHIFT);
  await assertState("editor", "plain", "  ab\n  ");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "  ab");
  // A synthetic keydown has no browser default to supply insertLineBreak.
  assert.equal(await page(`!editor.view.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", shiftKey: true, bubbles: true, cancelable: true,
  }))`), true);
  await assertState("editor", "plain", "  ab\n  ");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "  ab");
});

test("Plain native text editing and history commands use the same groups as keys", async () => {
  await mountPlain("  ab");
  await key("End", "End", 35);
  await command("Input.insertText", { text: "c" });
  const beforeInput = async (type) => page(`!editor.view.dispatchEvent(new InputEvent("beforeinput", {
    inputType: ${JSON.stringify(type)}, bubbles: true, cancelable: true,
  }))`);
  assert.equal(await beforeInput("insertLineBreak"), true);
  await assertState("editor", "plain", "  abc\n  ");
  assert.equal(await beforeInput("deleteContentBackward"), true);
  await assertState("editor", "plain", "  abc\n ");
  await beforeInput("historyUndo");
  await assertState("editor", "plain", "  abc\n  ");
  await beforeInput("historyRedo");
  await assertState("editor", "plain", "  abc\n ");
  await beforeInput("historyUndo");
  await beforeInput("historyUndo");
  await assertState("editor", "plain", "  abc");
});

test("Plain keyboard and native Enter both report typed atomic edits", async () => {
  await mountPlain("  ab");
  await key("End", "End", 35);
  await page(`window.reports = [];
    editor.addHook({ onEdit(text, _edits, _editor, { origin, undoGroupId }) {
      reports.push([text, origin, undoGroupId]);
    } });`);
  await key("Enter", "Enter", 13);
  await page(`editor.view.dispatchEvent(new InputEvent("beforeinput", {
    inputType: "insertParagraph", bubbles: true, cancelable: true,
  }))`);
  assert.deepEqual(await page("reports"), [
    ["  ab\n  ", "typed", null],
    ["  ab\n  \n  ", "typed", null],
  ]);
});

test("Plain applies native replacement text to the reported DOM range as one undo step", async () => {
  await mountPlain("é teh cat");
  await command("Input.insertText", { text: "!" });
  assert.equal(await page(`(() => {
    const text = editor.code.lastChild;
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "the");
    const event = new InputEvent("beforeinput", {
      inputType: "insertReplacementText", bubbles: true, cancelable: true, dataTransfer,
    });
    event.getTargetRanges = () => [new StaticRange({
      startContainer: text, startOffset: 2, endContainer: text, endOffset: 5,
    })];
    return !editor.view.dispatchEvent(event);
  })()`), true);
  await assertState("editor", "plain", "!é the cat");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "!é teh cat");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "é teh cat");

  await key("ArrowRight", "ArrowRight", 39, undefined, SHIFT);
  await page(`editor.view.dispatchEvent(new InputEvent("beforeinput", {
    inputType: "insertReplacementText", data: "E", bubbles: true, cancelable: true,
  }))`);
  await assertState("editor", "plain", "E teh cat");

  // Some spelling services cannot be cancelled. Keep the core unchanged
  // until the native input arrives, then redraw from the same byte range.
  const during = await page(`(() => {
    const text = editor.code.lastChild;
    const event = new InputEvent("beforeinput", {
      inputType: "insertReplacementText", data: "the", bubbles: true,
    });
    event.getTargetRanges = () => [new StaticRange({
      startContainer: text, startOffset: 1, endContainer: text, endOffset: 4,
    })];
    editor.view.dispatchEvent(event);
    const before = [editor.text(), ${plainSelection}];
    text.replaceData(1, 3, "the");
    editor.view.dispatchEvent(new InputEvent("input", { inputType: "insertReplacementText", bubbles: true }));
    return before;
  })()`);
  assert.deepEqual(during, ["E teh cat", null]);
  await assertState("editor", "plain", "E the cat");
  assert.equal(await page("editor.code.textContent"), "E the cat");
});

test("Plain host edits for multiple carets and completion stay separate from typing", async () => {
  await mountPlain("ab");
  await key("x", "KeyX", 88, "x");
  await page(`editor.applyEdits([{ from: 1, to: 1, text: "1" }, { from: 3, to: 3, text: "2" }]);`);
  await assertState("editor", "plain", "x1ab2");
  await page(`editor.applyEdits([{ from: 0, to: 1, text: "xyz" }], { cursorAfter: 0, joinInsert: true });`);
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "x1ab2");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "xab");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "ab");
});

test("Plain browser host edits restore the mapped post-edit selection on redo", async () => {
  await mountPlain("lo here");
  await key("End", "End", 35);
  await key("Home", "Home", 36, undefined, SHIFT);
  await key("ArrowRight", "ArrowRight", 39, undefined, SHIFT);
  const endpoints = "[editor.editor.surface.anchor, editor.cursor]";
  assert.deepEqual(await page(endpoints), [7, 1]);
  await page(`editor.applyEdits([{ from: 0, to: 2, text: '"lo"' }])`);
  assert.deepEqual(await page(endpoints), [9, 0]);
  await key("z", "KeyZ", 90, undefined, CTRL);
  assert.deepEqual(await page(endpoints), [7, 1]);
  await key("y", "KeyY", 89, undefined, CTRL);
  assert.deepEqual(await page(endpoints), [9, 0]);
});

test("Markdown's idle reparse preserves native preedit until it commits", async () => {
  const source = "First paragraph with words.\n\nSecond paragraph with words.\n";
  const typed = source.replace("words.", "words.x");
  await page(`mount({ markdown: true, text: ${JSON.stringify(source)} }); editor.focus()`);
  await waitFor("editor.blocks?.length === 2");
  await key("A", "KeyA", 65, "A");
  await key("x", "KeyX", 88, "x");
  await page("window.beforeReparse = editor.blocks; getSelection().collapseToStart()");
  await preedit("漢");
  await assertState("editor", "insert", typed);
  assert.match(await page("editor.code.textContent"), /漢/);

  await waitFor("editor.blocks !== beforeReparse");
  await assertState("editor", "insert", typed);
  assert.match(await page("editor.code.textContent"), /漢/, "the idle reparse left preedit in the DOM");

  await command("Input.insertText", { text: "漢字" });
  await assertState("editor", "insert", typed.replace("words.x", "words.x漢字"));
  assert.match(await page("editor.code.textContent"), /words\.x漢字/);
});

test("a fenced block is painted with its language's highlight scopes, and prose is not", async () => {
  const source = "# Title\n\nSome `def` prose.\n\n```python\ndef f(x):\n    return 'a'  # note\n```\n\n```nosuch\ndef g\n```\n";
  await page(`mount({ markdown: true, text: ${JSON.stringify(source)} })`);
  await waitFor("editor.code.querySelector('.hl-keyword') !== null");
  const painted = () => page(`[...editor.code.querySelectorAll("[class^='hl-']")].map((el) => [el.className, el.textContent])`);
  const rendered = await painted();
  for (const [scope, text] of [["hl-keyword", "def"], ["hl-keyword", "return"], ["hl-string", "'a'"], ["hl-comment", "# note"], ["hl-function", "f"]]) {
    assert.ok(rendered.some(([cls, t]) => cls.split(" ").includes(scope) && t === text), `${scope} ${text} in ${JSON.stringify(rendered)}`);
  }
  // Every painted element sits inside the python fence: prose, the heading and
  // the unknown-language fence stay plain.
  assert.equal(await page(`[...editor.code.querySelectorAll("[class^='hl-']")].every((el) => el.closest("pre.md-code") !== null)`), true);
  assert.equal(await page(`[...editor.code.querySelectorAll("pre.md-code")][1].querySelector("[class^='hl-']")`), null);

  // With the caret inside the fence, the block is drawn raw: still painted,
  // still holding the caret, and its text still exactly the source.
  await page(`editor.editor.jumpTo(${new TextEncoder().encode(source.slice(0, source.indexOf("return"))).length}); editor.render()`);
  const raw = await page(`(() => { const b = editor.code.querySelector(".md-block-raw"); return { text: b.textContent, caret: b.querySelector(".vici-cursor")?.textContent, painted: [...b.querySelectorAll(".hl-keyword")].map((el) => el.textContent) }; })()`);
  assert.equal(raw.text, "```python\ndef f(x):\n    return 'a'  # note\n```\n");
  assert.equal(raw.caret, "r");
  // The caret is drawn inside the keyword's element, so the keyword still reads whole.
  assert.deepEqual(raw.painted, ["def", "return"]);
});

test("deleting a fence before the reparse never paints the text that moves into its place", async () => {
  const source = "Intro.\n\n```nosuch\nplain unknown code here\n```\n\nMiddle prose.\n\n```python\ndef foo():\n    return 'bar'\n```\n";
  await page(`mount({ markdown: true, text: ${JSON.stringify(source)} })`);
  await waitFor("editor.code.querySelector('.hl-keyword') !== null");
  // Hold the reparse, so only the edit's own span update is under test.
  await page(`editor.scheduleReparse = () => {}; editor.editor.jumpTo(${new TextEncoder().encode(source.slice(0, source.indexOf("```python"))).length}); editor.render()`);
  for (const k of ["4", "d", "d"]) await page(`editor.handle(${JSON.stringify(k)})`);
  assert.equal(await page("editor.text().includes('def foo')"), false);
  assert.deepEqual(await page(`[...editor.code.querySelectorAll("[class^='hl-']")].map((el) => el.textContent)`), []);
  assert.equal(await page("editor.spans.every((s, i, a) => i === 0 || a[i - 1].start <= s.start)"), true);
});

test("deleting the last block before the reparse keeps the block before it whole", async () => {
  // Each case deletes the block at the end with the reparse held, so only the
  // edit's own range update is drawn. The deleted range used to slide back over
  // the block before it, splitting a character or hiding its tail.
  const cases = [
    { text: "# A\n\n0123456789中文abcdef\n\n123456789\n", keys: ["d", "d"], line: "123456789" },
    { text: "# Title\n\nImportant paragraph text that must not vanish.\n\n---\n", keys: ["d", "d"], line: "---" },
    { text: "# Title\n\nParagraph with 中文 characters here.\n\n```python\ndef foo():\n    return 1\n```\n", keys: ["4", "d", "d"], line: "```python" },
  ];
  for (const { text, keys, line } of cases) {
    await page(`mount({ markdown: true, text: ${JSON.stringify(text)} })`);
    await waitFor("editor.blocks !== null");
    const at = new TextEncoder().encode(text.slice(0, text.lastIndexOf(line))).length;
    await page(`editor.scheduleReparse = () => {}; editor.editor.jumpTo(${at}); editor.render()`);
    for (const k of keys) await page(`editor.handle(${JSON.stringify(k)})`);
    await page("editor.editor.jumpTo(0); editor.render()");
    const shown = await page("editor.code.textContent");
    assert.equal(shown.includes("�"), false, shown);
    assert.equal(await page("editor.code.querySelector('pre.md-code') === null"), true, text);
    const prose = text.split("\n")[2];
    assert.ok(shown.includes(prose), `${JSON.stringify(prose)} in ${JSON.stringify(shown)}`);
  }
});

test("a deleted fence's language never moves onto the prose before it", async () => {
  const text = "# Title\n\nPlain markdown prose line here.\n\n```python\ndef f():\n    return 1\n```\n";
  await page(`mount({ markdown: true, text: ${JSON.stringify(text)} })`);
  await waitFor("editor.guests.length === 1");
  const at = new TextEncoder().encode(text.slice(0, text.indexOf("```python"))).length;
  await page(`editor.scheduleReparse = () => {}; editor.editor.jumpTo(${at}); editor.render()`);
  for (const k of ["4", "d", "d"]) await page(`editor.handle(${JSON.stringify(k)})`);
  await page(`editor.editor.jumpTo(${text.indexOf("Plain")}); editor.render()`);
  assert.equal(await page("editor.syntax().language"), "markdown");
  assert.deepEqual(await page("editor.guests"), []);
});

test("new lines and text at a block boundary draw before the reparse, near a table too", async () => {
  // Reparse held: the draw sees only the edit's own range update. A new line
  // above a block used to be prepended to it (so a heading drew "\n# Heading",
  // and a table's range stopped holding a table and draw() threw), and text
  // typed after a rule was hidden under the <hr>.
  const cases = [
    { text: "hello\n\n# Heading\n", at: 0, keys: ["o", "n", "e", "w", "<Esc>"], want: ["hello", "new", "Heading"] },
    { text: "hello\n\n| a | b |\n| - | - |\n| 1 | 2 |\n", at: 0, keys: ["o", "n", "e", "w", "<Esc>", "j", "j"], want: ["hello", "new"] },
    { text: "---\n\nnext\n", at: 4, keys: ["i", "h", "i", "<Esc>", "j"], want: ["hi", "next"] },
    { text: "Top.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n", at: 16, keys: ["d", "d", "k", "k", "k"], want: ["Top."] },
    { text: "hello\n\n```python\nx = 1\n```\n", at: 0, keys: ["o", "n", "e", "w", "<Esc>", "G"], want: ["hello", "new", "x = 1"] },
  ];
  for (const { text, at, keys, want } of cases) {
    await page(`mount({ markdown: true, text: ${JSON.stringify(text)} })`);
    await waitFor("editor.blocks !== null");
    await page(`editor.scheduleReparse = () => {}; editor.editor.jumpTo(${at}); editor.render()`);
    for (const k of keys) await page(`editor.handle(${JSON.stringify(k)})`);
    const shown = await page("editor.code.textContent");
    for (const word of want) assert.ok(shown.includes(word), `${JSON.stringify(word)} in ${JSON.stringify(shown)} for ${JSON.stringify(text)}`);
    assert.equal(await page("[...editor.code.querySelectorAll('pre.md-code')].some((pre) => pre.textContent.startsWith('\\n'))"), false);
  }
});

test("a cursor move redraws only the blocks it touched", async () => {
  const sections = Array.from({ length: 40 }, (_, i) => `## Section ${i}\n\nText ${i}.\n\n\`\`\`python\nx = ${i}\n\`\`\`\n`);
  await page(`mount({ markdown: true, text: ${JSON.stringify(sections.join("\n"))} })`);
  await waitFor("editor.spans.length > 0");
  await page(`editor.handle("j"); editor.handle("j");
    window.inserts = 0;
    const real = Node.prototype.insertBefore;
    editor.code.insertBefore = function (...args) { inserts++; return real.apply(this, args); };`);
  for (const k of ["j", "j", "j", "k"]) await page(`editor.handle(${JSON.stringify(k)})`);
  assert.ok(await page("inserts") <= 8, `insertBefore ran ${await page("inserts")} times for 4 moves`);
});

test("a line opened at either end of a fence keeps the fence's language", async () => {
  const text = "```python\ndef f():\n    return 1\n```\n";
  const lines = text.split("\n");
  const lineStart = (n) => new TextEncoder().encode(lines.slice(0, n).join("\n") + (n ? "\n" : "")).length;
  for (const [line, keys] of [[2, ["o"]], [3, ["O"]], [1, ["O"]], [0, ["o"]]]) {
    await page(`mount({ markdown: true, text: ${JSON.stringify(text)} })`);
    await waitFor("editor.guests.length === 1");
    await page(`editor.scheduleReparse = () => {}; editor.editor.jumpTo(${lineStart(line)}); editor.render()`);
    for (const k of [...keys, "x"]) await page(`editor.handle(${JSON.stringify(k)})`);
    assert.equal(await page("editor.syntax().language"), "python", `${keys} on line ${line}`);
  }
});

test("moving onto one of several identical blocks moves no other node", async () => {
  const sections = Array.from({ length: 30 }, (_, i) => `Text ${i}.\n\n---\n\n\n`);
  await page(`mount({ markdown: true, text: ${JSON.stringify(sections.join(""))} })`);
  await waitFor("editor.blocks?.length > 30");
  await page(`window.inserts = 0;
    const real = Node.prototype.insertBefore;
    editor.code.insertBefore = function (...args) { inserts++; return real.apply(this, args); };`);
  // Down through the first rule and the double blank line, then back up.
  for (const k of ["j", "j", "j", "j", "j", "k", "k", "k", "k", "k"]) await page(`editor.handle(${JSON.stringify(k)})`);
  assert.ok(await page("inserts") <= 20, `insertBefore ran ${await page("inserts")} times for 10 moves`);
});

test("a line opened at a fence's last line continues its comment and indent", async () => {
  for (const [text, line, keys, want] of [
    ["```python\ndef f():\n    # comment\n```\n", 2, ["o"], "    # comment\n    # \n"],
    ["```python\ndef f():\n    # comment\n```\n", 2, ["A", "<CR>"], "    # comment\n    # \n"],
    ["```rust\nfn main() {}\n```\n", 1, ["o", "f", "n", " ", "g", "(", ")", " ", "{", "<CR>"], "fn g() {\n    \n"],
  ]) {
    await page(`mount({ markdown: true, text: ${JSON.stringify(text)}, indent: 2, lineComment: null })`);
    await waitFor("editor.guests.length === 1");
    const at = new TextEncoder().encode(text.split("\n").slice(0, line).join("\n") + "\n").length;
    await page(`editor.editor.jumpTo(${at}); editor.render()`);
    for (const k of keys) await page(`editor.handle(${JSON.stringify(k)})`);
    assert.ok((await page("editor.text()")).includes(want), `${JSON.stringify(want)} in ${JSON.stringify(await page("editor.text()"))}`);
  }
});

test("splitting a paragraph keeps every other block's node, and identical blocks keep their own", async () => {
  const sections = Array.from({ length: 30 }, (_, i) => `## Section ${i}\n\nText ${i} here.\n\n\`\`\`python\nx = ${i}\n\`\`\`\n`);
  const text = sections.join("\n");
  await page(`mount({ markdown: true, text: ${JSON.stringify(text)} })`);
  await waitFor("editor.spans.length > 0");
  await page(`window.before = new Set(editor.code.querySelectorAll(".md-rendered"));
    editor.editor.jumpTo(${new TextEncoder().encode(text.slice(0, text.indexOf("here."))).length}); editor.render()`);
  for (const k of ["i", "<CR>", "<CR>", "<Esc>", "G"]) await page(`editor.handle(${JSON.stringify(k)})`);
  await waitFor(`editor.blocks.length === ${30 * 3 + 1}`);
  await delay(50);
  const lost = await page("[...before].filter((node) => !node.isConnected).length");
  assert.ok(lost <= 3, `${lost} rendered blocks were rebuilt`);

  await page(`mount({ markdown: true, text: "# Same\\n# Same\\nEnd\\n" })`);
  await waitFor("editor.blocks?.length === 3");
  // The caret moves onto the first heading from the second: the first's old
  // node must not reappear as the second (it would carry a selection there).
  await page(`editor.editor.jumpTo(${"# Same\n# ".length}); editor.render();
    window.first = editor.code.querySelectorAll(".md-rendered")[0];`);
  await page(`editor.handle("k")`);
  assert.equal(await page("editor.code.textContent.startsWith('# Same')"), true, "the caret is on the first heading");
  assert.equal(await page("[...editor.code.querySelectorAll('.md-rendered')].includes(window.first)"), false);
});

test("the caret at the first column of a block directly after another opens that block", async () => {
  for (const [text, at, raw] of [
    ["# Same\n# Same\nEnd\n", 7, "# Same\n"],
    ["# Heading\nParagraph text.\n", 10, "Paragraph text.\n"],
    ["# Heading\n```python\nx = 1\n```\n", 10, "```python\n"],
    ["<div>a</div><div>b</div>\nNext\n", 12, "<div>b</div>"],
  ]) {
    await page(`mount({ markdown: true, text: ${JSON.stringify(text)} })`);
    await waitFor("editor.blocks?.length >= 2");
    await page(`editor.editor.jumpTo(${at}); editor.render()`);
    const opened = await page("[...editor.code.querySelectorAll('.md-block-raw')].map((node) => node.textContent)");
    assert.equal(opened.length, 1, JSON.stringify(opened));
    assert.ok(opened[0].startsWith(raw.replace(/\n$/, "")), `${JSON.stringify(opened[0])} opened for ${JSON.stringify(text)}`);
    assert.equal(await page("editor.code.querySelectorAll('.md-block-raw:first-child .vici-cursor').length === 0 || editor.code.querySelector('.md-block-raw').previousSibling !== null"), true);
  }
});

test("after J joins a heading to the next line, the caret on the joined text opens it", async () => {
  await page(`mount({ markdown: true, text: "# Heading\\nNext\\n" })`);
  await waitFor("editor.blocks?.length === 2");
  await page(`editor.scheduleReparse = () => {}`);
  for (const k of ["J", "l"]) await page(`editor.handle(${JSON.stringify(k)})`);
  const opened = await page("[...editor.code.querySelectorAll('.md-block-raw')].map((node) => node.textContent)");
  assert.deepEqual(opened.map((text) => text.trim()), ["Next"], JSON.stringify(opened));
});

test("a browser edit inside a reused block is redrawn from the buffer", async () => {
  const text = "First paragraph.\n\nSecond paragraph.\n";
  await page(`mount({ markdown: true, text: ${JSON.stringify(text)} })`);
  await waitFor("editor.blocks?.length === 2");
  await page(`editor.focus(); editor.editor.jumpTo(18); editor.handle("A")`);
  // An edit the browser would not let us cancel, inside the block the caret
  // is not in: that block's node is reused across draws, so it must be dropped.
  await page(`const first = editor.code.querySelector(".md-rendered");
    const walker = document.createTreeWalker(first, NodeFilter.SHOW_TEXT);
    walker.nextNode().data = "AUTOCORRECTED ";
    editor.view.dispatchEvent(new InputEvent("input", { inputType: "insertReplacementText" }))`);
  assert.equal(await page("editor.code.textContent.includes('AUTOCORRECTED')"), false);
  // IME composition with the native selection inside that block.
  await page(`const sel = getSelection(); sel.removeAllRanges();
    const range = document.createRange(); range.setStart(editor.code.querySelector(".md-rendered").firstChild, 0);
    range.collapse(true); sel.addRange(range)`);
  await command("Input.imeSetComposition", { text: "漢", selectionStart: 1, selectionEnd: 1 });
  await command("Input.insertText", { text: "漢字" });
  await waitFor("!editor.composing");
  assert.equal(await page("editor.text()"), "First paragraph.\n\nSecond paragraph.漢字\n");
  assert.equal(await page("editor.code.textContent.startsWith('First paragraph.')"), true, await page("editor.code.textContent"));
});

test("an IME commit with the native selection at the view's end lands once, and the next key shows", async () => {
  for (const markdown of [false, true]) {
    await page(`mount({ markdown: ${markdown}, text: "First.\\n\\nSecond.\\n" })`);
    if (markdown) await waitFor("editor.blocks?.length === 2");
    await page(`editor.focus(); editor.handle("A");
      getSelection().collapse(editor.view, editor.view.childNodes.length)`);
    await command("Input.imeSetComposition", { text: "漢", selectionStart: 1, selectionEnd: 1 });
    await command("Input.insertText", { text: "漢字" });
    await delay(100);
    assert.equal(await page("editor.text()"), "First.漢字\n\nSecond.\n", `markdown: ${markdown}`);
    await page(`editor.handle("x")`);
    assert.equal(await page("editor.text()"), "First.漢字x\n\nSecond.\n");
    assert.equal(await page("editor.code.textContent.startsWith('First.漢字x')"), true, await page("editor.code.textContent"));
    assert.equal(await page("editor.code.textContent.split('漢').length"), 2, "one 漢 drawn");
  }
});

test("a page with an HTML block and no fence never fetches colour rules", async () => {
  await page(`window.asked = []; const real = window.realFetch = window.fetch;
    window.fetch = (url, ...rest) => { window.asked.push(String(url)); return real(url, ...rest); };
    mount({ markdown: true, text: "# Title\\n\\n<div>only html</div>\\n" })`);
  await waitFor("editor.blocks?.length === 2");
  await page("window.fetch = window.realFetch");
  assert.deepEqual(await page("window.asked.filter((url) => url.includes('/highlight/'))"), []);
});

test("an IME commit refused in normal mode leaves no preedit on screen", async () => {
  for (const markdown of [false, true]) {
    await page(`mount({ markdown: ${markdown}, text: "First.\\n\\nSecond.\\n" })`);
    if (markdown) await waitFor("editor.blocks?.length === 2");
    await page(`editor.focus(); getSelection().collapse(editor.view, editor.view.childNodes.length)`);
    await command("Input.imeSetComposition", { text: "漢", selectionStart: 1, selectionEnd: 1 });
    await command("Input.insertText", { text: "漢字" });
    await delay(100);
    assert.equal(await page("editor.text()"), "First.\n\nSecond.\n");
    assert.equal(await page("editor.code.textContent.includes('漢')"), false, await page("editor.code.textContent"));
  }
});

test("a cancelled IME preedit doesn't hide the next key", async () => {
  for (const markdown of [false, true]) {
    await page(`mount({ markdown: ${markdown}, text: "First.\\n\\nSecond.\\n" })`);
    if (markdown) await waitFor("editor.blocks?.length === 2");
    await page(`editor.focus(); editor.handle("A");
      getSelection().collapse(editor.view, editor.view.childNodes.length)`);
    await command("Input.imeSetComposition", { text: "漢", selectionStart: 1, selectionEnd: 1 });
    await command("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    // A lone Shift first: it draws nothing itself, so only the recovery can
    // clear the cancelled preedit.
    await key("Shift", "ShiftLeft", 16, "");
    assert.equal(await page("editor.code.textContent.includes('漢')"), false, "cleared by Shift");
    await key("x", "KeyX", 88, "x");
    await delay(100);
    assert.equal(await page("editor.text()"), "First.x\n\nSecond.\n", `markdown: ${markdown}`);
    assert.equal(await page("editor.code.textContent.startsWith('First.x')"), true, await page("editor.code.textContent"));
    assert.equal(await page("editor.code.textContent.includes('漢')"), false);
  }
});

test("a slow parse of an earlier buffer never installs its ranges over a newer one", async () => {
  const first = "# A\n\n```rust\nfn main() { let x = 1; }\n```\n";
  const second = "# 你好世界\n\nAnother paragraph with 中文 characters here.\n";
  await page(`
    window.release = null;
    const real = window.realFetch = window.fetch;
    window.fetch = async (url, ...rest) => {
      if (String(url).endsWith("highlight/rust.json") && window.release === null) await new Promise((go) => { window.release = go; });
      return real(url, ...rest);
    };
    mount({ markdown: true, text: ${JSON.stringify(first)} });
  `);
  await waitFor("typeof window.release === 'function'");
  await page(`editor.setText(${JSON.stringify(second)})`);
  await waitFor("editor.blocks?.length === 2");
  await page("window.release(); window.release = () => {}");
  await delay(300);
  await page("window.fetch = window.realFetch");
  await page("editor.editor.jumpTo(1); editor.render()");
  assert.equal(await page("editor.code.textContent.includes('\\uFFFD')"), false);
  assert.equal(await page("editor.code.querySelector(\"[class^='hl-']\")"), null);
  assert.equal(await page("editor.code.querySelector('pre.md-code')"), null);
});

test("a dotted scope paints with both classes, and the caret draws once at every offset of a raw fence", async () => {
  const source = "```python\nx = 'a\\n'\n\nif x:\n    pass\n```\n";
  await page(`mount({ markdown: true, text: ${JSON.stringify(source)} })`);
  await waitFor("editor.code.querySelector('.hl-string-escape') !== null");
  assert.equal(await page("editor.code.querySelector('.hl-string-escape').className"), "hl-string hl-string-escape");
  const length = new TextEncoder().encode(source).length;
  const bad = await page(`(() => {
    const bad = [];
    const bytes = new TextEncoder().encode(editor.text());
    for (let at = 0; at < ${length}; at++) {
      if ((bytes[at] & 0xc0) === 0x80) continue;
      editor.editor.jumpTo(at);
      editor.render();
      const carets = editor.code.querySelectorAll(".vici-cursor").length;
      // On a newline or at EOF the caret draws a placeholder space; drop it.
      const clone = editor.code.cloneNode(true);
      const caret = clone.querySelector(".vici-cursor");
      if (caret && caret.textContent === " " && (at >= bytes.length || bytes[at] === 10)) caret.textContent = "";
      const text = clone.textContent;
      // And it draws where the cursor is (normal mode clamps a jump onto a
      // line's end back to its last character): the drawn text before it is
      // exactly the buffer's bytes before the cursor (Astra review).
      const before = document.createRange();
      before.setStart(editor.code, 0);
      before.setEndBefore(editor.code.querySelector(".vici-cursor"));
      const placed = new TextEncoder().encode(before.toString()).length;
      if (carets !== 1 || placed !== editor.editor.cursor || !text.startsWith(editor.text().replace(/\\n$/, ""))) bad.push([at, carets, placed, text]);
    }
    return bad;
  })()`);
  assert.deepEqual(bad, []);
});

test("native IME commits literal less-than characters as text", async () => {
  const text = "a<b <Esc> 😀";
  await page("editor.focus()");
  await key("A", "KeyA", 65, "A");
  await page("getSelection().collapseToStart()");
  await preedit(text);
  await assertState("editor", "insert", initial);

  await command("Input.insertText", { text });
  await assertState("editor", "insert", `alpha bravo${text}\ncharlie delta`);
});

for (const [mode, startKey, startCode, virtualKey, expected] of [
  ["insert", "A", "KeyA", 65, "alpha bravo漢<b\ncharlie delta"],
  ["replace", "R", "KeyR", 82, "漢<bha bravo\ncharlie delta"],
]) {
  test(`standalone native insertText commits once in ${mode} mode`, async () => {
    await page("editor.focus()");
    await key(startKey, startCode, virtualKey, startKey);
    await assertState("editor", mode, initial);
    await page(`getSelection().collapseToStart();
      window.inputEvents = [];
      for (const type of ["keydown", "compositionstart", "beforeinput", "input"]) {
        editor.view.addEventListener(type, (event) => inputEvents.push([
          type, event.inputType, event.defaultPrevented,
        ]));
      }`);
    await command("Input.insertText", { text: "漢<b" });

    assert.deepEqual(await page("inputEvents"), [["beforeinput", "insertText", true]]);
    await assertState("editor", mode, expected);
    assert.match(await page("editor.code.textContent"), /漢<b/);
  });
}

test("a default editor lets a host blur it", async () => {
  await page('editor.focus(); editor.handle("i"); editor.view.blur()');
  await delay(40);
  await assertState("BODY", "insert", initial);
});

test("the opted-in extension blur is restored as Escape", async () => {
  await page('mount({ extensionEscapeFallback: true }); editor.focus(); editor.handle("i"); editor.view.blur()');
  await waitFor('state().mode === "normal"');
  await assertState("editor", "normal", initial);
});

for (const name of ["language", "markdown"]) {
  test(`the shipped ${name} page restores extension blur as Escape`, async () => {
    const url = new URL(`../../languages/web/${name}.html`, import.meta.url);
    if (name === "language") {
      const index = new URL("../../languages/web/data/languages.json", import.meta.url);
      const languages = JSON.parse(await readFile(index, "utf8"));
      const entry = languages.find(({ divergences }) => divergences > 0);
      assert.ok(entry, "the generated data contains a discrepancy to open");
      url.searchParams.set("lang", entry.name);
    }
    await command("Page.navigate", { url: url.href });
    await waitFor(`location.pathname === ${JSON.stringify(url.pathname)} &&
      document.activeElement.matches("#editor .vici-view[contenteditable=true]")`);
    const mode = 'document.querySelector("#editor .vici-mode").textContent';
    await key("i", "KeyI", 73, "i");
    assert.equal(await page(mode), "-- INSERT --");

    await page("document.activeElement.blur()");
    await waitFor(`${mode} === ""`);
    assert.equal(await page('document.activeElement.matches("#editor .vici-view")'), true);
  });
}

for (const type of ["cut", "drop"]) {
  test(`the mounted editable view cancels ${type}`, async () => {
    await page("editor.focus()");
    await key("i", "KeyI", 73, "i");
    assert.equal(await page(`(() => {
      const type = ${JSON.stringify(type)};
      const data = new DataTransfer();
      data.setData("text/plain", "browser edit");
      const event = type === "drop"
        ? new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data })
        : new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: data });
      editor.view.dispatchEvent(event);
      return event.defaultPrevented;
    })()`), true);
    await assertState("editor", "insert", initial);
  });
}

test("paste in insert mode inserts normalised multiline text without auto-indent, as one undoable edit replayed by dot", async () => {
  await page(`window.changes = [];
    mount({ text: "  # keep\\n", indent: 4, lineComment: "#", onChange: (t) => window.changes.push(t) });
    editor.focus()`);
  await key("A", "KeyA", 65, "A");
  const pasted = " {\r\n# note\r\n<Esc>line\rnext";
  const expectedLine = "  # keep {\n# note\n<Esc>line\nnext\n";
  assert.equal(await page(`(() => {
    window.browserInputs = 0;
    editor.view.addEventListener("input", () => window.browserInputs++);
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(pasted)});
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    editor.view.dispatchEvent(event);
    return event.defaultPrevented;
  })()`), true);
  assert.equal(await page("window.browserInputs"), 0, "browser must never mutate the DOM on paste");
  await assertState("editor", "insert", expectedLine);
  assert.deepEqual(await page("window.changes"), [expectedLine], "paste fires onChange once");

  await key("Escape", "Escape", 27);
  // Dot-repeat replays the insert session including the pasted multiline text without auto-indent.
  await key("G", "KeyG", 71, "G", 8);
  await key(".", "Period", 190, ".");
  assert.equal(await page("editor.text()"), expectedLine + " {\n# note\n<Esc>line\nnext");

  // One u undoes the dot-repeat; one more u undoes the entire paste session.
  await key("u", "KeyU", 85, "u");
  assert.equal(await page("editor.text()"), expectedLine);
  await key("u", "KeyU", 85, "u");
  await assertState("editor", "normal", "  # keep\n");
});

test("paste in replace mode replaces on-line text, normalises CRLF without eating after newlines, undoes as one step, and replays with dot", async () => {
  await page(`mount({ text: "abcdef\\nghijkl" }); editor.focus()`);
  await key("R", "KeyR", 82, "R", 8);
  assert.equal(await page(`(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "XY\\r\\nZ");
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    editor.view.dispatchEvent(event);
    return event.defaultPrevented;
  })()`), true);
  await assertState("editor", "replace", "XY\nZdef\nghijkl");
  await key("Escape", "Escape", 27);
  await key("u", "KeyU", 85, "u");
  await assertState("editor", "normal", "abcdef\nghijkl");
  await key("r", "KeyR", 82, undefined, 2);
  await assertState("editor", "normal", "XY\nZdef\nghijkl");
  await key("j", "KeyJ", 74, "j");
  await key("0", "Digit0", 48, "0");
  await key(".", "Period", 190, ".");
  await assertState("editor", "normal", "XY\nZdef\nXY\nZjkl");
});

test("paste in normal mode inserts at cursor as one undo step without leaving normal mode", async () => {
  await page(`window.modes = [];
    mount({ text: "world" });
    editor.addHook({ onModeChange: (m, p) => window.modes.push([p, m]) });
    editor.focus()`);
  assert.equal(await page(`(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "hello\\r\\n");
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    editor.view.dispatchEvent(event);
    return event.defaultPrevented;
  })()`), true);
  await assertState("editor", "normal", "hello\nworld");
  assert.deepEqual(await page("window.modes"), [], "normal-mode paste must not trigger spurious mode transitions");
  await key("u", "KeyU", 85, "u");
  await assertState("editor", "normal", "world");
});

test("pasting an empty or image-only clipboard does nothing while text/plain still pastes", async () => {
  await page(`window.changes = [];
    mount({ text: "hello", onChange: (t) => window.changes.push(t) });
    editor.focus()`);
  await key("i", "KeyI", 73, "i");
  const prevented = await page(`(() => {
    const empty = new DataTransfer();
    const e1 = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: empty });
    editor.view.dispatchEvent(e1);
    const imgData = new DataTransfer();
    imgData.items.add(new File([new Uint8Array([137, 80, 78, 71])], "a.png", { type: "image/png" }));
    const e2 = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: imgData });
    editor.view.dispatchEvent(e2);
    return [e1.defaultPrevented, e2.defaultPrevented];
  })()`);
  assert.deepEqual(prevented, [true, true]);
  await assertState("editor", "insert", "hello");
  assert.deepEqual(await page("window.changes"), []);

  // Discriminating check: a real text/plain paste on the same view does insert.
  await page(`(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "ok ");
    editor.view.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  })()`);
  await assertState("editor", "insert", "ok hello");
  assert.deepEqual(await page("window.changes"), ["ok hello"]);
});

test("Ctrl+V is left to the browser when vici has no binding for <C-v> in the current mode, and claimed when bound", async () => {
  await page(`editor.focus();
    window.keydowns = [];
    editor.view.addEventListener("keydown", (e) => window.keydowns.push([e.key, e.ctrlKey, e.defaultPrevented]))`);
  // Unbound in normal mode and insert mode: browser may fire paste.
  await key("v", "KeyV", 86, undefined, 2);
  await key("i", "KeyI", 73, "i");
  await key("v", "KeyV", 86, undefined, 2);
  await key("Escape", "Escape", 27);
  assert.deepEqual(await page("window.keydowns.filter(([k, c]) => k === 'v' && c)"), [
    ["v", true, false],
    ["v", true, false],
  ]);

  // If vici binds <C-v> in normal mode, onKeyDown claims it there while still leaving insert mode to the browser.
  await page(`(async () => {
    const { L_NORMAL } = await import("@dbalmain/vici");
    const moveRight = editor.editor.keymap.walk(L_NORMAL, ["l"]);
    editor.editor.keymap.bind(L_NORMAL, "<C-v>", moveRight);
    window.keydowns = [];
  })()`);
  await key("v", "KeyV", 86, undefined, 2);
  await key("i", "KeyI", 73, "i");
  await key("v", "KeyV", 86, undefined, 2);
  assert.deepEqual(await page("window.keydowns.filter(([k, c]) => k === 'v' && c)"), [
    ["v", true, true],
    ["v", true, false],
  ]);
});

/** Dispatch a paste event holding `text`, as a browser menu's Paste does. */
async function paste(text) {
  await page(`(() => {
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(text)});
    editor.view.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  })()`);
}

/** Press Ctrl+V with the editing command Chromium binds to it, so it pastes the real clipboard. */
async function ctrlV() {
  const event = { key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: 2 };
  await command("Input.dispatchKeyEvent", { ...event, type: "keyDown", commands: ["paste"] });
  await command("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
}

test("Ctrl+V pastes the real clipboard in insert, replace and normal mode, and nothing in visual mode, on the ex line or mid-command", async () => {
  await page(`(() => {
    const area = document.createElement("textarea");
    area.value = "X\\n  Y";
    document.body.append(area);
    area.select();
  })()`.replaceAll("\\", "\\"));
  const copy = { key: "c", code: "KeyC", windowsVirtualKeyCode: 67, modifiers: 2 };
  await command("Input.dispatchKeyEvent", { ...copy, type: "keyDown", commands: ["copy"] });
  await command("Input.dispatchKeyEvent", { ...copy, type: "keyUp" });

  for (const [keys, mode, expected] of [
    [["i"], "insert", "X\n  Yabcd"],
    [["R"], "replace", "X\n  Y"],
    [[], "normal", "X\n  Yabcd"],
    [["v"], "visual", "abcd"],
    [[":"], "normal", "abcd"],
    [["\\"], "normal", "abcd"],
    [["/", "b"], "normal", "abcd"],
    [["d"], "normal", "abcd"],
  ]) {
    await page(`mount({ text: "abcd" }); editor.focus(); for (const k of ${JSON.stringify(keys)}) editor.handle(k)`);
    await ctrlV();
    assert.deepEqual([await page("editor.mode"), await page("editor.text()")], [mode, expected], `after ${keys.join("")}`);
    assert.equal(await page("editor.code.textContent.includes('X')"), expected !== "abcd", "the view shows the buffer");
  }
});

/** What the system clipboard holds, read by pasting it into a textarea. */
async function clipboardText() {
  await page(`window.area = document.createElement("textarea"); document.body.append(area); area.focus()`);
  await ctrlV();
  const text = await page("area.value");
  await page("area.remove(); editor.focus()");
  return text;
}

async function typeKeys(text) {
  for (const k of text) {
    const code = k === "$" ? "Digit4" : `Key${k.toUpperCase()}`;
    await key(k, code, k === "$" ? 52 : k.toUpperCase().charCodeAt(0), k, /[A-Z$]/.test(k) ? 8 : 0);
  }
}

const YANKS = [
  ["yy", "one two\n"],
  ["yiw", "one"],
  ["y$", "one two"],
  ["vly", "on"],
  ["jVy", "three\n"],
  ["yydd", "one two\n"],
];

test("a yank reaches the system clipboard and a delete doesn't", async () => {
  for (const [keys, expected] of YANKS) {
    await page(`mount({ text: "one two\\nthree" }); editor.focus()`);
    await typeKeys(keys);
    assert.equal(await clipboardText(), expected, keys);
  }
  await typeKeys("dw");
  assert.equal(await clipboardText(), "one two\n", "a delete leaves the clipboard");
  // Deleting the only, empty line fills the register too, and is no yank.
  await page(`mount({ text: "" }); editor.focus()`);
  await typeKeys("dd");
  assert.equal(await clipboardText(), "one two\n", "dd on nothing");
  await page(`mount({ text: "other", yankToClipboard: false }); editor.focus()`);
  await typeKeys("yy");
  assert.equal(await clipboardText(), "one two\n", "the option is off");
});

test("a yank falls back to navigator.clipboard where the copy command is refused", async () => {
  await page(`mount({ text: "one two" }); editor.focus(); window.copied = [];
    document.execCommand = () => false;
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: (text) => { copied.push(text); return Promise.reject(new Error("refused")); } },
      configurable: true,
    })`);
  try {
    await typeKeys("yw");
    assert.deepEqual(await page("copied"), ["one "]);
    assert.equal(await page("editor.editor.register.text"), "one ");
  } finally {
    await page("delete document.execCommand; delete navigator.clipboard");
  }
});

test("Ctrl+C copies the visual selection or the mouse's, and stays in the mode", async () => {
  const ctrlC = async () => {
    const event = { key: "c", code: "KeyC", windowsVirtualKeyCode: 67, modifiers: 2 };
    await command("Input.dispatchKeyEvent", { ...event, type: "keyDown", commands: ["copy"] });
    await command("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  };
  for (const [keys, mode, expected] of [
    ["vl", "visual", "on"],
    ["jV", "visual-line", "three\n"],
  ]) {
    await page(`mount({ text: "one two\\nthree" }); editor.focus()`);
    await typeKeys(keys);
    await ctrlC();
    assert.equal(await page("editor.mode"), mode);
    assert.equal(await clipboardText(), expected, keys);
  }
  await page(`mount({ text: "one two\\nthree" }); editor.focus();
    getSelection().selectAllChildren(editor.code)`);
  await ctrlC();
  assert.equal(await clipboardText(), "one two\nthree");
  assert.equal(await page("editor.mode"), "normal");
});

test("a menu paste mid-command is ignored rather than landing under the pending keys", async () => {
  for (const keys of [["\\"], ["/", "b"], ["d"]]) {
    await page(`mount({ text: "abcd" }); editor.focus(); for (const k of ${JSON.stringify(keys)}) editor.handle(k)`);
    await paste("X");
    assert.equal(await page("editor.text()"), "abcd", keys.join(""));
  }
});

test("Ctrl+V during a half-typed command leaves the command alone", async () => {
  await page(`(() => {
    const area = document.createElement("textarea");
    area.value = "NO";
    document.body.append(area);
    area.select();
  })()`);
  const copy = { key: "c", code: "KeyC", windowsVirtualKeyCode: 67, modifiers: 2 };
  await command("Input.dispatchKeyEvent", { ...copy, type: "keyDown", commands: ["copy"] });
  await command("Input.dispatchKeyEvent", { ...copy, type: "keyUp" });

  const cases = [
    { keys: ["d"], pending: ["d"], leader: false },
    { keys: ["\\"], pending: ["\\"], leader: true },
    { keys: ["/", "q"], pending: ["/", "q"], leader: false },
  ];
  for (const { keys, pending, leader } of cases) {
    await page(`mount({ text: "ab\\ncd" }); editor.focus(); for (const k of ${JSON.stringify(keys)}) editor.handle(k)`);
    assert.deepEqual(await page("editor.editor.pendingKeys()"), pending, `before ${keys.join("")}`);
    assert.equal(await page("editor.keysAfter().length > 0"), leader, `before ${keys.join("")}`);
    await ctrlV();
    assert.equal(await page("editor.text()"), "ab\ncd", keys.join(""));
    assert.deepEqual(await page("editor.editor.pendingKeys()"), pending, `after ${keys.join("")}`);
    assert.equal(await page("editor.keysAfter().length > 0"), leader, `after ${keys.join("")}`);
  }
});

test("normal-mode pastes follow one another: the caret is left after the text", async () => {
  await page(`mount({ text: "world" }); editor.focus(); editor.message = "old"; editor.render()`);
  await paste("a ");
  assert.equal(await page("editor.host.querySelector('.vici-message').textContent"), "", "a paste clears the status message, as a key does");
  await paste("b ");
  assert.equal(await page("editor.text()"), "a b world");
});

test("a normal-mode paste on the last character of a line inserts after it, so two pastes concatenate", async () => {
  const cases = [
    ["", ["hello", "!"], "hello!"],
    ["", ["hello\nworld", "!"], "hello\nworld!"],
    ["ab\n\ncd", ["hello", "!"], "ab\nhello!\ncd", ["j"]],
    ["world", ["XY", "Z"], "worldXYZ", ["$"]],
    ["world", ["XY"], "XYworld", []],
    ["", ["hello\n", "!"], "hello\n!"],
    ["ab\ncd", ["hello"], "abhello\ncd", ["$"]],
    ["a\u{1F600}", ["!"], "a\u{1F600}!", ["$"]],
  ];
  for (const [text, pastes, expected, keys = []] of cases) {
    await page(`mount({ text: ${JSON.stringify(text)} }); editor.focus()`);
    for (const k of keys) await page(`editor.handle(${JSON.stringify(k)})`);
    for (const chunk of pastes) await paste(chunk);
    assert.equal(await page("editor.text()"), expected, JSON.stringify({ text, keys, pastes }));
  }
});

test("a paste during an IME composition replaces the preedit, and the composition's end adds nothing", async () => {
  for (const [keys, mode, expected] of [["A", "insert", "abcX"], ["", "normal", "Xabc"]]) {
    await page(`mount({ text: "abc" }); editor.focus(); if (${JSON.stringify(keys)}) editor.handle(${JSON.stringify(keys)});
      getSelection().collapseToStart();`);
    await preedit("漢");
    assert.equal(await page("editor.composing"), true);
    await paste("X");
    assert.equal(await page("editor.code.textContent.includes('漢')"), false, `${mode}: the preedit is gone from the view`);
    await page(`editor.view.dispatchEvent(new CompositionEvent("compositionend", { data: "漢", bubbles: true }))`);
    await assertState("editor", mode, expected);
    // The next composition is a new one and does commit.
    if (mode === "insert") {
      await page("getSelection().collapseToStart()");
      await preedit("字");
      await command("Input.insertText", { text: "字" });
      await assertState("editor", mode, "abcX字");
    }
  }
});

test("a paste does not build the whole text once per pasted character", async () => {
  const calls = (length) => page(`(() => {
    mount({ text: "" });
    editor.handle("i");
    const real = editor.editor.text;
    let calls = 0;
    editor.editor.text = function () { calls += 1; return real.call(this); };
    commit("x".repeat(${length}));
    return calls;
  })()`);
  assert.equal(await calls(400), await calls(4));
});

test("an opted-in host can deliberately blur the editor", async () => {
  await page('mount({ extensionEscapeFallback: true }); editor.focus(); editor.handle("i"); editor.blur()');
  await delay(40);
  await assertState("BODY", "insert", initial);

  // The suppression is consumed by the deliberate blur.
  await page('editor.focus(); editor.view.blur()');
  await waitFor('state().mode === "normal"');
  await assertState("editor", "normal", initial);
});

test("the extension fallback leaves a same-document focus handoff alone", async () => {
  await page(`mount({ extensionEscapeFallback: true }); editor.focus(); editor.handle("i");
    editor.view.blur(); document.querySelector("#outside").focus()`);
  await delay(40);
  await assertState("outside", "insert", initial);
});

test("the extension fallback does not dispatch Escape into a detached view", async () => {
  await page(`mount({ extensionEscapeFallback: true }); editor.focus(); editor.handle("i");
    editor.view.blur(); editor.view.remove()`);
  await delay(40);
  await assertState("BODY", "insert", initial);
});

async function mountFrame() {
  await page(`window.frame = document.createElement("iframe");
    frame.src = location.href; document.body.append(frame)`);
  await waitFor('typeof frame.contentWindow.mount === "function"');
  await page(`frame.contentWindow.mount({ extensionEscapeFallback: true });
    frame.contentWindow.editor.focus(); frame.contentWindow.editor.handle("i")`);
}

for (const method of ["focus", "click"]) {
  test(`the extension fallback respects a parent document's ${method} handoff`, async () => {
    await mountFrame();
    await assertState("editor", "insert", initial, "frame.contentWindow.state()");

    if (method === "focus") {
      await page('document.querySelector("#outside").focus()');
    } else {
      await click("#outside");
    }

    await delay(40);
    assert.equal(await page("document.activeElement.id"), "outside");
    assert.equal(await page("frame.contentDocument.hasFocus()"), false);
    await assertState("BODY", "insert", initial, "frame.contentWindow.state()");
  });
}

test("remounting opted-in editors shares one document pointer listener", async () => {
  const listenerCount = "getEventListeners(document).pointerdown?.length ?? 0";
  assert.equal(await page(listenerCount), 0, "default editor");
  const counts = [];
  for (let mountIndex = 0; mountIndex < 4; mountIndex += 1) {
    await page(`mount({ extensionEscapeFallback: true, markdown: ${mountIndex % 2 === 1} });
      editor.focus(); editor.handle("i")`);
    await assertState("editor", "insert", initial);
    counts.push(await page(listenerCount));
  }
  assert.deepEqual(counts, [1, 1, 1, 1]);

  await click("#outside-text");
  await delay(40);
  await assertState("BODY", "insert", initial);
});

// -- opt-in host highlighting, diagnostics, completion popup, and LSP --

test("VimEditor host highlight hook paints external spans, shifts across edits, and drops stale async results", async () => {
  const source = "def f = 'a\\n'\n";
  await page(`(async () => {
    window.resolvers = [];
    mount({
      text: ${JSON.stringify(source)},
      highlight: (text) => new Promise((resolve) => window.resolvers.push({ text, resolve })),
    });
  })()`);
  await waitFor("window.resolvers.length === 1");
  // Resolve initial spans (keyword "def", string.escape "\\n")
  await page(`window.resolvers[0].resolve([
    { start: 0, end: 3, scope: "keyword" },
    { start: 10, end: 12, scope: "string.escape" },
  ])`);
  await waitFor("editor.code.querySelector('.hl-keyword') !== null");
  assert.deepEqual(
    await page(`[...editor.code.querySelectorAll("[class^='hl-']")].map((el) => [el.className, el.textContent])`),
    [
      ["hl-keyword", "def"],
      ["hl-string hl-string-escape", "\\n"],
    ],
  );

  // Trigger an edit while a second highlight request is in flight, then edit again:
  // the older async response must be ignored.
  await page(`editor.focus(); editor.handle("i"); editor.handle(" "); editor.handle("<Esc>")`);
  await waitFor("window.resolvers.length === 2");
  // Before the second highlight resolves, existing spans shifted right by 1 byte.
  assert.equal(await page("editor.code.querySelector('.hl-keyword').textContent"), "def");

  await page(`editor.handle("i"); editor.handle("x"); editor.handle("<Esc>")`);
  await waitFor("window.resolvers.length === 3");
  // Resolve stale #2 with bogus scope -- must NOT apply.
  await page(`window.resolvers[1].resolve([{ start: 0, end: 1, scope: "error" }])`);
  await delay(20);
  assert.equal(await page("editor.code.querySelector('.hl-error')"), null);
  // Resolve current #3 with a NEW scope: the shifted keyword span already
  // reads "def" before this resolves, so asserting .hl-keyword here would
  // pass even if the resolution were ignored (review Finding 4.1.3).
  assert.equal(await page("editor.code.querySelector('.hl-function')"), null);
  await page(`window.resolvers[2].resolve([{ start: 2, end: 5, scope: "function" }])`);
  await waitFor("editor.code.querySelector('.hl-function')?.textContent === 'def'");
  assert.equal(await page("editor.code.querySelector('.hl-keyword')"), null);
});

test("a stale highlight result for the same text loses to a newer one (Finding 4.1.3)", async () => {
  // The generation guard, isolated: type "x", delete it back to the
  // original text, type and delete again. The first "hi" result and the
  // latest "hi" result are for identical text, so only the generation
  // check can reject the stale one.
  await page(`window.resolvers = [];
    mount({ text: "hi", highlight: (text) => new Promise((resolve) => window.resolvers.push({ text, resolve })) })`);
  await waitFor("window.resolvers.length === 1");
  await page("window.resolvers[0].resolve([])");
  await delay(20);
  await page('editor.handle("A"); editor.handle("x"); editor.handle("<BS>"); editor.handle("x"); editor.handle("<BS>")');
  await waitFor("window.resolvers.length === 5 && window.resolvers[4].text === 'hi'");
  await page('window.resolvers[2].resolve([{ start: 0, end: 2, scope: "keyword" }])');
  await delay(20);
  assert.equal(await page("editor.code.querySelector('.hl-keyword')"), null);
  await page('window.resolvers[4].resolve([{ start: 0, end: 2, scope: "function" }])');
  await waitFor("editor.code.querySelector('.hl-function')?.textContent === 'hi'");
});

test("diagnostics render wavy underlines composed with highlights and show a cursor-line message bar", async () => {
  const source = "def ok = 200\nbad line\nthird";
  await page(`(async () => {
    const { attachDiagnostics } = window.modules.index;
    mount({ text: ${JSON.stringify(source)} });
    editor.setSpans([
      { start: 0, end: 3, scope: "keyword" },
      { start: 13, end: 16, scope: "function" },
    ]);
    window.diag = attachDiagnostics(editor);
    window.diag.setDiagnostics([
      {
        range: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } },
        severity: 1,
        message: "Unknown verb 'bad'",
      },
      {
        range: { start: { line: 1, character: 4 }, end: { line: 1, character: 8 } },
        severity: 2,
        message: "Minor style warning",
      },
    ]);
  })()`);

  // Line 0 has no diagnostic -> bar hidden, underline exists on line 1 composed with highlight class.
  assert.equal(await page("diag.barEl.hidden"), true);
  assert.equal(await page("editor.code.querySelector('.hl-function.vici-diag-error')?.textContent"), "bad");
  assert.equal(await page("editor.code.querySelector('.vici-diag-warning')?.textContent"), "line");
  // Code textContent is unpolluted by the diagnostic bar.
  assert.equal(await page("editor.code.textContent"), source);

  // Move to line 1 -> diagnostic bar shows highest severity (error) + count of additional diagnostics.
  await page('editor.handle("j")');
  assert.equal(await page("diag.barEl.hidden"), false);
  assert.match(await page("diag.barEl.className"), /vici-diag-error-bar/);
  assert.equal(await page("diag.barEl.querySelector('.vici-diag-text').textContent"), "Unknown verb 'bad' (+1 more)");

  // Move to line 2 -> diagnostic bar hides again.
  await page('editor.handle("j")');
  assert.equal(await page("diag.barEl.hidden"), true);
});

test("completion popup triggers on typing and vi keys, accepts with Enter/Tab preserving undo, and dismisses with Esc", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "" });
    const items = [
      { label: "status", kind: 5, detail: "HTTP code" },
      { label: "service", kind: 5, detail: "service name" },
      { label: "count", kind: 14, detail: "aggregate" },
    ];
    const statusVals = [
      { label: "200", kind: 12 },
      { label: "500", kind: 12 },
    ];
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      triggerCharacters: [":"],
      complete: ({ text, cursor }) => {
        const before = text.slice(0, cursor);
        if (before.endsWith("status:")) return statusVals;
        return items;
      },
    });
    editor.focus();
  })()`);

  // Type "s" in insert mode -> popup opens with "status" and "service" (filtered by prefix).
  await key("i", "KeyI", 73, "i");
  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  assert.deepEqual(await page("comp.items.map((x) => x.label)"), ["status", "service"]);
  // Auto-opened popups select nothing (completeopt=noselect, Finding 3.3).
  assert.equal(await page("comp.selectedIndex"), -1);

  // Ctrl-N selects the first item, again moves to "service", Ctrl-P back to "status".
  await page('editor.handle("<C-n>")');
  assert.equal(await page("comp.selectedIndex"), 0);
  await page('editor.handle("<C-n>")');
  assert.equal(await page("comp.selectedIndex"), 1);
  assert.equal(await page('comp.popupEl.querySelector("[aria-selected=true] .vici-completion-label").textContent'), "service");
  await page('editor.handle("<C-p>")');
  assert.equal(await page("comp.selectedIndex"), 0);

  // Enter accepts "status" and closes popup while staying in insert mode.
  await key("Enter", "Enter", 13, "\r");
  assert.equal(await page("comp.isOpen"), false);
  await assertState("editor", "insert", "status");

  // Trigger character ":" pops up status codes; Tab accepts the second item after two Ctrl-N.
  await key(":", "Semicolon", 186, ":", 8);
  await waitFor("comp.isOpen && comp.items[0]?.label === '200'");
  await page('editor.handle("<C-n>")');
  await page('editor.handle("<C-n>")');
  await key("Tab", "Tab", 9);
  assert.equal(await page("comp.isOpen"), false);
  await assertState("editor", "insert", "status:500");

  // Esc while the popup is open dismisses it and leaves insert mode, as in Vim.
  await key(" ", "Space", 32, " ");
  await page('editor.handle("<C-p>")');
  await waitFor("comp.isOpen");
  assert.equal(await page("comp.selectedIndex"), 2, "Ctrl-P selects last item");
  await key("Escape", "Escape", 27);
  assert.equal(await page("comp.isOpen"), false);
  await assertState("editor", "normal", "status:500 ");

  // Undo reverts the entire insert session including accepted completions.
  await key("u", "KeyU", 85, "u");
  await assertState("editor", "normal", "");

  // Tab after whitespace inserts a literal tab rather than opening completion; Tab after a word opens completion.
  await key("i", "KeyI", 73, "i");
  await key("Tab", "Tab", 9);
  assert.equal(await page("comp.isOpen"), false);
  await assertState("editor", "insert", "\t");
  await key("c", "KeyC", 67, "c");
  await waitFor("comp.isOpen");
  await page('editor.handle("<C-e>")'); // dismiss, staying in insert mode
  assert.equal(await page("comp.isOpen"), false);
  await assertState("editor", "insert", "\tc");
  await key("Tab", "Tab", 9); // re-trigger on non-whitespace
  await waitFor("comp.isOpen");
  // Clicking an item accepts without blurring the editor.
  await click(".vici-completion-item");
  assert.equal(await page("comp.isOpen"), false);
  await assertState("editor", "insert", "\tcount");
});

test("LspClient + attachLsp drive a real browser Web Worker for semantic tokens, diagnostics, and completions", async () => {
  const workerSrc = await readFile(new URL("../../languages/web/js/lsp-demo-worker.js", import.meta.url), "utf8");
  // Strip `export ` so the worker runs as a classic Blob Worker even from a file:// page.
  const classicWorkerSrc = workerSrc.replace(/^export\s+/gm, "");
  await page(`(async () => {
    const { LspClient } = window.modules.index;
    const { attachLsp } = window.modules.index;
    mount({ text: 'def q = status:500 # TODO\\n' });
    const blob = new Blob([${JSON.stringify(classicWorkerSrc)}], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    window.worker = new Worker(url);
    window.client = new LspClient(window.worker);
    window.lsp = await attachLsp(editor, window.client, {
      uri: "file:///worker-test.kk",
      languageId: "demo-lsp",
      debounceMs: 0,
      tokenDebounceMs: 0,
    });
    editor.focus();
  })()`);
  await waitFor("window.client?.initialized === true && editor.code.querySelector('.hl-keyword') !== null");

  // Semantic tokens came from the real Web Worker thread.
  assert.equal(await page("editor.code.querySelector('.hl-keyword').textContent"), "def");
  assert.equal(await page("editor.code.querySelector('.hl-number').textContent"), "500");
  // Diagnostics published by the worker on didOpen.
  await waitFor("editor.code.querySelector('.vici-diag-warning')?.textContent === 'TODO'");
  assert.equal(await page("lsp.diagnostics.barEl.hidden"), false);
  assert.match(await page("lsp.diagnostics.barEl.textContent"), /Unresolved TODO/);

  // Completions from the worker on typing "st".
  await page('editor.handle("o")');
  await key("s", "KeyS", 83, "s");
  await key("t", "KeyT", 84, "t");
  await waitFor("lsp.completion.isOpen && lsp.completion.items[0]?.label === 'status'");
  await page('editor.handle("<C-n>")');
  await key("Enter", "Enter", 13, "\r");
  assert.match(await page("editor.text()"), /\nstatus/);

  await page("lsp.destroy(); client.dispose(); worker.terminate()");
});

test("LspClient drives the demo server in a real module Web Worker (Finding 4.1.2)", async () => {
  // Exercise the unmodified ES-module worker source directly as a Blob-URL
  // `{ type: "module" }` Worker (the shipped page over HTTP is also covered
  // below via loopback HTTP).
  await page(`(async () => {
    const { LspClient } = window.modules.index;
    const { attachLsp } = window.modules.index;
    mount({ text: 'def q = status:500 # TODO\\n' });
    const src = await (await fetch("../../../languages/web/js/lsp-demo-worker.js")).text();
    const blob = new Blob([src], { type: "text/javascript" });
    window.worker = new Worker(URL.createObjectURL(blob), { type: "module" });
    window.client = new LspClient(window.worker);
    window.lsp = await attachLsp(editor, window.client, {
      uri: "file:///module-worker.kk",
      languageId: "demo-lsp",
      debounceMs: 0,
      tokenDebounceMs: 0,
    });
    editor.focus();
  })()`);
  await waitFor("window.client?.initialized === true && editor.code.querySelector('.hl-keyword') !== null");
  assert.equal(await page("editor.code.querySelector('.hl-keyword').textContent"), "def");
  assert.equal(await page("editor.code.querySelector('.hl-number').textContent"), "500");
  await waitFor("editor.code.querySelector('.vici-diag-warning')?.textContent === 'TODO'");
  await page("lsp.destroy(); client.dispose(); worker.terminate()");
});

test("the editor demo switches from vi to Plain and back with the same text and caret", async () => {
  const srv = await startWebServer();
  try {
    const indexUrl = `${srv.baseUrl}/languages/web/index.html`;
    await command("Page.navigate", { url: indexUrl });
    await waitFor(`location.href === ${JSON.stringify(indexUrl)} && document.readyState === 'complete' &&
      document.querySelector('a[href="editor.html"]') !== null`);
    await click('a[href="editor.html"]');
    const editorUrl = `${srv.baseUrl}/languages/web/editor.html`;
    await waitFor(`location.href === ${JSON.stringify(editorUrl)} && document.querySelector('.vici-cursor') !== null`);
    const code = "document.querySelector('.vici-code').textContent";
    const mode = "document.querySelector('.vici-mode').textContent";
    const ex = "document.querySelector('.vici-ex').textContent";
    const settings = "document.querySelector('#input-style')";
    const original = await page(code);
    assert.ok(original.length > 2);
    assert.equal(await page(`${settings}.value`), "vi");
    await page("document.querySelector('.vici-view').focus()");
    await key(":", "Semicolon", 186, ":", SHIFT);
    assert.equal(await page(ex), ":");
    await key("Escape", "Escape", 27);
    await key("\\", "Backslash", 220, "\\");
    await key("F", "KeyF", 70, "F", SHIFT);
    assert.equal(await page("document.querySelector('.vici-message').textContent"), "no formatter attached");
    await key("l", "KeyL", 76, "l");
    await key("i", "KeyI", 73, "i");
    assert.equal(await page(mode), "-- INSERT --");
    await key("Q", "KeyQ", 81, "Q", SHIFT);
    await key("Escape", "Escape", 27);
    const viText = original.slice(0, 1) + "Q" + original.slice(1);
    assert.equal(await page(code), viText);

    await page(`${settings}.focus()`);
    await key("ArrowDown", "ArrowDown", 40);
    assert.equal(await page(`${settings}.value`), "plain");
    assert.equal(await page("document.querySelector('#vi-keys').hidden"), true);
    assert.equal(await page("document.activeElement.id"), "input-style");
    await key("Tab", "Tab", 9);
    assert.equal(await page("document.activeElement.className"), "vici-view");
    await key("z", "KeyZ", 90, undefined, CTRL);
    assert.equal(await page(code), viText);
    await key(":", "Semicolon", 186, ":", SHIFT);
    const plainText = viText.slice(0, 1) + ":" + viText.slice(1);
    assert.deepEqual(await page(`[${code}, ${mode}, ${ex}]`), [plainText, "", ""]);
    await key("ArrowRight", "ArrowRight", 39, undefined, SHIFT);
    assert.equal(await page("document.querySelector('.vici-selection').textContent"), "Q");
    await page("document.documentElement.dataset.theme = 'dark'");
    assert.equal(await page("getComputedStyle(document.querySelector('.vici-selection')).backgroundColor"), "rgb(29, 50, 38)");

    await page(`${settings}.focus()`);
    await key("ArrowUp", "ArrowUp", 38);
    assert.equal(await page(`${settings}.value`), "vi");
    assert.equal(await page("document.querySelector('#vi-keys').hidden"), false);
    assert.equal(await page("document.querySelector('.vici-selection')"), null);
    await key("Tab", "Tab", 9);
    await key("u", "KeyU", 85, "u");
    assert.equal(await page(code), plainText);
    const caret = "document.querySelector('.vici-cursor').textContent";
    assert.equal(await page(caret), original[1]);
    await key("o", "KeyO", 79, undefined, CTRL);
    assert.equal(await page(caret), original[1], "remount placement must leave the jump list empty");
    await key("x", "KeyX", 88, "x");
    assert.equal(await page(code), original.slice(0, 1) + ":Q" + original.slice(2));
    assert.equal(await page(`performance.getEntriesByType('resource').some(({ name }) =>
      name.includes('/data/') || name.includes('/lang-js/') || name.includes('/markdown-js/'))`), false);
  } finally {
    await srv.close();
  }
});

test("Markdown refuses Plain, and no languages, before rebuilding the host", async () => {
  for (const [options, message] of [
    ["input: new window.modules.vici.Plain()", "MarkdownEditor requires vi input"],
    ["languages: undefined", "MarkdownEditor requires options.languages, a LanguageService"],
  ]) {
    assert.deepEqual(await page(`(() => {
      const view = editor.view;
      try {
        mount({ markdown: true, ${options} });
        return null;
      } catch (error) {
        return [error.name, error.message, editor.view === view && view.isConnected];
      }
    })()`), ["TypeError", message, true]);
  }
});

test("a view that keeps its DOM drops it before a composition's commit reaches a hook", async () => {
  await page(`mount(); editor.focus(); editor.handle("i");
    window.order = [];
    editor.forgetView = () => order.push("forget");
    editor.addHook({ onEdit: () => { order.push("edit"); } });`);
  await preedit("漢");
  await page("order.length = 0");
  await command("Input.insertText", { text: "x" });
  assert.deepEqual(await page("order.slice(0, 2)"), ["forget", "edit"]);
});

test("the shipped lsp.html demo runs over HTTP in a real module Web Worker without loading lang.js or blobs (Findings 4.1.1, 4.1.2)", async () => {
  // Serving the repo root over loopback HTTP exercises lsp-demo.js's real
  // `new Worker(new URL("./lsp-demo-worker.js", ...), { type: "module" })`
  // branch and lets the server log every fetch (including `.blob.json`
  // fetches that CDP Debugger.scriptParsed cannot see).
  const srv = await startWebServer();
  try {
    const lspUrl = `${srv.baseUrl}/languages/web/lsp.html`;
    await command("Page.navigate", { url: lspUrl });
    await waitFor(`location.href === ${JSON.stringify(lspUrl)} &&
      window.lspClient?.initialized === true &&
      editor.code.querySelector('.hl-keyword') !== null`);
    assert.equal(await page("location.protocol"), "http:");
    assert.equal(await page("window.lspTransportKind"), "worker", "http:// constructs the real module Worker");
    assert.ok(srv.requests.includes("/languages/web/js/lsp-demo-worker.js"), `expected worker request; saw ${JSON.stringify(srv.requests)}`);
    assert.ok((await page("performance.getEntriesByType('resource').length")) > 0);
    // Nothing from the language runtime: not its package, not the review
    // pages' adapter wrapper, not a parse table.
    const languageLoads = {
      "the lang-js package": (u) => u.startsWith("/lang-js/"),
      "the review pages' lang.js": (u) => u === "/languages/web/js/lang.js",
      "a parse table": (u) => u.includes("/data/blobs/"),
    };
    for (const [what, loaded] of Object.entries(languageLoads)) {
      assert.equal(srv.requests.some(loaded), false, `${what}: ${JSON.stringify(srv.requests)}`);
    }

    // Semantic tokens painted keyword, string, number, comment from the module Worker.
    assert.equal(await page("editor.code.querySelector('.hl-keyword').textContent"), "def");
    assert.equal(await page("editor.code.querySelector('.hl-string').textContent"), '"checkout"');
    assert.equal(await page("editor.code.querySelector('.hl-number').textContent"), "500");

    // Starter TODO diagnostic is underlined and shows in bar when cursor moves onto its line.
    assert.equal(await page("editor.code.querySelector('.vici-diag-warning')?.textContent"), "TODO");
    await page('editor.handle("G"); editor.handle("k")');
    await waitFor("!lsp.diagnostics.barEl.hidden");
    assert.match(await page("lsp.diagnostics.barEl.textContent"), /Unresolved TODO/);

    // Move to blank line 5 (0-based row 4), enter insert mode, type "st" -> "status", Tab accepts.
    await page('editor.handle("k"); editor.handle("k"); editor.handle("i")');
    await key("s", "KeyS", 83, "s");
    await key("t", "KeyT", 84, "t");
    await waitFor("lsp.completion.isOpen && lsp.completion.items[0]?.label === 'status'");
    await key("Tab", "Tab", 9);
    assert.ok((await page("editor.text()")).includes("\nstatus\n"));

    // Typing " unknown" publishes an error diagnostic over didChange -> publishDiagnostics.
    await key(" ", "Space", 32, " ");
    for (const ch of "unknown") await page(`editor.handle(${JSON.stringify(ch)})`);
    await waitFor("editor.code.querySelector('.vici-diag-error')?.textContent === 'unknown'");
    assert.match(await page("lsp.diagnostics.barEl.textContent"), /Unknown identifier 'unknown'/);

    // Control: markdown.html over the same HTTP server makes each kind of
    // request above, so none of those checks is vacuous.
    srv.requests.length = 0;
    const mdUrl = `${srv.baseUrl}/languages/web/markdown.html`;
    await command("Page.navigate", { url: mdUrl });
    await waitFor(`location.href === ${JSON.stringify(mdUrl)} && document.querySelector(".vici-code .hl-keyword") !== null`);
    for (const [what, loaded] of Object.entries(languageLoads)) {
      assert.equal(srv.requests.some(loaded), true, `${what}: ${JSON.stringify(srv.requests)}`);
    }
    assert.ok(srv.requests.includes("/lang-js/src/lang.js"), "the adapter itself, not only a module beside it");

    // Also verify the file:// MessageChannel fallback still works.
    const fileUrl = new URL("../../languages/web/lsp.html", import.meta.url);
    await command("Page.navigate", { url: fileUrl.href });
    await waitFor(`location.protocol === 'file:' &&
      window.lspClient?.initialized === true &&
      editor.code.querySelector('.hl-keyword') !== null`);
    assert.equal(await page("window.lspTransportKind"), "message-channel");
  } finally {
    await srv.close();
  }
});

test("completion textEdit replaces arbitrary prefix ranges and onChange fires once per edit in both surfaces", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    window.changes = [];
    mount({ text: "FO", onChange: (t) => window.changes.push(t) });
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{
        label: "fooBar",
        textEdit: {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } },
          newText: "fooBar",
        },
      }],
    });
    editor.focus();
  })()`);

  await page('editor.handle("A"); editor.handle("<C-n>")');
  await waitFor("comp.isOpen");
  await key("Enter", "Enter", 13, "\r");
  await assertState("editor", "insert", "fooBar");
  // Exactly one firing for the whole acceptance: asserting only the last
  // entry hid the per-keystroke intermediate firings (Finding 4.1.4).
  assert.deepEqual(await page("window.changes"), ["fooBar"]);

  // Verify MarkdownEditor fires onChange exactly once per keystroke (no double-fire).
  await page(`window.mdChanges = [];
    mount({ markdown: true, text: "hi", onChange: (t) => window.mdChanges.push(t) });
    editor.handle("A"); editor.handle("!")`);
  assert.deepEqual(await page("window.mdChanges"), ["hi!"]);
});

// -- review fixes (report-01) --

test("no-op edit commands fire neither onChange nor Markdown reparse (Finding 1.1)", async () => {
  await page(`window.changes = [];
    mount({ text: "alpha bravo", onChange: (t) => window.changes.push(t) });
    editor.handle("r"); editor.handle("a");
    editor.handle("g"); editor.handle("u"); editor.handle("w");`);
  assert.deepEqual(await page("window.changes"), []);
  assert.equal(await page("editor.text()"), "alpha bravo");
  // Positive control: a real edit still fires exactly once.
  await page('editor.handle("x")');
  assert.deepEqual(await page("window.changes"), ["lpha bravo"]);

  await page(`window.mdChanges = []; window.reparses = 0;
    mount({ markdown: true, text: "alpha bravo", onChange: (t) => window.mdChanges.push(t) })`);
  await waitFor("editor.blocks?.length >= 1");
  await page(`editor.scheduleReparse = () => { window.reparses += 1; };
    editor.handle("r"); editor.handle("a");
    editor.handle("g"); editor.handle("u"); editor.handle("w");`);
  assert.deepEqual(await page("window.mdChanges"), []);
  assert.equal(await page("window.reparses"), 0);
  await page('editor.handle("x")');
  assert.deepEqual(await page("window.mdChanges"), ["lpha bravo"]);
  assert.equal(await page("window.reparses"), 1);
});

test("commitText fires onChange once for the whole committed string (Finding 3.5)", async () => {
  await page(`window.changes = [];
    mount({ text: "", onChange: (t) => window.changes.push(t) });
    editor.handle("i"); commit("status");`);
  assert.deepEqual(await page("window.changes"), ["status"]);
});

test("an imperative setSpans is not overwritten by an in-flight highlight (Finding 2.2.2)", async () => {
  await page(`window.resolvers = [];
    mount({ text: "def foo", highlight: (text) => new Promise((resolve) => window.resolvers.push({ text, resolve })) })`);
  await waitFor("window.resolvers.length === 1");
  await page("window.resolvers[0].resolve([])");
  await delay(20);
  await page('editor.handle("x")');
  await waitFor("window.resolvers.length === 2");
  await page('editor.setSpans([{ start: 0, end: 2, scope: "function" }])');
  assert.equal(await page("editor.code.querySelector('.hl-function')?.textContent"), "ef");
  await page('window.resolvers[1].resolve([{ start: 0, end: 2, scope: "keyword" }])');
  await delay(20);
  assert.equal(await page("editor.code.querySelector('.hl-function')?.textContent"), "ef");
  assert.equal(await page("editor.code.querySelector('.hl-keyword')"), null);
});

test("a mid-surrogate zero-width diagnostic does not wipe out every decoration (Finding 2.1.2)", async () => {
  await page(`(async () => {
    const { diagnosticsToByteSpans } = window.modules.index;
    mount({ text: "a😀b" });
    editor.setSpans([{ start: 0, end: 1, scope: "keyword" }]);
    editor.setDiagnostics(diagnosticsToByteSpans(editor.text(), [{
      range: { start: { line: 0, character: 2 }, end: { line: 0, character: 2 } },
      severity: 1, message: "mid-surrogate",
    }]));
  })()`);
  assert.equal(await page("editor.code.querySelector('.hl-keyword')?.textContent"), "a");
  assert.equal(await page("editor.code.querySelector('.vici-diag-error')?.textContent"), "😀");
});

test("a zero-width diagnostic is drawn, on the character before it or as a marker on an empty line, and its own range is unchanged (B10)", async () => {
  await loadSheet();
  await page(`(async () => {
    const { attachDiagnostics } = window.modules.index;
    mount({ text: "a =\\n\\nb" });
    window.diagnostics = attachDiagnostics(editor);
  })()`);
  const drawn = () => page(`[...editor.code.querySelectorAll(".vici-diag-error")].map((el) => {
    const { width, height } = el.getBoundingClientRect();
    return [el.textContent, width > 2 && height > 2];
  })`);
  await page("diagnostics.setDiagnostics([{ start: 3, end: 3, severity: 1, message: 'expected a value' }])");
  assert.deepEqual(await drawn(), [["=", true]]);
  assert.deepEqual(await page("editor.getDiagnostics()"), [{ start: 3, end: 3, severity: 1, message: "expected a value" }]);
  assert.equal(await page("diagnostics.barEl.textContent"), "errorexpected a value");

  // The empty second line: a marker with a width and no text of its own, and
  // the caret in it, not beside it, when the cursor is there.
  await page("diagnostics.setDiagnostics([{ start: 4, end: 4, severity: 1, message: 'm' }])");
  assert.deepEqual(await drawn(), [["", true]]);
  assert.equal(await page("editor.code.textContent"), "a =\n\nb");
  const left = () => page("[editor.code.getBoundingClientRect().left, editor.cursorEl.getBoundingClientRect().left]");
  await page("editor.jumpTo(4)");
  assert.deepEqual(await drawn(), [[" ", true]]);
  assert.equal(await page("document.querySelectorAll('.vici-cursor').length"), 1);
  const [lineLeft, caretLeft] = await left();
  assert.equal(caretLeft, lineLeft, "the caret is still in the first column");
  assert.equal(await page("diagnostics.barEl.hidden"), false);

  // An empty buffer, and the empty line after a final newline.
  for (const [text, at] of [["", 0], ["ab\n", 3]]) {
    await page(`editor.setText(${JSON.stringify(text)}); diagnostics.setDiagnostics([{ start: ${at}, end: ${at}, severity: 1 }])`);
    assert.deepEqual((await drawn()).map(([, visible]) => visible), [true], JSON.stringify(text));
    assert.equal(await page("document.querySelectorAll('.vici-cursor').length"), 1);
    await page("editor.handle('G'); editor.handle('A')");
    await page(`diagnostics.setDiagnostics([{ start: ${at}, end: ${at}, severity: 1 }])`);
    assert.equal(await page("document.querySelectorAll('.vici-cursor').length"), 1);
  }
});

test("the insert-mode EOF caret is drawn outside the final decorated span (Finding 2.1.4)", async () => {
  await page(`mount({ text: 'def 日本 = "😀"' });
    const enc = new TextEncoder();
    const start = enc.encode('def 日本 = ').length;
    editor.setSpans([{ start, end: enc.encode(editor.text()).length, scope: "string" }]);
    editor.handle("A");`);
  assert.equal(await page("editor.code.querySelector('.hl-string')?.textContent"), String.fromCharCode(34) + "😀" + String.fromCharCode(34));
  assert.equal(await page("editor.cursorEl.parentElement === editor.code"), true);
});

test("an astral trigger character opens completion (Finding 2.1.3)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "" });
    window.sawTrigger = null;
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      triggerCharacters: ["😀"],
      complete: ({ triggerCharacter }) => { window.sawTrigger = triggerCharacter; return [{ label: "x" }]; },
    });
    editor.handle("i");
  })()`);
  await page('editor.handle("😀")');
  await waitFor("comp.isOpen");
  assert.equal(await page("window.sawTrigger"), "😀");
});

test("delayed publishDiagnostics for an older version are dropped (Finding 2.2.1)", async () => {
  await page(`(async () => {
    const { LspClient } = window.modules.index;
    const { attachLsp } = window.modules.index;
    mount({ text: "unknown" });
    const ch = new MessageChannel();
    window.serverPort = ch.port2;
    ch.port2.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg.method) return;
      if (msg.method === "initialize") {
        ch.port2.postMessage({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { completionProvider: { triggerCharacters: [":"] } } } });
      } else if (msg.method === "shutdown") {
        ch.port2.postMessage({ jsonrpc: "2.0", id: msg.id, result: null });
      } else if (msg.method === "textDocument/completion") {
        ch.port2.postMessage({ jsonrpc: "2.0", id: msg.id, result: { isIncomplete: false, items: [] } });
      }
    });
    ch.port2.start();
    window.client = new LspClient(ch.port1);
    window.lsp = await attachLsp(editor, window.client, {
      uri: "file:///stale.kk", languageId: "demo", semanticTokens: false, debounceMs: 0,
    });
    editor.focus();
  })()`);
  await page('editor.handle("c"); editor.handle("w"); editor.handle("o"); editor.handle("k"); editor.handle("<Esc>")');
  assert.equal(await page("editor.text()"), "ok");
  const latest = await page("client.documentVersion('file:///stale.kk')");
  assert.equal(typeof latest, "number");
  assert.ok(latest > 1);

  await page(`serverPort.postMessage({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: {
    uri: "file:///stale.kk", version: 1,
    diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } }, severity: 1, message: "Unknown 'unknown'" }],
  } })`);
  await delay(30);
  assert.deepEqual(await page("editor.getDiagnostics()"), []);
  assert.equal(await page("lsp.diagnostics.barEl.hidden"), true);

  // The current version still applies.
  await page(`serverPort.postMessage({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: {
    uri: "file:///stale.kk", version: ${latest},
    diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } }, severity: 1, message: "Bad ok" }],
  } })`);
  await waitFor("editor.getDiagnostics().length === 1");
  assert.match(await page("lsp.diagnostics.barEl.textContent"), /Bad ok/);
});

test("typing with the popup open re-filters it synchronously; stale items cannot be accepted (Finding 2.2.3)", async () => {
  const setup = `mount({ text: "" });
    window.comp = attachCompletion(editor, {
      debounceMs: 80,
      complete: () => [{ label: "status" }, { label: "service" }],
    });
    editor.focus(); editor.handle("i"); editor.handle("s");`;
  await page(`(async () => { const { attachCompletion } = window.modules.index; window.attachCompletion = attachCompletion; })()`);
  await page(setup);
  await waitFor("comp.isOpen");
  await page('editor.handle("e")');
  // Synchronously (long before the 80 ms debounce fires) only "service" matches "se".
  assert.deepEqual(await page("comp.items.map((x) => x.label)"), ["service"]);
  await page('editor.handle("<C-n>"); editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "service");

  await page(setup);
  await waitFor("comp.isOpen");
  await page('editor.handle("z")');
  assert.equal(await page("comp.isOpen"), false);
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "sz\n");
});

test("a multi-line textEdit replaces exactly its range and undoes with the insert session (Finding 2.2.4)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "foo\\nbar" });
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{
        label: "baz",
        textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 1, character: 3 } }, newText: "baz" },
      }],
    });
    editor.focus();
  })()`);
  await page('editor.handle("i"); editor.handle("<C-n>")');
  await waitFor("comp.isOpen");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "baz");
  assert.equal(await page("editor.cursor"), 3);
  await page('editor.handle("<Esc>"); editor.handle("u")');
  assert.equal(await page("editor.text()"), "foo\nbar");
});

test("a textEdit ending before the cursor leaves the text after it alone (Finding 2.2.4)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "abcdef" });
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{
        label: "XY",
        textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } }, newText: "XY" },
      }],
    });
    editor.focus();
  })()`);
  await page('editor.handle("A"); editor.handle("<C-n>")');
  await waitFor("comp.isOpen");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "XYcdef");
  assert.equal(await page("editor.cursor"), 2);
});

test("dot-repeat after a slow-path textEdit does not corrupt other lines (Finding 3.1)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "fooBAR\\nbaz" });
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{
        label: "foobar",
        textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } }, newText: "foobar" },
      }],
    });
    editor.focus(); editor.editor.jumpTo(3); editor.render();
  })()`);
  await page('editor.handle("i"); editor.handle("<C-n>")');
  await waitFor("comp.isOpen");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "foobar\nbaz");
  await page('editor.handle("<Esc>"); editor.handle("j"); editor.handle("0"); editor.handle(".")');
  // The replacement range was absolute, so no relative key replay can
  // reproduce it on another line; what must not happen is the old
  // behaviour of replaying <Right>/<BS> counts and eating into the
  // previous line. Replaying the session (entry + Esc) changes nothing.
  assert.equal(await page("editor.text()"), "foobar\nbaz");
});

test("a server advertising only semanticTokens range is never sent full (Finding 2.3.4)", async () => {
  await page(`(async () => {
    const { attachLsp } = window.modules.index;
    mount({ text: "def x" });
    window.tokenCalls = 0;
    const stubClient = {
      initialized: true,
      capabilities: {
        completionProvider: { triggerCharacters: ["."] },
        semanticTokensProvider: {
          legend: { tokenTypes: ["keyword"], tokenModifiers: [] },
          full: false, range: true,
        },
      },
      semanticTokensLegend: null,
      documentVersion: () => 1,
      didOpen() {},
      didChange() { return 2; },
      didClose() {},
      completion: async () => ({ isIncomplete: false, items: [] }),
      semanticTokensFull: async () => { window.tokenCalls += 1; return { data: [] }; },
      onDiagnostics: () => () => {},
    };
    window.lspStub = await attachLsp(editor, stubClient, { uri: "file:///range-only.kk", tokenDebounceMs: 0 });
  })()`);
  await delay(30);
  assert.equal(await page("window.tokenCalls"), 0);
  await page('editor.handle("x")');
  await delay(30);
  assert.equal(await page("window.tokenCalls"), 0);
  await page("lspStub.destroy()");
});

test("Enter inserts a newline on an auto-opened popup until the user selects (Finding 3.3)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "" });
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{ label: "status" }, { label: "service" }],
    });
    editor.focus();
  })()`);
  await page('editor.handle("i")');
  for (const ch of "status") await page(`editor.handle(${JSON.stringify(ch)})`);
  await waitFor("comp.isOpen");
  assert.equal(await page("comp.selectedIndex"), -1, "auto-opened popup selects nothing");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "status\n");
  assert.equal(await page("comp.isOpen"), false);

  // Tab still accepts the first item from the no-selection state.
  await page('for (let i = 0; i < 7; i += 1) editor.handle("<BS>"); editor.handle("s")');
  await waitFor("comp.isOpen && comp.selectedIndex === -1");
  await page('editor.handle("<Tab>")');
  assert.equal(await page("editor.text()"), "status");
});

test("dot-repeat and counts still replay a fast-path completion exactly", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "a\\nb\\nc" });
    window.comp = attachCompletion(editor, { debounceMs: 0, complete: () => [{ label: "status" }] });
    editor.focus();
  })()`);
  await page('editor.handle("A"); editor.handle(" "); editor.handle("s"); editor.handle("t")');
  await waitFor("comp.isOpen && comp.selectedIndex === -1");
  await page('editor.handle("<C-n>"); editor.handle("<CR>"); editor.handle("<Esc>")');
  assert.equal(await page("editor.text()"), "a status\nb\nc");
  await page('editor.handle("j"); editor.handle(".")');
  assert.equal(await page("editor.text()"), "a status\nb status\nc");
  await page('editor.handle("j"); editor.handle("2"); editor.handle(".")');
  assert.equal(await page("editor.text()"), "a status\nb status\nc status status");
});

// Kimi review 1, P2: undo inside an insert session commits its typing as a
// step, and redo reapplied that step without reporting it as the session's.
// "Status" keeps none of "st", so the completion must replay <BS> over the
// redone "s"; with "s" missing from the session it replaced the word without
// keys, and `.` on the next row typed only "t".
test("dot-repeat replays a completion accepted after undo and redo in insert mode", async () => {
  await page(`(async () => {
    const { index: { attachCompletion }, vici } = window.modules;
    mount({ text: "a\\nb" });
    const keymap = editor.editor.keymap;
    const undo = keymap.walk(vici.L_NORMAL, ["u"]);
    const redo = keymap.walk(vici.L_NORMAL, ["<C-r>"]);
    keymap.bind(vici.L_INSERT, "<C-z>", undo).bind(vici.L_INSERT, "<C-y>", redo);
    window.comp = attachCompletion(editor, { debounceMs: 0, complete: () => [{ label: "Status" }] });
    editor.focus();
  })()`);
  await page('for (const k of ["A", " ", "s", "<C-z>", "<C-y>", "<Right>", "t"]) editor.handle(k)');
  await waitFor("comp.isOpen && comp.selectedIndex === -1");
  await page('editor.handle("<C-n>"); editor.handle("<CR>"); editor.handle("<Esc>")');
  assert.equal(await page("editor.text()"), "a Status\nb");
  await page('editor.handle("j"); editor.handle(".")');
  assert.equal(await page("editor.text()"), "a Status\nb Status");
});

test("Tab inserts a literal tab and renders it when completion finds nothing or throws (Findings 3.4, 2.1)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    window.attachCompletion = attachCompletion;
    mount({ text: "" });
    window.comp = attachCompletion(editor, { debounceMs: 0, complete: () => [] });
    editor.focus();
  })()`);
  await page('editor.handle("i"); editor.handle("f"); editor.handle("o"); editor.handle("o")');
  await page('editor.handle("<Tab>")');
  await delay(30);
  assert.equal(await page("editor.text()"), "foo\t");
  assert.equal(await page("editor.cursor"), 4);
  assert.equal(await page("editor.code.textContent"), "foo\t ", "DOM must redraw the inserted tab");
  assert.equal(await page("comp.isOpen"), false);

  await page(`mount({ text: "" });
    window.comp = attachCompletion(editor, { debounceMs: 0, complete: () => { throw new Error("fail"); } });
    editor.focus();
    editor.handle("i"); editor.handle("b"); editor.handle("a"); editor.handle("r");
    editor.handle("<Tab>");`);
  await delay(30);
  assert.equal(await page("editor.text()"), "bar\t");
  assert.equal(await page("editor.cursor"), 4);
  assert.equal(await page("editor.code.textContent"), "bar\t ", "DOM must redraw the tab after provider error");
  assert.equal(await page("comp.isOpen"), false);
});

// -- review fixes (report-02) --

test("MarkdownEditor.replaceRange patches cached blocks synchronously before idle reparse (Finding 2.2)", async () => {
  const md = "# Title\n\nhello world\n\n```js\nconst a = 1;\n```";
  await page(`mount({ markdown: true, text: ${JSON.stringify(md)} })`);
  await waitFor("editor.blocks?.length >= 3");
  await page(`window.beforeBlocks = editor.blocks.map((b) => ({ type: b.type, start: b.start, end: b.end }));
    editor.scheduleReparse = () => {};
    editor.handle("i");
    editor.replaceRange(0, 7, "# A Much Longer Heading Title");
    editor.render();`);
  const after = await page(`({
    blocks: editor.blocks.map((b) => ({ type: b.type, start: b.start, end: b.end })),
    before: window.beforeBlocks,
    rawHeading: editor.code.querySelector(".md-block-raw")?.textContent ?? null,
  })`);
  assert.ok(after.blocks[0].end > after.before[0].end, "heading block end must expand synchronously");
  assert.ok(after.blocks.at(-1).start > after.before.at(-1).start, "later fenced block must shift synchronously");
  assert.match(after.rawHeading ?? "", /^# A Much Longer Heading Title/, "active heading keeps raw # prefix");
});

test("VimEditor.replaceRange preserves normal-mode cursor invariant, UTF-8 boundaries, and change marks (Finding 2.3)", async () => {
  // Normal-mode replacement reaching EOF clamps cursor onto the last character so `x` works.
  await page(`mount({ text: "abc" });
    editor.replaceRange(0, 3, "xyz");`);
  assert.equal(await page("editor.cursor"), 2);
  assert.equal(await page('editor.editor.mark("[")'), 0);
  assert.equal(await page('editor.editor.mark("]")'), 2);
  await page('editor.handle("x")');
  assert.equal(await page("editor.text()"), "xy");

  // Multi-byte normal-mode replacement clamps onto the final grapheme start.
  await page(`mount({ text: "abc" });
    editor.replaceRange(0, 3, "😀");`);
  assert.equal(await page("editor.cursor"), 0);
  assert.equal(await page('editor.editor.mark("[")'), 0);
  assert.equal(await page('editor.editor.mark("]")'), 0);
  await page('editor.handle("x")');
  assert.equal(await page("editor.text()"), "");

  // Mid-UTF-8 offsets snap to valid UTF-8 boundaries and never introduce U+FFFD.
  await page(`mount({ text: "😀b" });
    editor.replaceRange(1, 2, "x");`);
  assert.equal(await page("editor.text()"), "xb");
  assert.equal(await page('editor.text().includes("\\uFFFD")'), false);

  // Zero-width mid-UTF-8 insert snaps before the character without deleting it.
  await page(`mount({ text: "😀b" });
    editor.replaceRange(1, 1, "x");`);
  assert.equal(await page("editor.text()"), "x😀b");
});

test("replaceRange never throws out of a key handler: it orders, clamps and widens a stale range, and drops what vici still refuses", async () => {
  // Each case is a range vici's applyEdits refuses as given (Reversed,
  // PastEnd, SplitsChar, Malformed). A replaceRange that passed it straight
  // through would throw out of `handle`.
  const cases = [
    ["abc", "[2, 1]", "axc", ""],
    ["abc", "[1, 99]", "ax", ""],
    ["😀b", "[2, 4]", "xb", ""],
    ["abc", "[NaN, 1]", "abc", "edit dropped: "],
  ];
  for (const [text, range, want, message] of cases) {
    await page(`mount({ text: ${JSON.stringify(text)} });
      editor.addHook({ onKey(key, ed) {
        if (key !== "Z") return false;
        ed.replaceRange(...${range}, "x");
        return true;
      } });
      editor.handle("Z");`);
    assert.equal(await page("editor.text()"), want, range);
    if (message) assert.ok((await page("editor.message")).startsWith(message), range);
  }
});

test("an accepted completion's edit joins the insert session: typing before and after it undoes as one step", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "foo\\nbar" });
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{
        label: "baz",
        textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 1, character: 3 } }, newText: "baz" },
      }],
    });
    editor.focus();
  })()`);
  await page('editor.handle("A"); editor.handle("!"); editor.handle("<C-n>")');
  await waitFor("comp.isOpen");
  await page('editor.handle("<CR>"); editor.handle("?")');
  assert.equal(await page("editor.text()"), "baz?");
  await page('editor.handle("<Esc>"); editor.handle("u")');
  // A completion edit with its own undo step would leave "baz" here.
  assert.equal(await page("editor.text()"), "foo\nbar");
});

test("refilterOpenItems closes on empty prefix/trigger with minPrefix: 0 and keeps selectedIndex consistent across debounce (Finding 2.4)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    window.attachCompletion = attachCompletion;
  })()`);

  // minPrefix: 0: space or trigger character closes stale popup synchronously before debounce.
  await page(`mount({ text: "" });
    window.comp = attachCompletion(editor, {
      debounceMs: 80,
      minPrefix: 0,
      triggerCharacters: [":"],
      complete: () => [{ label: "status" }, { label: "service" }],
    });
    editor.focus(); editor.handle("i"); editor.handle("s");`);
  await waitFor("comp.isOpen");
  await page('editor.handle(" ")');
  assert.equal(await page("comp.isOpen"), false, "space must close stale popup immediately even when minPrefix is 0");
  await delay(200);
  assert.equal(await page("comp.isOpen"), false, "popup must stay closed after space once the debounce fires (minPrefix: 0)");
  assert.deepEqual(await page("comp.items.map((x) => x.label)"), [], "no items may reopen after space at minPrefix: 0");

  await page('editor.handle("s")');
  await waitFor("comp.isOpen");
  await page('editor.handle(":")');
  assert.equal(await page("comp.isOpen"), false, "trigger character must close stale popup immediately");
  await delay(200);
  assert.equal(await page("comp.isOpen"), true, "trigger character still opens completions at empty prefix after the debounce");

  // selectedIndex stays consistent (-1) immediately after narrowing and after debounce resolves.
  await page(`mount({ text: "" });
    window.comp = attachCompletion(editor, {
      debounceMs: 60,
      complete: () => [{ label: "status" }, { label: "service" }],
    });
    editor.focus(); editor.handle("i"); editor.handle("s");`);
  await waitFor("comp.isOpen");
  await page('editor.handle("<C-n>"); editor.handle("<C-n>")');
  assert.equal(await page("comp.selectedIndex"), 1);
  await page('editor.handle("e")');
  assert.deepEqual(await page("comp.items.map((x) => x.label)"), ["service"]);
  assert.equal(await page("comp.selectedIndex"), -1, "narrowing resets selection immediately");
  await delay(100);
  assert.equal(await page("comp.selectedIndex"), -1, "selection stays -1 after debounce resolves");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "se\n");
});

test("debounced refresh preserves the nth duplicate-label item the user selected (report-03 Finding 2.1)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    window.attachCompletion = attachCompletion;
  })()`);

  const setupDup = `mount({ text: "" });
    window.comp = attachCompletion(editor, {
      debounceMs: 60,
      complete: () => [
        { label: "seal", insertText: "alpha" },
        { label: "seal", insertText: "beta" },
      ],
    });
    editor.focus(); editor.handle("i"); editor.handle("s");`;

  // <CR> immediately after navigating (before the debounced refresh).
  await page(setupDup);
  await waitFor("comp.isOpen");
  await page('editor.handle("e"); editor.handle("<C-n>"); editor.handle("<C-n>")');
  assert.equal(await page("comp.selectedIndex"), 1);
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "beta", "<CR> before the debounce accepts the second duplicate");

  // Same navigation, but let the debounced refresh land first.
  await page(setupDup);
  await waitFor("comp.isOpen");
  await page('editor.handle("e"); editor.handle("<C-n>"); editor.handle("<C-n>")');
  assert.equal(await page("comp.selectedIndex"), 1);
  await delay(200);
  assert.equal(await page("comp.isOpen"), true);
  assert.deepEqual(await page("comp.items.map((x) => x.insertText)"), ["alpha", "beta"]);
  assert.equal(await page("comp.selectedIndex"), 1, "debounced refresh must keep the second duplicate selected");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "beta", "<CR> after the debounce accepts the same item as before");
});

test("debounced refresh selects nothing when the selected label is gone, but preserves a surviving unique label (report-03 Finding 2.1)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    window.attachCompletion = attachCompletion;
  })()`);

  // Label gone: [status, service] -> [seal]; the user had narrowed to
  // [service] and selected it. Refresh must return to noselect (-1), so
  // <CR> inserts a newline instead of accepting the unseen "seal".
  await page(`mount({ text: "" });
    window.calls = 0;
    window.comp = attachCompletion(editor, {
      debounceMs: 60,
      complete: () => (++window.calls <= 1 ? [{ label: "status" }, { label: "service" }] : [{ label: "seal" }]),
    });
    editor.focus(); editor.handle("i"); editor.handle("s");`);
  await waitFor("comp.isOpen");
  await page('editor.handle("e"); editor.handle("<C-n>")');
  assert.deepEqual(await page("comp.items.map((x) => x.label)"), ["service"]);
  assert.equal(await page("comp.selectedIndex"), 0);
  await delay(200);
  assert.deepEqual(await page("comp.items.map((x) => x.label)"), ["seal"]);
  assert.equal(await page("comp.selectedIndex"), -1, "gone label must return to noselect, not clamp onto an unseen item");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "se\n", "<CR> with nothing selected inserts a newline (noselect)");

  // Control: a unique label that survives the refresh stays selected.
  await page(`mount({ text: "" });
    window.comp = attachCompletion(editor, {
      debounceMs: 60,
      complete: () => [{ label: "status" }, { label: "service" }],
    });
    editor.focus(); editor.handle("i"); editor.handle("s");`);
  await waitFor("comp.isOpen");
  await page('editor.handle("e"); editor.handle("<C-n>")');
  assert.equal(await page("comp.selectedIndex"), 0);
  await delay(200);
  assert.equal(await page("comp.selectedIndex"), 0, "surviving unique label stays selected after refresh");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "service");
});

test("completion accept normalizes reversed textEdit ranges (Finding 2.5)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "abcd" });
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{
        label: "XY",
        textEdit: {
          range: { start: { line: 0, character: 3 }, end: { line: 0, character: 1 } },
          newText: "XY",
        },
      }],
    });
    editor.focus();
    editor.handle("i"); editor.handle("<Right>"); editor.handle("<C-n>");
  })()`);
  await waitFor("comp.isOpen");
  await page('editor.handle("<CR>")');
  assert.equal(await page("editor.text()"), "abcXYd");
  assert.equal(await page("editor.cursor"), 5);
});

test("case-insensitive prefix completion without textEdit preserves dot-repeat and single onChange (Finding 2.6)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    window.changes = [];
    mount({ text: "a\\nb\\nc", onChange: (t) => window.changes.push(t) });
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{ label: "status" }],
    });
    editor.focus();
  })()`);
  await page('editor.handle("A"); editor.handle(" "); editor.handle("S"); editor.handle("T")');
  await waitFor("comp.isOpen");
  await page("window.changes = []");
  await page('editor.handle("<Tab>"); editor.handle("<Esc>")');
  assert.equal(await page("editor.text()"), "a status\nb\nc");
  assert.deepEqual(await page("window.changes"), ["a status\nb\nc"], "acceptance fires onChange once");
  await page('editor.handle("j"); editor.handle(".")');
  assert.equal(await page("editor.text()"), "a status\nb status\nc");
  await page('editor.handle("j"); editor.handle("2"); editor.handle(".")');
  assert.equal(await page("editor.text()"), "a status\nb status\nc status status");
});

for (const withEdit of [true, false]) {
  test(`dot repeats an accepted completion that replaces what was typed, ${withEdit ? "with" : "without"} a textEdit (B8)`, async () => {
    await mountAsks(`{ wordPattern: /[.a-z]+$/ }`);
    await page("editor.handle('<Esc>'); editor.setText('\\n'); window.asks.length = 0; editor.handle('i')");
    for (const ch of ".fl") await page(`editor.handle(${JSON.stringify(ch)})`);
    await waitFor("asks.at(-1)?.text === '.fl\\n'");
    await page(`window.changes = 0; editor.addHook({ onEdit: () => { changes += 1; } });
      asks.at(-1).resolve([{ label: ".payload.flow", ${withEdit
        ? `textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ".payload.flow" }`
        : ""} }])`);
    await waitFor("comp.isOpen");
    await key("Tab", "Tab", 9);
    await assertState("editor", "insert", ".payload.flow\n");
    assert.equal(await page("changes"), 1, "one logical edit");
    await key("Escape", "Escape", 27);
    await key("j", "KeyJ", 74, "j");
    await key(".", "Period", 190, ".");
    await assertState("editor", "normal", ".payload.flow\n.payload.flow");
    await key("u", "KeyU", 85, "u");
    await key("u", "KeyU", 85, "u");
    await assertState("editor", "normal", "\n");
  });
}

test("an untyped suffix is replaced without backspaces, so dot does not delete it on the next line (B8)", async () => {
  // The word was already in the buffer. Esc first: setText during an open
  // insert group stays in that group, and those bytes would look typed.
  await mountAsks();
  await page("editor.handle('<Esc>'); editor.setText('statsx\\nabcdefx'); editor.handle('f'); editor.handle('x'); editor.handle('i'); comp.open()");
  await waitFor("asks.length > 0");
  await page(`asks.at(-1).resolve([{ label: "status", textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, newText: "status" } }])`);
  await waitFor("comp.isOpen");
  await key("Tab", "Tab", 9);
  await assertState("editor", "insert", "statusx\nabcdefx");
  await key("Escape", "Escape", 27);
  await page("for (const k of ['j', '0', 'f', 'x', '.']) editor.handle(k)");
  assert.equal(await page("editor.text()"), "statusx\nabcdefx");
});

test("dot after a completion backspaces only text this insert session still has", async () => {
  // `stationary` is 10 characters. A textEdit end of 11 would swallow the newline.
  const statusEdit = (end) =>
    `textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: ${end} } }, newText: "status" }`;
  const cases = [
    ["shorter line keeps its break", "stationary\nshort", ["A"], statusEdit(10), "status\nshort", "status\nshort"],
    ["untyped copy is not rewritten", "stationary\nstationary", ["A"], statusEdit(10), "status\nstationary", "status\nstationary"],
    ["case change backspaces nothing it did not type", "ST\nx", ["A"], `insertText: "status"`, "status\nx", "status\nx"],
    ["untyped grapheme is not backspaced", "cafe\u0301\nzz", ["A"], `textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, newText: "cafe" }`, "cafe\nzz", "cafe\nzz"],
    ["typed grapheme overshoot is replayed", "\nx", ["i", "c", "a", "f", "e", "\u0301"], `textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, newText: "cafe" }`, "cafe\nx", "cafe\ncafex"],
    ["typed prefix still completes on the next line", "\nx", ["i", "S", "T"], `insertText: "status"`, "status\nx", "status\nstatusx"],
    ["arrows across existing text record no backspace", "hello\nx", ["i", "<Right>", "<Right>", "<Right>", "<Right>", "<Right>"], `insertText: "status"`, "status\nx", "status\nx"],
    ["an earlier backspace is not repeated", "PRE\nx", ["A", "a", "b", "<BS>"], `insertText: "status"`, "status\nx", "status\nxstatus"],
  ];
  for (const [name, setup, keys, fields, accepted, dotted] of cases) {
    await mountAsks();
    await page(`editor.handle("<Esc>"); editor.setText(${JSON.stringify(setup)})`);
    for (const k of keys) await page(`editor.handle(${JSON.stringify(k)})`);
    const pending = await page("asks.length");
    await page("comp.open()");
    await waitFor(`asks.length > ${pending}`);
    await page(`asks.at(-1).resolve([{ label: "item", ${fields} }])`);
    await waitFor("comp.isOpen");
    await page('editor.handle("<Tab>")');
    assert.equal(await page("editor.text()"), accepted, `${name}: accepted`);
    await page('editor.handle("<Esc>"); editor.handle("j"); editor.handle("$"); editor.handle(".")');
    assert.equal(await page("editor.text()"), dotted, `${name}: dot`);
  }
});

test("an accepted replacement whose range starts inside a grapheme keeps the rest of it (B8)", async () => {
  await mountAsks();
  // A server range over the combining accent alone: <BS> takes the `e` too.
  await page("editor.setText('cafe\\u0301'); editor.handle('A'); comp.open()");
  await waitFor("asks.length > 0");
  await page(`asks.at(-1).resolve([{ label: "s", textEdit: { range: { start: { line: 0, character: 4 }, end: { line: 0, character: 5 } }, newText: "s" } }])`);
  await waitFor("comp.isOpen");
  await key("Tab", "Tab", 9);
  await assertState("editor", "insert", "cafes");
});

test("an accepted replacement reaching past the cursor still replaces its whole range (B8)", async () => {
  await mountAsks();
  await page("editor.setText('resflow end'); for (const k of 'lll') editor.handle(k); editor.handle('i'); comp.open()");
  await waitFor("asks.length > 0");
  await page(`asks.at(-1).resolve([{ label: "result", textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } }, newText: "result" } }])`);
  await waitFor("comp.isOpen");
  await key("Tab", "Tab", 9);
  await assertState("editor", "insert", "result end");
});

test("setText inside batch does not report the edits before it afterward (Finding 2.7)", async () => {
  await page(`window.seen = [];
    mount({ text: "abc" });
    editor.addHook({ onEdit: (text, edits) => window.seen.push({ text, isNull: edits === null, n: edits?.length ?? 0 }) });
    editor.batch(() => {
      editor.handle("x");
      editor.setText("replaced");
    });`);
  assert.deepEqual(await page("window.seen"), [{ text: "replaced", isNull: true, n: 0 }]);

  // Post-replacement edits within the same batch still fire normally.
  await page(`window.seen = [];
    editor.batch(() => {
      editor.handle("x");
      editor.setText("replaced");
      editor.handle("x");
    });`);
  assert.deepEqual(await page("window.seen"), [
    { text: "replaced", isNull: true, n: 0 },
    { text: "eplaced", isNull: false, n: 1 },
  ]);
});

// -- public extension points (D48) ----------------------------------------

test("mode names every vi mode, and onModeChange fires once per change whatever caused it", async () => {
  await page(`window.changes = [];
    mount({ text: "cart total" });
    window.stop = editor.addHook({ onModeChange: (mode, previous, ed) => window.changes.push([mode, previous, ed === editor]) });`);
  const step = async (keys) => page(`(${JSON.stringify(keys)}).forEach((k) => editor.handle(k)); editor.mode`);

  assert.equal(await page("editor.mode"), "normal");
  assert.equal(await step(["v"]), "visual");
  assert.equal(await step(["V"]), "visual-line");
  assert.equal(await step(["<Esc>"]), "normal");
  assert.equal(await step(["R"]), "replace");
  assert.equal(await step(["<Esc>"]), "normal");
  // Keys that leave the mode alone report nothing: `ra` edits in normal mode,
  // and typing in insert mode is one change in, not one per key.
  assert.equal(await step(["r", "a", "i", "x", "y"]), "insert");
  assert.deepEqual(await page("window.changes"), [
    ["visual", "normal", true],
    ["visual-line", "visual", true],
    ["normal", "visual-line", true],
    ["replace", "normal", true],
    ["normal", "replace", true],
    ["insert", "normal", true],
  ]);

  // No key at all: setText returns vici to normal mode, and that is a change
  // too. A hook driven only by vici's per-key mode effects would miss it.
  await page("window.changes = []; editor.setText('checkout')");
  assert.deepEqual(await page("window.changes"), [["normal", "insert", true]]);

  await page("window.changes = []; stop(); editor.handle('i')");
  assert.deepEqual(await page("window.changes"), []);
});

test("onModeChange reports leaving insert mode through the completion popup's Esc", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "" });
    window.comp = attachCompletion(editor, { debounceMs: 0, complete: () => [{ label: "login" }, { label: "logout" }] });
    window.changes = [];
    editor.addHook({ onModeChange: (mode, previous) => window.changes.push([mode, previous]) });
    editor.focus();
  })()`);
  await key("i", "KeyI", 73, "i");
  await key("l", "KeyL", 76, "l");
  await waitFor("comp.isOpen");
  await key("Escape", "Escape", 27);
  assert.equal(await page("comp.isOpen"), false);
  assert.deepEqual(await page("window.changes"), [["insert", "normal"], ["normal", "insert"]]);
});

test("onModeChange delivers in order when a hook changes mode from inside it (review finding 8)", async () => {
  // Discriminating case: hook A re-enters insert mode when it sees insert ->
  // normal. Delivered depth-first, hook B would get A's nested report first
  // and the stale insert -> normal last, and believe the editor was in
  // normal mode while it is in insert.
  const result = await page(`(() => {
    mount({ text: "cart" });
    const seen = [];
    editor.addHook({ onModeChange: (mode, previous) => { if (mode === "normal" && previous === "insert") editor.handle("i"); } });
    editor.addHook({ onModeChange: (mode, previous) => seen.push(previous + ">" + mode) });
    editor.handle("i");
    editor.handle("<Esc>");
    return { seen, mode: editor.mode };
  })()`);
  assert.deepEqual(result.seen, ["normal>insert", "insert>normal", "normal>insert"]);
  assert.equal(result.mode, "insert");
  assert.equal(result.seen.at(-1).split(">")[1], result.mode);
});

test("a hook may replace the buffer synchronously from onModeChange", async () => {
  // What a format-on-leaving-insert host does. The replacement must stick,
  // be drawn, reach onEdit as a whole-buffer change, and leave the reports
  // in order (setText returns to normal mode, which is already the mode).
  const result = await page(`(() => {
    mount({ text: "cart" });
    const log = [];
    editor.addHook({
      onModeChange: (mode, previous) => {
        log.push(previous + ">" + mode);
        if (mode === "normal" && previous === "insert") editor.setText("cart total");
      },
      onEdit: (text, edits) => log.push(edits === null ? "replaced:" + text : "edit"),
    });
    for (const k of ["A", "x", "<Esc>"]) editor.handle(k);
    return { log, text: editor.text(), drawn: editor.code.textContent, mode: editor.mode };
  })()`);
  assert.deepEqual(result.log, ["normal>insert", "edit", "insert>normal", "replaced:cart total"]);
  assert.equal(result.text, "cart total");
  assert.equal(result.drawn, "cart total");
  assert.equal(result.mode, "normal");
});

// A formatter whose answer the test releases by hand, so keys can land while
// it is awaited. `settle()` lets runFormat's continuation run. The leader is
// "," so the keys need no escaping.
const DEFERRED_FORMAT = `
  window.calls = [];
  window.writes = [];
  window.deferredFormat = (text) => new Promise((resolve) => calls.push({ text, resolve }));
  window.settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  window.press = (...keys) => { for (const k of keys) editor.handle(k); };
`;

test("runFormat puts a string result back, reports it, and fires onWrite only for :w", async () => {
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    mount({ text: "cart  total", leader: ",", format: deferredFormat, onWrite: (t) => writes.push(t) });
    const out = [];
    press(",", "F");
    out.push(editor.message);
    calls[0].resolve("cart total"); await settle();
    out.push(editor.text(), editor.message, writes.length);
    press(":", "w", "<CR>");
    calls[1].resolve(calls[1].text); await settle();
    out.push(editor.message, writes);
    return out;
  })()`);
  assert.deepEqual(result, ["formatting…", "cart total", "formatted", 0, "written (no change)", ["cart total"]]);
});

test("runFormat appends a formatter's { text, message } note to the status", async () => {
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    mount({ text: "b\\na", leader: ",", format: deferredFormat });
    press(",", "F");
    calls[0].resolve({ text: "a\\nb", message: "2 lines sorted" }); await settle();
    const first = [editor.text(), editor.message, editor.host.textContent.includes("formatted -- 2 lines sorted")];
    press(",", "F");
    calls[1].resolve({ text: "a\\nb" }); await settle();
    return [...first, editor.message];
  })()`);
  assert.deepEqual(result, ["a\nb", "formatted -- 2 lines sorted", true, "already formatted"]);
});

test("runFormat refuses a result when keys changed the buffer while it was awaited", async () => {
  // The discriminating case: the user types while the formatter runs.
  // Applying the result would replace "cart  totalx" with the formatted copy
  // of "cart  total", losing the x, and drop the user out of insert mode.
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    mount({ text: "cart  total", leader: ",", format: deferredFormat, onWrite: (t) => writes.push(t) });
    press(":", "w", "<CR>", "A", "x");
    calls[0].resolve("cart total"); await settle();
    return [editor.text(), editor.mode, editor.message, writes.length];
  })()`);
  assert.deepEqual(result, ["cart  totalx", "insert", "not written: the buffer changed while formatting", 0]);
});

test("runFormat refuses a result when the mode changed while it was awaited, and keeps a cursor that only moved", async () => {
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    mount({ text: "cart  total\\nqty  2", leader: ",", format: deferredFormat });
    press(",", "F", "i");
    calls[0].resolve("cart total\\nqty 2"); await settle();
    const refused = [editor.text(), editor.mode, editor.message];
    press("<Esc>", ",", "F", "j", "$");
    calls[1].resolve("cart total\\nqty 2"); await settle();
    return [...refused, editor.text(), editor.message, editor.cursor];
  })()`);
  assert.deepEqual(result, [
    "cart  total\nqty  2", "insert", "not formatted: the buffer changed while formatting",
    // Applied; the cursor stays on row 1 where "j$" put it, clamped to the
    // shorter line's last character ("2", byte 15), not back on row 0.
    "cart total\nqty 2", "formatted", 15,
  ]);
});

test("runFormat shows a formatter's error and leaves the buffer", async () => {
  const result = await page(`(async () => {
    mount({ text: "cart", leader: ",", format: async () => { throw new Error("unbalanced bracket at 1:4"); } });
    editor.handle(","); editor.handle("F");
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [editor.text(), editor.message];
  })()`);
  assert.deepEqual(result, ["cart", "not formatted: unbalanced bracket at 1:4"]);
});

// A stub LspClient whose formatting answer the test releases by hand, and
// the response a JSON formatter gives for CART: like several real servers it
// deletes whitespace and inserts a line break at one position, listing the
// replacement first. LSP allows that; applied in list order the two overlap.
const FORMAT_LSP = `
  window.CART = '{"cart":[1,2],  "total":}';
  window.FORMATTED = '{\\n  "cart": [1, 2],\\n  "total": 3\\n}';
  const at = (a, b, newText) => ({ range: { start: { line: 0, character: a }, end: { line: 0, character: b } }, newText });
  window.CART_EDITS = [
    at(1, 1, "\\n  "), at(8, 8, " "), at(11, 11, " "),
    at(14, 16, ""), at(14, 14, "\\n  "),
    at(24, 24, " "), at(25, 25, "\\n"),
  ];
  window.formatCalls = [];
  window.settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  window.press = (...keys) => { for (const k of keys) editor.handle(k); };
  window.attachFormatLsp = async (capable = true) => {
    const { attachLsp } = window.modules.index;
    const client = {
      initialized: true,
      capabilities: capable ? { documentFormattingProvider: true } : {},
      semanticTokensLegend: null,
      documentVersion: () => 1,
      didOpen() {}, didChange() { return 2; }, didClose() {},
      completion: async () => ({ isIncomplete: false, items: [] }),
      semanticTokensFull: async () => ({ data: [] }),
      onDiagnostics: () => () => {},
      formatting: (uri, options) => new Promise((resolve) => formatCalls.push({ text: editor.text(), options, resolve })),
    };
    return attachLsp(editor, client, { uri: "file:///cart.json", semanticTokens: false, formatOnInsertLeave: true });
  };
`;

test("formatOnInsertLeave applies a server's same-start replace and insert pairs as one undo step, the caret staying on its character", async () => {
  const result = await page(`(async () => {
    ${FORMAT_LSP}
    mount({ text: CART, indent: 2 });
    const lsp = await attachFormatLsp();
    press("$", "i", "3", "<Esc>");
    const out = [formatCalls.length, formatCalls[0].text, formatCalls[0].options, editor.cursor];
    formatCalls[0].resolve(CART_EDITS); await settle();
    const text = editor.text();
    // The caret was on "3"; edits land before it, at it and after it, and
    // add rows above it.
    out.push(text, text[editor.cursor], editor.message);
    press("u"); out.push(editor.text());
    press("u"); out.push(editor.text());
    lsp.destroy();
    return out;
  })()`);
  const [calls, asked, options, caret, text, under, message, undoOnce, undoTwice] = result;
  assert.deepEqual([calls, options, caret], [1, { tabSize: 2, insertSpaces: true }, 24]);
  assert.equal(asked, '{"cart":[1,2],  "total":3}');
  assert.equal(text, '{\n  "cart": [1, 2],\n  "total": 3\n}', `message: ${message}`);
  assert.equal(under, "3");
  assert.equal(undoOnce, '{"cart":[1,2],  "total":3}', "u undoes the format alone");
  assert.equal(undoTwice, '{"cart":[1,2],  "total":}', "then the typing");
});

test("formatOnInsertLeave drops an answer when keys changed the buffer or the mode while it was out", async () => {
  const result = await page(`(async () => {
    ${FORMAT_LSP}
    const out = [];
    mount({ text: CART });
    let lsp = await attachFormatLsp();
    press("$", "i", "3", "<Esc>", "x");
    formatCalls[0].resolve(CART_EDITS); await settle();
    out.push(editor.text(), editor.message);
    lsp.destroy();

    formatCalls.length = 0;
    mount({ text: CART });
    lsp = await attachFormatLsp();
    press("$", "i", "3", "<Esc>", "a");
    formatCalls[0].resolve(CART_EDITS); await settle();
    out.push(editor.text(), editor.mode);
    lsp.destroy();
    return out;
  })()`);
  assert.deepEqual(result, ['{"cart":[1,2],  "total":}', "", '{"cart":[1,2],  "total":3}', "insert"]);
});

// A server that quotes a word sends one edit over the whole word, which
// covers the caret Esc left on the word's last character.
const QUOTE = `
  window.whole = (a, b, newText) => ({ range: { start: { line: 0, character: a }, end: { line: 0, character: b } }, newText });
`;

test("formatOnInsertLeave keeps the caret on the last typed character when a whole-word replacement quotes it, and u undoes only the format", async () => {
  const result = await page(`(async () => {
    ${FORMAT_LSP}
    ${QUOTE}
    const out = [];
    for (const word of ["login", "café"]) {
      formatCalls.length = 0;
      mount({ text: "" });
      const lsp = await attachFormatLsp();
      press("i", ...word, "<Esc>");
      formatCalls[0].resolve([whole(0, word.length, '"' + word + '"')]); await settle();
      out.push(editor.text(), editor.cursor);
      press("u"); out.push(editor.text());
      lsp.destroy();
    }
    return out;
  })()`);
  // Vim leaves the caret on the last inserted character: n, and é (bytes 4-5).
  assert.deepEqual(result, ['"login"', 5, "login", '"café"', 4, "café"]);
});

test("formatOnInsertLeave: i lo Esc, then a gin Esc, appends after the o", async () => {
  const result = await page(`(async () => {
    ${FORMAT_LSP}
    ${QUOTE}
    mount({ text: "" });
    const lsp = await attachFormatLsp();
    press("i", "l", "o", "<Esc>");
    formatCalls[0].resolve([whole(0, 2, '"lo"')]); await settle();
    press("a", "g", "i", "n", "<Esc>");
    formatCalls[1].resolve([]); await settle();
    lsp.destroy();
    return [editor.text(), editor.cursor];
  })()`);
  // With the caret pulled to the opening quote, "a" appends there: "ginlo".
  assert.deepEqual(result, ['"login"', 5]);
});

test("formatOnInsertLeave: a replacement elsewhere leaves the caret on its character; one that deletes it puts the caret on the next", async () => {
  const result = await page(`(async () => {
    ${FORMAT_LSP}
    ${QUOTE}
    const out = [];
    mount({ text: "cart logi" });
    let lsp = await attachFormatLsp();
    press("A", "n", "<Esc>");
    formatCalls[0].resolve([whole(0, 4, '"cart"')]); await settle();
    out.push(editor.text(), editor.cursor);
    lsp.destroy();

    formatCalls.length = 0;
    mount({ text: "cart total" });
    lsp = await attachFormatLsp();
    press("0", "e", "a", ";", "<Esc>");
    out.push(editor.cursor);
    // One edit that recases the word and drops the ";": trimming keeps both
    // changes, so the edit still covers the caret.
    formatCalls[0].resolve([whole(0, 11, "Cart total")]); await settle();
    out.push(editor.text(), editor.cursor);
    lsp.destroy();
    return out;
  })()`);
  assert.deepEqual(result, ['"cart" login', 11, 4, "Cart total", 4]);
});

test("formatOnInsertLeave formats on leaving Replace mode too", async () => {
  const result = await page(`(async () => {
    ${FORMAT_LSP}
    ${QUOTE}
    mount({ text: "xx" });
    const lsp = await attachFormatLsp();
    press("0", "R", "l", "o", "<Esc>");
    const asked = formatCalls.map((call) => call.text);
    formatCalls[0]?.resolve([whole(0, 2, '"lo"')]); await settle();
    lsp.destroy();
    return [asked, editor.text(), editor.cursor];
  })()`);
  assert.deepEqual(result, [["lo"], '"lo"', 2]);
});

test("formatOnInsertLeave: an answer that changes nothing leaves no undo step, and a server without formatting is never asked", async () => {
  const result = await page(`(async () => {
    ${FORMAT_LSP}
    mount({ text: CART });
    let lsp = await attachFormatLsp();
    press("$", "i", "3", "<Esc>");
    // Rewrites the two spaces with two spaces: an edit, but no change.
    formatCalls[0].resolve([{ range: { start: { line: 0, character: 13 }, end: { line: 0, character: 16 } }, newText: ",  " }]);
    await settle();
    press("u");
    const out = [editor.text()];
    lsp.destroy();

    formatCalls.length = 0;
    mount({ text: CART });
    lsp = await attachFormatLsp(false);
    press("$", "i", "3", "<Esc>");
    out.push(formatCalls.length);
    lsp.destroy();
    return out;
  })()`);
  assert.deepEqual(result, ['{"cart":[1,2],  "total":}', 0]);
});

test("runFormat keeps the caret on its character across changes above and below it, and marks with it", async () => {
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    mount({ text: "a  b\\nqty 2\\nc  d", leader: ",", format: deferredFormat });
    press("j", "$", "m", "a", ",", "F");
    calls[0].resolve("# cart\\na b\\nqty 2\\nc d"); await settle();
    // A restore by row and column would land on row 1, "a b".
    return [editor.text(), editor.text()[editor.cursor], editor.editor.cursorPoint(), editor.editor.mark("a") === editor.cursor];
  })()`);
  assert.deepEqual(result, ["# cart\na b\nqty 2\nc d", "2", { row: 2, col: 4 }, true]);
});

test("runFormat keeps the caret on its character across a reindent of every line (vici 0.4.0 makes it one edit)", async () => {
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    mount({ text: "fn f() {\\nx\\ny\\nz\\n}", leader: ",", format: deferredFormat });
    press("j", "j", ",", "F");
    calls[0].resolve("fn f() {\\n  x\\n  y\\n  z\\n}"); await settle();
    return [editor.text(), editor.editor.cursorPoint()];
  })()`);
  assert.deepEqual(result, ["fn f() {\n  x\n  y\n  z\n}", { row: 2, col: 2 }]);
});

test("runFormat past the character diff's bound keeps the caret's row and column", async () => {
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    const rows = Array.from({ length: 700 }, (_, i) => "line " + i);
    rows[399] = "id " + "a".repeat(1200);
    mount({ text: rows.join("\\n"), leader: ",", format: deferredFormat });
    press("4", "0", "0", "G", "w", "l", "l", ",", "F");
    // One 1,200-character token replaced by another: vici keeps it one hunk,
    // and its 2,400 character changes are over the diff's bound of 1,000.
    rows[399] = "id " + "b".repeat(1200);
    calls[0].resolve(rows.join("\\n")); await settle();
    return editor.editor.cursorPoint();
  })()`);
  // Row 399, column 5, where the caret was; without the fallback vici puts it
  // at the start of the hunk, column 3.
  assert.deepEqual(result, { row: 399, col: 5 });
});

test("runFormat keeps the caret on its character across a 700-line reindent (vici 0.4.2 splits it per line)", async () => {
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    const rows = Array.from({ length: 700 }, (_, i) => "line " + i);
    mount({ text: rows.join("\\n"), leader: ",", format: deferredFormat });
    press("4", "0", "0", "G", "w", ",", "F");
    calls[0].resolve(rows.map((r) => "  " + r).join("\\n")); await settle();
    return editor.editor.cursorPoint();
  })()`);
  // The caret was on the "3" of "line 399"; two spaces in, it is still there.
  assert.deepEqual(result, { row: 399, col: 7 });
});

test("runFormat is its own undo step: u undoes the format, then the typing; a format that changes nothing leaves none", async () => {
  const result = await page(`(async () => {
    ${DEFERRED_FORMAT}
    const changes = [];
    mount({ text: "cart  total", leader: ",", format: deferredFormat, onChange: (t) => changes.push(t) });
    press("A", "x", "<Esc>", ",", "F");
    const typed = changes.length;
    calls[0].resolve("cart totalx"); await settle();
    const out = [changes.length - typed, editor.text()];
    press("u"); out.push(editor.text());
    press("u"); out.push(editor.text());

    mount({ text: "cart total", leader: ",", format: deferredFormat });
    press("A", "x", "<Esc>", ",", "F");
    calls[1].resolve(calls[1].text); await settle();
    press("u"); out.push(editor.text());
    return out;
  })()`);
  // One onChange for the format, not one from the edit and one from runFormat.
  assert.deepEqual(result, [1, "cart totalx", "cart  totalx", "cart  total", "cart total"]);
});

test("jumpTo moves and redraws the cursor, clamps, joins the jump list, and leaves focus alone", async () => {
  await page(`mount(); document.querySelector("#outside").focus(); editor.jumpTo(18)`);
  // "alpha bravo\n" is 12 bytes, so byte 18 is the "e" of "charlie". The
  // drawn caret moved without a host render() call.
  assert.equal(await page("editor.cursor"), 18);
  assert.equal(await page("editor.code.querySelector('.vici-cursor').textContent"), "e");
  assert.equal(await page("document.activeElement.id"), "outside");

  // Recorded as a jump, as `:123` and `G` are: <C-o> goes back. Setting the
  // cursor without vici's jumpTo would leave <C-o> nowhere to go.
  await page('editor.handle("<C-o>")');
  assert.equal(await page("editor.cursor"), 0);

  // Past the end clamps to the last character normal mode can rest on.
  await page("editor.jumpTo(9999)");
  assert.equal(await page("editor.cursor"), initial.length - 1);

  // Inside a multi-byte character snaps to its start: "ñ" is bytes 1..2.
  await page(`mount({ text: "añb" }); editor.jumpTo(2)`);
  assert.equal(await page("editor.cursor"), 1);
  assert.equal(await page("editor.code.querySelector('.vici-cursor').textContent"), "ñ");
});

test("with only the two package stylesheets, the markdown view fits a narrow host", async () => {
  // A host's own stylesheet may set no box-sizing at all; the view's padding
  // must not push it past the host.
  await loadSheet();
  await loadSheet("../../../markdown-js/src/markdown.css");
  await page(`(() => {
    host.className = "md";
    host.style.width = "300px";
    mount({ markdown: true, text: "# Cart\\n\\nOne line of prose.\\n" });
  })()`);
  const [hostWidth, viewWidth] = await page(`[host.getBoundingClientRect().width, editor.view.getBoundingClientRect().width]`);
  assert.equal(hostWidth, 300);
  assert.ok(viewWidth <= hostWidth, `the view is ${viewWidth}px in a ${hostWidth}px host`);
});

test("editor.css sizes and colours the editor from --editor-* variables a host sets, on an ancestor or on :root in dark mode", async () => {
  await loadSheet();
  await page(`mount({ text: "cart qty sku if", spans: [
    { start: 0, end: 4, scope: "property" },
    { start: 5, end: 8, scope: "parameter" },
    { start: 9, end: 12, scope: "variable" },
    { start: 13, end: 15, scope: "keyword" },
  ] })`);
  const look = () => page(`(() => {
    const code = getComputedStyle(editor.code);
    const color = (cls) => getComputedStyle(editor.code.querySelector(cls)).color;
    return {
      fontSize: code.fontSize, lineHeight: code.lineHeight, ink: code.color,
      property: color(".hl-property"), parameter: color(".hl-parameter"),
      variable: color(".hl-variable"), keyword: color(".hl-keyword"),
    };
  })()`);

  const before = await look();
  assert.equal(before.fontSize, "13px");
  assert.equal(before.lineHeight, "19.5px");
  // The defaults are the use sites' fallbacks: ink and keyword from the
  // light palette, the identifier scopes in the text colour until opted in.
  assert.equal(before.ink, "rgb(26, 29, 27)");
  assert.equal(before.keyword, "rgb(124, 58, 138)");
  assert.equal(before.property, before.ink);
  assert.equal(before.parameter, before.ink);
  assert.equal(before.variable, before.ink);

  // Set on the host element, not on :root: a default defined on the editor's
  // own elements would shadow these, and nothing would change.
  await page(`(() => {
    const style = document.querySelector("#host").style;
    style.setProperty("--editor-font-size", "17px");
    style.setProperty("--editor-line-height", "2");
    style.setProperty("--editor-hl-property", "rgb(1, 2, 3)");
    style.setProperty("--editor-hl-parameter", "rgb(4, 5, 6)");
    style.setProperty("--editor-hl-variable", "rgb(7, 8, 9)");
  })()`);
  const after = await look();
  assert.equal(after.fontSize, "17px");
  assert.equal(after.lineHeight, "34px");
  assert.equal(after.property, "rgb(1, 2, 3)");
  assert.equal(after.parameter, "rgb(4, 5, 6)");
  assert.equal(after.variable, "rgb(7, 8, 9)");

  // Review finding 6, the discriminating case: a host's plain `:root` rule
  // with dark mode stamped on the root. When editor.css defined its theme
  // under `:root[data-theme="dark"]` (specificity 0,2,0), that block beat a
  // host's `:root` (0,1,0) whatever the load order, so these were ignored.
  await page(`(() => {
    document.documentElement.dataset.theme = "dark";
    const style = document.createElement("style");
    style.id = "host-root-theme";
    style.textContent = ":root { --editor-ink: rgb(40, 50, 60); --editor-hl-keyword: rgb(10, 20, 30); }";
    document.head.append(style);
  })()`);
  try {
    const dark = await look();
    assert.equal(dark.ink, "rgb(40, 50, 60)");
    assert.equal(dark.keyword, "rgb(10, 20, 30)");
  } finally {
    await page(`(() => {
      document.getElementById("host-root-theme").remove();
      delete document.documentElement.dataset.theme;
      document.querySelector("#host").removeAttribute("style");
    })()`);
  }
});

test("a live editor and its attach handles have every member types/index.d.ts declares (D53)", async () => {
  // The Node half (test/types.test.js) cannot build a VimEditor without a
  // DOM, so instance fields and the handles' shapes are checked here.
  const { members } = declared();
  const missing = await page(`(async () => {
    const { attachCompletion, attachDiagnostics, attachLsp, LspClient } = window.modules.index;
    const { attachToyLspServer } = window.modules.toyLsp;
    const members = ${JSON.stringify(members)};
    mount();
    const lack = (name, object) => members[name].filter((m) => !(m in object)).map((m) => name + "." + m);
    const out = [...lack("VimEditor", editor)];
    const completion = attachCompletion(editor, { complete: () => [] });
    const diagnostics = attachDiagnostics(editor);
    out.push(...lack("CompletionHandle", completion), ...lack("DiagnosticsHandle", diagnostics));
    completion.destroy();
    diagnostics.destroy();
    const channel = new MessageChannel();
    attachToyLspServer(channel.port2);
    const client = new LspClient(channel.port1);
    const binding = await attachLsp(editor, client, { uri: "file:///cart.kk" });
    out.push(...lack("LspBinding", binding));
    binding.destroy();
    client.dispose();
    return out;
  })()`);
  assert.deepEqual(missing, []);
  // Positive control: the check sees declared members at all.
  assert.ok(members.VimEditor.includes("jumpTo") && members.LspBinding.includes("refreshTokens"));
});

test("filter: false keeps the popup visible as stale on typing, never commits stale items, and closes on empty fresh response (B5)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "" });
    window.pendingResolve = null;
    window.comp = attachCompletion(editor, {
      filter: false,
      debounceMs: 250,
      triggerCharacters: ["."],
      complete: ({ text }) => new Promise((resolve) => {
        window.pendingResolve = () => {
          if (text === ".p.") resolve([{ label: ".p.event" }, { label: ".p.flow" }]);
          else if (text === ".p.f") resolve([{ label: ".p.flow", textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } }, newText: ".p.flow" } }]);
          else resolve([]);
        };
      }),
    });
    editor.focus();
  })()`);
  await key("i", "KeyI", 73, "i");
  await key(".", "Period", 190, ".");
  await key("p", "KeyP", 80, "p");
  await key(".", "Period", 190, ".");
  await waitFor("typeof window.pendingResolve === 'function'");
  await page("window.pendingResolve(); window.pendingResolve = null");
  await waitFor("comp.isOpen && !comp.popupEl.hidden && comp.popupEl.dataset.stale === undefined");

  // Narrow with 'f': popup stays open and visible, marked stale, and refuses commit.
  await key("f", "KeyF", 70, "f");
  assert.deepEqual(await page(`({
    open: comp.isOpen,
    hidden: comp.popupEl.hidden,
    stale: comp.popupEl.dataset.stale,
    accepted: comp.accept(),
  })`), { open: true, hidden: false, stale: "true", accepted: false });
  await click(".vici-completion-item");
  assert.equal(await page("editor.text()"), ".p.f", "clicking a stale item must not commit it");

  // Type 'z' so fresh response is empty -> popup closes when fresh response lands.
  await key("z", "KeyZ", 90, "z");
  await waitFor("typeof window.pendingResolve === 'function'");
  await page("window.pendingResolve(); window.pendingResolve = null");
  await waitFor("!comp.isOpen");
  assert.equal(await page("comp.popupEl.hidden"), true);
});

test("Tab and Ctrl-Y while a completion request is pending send at once and accept top item; another key cancels deferred accept without waiting (B5)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    window.attachCompletion = attachCompletion;
  })()`);

  for (const [label, pressAccept] of [
    ["Tab", () => key("Tab", "Tab", 9)],
    ["Ctrl-Y", () => key("y", "KeyY", 89, undefined, 2)],
  ]) {
    await page(`mount({ text: "" });
      window.calls = [];
      window.comp = attachCompletion(editor, {
        filter: false,
        debounceMs: 5000,
        triggerCharacters: ["."],
        complete: ({ text }) => {
          window.calls.push(text);
          if (text === ".") return [{ label: ".event" }, { label: ".flow" }];
          if (text === ".fl") return [{
            label: ".flow",
            textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: ".flow" },
          }];
          return [];
        },
      });
      editor.focus();`);
    await key("i", "KeyI", 73, "i");
    await key(".", "Period", 190, ".");
    await page("comp.open()");
    await waitFor("comp.isOpen");

    // Fast type 'f', 'l' during 5000ms debounce, then press Tab / Ctrl-Y.
    await key("f", "KeyF", 70, "f");
    await key("l", "KeyL", 76, "l");
    assert.equal(await page("comp.popupEl.dataset.stale"), "true", `${label}: popup marked stale`);
    await pressAccept();
    // Must resolve immediately without waiting for the 5000ms debounce!
    await waitFor("editor.text() === '.flow'");
    assert.equal(await page("comp.isOpen"), false, `${label}: popup closes after deferred accept`);
    assert.deepEqual(await page("window.calls.at(-1)"), ".fl");
  }

  // Any other key cancels the deferred accept and acts immediately without waiting.
  await page(`mount({ text: "" });
    window.resolvers = [];
    window.comp = attachCompletion(editor, {
      filter: false,
      debounceMs: 5000,
      complete: ({ text }) => new Promise((resolve) => {
        window.resolvers.push({ text, resolve });
      }),
    });
    editor.focus();`);
  await key("i", "KeyI", 73, "i");
  await key("f", "KeyF", 70, "f");
  await key("l", "KeyL", 76, "l");
  await key("Tab", "Tab", 9);
  await waitFor("window.resolvers.length === 1 && window.resolvers[0].text === 'fl'");
  // Type 'o' while the deferred-accept request for 'fl' is still in flight.
  await key("o", "KeyO", 79, "o");
  assert.equal(await page("editor.text()"), "flo", "ordinary typing must never wait on a pending completion");
  // Resolving the old 'fl' request must NOT accept it.
  await page(`window.resolvers[0].resolve([{ label: "flow" }])`);
  await delay(30);
  assert.equal(await page("editor.text()"), "flo");
});

/** Mount with a completion source the test answers by hand: `asks[i]({ text, resolve })`. */
async function mountAsks(options = "{}") {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    mount({ text: "" });
    window.asks = [];
    window.comp = attachCompletion(editor, {
      filter: false,
      debounceMs: 0,
      complete: ({ text }) => new Promise((resolve) => window.asks.push({ text, resolve })),
      ...${options},
    });
    editor.focus();
    editor.handle("i");
  })()`);
}

for (const [what, act, expected] of [
  ["nothing (control)", () => {}, "flow"],
  ["another key", () => key("o", "KeyO", 79, "o"), "flo"],
  ["a key vici ignores", () => key("k", "KeyK", 75, undefined, 2), "fl"],
  ["a click in the view", () => click(".vici-view"), "fl"],
  ["a click on the stale list", () => click(".vici-completion-item"), "fl"],
  ["a cursor move by the host", () => page("editor.jumpTo(0); editor.jumpTo(2)"), "fl"],
  ["a cursor move not yet drawn", () => page("editor.editor.jumpTo(0)"), "fl"],
  ["blur", () => page("document.querySelector('#outside').focus()"), "fl"],
  ["setText", () => page("editor.setText('fl'); editor.handle('A')"), "fl"],
  ["an empty paste", () => paste(""), "fl"],
  ["a paste", () => paste("x"), "flx"],
  ["the start of a composition", () => page("getSelection().collapseToStart()").then(() => preedit("漢")), "fl"],
]) {
  test(`a deferred accept and ${what}`, async () => {
    await mountAsks();
    await key("f", "KeyF", 70, "f");
    await waitFor("asks.length === 1");
    await page("asks[0].resolve([{ label: 'first' }])");
    await waitFor("comp.isOpen");
    await key("l", "KeyL", 76, "l");
    assert.equal(await page("comp.popupEl.dataset.stale"), "true");
    await key("Tab", "Tab", 9);
    await waitFor("asks.length === 2");
    await act();
    await page("asks[1].resolve([{ label: 'flow' }])");
    await delay(30);
    assert.equal(await page("editor.text()"), expected);
    assert.equal(await page("comp.isOpen && comp.popupEl.dataset.stale === 'true' && asks.length === 2"), false,
      "no list is left stale with no answer to come");
  });
}

test("completion answers that arrive out of order: only the one for the current buffer counts", async () => {
  await mountAsks();
  await key("f", "KeyF", 70, "f");
  await waitFor("asks.length === 1");
  await key("l", "KeyL", 76, "l");
  await waitFor("asks.length === 2");
  await key("Tab", "Tab", 9);
  await page("asks[0].resolve([{ label: 'first' }])");
  await delay(30);
  await assertState("editor", "insert", "fl");
  assert.equal(await page("comp.isOpen"), false);
  await page("asks[1].resolve([{ label: 'flow' }])");
  await waitFor("editor.text() === 'flow'");

  await mountAsks();
  await key("f", "KeyF", 70, "f");
  await waitFor("asks.length === 1");
  await key("l", "KeyL", 76, "l");
  await waitFor("asks.length === 2");
  await page("asks[1].resolve([{ label: 'flow' }])");
  await waitFor("comp.isOpen");
  await page("asks[0].resolve([{ label: 'first' }])");
  await delay(30);
  assert.deepEqual(await page("comp.items.map((i) => i.label)"), ["flow"]);
});

test("a server that never answers does not hold Tab: the second press is a literal tab", async () => {
  await mountAsks();
  await key("f", "KeyF", 70, "f");
  await key("Tab", "Tab", 9);
  await assertState("editor", "insert", "f");
  await key("Tab", "Tab", 9);
  await assertState("editor", "insert", "f\t");
  await key("Tab", "Tab", 9);
  await assertState("editor", "insert", "f\t\t");
});

test("a second Ctrl-Y while the server is silent cancels the wait and types nothing", async () => {
  await mountAsks("{ debounceMs: 5000 }");
  await key("s", "KeyS", 83, "s");
  await key("y", "KeyY", 89, undefined, 2);
  await key("y", "KeyY", 89, undefined, 2);
  await assertState("editor", "insert", "s");
  await page(`asks.at(-1).resolve([{ label: "NO", insertText: "NO" }])`);
  await delay(30);
  await assertState("editor", "insert", "s");
  assert.equal(await page("comp.isOpen"), false);
});

test("stepping through a stale list selects nothing stale: Down and Ctrl-N select the fresh list's first item, Up its last", async () => {
  for (const [name, code, vk, modifiers, picked] of [
    ["ArrowDown", "ArrowDown", 40, 0, 0], ["n", "KeyN", 78, 2, 0], ["ArrowUp", "ArrowUp", 38, 0, 1],
  ]) {
    await mountAsks();
    await key("f", "KeyF", 70, "f");
    await waitFor("asks.length === 1");
    await page("asks[0].resolve([{ label: 'a' }, { label: 'b' }])");
    await waitFor("comp.isOpen");
    await key("l", "KeyL", 76, "l");
    await page("comp.select(1)");
    assert.equal(await page("comp.selectedIndex"), -1, "a stale item is never selected");
    await key(name, code, vk, undefined, modifiers);
    await waitFor("asks.length === 2");
    await page("asks[1].resolve([{ label: 'flow' }, { label: 'flag' }])");
    await waitFor("comp.isOpen && comp.popupEl.dataset.stale === undefined");
    assert.equal(await page("comp.selectedIndex"), picked, name);
    assert.equal(await page("editor.text()"), "fl");
  }
});

test("repeated Down or Up on a stale list counts into the fresh one", async () => {
  for (const [keys, picked] of [
    [["ArrowDown", "ArrowDown"], 1],
    [["ArrowDown", "ArrowUp"], 1],
    [["ArrowUp", "ArrowUp"], 0],
  ]) {
    await mountAsks();
    await page(`editor.handle("<Esc>"); editor.setText("a\\nb\\nc"); editor.handle("i"); editor.handle("s")`);
    await waitFor("asks.length >= 1");
    await page(`asks.at(-1).resolve([{ label: "one" }, { label: "two" }])`);
    await waitFor("comp.isOpen && comp.popupEl.dataset.stale === undefined");
    assert.equal(await page("comp.selectedIndex"), -1, "an auto-opened list selects nothing");
    await key("t", "KeyT", 84, "t");
    assert.equal(await page("comp.popupEl.dataset.stale"), "true");
    assert.equal(await page("editor.text()"), "sta\nb\nc");
    for (const name of keys) {
      await key(name, name, name === "ArrowDown" ? 40 : 38);
    }
    await waitFor("asks.length >= 2");
    await page(`asks.at(-1).resolve([{ label: "one" }, { label: "two" }])`);
    await waitFor("comp.isOpen && comp.popupEl.dataset.stale === undefined");
    assert.equal(await page("comp.selectedIndex"), picked, keys.join(" "));
    assert.equal(await page("editor.text()"), "sta\nb\nc");
  }
});

test("a host that redraws from onChange does not close the stale list between keys", async () => {
  await page(`window.remount = window.mount;
    window.mount = (o) => window.remount({ ...o, onChange: () => window.editor?.render() })`);
  await mountAsks();
  await key("f", "KeyF", 70, "f");
  await waitFor("asks.length === 1");
  await page("asks[0].resolve([{ label: 'first' }])");
  await waitFor("comp.isOpen");
  await key("l", "KeyL", 76, "l");
  assert.equal(await page("comp.isOpen"), true);
});

test("the completion popup follows the caret when the page scrolls, and destroy drops that listener", async () => {
  await loadSheet();
  await page(`(() => {
    const spacer = document.createElement("div");
    spacer.style.height = "800px";
    document.body.insertBefore(spacer, document.getElementById("host"));
  })()`);
  await mountAsks();
  await key("f", "KeyF", 70, "f");
  await waitFor("asks.length >= 1");
  await page(`asks.at(-1).resolve([{ label: "flow" }, { label: "flag" }])`);
  await waitFor("comp.isOpen");
  // Focusing the editor scrolls it into view. Measure from the top of the page,
  // where the caret is below the spacer, then scroll it up. The scroll event
  // that moves the popup arrives on the next frame.
  const frames = () => page("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await page("window.scrollTo(0, 0)");
  await frames();
  const before = await page(`({
    popup: comp.popupEl.getBoundingClientRect().top,
    caret: editor.cursorEl.getBoundingClientRect().top,
    windowListeners: getEventListeners(window).scroll?.length ?? 0,
    documentListeners: getEventListeners(document).scroll?.length ?? 0,
    scrollY: window.scrollY,
  })`);
  assert.equal(before.scrollY, 0);
  await page("window.scrollTo(0, 400)");
  await frames();
  const after = await page(`({
    popup: comp.popupEl.getBoundingClientRect().top,
    caret: editor.cursorEl.getBoundingClientRect().top,
    scrollY: window.scrollY,
  })`);
  assert.equal(after.scrollY, 400);
  assert.ok(Math.abs(before.caret - after.caret - 400) < 2, `caret ${before.caret} -> ${after.caret}`);
  assert.ok(
    Math.abs((before.popup - after.popup) - (before.caret - after.caret)) < 2,
    `popup ${before.popup}->${after.popup} caret ${before.caret}->${after.caret}`,
  );
  await page("comp.destroy()");
  const left = await page(`({
    window: getEventListeners(window).scroll?.length ?? 0,
    document: getEventListeners(document).scroll?.length ?? 0,
  })`);
  assert.equal(left.window, before.windowListeners - 1);
  assert.equal(left.document, before.documentListeners - 1);
});

test("the completion popup stays inside the page when a scrollbar covers part of the viewport", async () => {
  await command("Emulation.setDeviceMetricsOverride", { width: 400, height: 300, deviceScaleFactor: 1, mobile: false });
  try {
    await loadSheet();
    await page(`document.body.style.height = "4000px"`);
    const label = "W".repeat(40);
    const detail = "D".repeat(40);
    await mountAsks();
    await page(`editor.handle("x"); editor.handle(".")`);
    await waitFor("asks.length > 0");
    await page(`asks.at(-1).resolve([{ label: ${JSON.stringify(label)}, detail: ${JSON.stringify(detail)} }])`);
    await waitFor("comp.isOpen");
    const box = await page(`({
      popup: comp.popupEl.getBoundingClientRect().toJSON(),
      clientWidth: document.documentElement.clientWidth,
      innerWidth: window.innerWidth,
    })`);
    assert.ok(box.clientWidth < box.innerWidth, `scrollbar should narrow the page: client ${box.clientWidth}, inner ${box.innerWidth}`);
    assert.ok(box.popup.left >= 0 && box.popup.right <= box.clientWidth + 0.5, `${box.popup.left}..${box.popup.right} in ${box.clientWidth}`);
    assert.ok(box.popup.width <= box.clientWidth - 8 + 0.5, `width ${box.popup.width} exceeds the page`);
  } finally {
    await command("Emulation.clearDeviceMetricsOverride");
  }
});

for (const width of [1440, 800, 400]) {
  test(`the completion popup fits a ${width} px viewport, at the caret when there is room (B11)`, async () => {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 600, deviceScaleFactor: 1, mobile: false });
    try {
      await loadSheet();
      const item = { label: ".payload.amount_total", kind: 5, detail: "100% of rows, number, for example 1250 or 99" };
      // The caret at the first column, then near the right edge.
      for (const columns of [0, Math.floor(width / 8) - 4]) {
        await mountAsks();
        await page(`editor.setText("x".repeat(${columns})); editor.handle("A")`);
        await key("n", "KeyN", 78, undefined, 2);
        await waitFor("asks.length > 0");
        await page(`asks.at(-1).resolve([${JSON.stringify(item)}, { label: "b" }])`);
        await waitFor("comp.isOpen");
        const { popup, caret, view } = await page(`({
          popup: comp.popupEl.getBoundingClientRect().toJSON(),
          caret: editor.cursorEl.getBoundingClientRect().toJSON(),
          view: document.documentElement.clientWidth,
        })`);
        assert.ok(popup.width > 220, `the popup is wider than the old guess: ${popup.width}`);
        assert.ok(popup.left >= 0 && popup.right <= view, `${popup.left}..${popup.right} in ${view}`);
        if (caret.left + popup.width < view - 4) assert.equal(popup.left, Math.max(4, caret.left));
        else assert.ok(popup.right >= view - 5, "no further left than it has to be");
      }
    } finally {
      await command("Emulation.clearDeviceMetricsOverride");
    }
  });
}

test("Ctrl-[ is Escape to the host: it closes the list, cancels a pending request, and leaves the ex line and a leader sequence (B7)", async () => {
  // vici decides whether the mode ends; only the host's half is asserted.
  const ctrlBracket = () => key("[", "BracketLeft", 219, undefined, 2);
  await mountAsks();
  await key("f", "KeyF", 70, "f");
  await waitFor("asks.length === 1");
  await page("asks[0].resolve([{ label: 'first' }])");
  await waitFor("comp.isOpen");
  await ctrlBracket();
  assert.equal(await page("comp.isOpen"), false, "an open list closes");

  await mountAsks();
  await key("f", "KeyF", 70, "f");
  await waitFor("asks.length === 1");
  await ctrlBracket();
  await page("asks[0].resolve([{ label: 'first' }])");
  await delay(30);
  assert.equal(await page("comp.isOpen"), false, "an awaited list never opens");

  await page("mount(); editor.focus()");
  await key(":", "Semicolon", 186, ":", 8);
  await key("w", "KeyW", 87, "w");
  await ctrlBracket();
  assert.equal(await page("exLine()"), null);
  await key("\\", "Backslash", 220, "\\");
  assert.deepEqual(await page("editor.keysAfter().map((next) => next.keys)"), ["F"]);
  await ctrlBracket();
  assert.deepEqual(await page("[editor.keysAfter().length > 0, editor.message]"), [false, ""]);
});

test("Ctrl-E cancels debounced and in-flight completion requests, stays closed until next edit, and passes through when idle (B4)", async () => {
  await page(`(async () => {
    const { attachCompletion } = window.modules.index;
    window.attachCompletion = attachCompletion;
  })()`);

  // 1. During debounce window: Ctrl-E cancels before complete() is ever called.
  await page(`mount({ text: "" });
    window.calls = 0;
    window.seenKeys = [];
    window.comp = attachCompletion(editor, {
      debounceMs: 60,
      complete: () => { window.calls += 1; return [{ label: "flow" }]; },
    });
    editor.addHook({ onKey: (k) => { window.seenKeys.push(k); } });
    editor.focus();`);
  await key("i", "KeyI", 73, "i");
  // Idle in insert mode (nothing pending or open): Ctrl-E is left alone and reaches downstream hooks.
  await key("e", "KeyE", 69, undefined, 2);
  assert.deepEqual(await page("window.seenKeys"), ["i", "<C-e>"]);

  await page("window.seenKeys = []");
  await key("f", "KeyF", 70, "f");
  await key("e", "KeyE", 69, undefined, 2);
  await delay(120);
  assert.equal(await page("comp.isOpen"), false, "popup must not open after Ctrl-E during debounce");
  assert.equal(await page("window.calls"), 0, "debounced request must be cancelled before firing");
  assert.equal(await page("window.seenKeys.includes('<C-e>')"), false, "Ctrl-E is consumed while cancelling");

  // Next edit opens completions again.
  await key("l", "KeyL", 76, "l");
  await waitFor("comp.isOpen");
  assert.equal(await page("comp.items[0].label"), "flow");

  // 2. During an in-flight async request: Ctrl-E cancels it so late arrival stays closed.
  await page(`mount({ text: "" });
    window.resolvers = [];
    window.comp = attachCompletion(editor, {
      debounceMs: 0,
      complete: () => new Promise((resolve) => window.resolvers.push(resolve)),
    });
    editor.focus();`);
  await key("i", "KeyI", 73, "i");
  await key("f", "KeyF", 70, "f");
  await waitFor("window.resolvers.length === 1");
  await key("e", "KeyE", 69, undefined, 2);
  await page(`window.resolvers[0]([{ label: "flow" }])`);
  await delay(30);
  assert.equal(await page("comp.isOpen"), false, "late response after in-flight Ctrl-E must stay closed");

  // Next edit opens again once resolved.
  await key("l", "KeyL", 76, "l");
  await waitFor("window.resolvers.length === 2");
  await page(`window.resolvers[1]([{ label: "flow" }])`);
  await waitFor("comp.isOpen");
  assert.equal(await page("comp.items[0].label"), "flow");
});

test("accepting a completion ending in a trigger character re-triggers completion, and server-declared space triggers only when declared (B2)", async () => {
  await page(`(async () => {
    const { attachLsp, LspClient } = window.modules.index;
    window.attachLsp = attachLsp;
    window.LspClient = LspClient;
  })()`);

  // 1. Server declares [":", " "]: accepting "stream:" re-triggers with triggerCharacter ":",
  //    accepting "login" does not, and typing " " triggers with triggerCharacter " ".
  await page(`(async () => {
    mount({ text: "" });
    window.seenContexts = [];
    const ch = new MessageChannel();
    let doc = "";
    ch.port2.onmessage = ({ data: msg }) => {
      if (msg.method === "initialize") {
        ch.port2.postMessage({
          jsonrpc: "2.0",
          id: msg.id,
          result: { capabilities: { completionProvider: { triggerCharacters: [":", " "] } } },
        });
      } else if (msg.method === "textDocument/didOpen") {
        doc = msg.params.textDocument.text;
      } else if (msg.method === "textDocument/didChange") {
        doc = msg.params.contentChanges[0].text;
      } else if (msg.method === "textDocument/completion") {
        window.seenContexts.push({ doc, ctx: msg.params.context });
        let items = [];
        if (doc === "str") items = [{ label: "stream:" }];
        else if (doc === "stream:") items = [{ label: "checkout" }, { label: "login" }];
        else if (doc.endsWith(" ")) items = [{ label: "where" }];
        ch.port2.postMessage({ jsonrpc: "2.0", id: msg.id, result: { isIncomplete: false, items } });
      }
    };
    window.client1 = new LspClient(ch.port1);
    window.lsp1 = await attachLsp(editor, window.client1, {
      uri: "file:///b2.kk",
      semanticTokens: false,
      debounceMs: 0,
      filter: false,
    });
    editor.focus();
  })()`);
  await page('editor.handle("i"); editor.handle("s"); editor.handle("t"); editor.handle("r")');
  await waitFor("lsp1.completion.isOpen && lsp1.completion.items[0]?.label === 'stream:'");
  await page('editor.handle("<Tab>")');
  assert.equal(await page("editor.text()"), "stream:");
  // Re-triggered automatically as if ":" had been typed.
  await waitFor("lsp1.completion.isOpen && lsp1.completion.items[0]?.label === 'checkout'");
  assert.deepEqual(await page("window.seenContexts.at(-1)"), {
    doc: "stream:",
    ctx: { triggerKind: 2, triggerCharacter: ":" },
  });

  // Accepting a non-trigger completion ("checkout") stays closed and does not re-trigger.
  await page("window.beforeAccept = window.seenContexts.length; editor.handle('<Tab>')");
  assert.equal(await page("editor.text()"), "stream:checkout");
  await delay(40);
  assert.equal(await page("lsp1.completion.isOpen"), false);
  assert.equal(await page("window.seenContexts.length"), await page("window.beforeAccept"));

  // Typing space when declared in triggerCharacters triggers completion with triggerCharacter " ".
  await page('editor.handle(" ")');
  await waitFor("lsp1.completion.isOpen && lsp1.completion.items[0]?.label === 'where'");
  assert.deepEqual(await page("window.seenContexts.at(-1)"), {
    doc: "stream:checkout ",
    ctx: { triggerKind: 2, triggerCharacter: " " },
  });
  await page("lsp1.destroy(); client1.dispose()");

  // 2. Host/server that does NOT declare " " sees no change: space closes and does not request.
  await page(`(async () => {
    mount({ text: "" });
    window.noSpaceCalls = [];
    const ch = new MessageChannel();
    ch.port2.onmessage = ({ data: msg }) => {
      if (msg.method === "initialize") {
        ch.port2.postMessage({
          jsonrpc: "2.0",
          id: msg.id,
          result: { capabilities: { completionProvider: { triggerCharacters: [":"] } } },
        });
      } else if (msg.method === "textDocument/completion") {
        window.noSpaceCalls.push(msg.params.context);
        ch.port2.postMessage({ jsonrpc: "2.0", id: msg.id, result: { isIncomplete: false, items: [{ label: "status" }] } });
      }
    };
    window.client2 = new LspClient(ch.port1);
    window.lsp2 = await attachLsp(editor, window.client2, {
      uri: "file:///b2-nospace.kk",
      semanticTokens: false,
      debounceMs: 0,
    });
    editor.focus();
  })()`);
  await page('editor.handle("i"); editor.handle("s")');
  await waitFor("lsp2.completion.isOpen");
  await page("window.callsBeforeSpace = window.noSpaceCalls.length; editor.handle(' ')");
  await delay(40);
  assert.equal(await page("lsp2.completion.isOpen"), false, "undeclared space must close the popup");
  assert.equal(await page("window.noSpaceCalls.length"), await page("window.callsBeforeSpace"), "undeclared space must not request completion");
  await page("lsp2.destroy(); client2.dispose()");
});

test("completion contract: a Plain range replacement is its own undo and redo step", async () => {
  await mountPlain("é old\nlast");
  await page(`window.changes = [];
    window.replacement = "new\\nrow";
    editor.addHook({ onEdit(text, edits, _editor, info) {
      changes.push([text, edits.length, info.origin, info.undoGroupId]);
    } });
    editor.jumpTo(11);
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0,
      complete: () => [{
        label: "lastword",
        textEdit: { range: { start: { line: 0, character: 2 }, end: { line: 1, character: 1 } },
          newText: window.replacement },
      }],
    });`);
  await key("t", "KeyT", 84, "t");
  await waitFor("comp.isOpen");
  assert.equal(await page("comp.selectedIndex"), -1);
  await key("Tab", "Tab", 9);
  assert.deepEqual(await page("[editor.text(), editor.cursor]"), ["é new\nrowastt", 10]);
  const [typed, accepted] = await page("changes");
  assert.deepEqual(typed.slice(0, 3), ["é old\nlastt", 1, "typed"]);
  assert.equal(typeof typed[3], "number");
  assert.deepEqual(accepted, ["é new\nrowastt", 1, "completion", null]);
  assert.equal(await page("changes.length"), 2);

  await key("!", "Digit1", 49, "!", SHIFT);
  await key("z", "KeyZ", 90, undefined, CTRL);
  assert.deepEqual(await page("[editor.text(), editor.cursor]"), ["é new\nrowastt", 10]);
  await key("z", "KeyZ", 90, undefined, CTRL);
  assert.deepEqual(await page("[editor.text(), editor.cursor]"), ["é old\nlastt", 12]);
  // An open, selected item must not steal Ctrl+Y from Plain's redo.
  await page("window.replacement = 'a different completion'; comp.open()");
  await waitFor("comp.isOpen && comp.selectedIndex === 0");
  await key("y", "KeyY", 89, undefined, CTRL);
  assert.deepEqual(await page("[editor.text(), editor.cursor, comp.isOpen]"), ["é new\nrowastt", 10, false]);
  await key("z", "KeyZ", 90, undefined, CTRL);
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "é old\nlast");
});

test("completion contract: Plain Enter needs a selection and Shift+Enter remains a newline", async () => {
  await mountPlain("");
  await page(`window.comp = window.modules.index.attachCompletion(editor, {
    debounceMs: 0, complete: () => [{ label: "status" }],
  });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  await key("Enter", "Enter", 13);
  assert.deepEqual(await page("[editor.text(), comp.isOpen]"), ["s\n", false]);

  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  await key("ArrowDown", "ArrowDown", 40);
  assert.equal(await page("comp.selectedIndex"), 0);
  await key("Enter", "Enter", 13);
  assert.deepEqual(await page("[editor.text(), comp.isOpen]"), ["s\nstatus", false]);

  await page("comp.open()");
  await waitFor("comp.isOpen && comp.selectedIndex === 0");
  await key("Enter", "Enter", 13, undefined, SHIFT);
  assert.deepEqual(await page("[editor.text(), comp.isOpen]"), ["s\nstatus\n", false]);
});

test("completion contract: Plain Tab with an answer pending leaves focus navigation alone", async () => {
  await mountPlain("");
  await page(`window.resolve = null;
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, complete: () => new Promise((done) => { window.resolve = done; }),
    });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("window.resolve !== null");
  await key("Tab", "Tab", 9);
  assert.equal(await page("document.activeElement === editor.view"), false);
  await page("window.resolve([{ label: 'status' }]);");
  assert.deepEqual(await page("[editor.text(), comp.isOpen]"), ["s", false]);
});

test("completion contract: Plain Escape dismisses a live popup", async () => {
  await mountPlain("");
  await page(`window.comp = window.modules.index.attachCompletion(editor, {
    debounceMs: 0, complete: () => [{ label: "status" }],
  });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  assert.deepEqual(await page(`[
    !editor.view.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true, cancelable: true,
    })), comp.isOpen, editor.text(), document.activeElement === editor.view,
  ]`), [true, false, "s", true]);
});

test("completion contract: Plain Escape cancels an unseen answer and reaches the host", async () => {
  await mountPlain("");
  await page(`window.escapeHandled = false;
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.defaultPrevented) window.escapeHandled = true;
    });
    window.resolve = null;
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, complete: () => new Promise((done) => { window.resolve = done; }),
    });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("window.resolve !== null");
  assert.equal(await page("comp.popupEl.hidden"), true);
  await key("Escape", "Escape", 27);
  await page("window.resolve([{ label: 'status' }])");
  assert.deepEqual(await page("[escapeHandled, comp.isOpen, editor.text()]"), [true, false, "s"]);
});

test("completion contract: Plain Tab on a visible stale list holds focus without accepting", async () => {
  await mountPlain("");
  await page(`window.resolve = null;
    window.comp = window.modules.index.attachCompletion(editor, {
      filter: false, debounceMs: 0,
      complete: ({ text }) => text === "s" ? [{ label: "start" }]
        : new Promise((done) => { window.resolve = done; }),
    });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  await key("t", "KeyT", 84, "t");
  await waitFor("window.resolve !== null && comp.popupEl.dataset.stale === 'true'");
  await key("Tab", "Tab", 9);
  assert.deepEqual(await page("[document.activeElement === editor.view, comp.isOpen, editor.text()]"),
    [true, true, "st"]);
  await page("window.resolve([{ label: 'status' }])");
  assert.equal(await page("editor.text()"), "st", "Tab must not accept the unseen answer");
  await waitFor("comp.isOpen && !comp.popupEl.dataset.stale");
  await key("Tab", "Tab", 9);
  await assertState("editor", "plain", "status");
});

test("completion contract: Plain selection blocks open, keep, accept and an answer in flight", async () => {
  await mountPlain("start");
  await page(`window.asks = [];
    window.comp = window.modules.index.attachCompletion(editor, {
      complete: () => new Promise((resolve) => asks.push(resolve)),
    });
    editor.jumpTo(5);`);
  await key("ArrowLeft", "ArrowLeft", 37, undefined, SHIFT);
  // Restore eligibility in the same task. A rejected open must not have
  // queued a request that becomes valid by the time its microtask runs.
  await page("comp.open(); editor.editor.performPlain({ op: 'select', anchor: 4, cursor: 4 })");
  assert.equal(await page("asks.length"), 0, "a selected buffer range is ineligible");
  await key("ArrowRight", "ArrowRight", 39);
  await page("comp.open()");
  await waitFor("asks.length === 1");
  await page("asks[0]([{ label: 'starter' }])");
  await waitFor("comp.isOpen");

  // Keep the same caret and text while extending the range from the other
  // end, so a context check using only text and caret cannot detect it.
  const selectWithoutRender = "editor.editor.performPlain({ op: 'select', anchor: 0, cursor: 5 })";
  await page(`${selectWithoutRender}; editor.render()`);
  assert.equal(await page("comp.isOpen"), false, "selection alone closes the popup on draw");

  await key("ArrowRight", "ArrowRight", 39);
  await page("comp.open()");
  await waitFor("asks.length === 2");
  await page("asks[1]([{ label: 'starter' }])");
  await waitFor("comp.isOpen");
  assert.deepEqual(await page(`${selectWithoutRender}; [comp.accept(), editor.text()]`),
    [false, "start"], "accept checks eligibility without waiting for a render");

  await key("ArrowRight", "ArrowRight", 39);
  await page("comp.open()");
  await waitFor("asks.length === 3");
  await page(`${selectWithoutRender}; asks[2]([{ label: 'starter' }])`);
  assert.equal(await page("comp.isOpen"), false, "the async answer checks eligibility again");
});

test("completion contract: Plain preedit dismisses the list and committed IME text requests again", async () => {
  await mountPlain("");
  await page(`window.calls = [];
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, wordPattern: /[\\p{L}]+$/u,
      complete: ({ text }) => {
        calls.push(text);
        return [{ label: text + "語" }];
      },
    });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  await preedit("日");
  assert.deepEqual(await page("[editor.composing, comp.isOpen, editor.text()]"), [true, false, "s"]);
  await page("comp.open()");
  assert.deepEqual(await page("calls"), ["s"]);
  await command("Input.insertText", { text: "日" });
  await waitFor("comp.isOpen && calls.at(-1) === 's日'");
  assert.deepEqual(await page("calls"), ["s", "s日"]);
});

test("completion contract: Plain never accepts over a pending native selection", async () => {
  await mountPlain("start");
  await page(`editor.jumpTo(5);
    window.comp = window.modules.index.attachCompletion(editor, {
      complete: () => [{ label: "starter" }],
    });
    comp.open();`);
  await waitFor("comp.isOpen");
  assert.deepEqual(await page(`[
    document.execCommand("selectAll"), getSelection().toString(), comp.accept(), editor.text(),
  ]`, true), [true, "start", false, "start"]);
});

test("completion contract: Plain idle closes undo grouping without invalidating the request", async () => {
  await mountPlain("");
  await page(`window.resolve = null;
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, complete: () => new Promise((done) => { window.resolve = done; }),
    });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("window.resolve !== null && editor.editor.undoGroupId !== null");
  await waitFor("editor.editor.undoGroupId === null");
  await page("window.resolve([{ label: 'status' }]);");
  await waitFor("comp.isOpen");
  await key("Tab", "Tab", 9);
  await assertState("editor", "plain", "status");
  await key("z", "KeyZ", 90, undefined, CTRL);
  await assertState("editor", "plain", "s");
});

test("completion contract: vi notifications distinguish typing, a host edit and group identity", async () => {
  await page(`mount({ text: "" });
    window.reports = [];
    window.calls = [];
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, complete: ({ text }) => {
        calls.push(text);
        return [{ label: text + "zz" }];
      },
    });
    editor.addHook({ onEdit(text, _edits, _editor, { origin, undoGroupId }) {
      reports.push([text, origin, undoGroupId]);
    } });
    editor.focus();`);
  await key("i", "KeyI", 73, "i");
  await key("a", "KeyA", 65, "a");
  await waitFor("comp.isOpen");
  await key("b", "KeyB", 66, "b");
  await waitFor("comp.isOpen && calls.at(-1) === 'ab'");
  await page("editor.applyEdits([{ from: 2, to: 2, text: 'c' }]); editor.render()");
  await waitFor("comp.isOpen && calls.at(-1) === 'abc'");
  await key("d", "KeyD", 68, "d");
  await waitFor("comp.isOpen");
  const [a, b, host, d] = await page("reports");
  assert.deepEqual([a.slice(0, 2), b.slice(0, 2), host.slice(0, 2), d.slice(0, 2)],
    [["a", "typed"], ["ab", "typed"], ["abc", "host"], ["abcd", "typed"]]);
  assert.equal(typeof a[2], "number");
  assert.equal(a[2], b[2]);
  assert.notEqual(host[2], b[2]);
  assert.equal(host[2], d[2]);
});

test("completion contract: Plain host edits close a list and only typing requests again", async () => {
  await mountPlain("");
  await page(`window.calls = [];
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0,
      complete: ({ text }) => {
        calls.push(text);
        return [{ label: text + "zz" }];
      },
    });`);
  await key("a", "KeyA", 65, "a");
  await waitFor("comp.isOpen");
  await page("editor.applyEdits([{ from: 1, to: 1, text: 'b' }]); editor.render()");
  assert.deepEqual(await page("[comp.isOpen, calls]"), [false, ["a"]]);
  await key("c", "KeyC", 67, "c");
  await waitFor("comp.isOpen");
  assert.deepEqual(await page("calls"), ["a", "abc"]);
  await key("Tab", "Tab", 9);
  assert.deepEqual(await page("[editor.text(), comp.isOpen, calls]"), ["abczz", false, ["a", "abc"]]);
});

test("completion contract: Plain does not refresh a superseded typing notification", async () => {
  await page(`mount({ input: new window.modules.vici.Plain(), text: "", onChange(text) {
      if (text === "s") editor.applyEdits([{ from: 1, to: 1, text: "t" }]);
    } });
    window.calls = [];
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, complete: ({ text }) => {
        calls.push(text);
        return [{ label: "status" }];
      },
    });
    editor.focus();`);
  await key("s", "KeyS", 83, "s");
  assert.deepEqual(await page("[editor.text(), comp.isOpen, calls]"), ["st", false, []]);
});

for (const [name, initial, caret, host, expected] of [
  ["host edits restore identical text and caret", "", 0, `
    editor.applyEdits([{ from: 1, to: 1, text: "t" }]);
    editor.applyEdits([{ from: 1, to: 2, text: "" }]);`, ["s", 1]],
  ["a net-zero host batch emits no nested notification", "", 0, `
    editor.batch(() => {
      editor.applyEdits([{ from: 1, to: 1, text: "t" }]);
      editor.applyEdits([{ from: 1, to: 2, text: "" }]);
    });`, ["s", 1]],
  ["a host jump moves the caret", "ab ", 3, "editor.jumpTo(2);", ["ab s", 2]],
  ["host jumps return to the same caret", "ab ", 3, "editor.jumpTo(2); editor.jumpTo(4);", ["ab s", 4]],
]) {
  test(`completion contract: Plain ignores superseded typing when ${name}`, async () => {
    await page(`let changed = false;
      mount({ input: new window.modules.vici.Plain(), text: ${JSON.stringify(initial)}, onChange() {
        if (changed) return;
        changed = true;
        ${host}
      } });
      window.calls = [];
      window.comp = window.modules.index.attachCompletion(editor, {
        debounceMs: 0, complete: ({ text, cursor, prefix }) => {
          calls.push([text, cursor]);
          return [{ label: prefix + "tatus" }];
        },
      });
      editor.focus(); editor.jumpTo(${caret});`);
    await key("s", "KeyS", 83, "s");
    assert.deepEqual(await page("[editor.text(), editor.cursor, comp.isOpen, calls]"), [...expected, false, []]);
  });
}

const netZeroCompletionBatch = (at) => `editor.batch(() => {
  editor.applyEdits([{ from: ${at}, to: ${at}, text: "x" }]);
  editor.applyEdits([{ from: ${at}, to: ${at + 1}, text: "" }]);
});`;

for (const [path, usePopup] of [
  ["redraw", "editor.render(); true"],
  ["accept before redraw", "!comp.accept()"],
]) {
  test(`completion contract: Plain net-zero host batch invalidates a visible list on ${path}`, async () => {
    await mountPlain("");
    await page(`window.reports = [];
      editor.addHook({ onEdit: (text) => reports.push(text) });
      window.comp = window.modules.index.attachCompletion(editor, {
        debounceMs: 0, complete: () => [{ label: "start" }],
      });`);
    await key("s", "KeyS", 83, "s");
    await waitFor("comp.isOpen");
    await page(`editor.applyEdits([{ from: 0, to: 1, text: "s" }])`);
    assert.equal(await page("comp.isOpen"), true, "a no-op replacement leaves the list valid");
    assert.equal(await page(`${netZeroCompletionBatch(1)} ${usePopup}`), true);
    assert.deepEqual(await page("[editor.text(), editor.cursor, comp.isOpen, comp.popupEl.hidden, reports]"),
      ["s", 1, false, true, ["s"]]);
    await key("Tab", "Tab", 9);
    assert.deepEqual(await page("[document.activeElement === editor.view, editor.text()]"), [false, "s"]);
  });
}

test("completion contract: Plain discards an in-flight reply after a direct net-zero host batch without redraw", async () => {
  await mountPlain("");
  await page(`window.reply = null;
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, complete: () => new Promise((resolve) => { window.reply = resolve; }),
    });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("window.reply !== null");
  await page(`${netZeroCompletionBatch(1)} window.reply([{ label: 'start' }])`);
  assert.deepEqual(await page("[editor.text(), editor.cursor, comp.isOpen, comp.popupEl.hidden]"),
    ["s", 1, false, true]);
});

test("completion contract: Plain keeps an explicit request made after the host mutation", async () => {
  await page(`mount({ input: new window.modules.vici.Plain(), text: "", onChange(text) {
      if (text === "st") comp.open();
    } });
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, complete: ({ text }) => [{ label: text + "art" }],
    });
    editor.focus();`);
  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  await page(`editor.applyEdits([{ from: 1, to: 1, text: "t" }]); editor.render()`);
  await waitFor("comp.isOpen && comp.items[0].label === 'start'");
  await key("Tab", "Tab", 9);
  await assertState("editor", "plain", "start");
});

test("completion contract: a Plain host move supersedes typing still inside a batch", async () => {
  await mountPlain("");
  await page(`window.calls = [];
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, complete: ({ text }) => {
        calls.push(text);
        return [{ label: text + "art" }];
      },
    });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("comp.isOpen");
  assert.equal(await page(`editor.batch(() => {
    commit("t");
    editor.jumpTo(1);
    return comp.isOpen;
  })`), false, "the jump closes the old list before the typing notification");
  assert.deepEqual(await page("[editor.text(), editor.cursor, comp.isOpen, calls]"), ["st", 1, false, ["s"]]);
});

for (const [name, callback, caret, keepRequest] of [
  ["an older visible list after a net-zero batch", netZeroCompletionBatch(2), 2, false],
  ["an older visible list after a host jump", "editor.jumpTo(0);", 0, false],
  ["a request made before a same-context batch", `comp.open(); ${netZeroCompletionBatch(2)}`, 2, false],
  ["only the old list when a newer request survives", `${netZeroCompletionBatch(2)} comp.open();`, 2, true],
]) {
  test(`completion contract: superseded Plain notification retires ${name}`, async () => {
    await page(`mount({ input: new window.modules.vici.Plain(), text: "", onChange(text) {
      if (text === "st") { ${callback} }
    } });
    window.calls = [];
    window.resolveFresh = null;
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0,
      complete: ({ text }) => {
        calls.push(text);
        if (text === "s") return [{ label: "start" }];
        return new Promise((resolve) => { window.resolveFresh = resolve; });
      },
    });
    editor.focus();`);
    await key("s", "KeyS", 83, "s");
    await waitFor("comp.isOpen");
    await key("t", "KeyT", 84, "t");
    assert.deepEqual(await page("[editor.text(), editor.cursor, comp.isOpen, comp.popupEl.hidden, calls]"),
      ["st", caret, false, true, keepRequest ? ["s", "st"] : ["s"]]);
    if (keepRequest) {
      await page("window.resolveFresh([{ label: 'status' }])");
      await waitFor("comp.isOpen && comp.items[0].label === 'status'");
      await key("Tab", "Tab", 9);
      await assertState("editor", "plain", "status");
    } else {
      await key("Tab", "Tab", 9);
      assert.deepEqual(await page("[document.activeElement === editor.view, editor.text()]"), [false, "st"]);
    }
  });
}

test("completion contract: a joined host edit never becomes vi replayable text", async () => {
  await page(`mount({ text: "left\\nright" });
    editor.focus();
    editor.handle("i"); editor.handle("s");
    editor.applyEdits([{ from: 0, to: 1, text: "xx" }], { joinInsert: true, cursorAfter: 0 });
    editor.render();
    window.comp = window.modules.index.attachCompletion(editor, {
      complete: () => [{
        label: "done",
        textEdit: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } },
          newText: "done" },
      }],
    });
    comp.open();`);
  await waitFor("comp.isOpen");
  await key("y", "KeyY", 89, undefined, CTRL);
  await assertState("editor", "insert", "doneleft\nright");
  await page('editor.handle("<Esc>"); editor.handle("j"); editor.handle("0"); editor.handle(".")');
  await assertState("editor", "normal", "doneleft\nsright");
});

test("completion contract: accepting a Plain suggestion with a trigger requests exactly once", async () => {
  await mountPlain("");
  await page(`window.calls = [];
    window.comp = window.modules.index.attachCompletion(editor, {
      debounceMs: 0, triggerCharacters: [":"],
      complete: ({ text, triggerCharacter }) => {
        calls.push([text, triggerCharacter]);
        return [{ label: text.endsWith(":") ? "value" : "key:" }];
      },
    });`);
  await key("k", "KeyK", 75, "k");
  await waitFor("comp.isOpen");
  await page("editor.batch(() => comp.accept())");
  await waitFor("comp.isOpen && comp.items[0].label === 'value'");
  assert.deepEqual(await page("calls"), [["k", null], ["key:", ":"]]);
});

test("completion contract: accepting an item invalidates another list for the old buffer", async () => {
  await mountPlain("");
  await page(`const { attachCompletion } = window.modules.index;
    window.first = attachCompletion(editor, { debounceMs: 0, complete: () => [{ label: "start" }] });
    window.second = attachCompletion(editor, { debounceMs: 0, complete: () => [{ label: "status" }] });`);
  await key("s", "KeyS", 83, "s");
  await waitFor("first.isOpen && second.isOpen");
  await key("Tab", "Tab", 9);
  assert.deepEqual(await page("[editor.text(), first.isOpen, second.isOpen]"), ["start", false, false]);
});

test("completion contract: Plain LSP completes without firing format-on-insert-leave", async () => {
  await mountPlain("");
  await page(`(async () => { window.events = [];
    const client = {
      initialized: true,
      capabilities: { documentFormattingProvider: true },
      didOpen(_uri, _language, text) { events.push(["open", text]); },
      didChange(_uri, text) { events.push(["change", text]); },
      didClose() {},
      onDiagnostics: () => () => {},
      completion() { return [{ label: "status" }]; },
      formatting() { events.push(["format"]); return []; },
    };
    window.lsp = await window.modules.index.attachLsp(editor, client, {
      formatOnInsertLeave: true, debounceMs: 0,
    }); })()`);
  await key("s", "KeyS", 83, "s");
  await waitFor("lsp.completion.isOpen");
  await key("Tab", "Tab", 9);
  await key("Escape", "Escape", 27);
  assert.deepEqual(await page("events"), [["open", ""], ["change", "s"], ["change", "status"]]);
});

const typed = (...names) => page(`${JSON.stringify(names)}.forEach((name) => editor.handle(name))`);
const panel = (expression) => page(`(() => { const dialog = document.querySelector(".vici-keys"); return ${expression}; })()`);

test("a host's key runs once its edit is reported and drawn, with the count", async () => {
  await page(`window.seen = [];
    mount({ text: "one two", onChange: (text) => seen.push(["change", text]) });
    editor.bind("gra", { does: "fix", group: "Code", run: (given, { count }) => {
      seen.push(["run", given === editor, count, editor.text(), editor.code.textContent.trim()]);
    } });`);
  await typed(..."gra");
  await typed(..."3gra");
  assert.deepEqual(await page("seen"), [["run", true, null, "one two", "one two"], ["run", true, 3, "one two", "one two"]]);
  // A macro reports its keys together, so each run sees where it ended.
  await typed(..."qaxgraq");
  await page("seen.length = 0");
  await typed(..."2@a");
  assert.deepEqual(await page("seen"), [["change", " two"], ["run", true, null, " two", "two"], ["run", true, null, " two", "two"]]);
});

test("bindings come off in any order and give back what they replaced", async () => {
  await page(`window.seen = [];
    mount({ text: "one two" });
    window.on = (keys, name, modes) => editor.bind(keys, { does: name, group: "Code", modes, run: () => seen.push(name) });
    window.first = on("x", "first");
    window.second = on("x", "second");
    first(); first();`);
  await typed("x");
  assert.deepEqual(await page("[seen, editor.text()]"), [["second"], "one two"]);
  await page("second()");
  await typed("x");
  assert.deepEqual(await page("[seen, editor.text()]"), [["second"], "ne two"]);
  // One that takes itself off isn't run again by the rest of the macro.
  await page(`seen.length = 0; window.once = editor.bind("gz", { does: "once", group: "Code", run: () => { once(); seen.push("once"); } })`);
  await page(`window.off = on("gz", "recorded")`);
  await typed(..."qagzq");
  await page("off(); seen.length = 0");
  await typed(..."2@a");
  assert.deepEqual(await page("seen"), ["once"]);
  await typed("v", "g", "r", "a");
  assert.equal(await page("editor.mode"), "visual");
});

test("a binding that is refused leaves the keys as they were", async () => {
  await page(`mount({ text: "one two" }); window.refusal = (keys, binding) => {
    try { editor.bind(keys, { does: "d", group: "g", run() {}, ...binding }); return null; } catch (error) { return error.message; }
  }`);
  assert.match(await page(`refusal("", {})`), /empty/);
  assert.match(await page(`refusal("<nope>", {})`), /nope/);
  assert.match(await page(`refusal("Q", { modes: ["insert"] })`), /insert/);
  assert.match(await page(`refusal("Q", { does: undefined })`), /does/);
  assert.match(await page(`refusal("Q", { run: 1 })`), /run/);
  await typed("x");
  assert.equal(await page("editor.text()"), "ne two");
  await mountPlain("");
  assert.match(await page(`refusal("Q", {})`), /Plain/);
  assert.deepEqual(await page("[editor.keysAfter(), editor.needsEscape]"), [[], false]);
});

test("keysAfter lists what can follow, and needsEscape says when vi wants the key", async () => {
  await page(`mount({ text: "one two" }); editor.bind("gra", { does: "fix it", group: "Code", run() {} })`);
  const after = () => page("editor.keysAfter()");
  assert.deepEqual([await after(), await page("editor.needsEscape")], [[], false]);
  await typed("2", "g");
  assert.ok((await after()).some((next) => next.keys === "ra" && next.does === "fix it" && next.group === "Code"));
  assert.ok((await after()).some((next) => next.keys === "g"));
  await typed("r");
  assert.deepEqual(await after(), [{ keys: "a", does: "fix it", group: "Code" }]);
  assert.equal(await page("editor.needsEscape"), true);
  await typed("<Esc>");
  for (const keys of [["2"], ["d"], ["d", "g"], ["/", "g"], [":"], ["v"], ["i"]]) {
    await typed(...keys);
    assert.deepEqual([await after(), await page("editor.needsEscape")], [[], true], keys.join(""));
    await typed("<Esc>");
    if (keys[0] === "d") assert.equal(await page("editor.needsEscape"), false);
  }
});

test("g? lists the mode's keys, and closes back to the editor", async () => {
  await loadSheet();
  await page(`mount({ text: "one two", format: (text) => text }); editor.focus();
    editor.bind("gra", { does: "fix <b>it</b>", group: "Code", run() {} })`);
  const typeHelp = async () => {
    await key("g", "KeyG", 71, "g");
    await key("Shift", "ShiftLeft", 16, undefined, 8);
    await key("?", "Slash", 191, "?", 8);
  };
  await typeHelp();
  assert.equal(await panel("dialog.open"), true);
  assert.equal(await panel("dialog.querySelector('h2').textContent"), "Keys in normal mode");
  assert.equal(await panel("dialog.querySelector('h3').textContent"), "Code", "the host's group is first");
  assert.equal(await panel("dialog.querySelector('dd').textContent"), "fix <b>it</b>");
  assert.equal(await panel("dialog.querySelectorAll('b').length"), 0);
  const row = (does) => panel(`[...[...dialog.querySelectorAll("dl > div")].find((row) =>
    row.lastChild.textContent === ${JSON.stringify(does)})?.querySelectorAll("kbd") ?? []].map((kbd) => kbd.textContent)`);
  assert.deepEqual(await row("left"), ["h", "←"]);
  assert.deepEqual(await row("half a page down"), [], "vi's keys for the screen do nothing here");
  assert.equal(await panel("dialog.ariaLabel"), "Keys in normal mode");
  assert.deepEqual(await row("format the text"), ["\\F"]);
  assert.deepEqual(await row("show these keys"), ["g?"]);
  assert.deepEqual(await row("format the text and save it"), [":w"]);
  // Scrolling, by vi's keys.
  const top = () => panel("dialog.querySelector('.vici-keys-body').scrollTop");
  await key("j", "KeyJ", 74, "j");
  assert.equal(await top(), 40);
  await key("d", "KeyD", 68, undefined, 2);
  assert.ok((await top()) > 40);
  await key("k", "KeyK", 75, "k");
  await key("u", "KeyU", 85, undefined, 2);
  assert.equal(await top(), 0);
  await typeHelp();
  assert.equal(await panel("dialog.open"), false);
  await assertState("editor", "normal", "one two");
  for (const close of [() => key("q", "KeyQ", 81, "q"), () => key("Escape", "Escape", 27), () => click(".vici-keys-close")]) {
    await typeHelp();
    assert.equal(await panel("dialog.open"), true);
    await close();
    assert.equal(await panel("dialog.open"), false);
    await assertState("editor", "normal", "one two");
  }
  await typeHelp();
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: 2, y: 2, button: "left", clickCount: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: 2, y: 2, button: "left", clickCount: 1 });
  assert.equal(await panel("dialog.open"), false);
});

test("the key list follows the mode, takes a host's rows, and redraws while open", async () => {
  await page(`mount({ text: "one two" }); editor.focus()`);
  await typed("v", "l", "g", "?");
  assert.equal(await panel("dialog.querySelector('h2').textContent"), "Keys in visual mode");
  assert.equal(await panel("dialog.textContent.includes('select characters')"), true);
  assert.equal(await panel("dialog.textContent.includes('fix')"), false);
  await page(`editor.showKeys([{ keys: "<C-CR>", does: "next lesson", group: "Lessons" }])`);
  assert.deepEqual(await panel("[dialog.open, dialog.querySelector('h3').textContent, dialog.querySelector('kbd').textContent]"), [true, "Lessons", "Ctrl-Enter"]);
  await panel("dialog.close()");
  await assertState("editor", "visual", "one two");
  await typed("<Esc>", "i");
  await page("editor.showKeys()");
  assert.equal(await panel("dialog.querySelector('h2').textContent"), "Keys in insert mode");
  await panel("dialog.close()");
  // A host can answer g? itself.
  await page(`editor.handle("<Esc>"); window.asked = 0; editor.bind("g?", { does: "show all keys", group: "Commands", run: () => { asked += 1; } })`);
  await typed("g", "?");
  assert.deepEqual([await page("asked"), await panel("dialog.open")], [1, false]);
});

test("Plain mode's key list shows Plain's keys, completion keys when attached, and host rows first", async () => {
  await loadSheet();
  await mountPlain("one two\nthree four");
  await page("editor.showKeys()");
  const readGroups = () => panel(`[...dialog.querySelectorAll("section")].map((section) => ({
    name: section.querySelector("h3").textContent,
    rows: [...section.querySelectorAll("dl > div")].map((row) => ({
      labels: [...row.querySelectorAll("kbd")].map((kbd) => kbd.textContent),
      does: row.lastChild.textContent,
    })),
  }))`);
  assert.deepEqual(
    await panel("[dialog.open, dialog.querySelector('h2').textContent, dialog.ariaLabel]"),
    [true, "Keys", "Keys"],
  );
  const plainOnly = await readGroups();
  assert.deepEqual(plainOnly.map(({ name }) => name), ["Move", "Select", "Change", "Insert", "Repeat"]);
  const findRow = (groups, group, does) =>
    groups.find(({ name }) => name === group)?.rows.find((row) => row.does === does);
  assert.deepEqual(findRow(plainOnly, "Move", "with any of these: select"), { labels: ["Shift"], does: "with any of these: select" });
  assert.deepEqual(findRow(plainOnly, "Select", "select all"), { labels: ["Ctrl-a", "Cmd-a"], does: "select all" });
  assert.deepEqual(findRow(plainOnly, "Change", "indent the selected lines"), { labels: ["Tab"], does: "indent the selected lines" });
  assert.deepEqual(findRow(plainOnly, "Change", "unindent the selected lines"), { labels: ["Shift-Tab"], does: "unindent the selected lines" });
  assert.deepEqual(findRow(plainOnly, "Repeat", "undo"), { labels: ["Ctrl-z", "Cmd-z"], does: "undo" });
  assert.deepEqual(findRow(plainOnly, "Repeat", "redo"), { labels: ["Ctrl-Shift-z", "Cmd-Shift-z", "Ctrl-y"], does: "redo" });

  // Attaching completion adds the Suggestions section when redrawn.
  await page(`window.plainComp = window.modules.index.attachCompletion(editor, { complete: () => [] }); editor.showKeys()`);
  const withComp = await readGroups();
  assert.deepEqual(withComp.map(({ name }) => name), ["Move", "Select", "Change", "Insert", "Repeat", "Suggestions"]);
  assert.deepEqual(withComp.at(-1).rows, [
    { labels: ["↑", "↓"], does: "choose a suggestion" },
    { labels: ["Tab", "Enter"], does: "accept the suggestion" },
    { labels: ["Esc"], does: "close suggestions" },
  ]);

  // Removing completion drops Suggestions; host rows go first.
  await page(`plainComp.destroy(); editor.showKeys([{ keys: "<C-CR>", does: "run the query", group: "Page" }])`);
  const withExtra = await readGroups();
  assert.deepEqual(withExtra.map(({ name }) => name), ["Page", "Move", "Select", "Change", "Insert", "Repeat"]);
  assert.deepEqual(withExtra[0].rows, [{ labels: ["Ctrl-Enter"], does: "run the query" }]);
  await panel("dialog.close()");
  assert.equal(await panel("dialog.open"), false);
});

test("Space is a key like any other: a motion, a leader, and the start of a binding", async () => {
  await page(`window.ran = []; mount({ text: "a  b", leader: " ", format: (text) => text.replace("  ", " ") }); editor.focus();
    editor.bind("<Space>a", { does: "a", group: "Code", run: () => ran.push("a") })`);
  const space = () => key(" ", "Space", 32, " ");
  await space();
  await key("a", "KeyA", 65, "a");
  await space();
  await key("F", "KeyF", 70, "F", 8);
  await waitFor("editor.text() === 'a b'");
  assert.deepEqual(await page("ran"), ["a"]);
  await page(`mount({ text: "ab" }); editor.focus()`);
  await space();
  assert.equal(await page("editor.cursor"), 1);
  await page(`mount({ text: "ab ab", leader: "" }); editor.focus()`);
  await typed("$", "F", "a");
  assert.equal(await page("editor.cursor"), 3, "no leader, and F is vi's");
});

test("a half-typed key whose binding goes is dropped, and a hook that throws leaves nothing to run", async () => {
  await page(`window.ran = 0; mount({ text: "one\\ntwo" });
    window.off = editor.bind("gra", { does: "fix", group: "Code", run: () => { ran += 1; } })`);
  await typed("g", "r");
  await page("off()");
  assert.equal(await page("editor.needsEscape"), false);
  await typed("j");
  assert.equal(await page("editor.editor.cursorPoint().row"), 1);
  await page(`editor.bind("gra", { does: "fix", group: "Code", run: () => { ran += 1; } })`);
  await typed(..."qaxgraq");
  await page(`ran = 0; window.unhook = editor.addHook({ onEdit: () => { throw new Error("no"); } })`);
  await page(`(() => { try { editor.handle("@"); editor.handle("a"); } catch {} unhook(); })()`);
  await typed("k");
  assert.equal(await page("ran"), 0);
});

test("the key list keeps its keys from the page, and closes on Ctrl-[", async () => {
  await page(`mount({ text: "one two" }); editor.focus(); window.heard = [];
    window.listen = (event) => heard.push(event.key); window.addEventListener("keydown", listen);
    editor.bind(":", { does: "open…", group: "Commands", run() {} }); editor.showKeys()`);
  await key("h", "KeyH", 72, "h");
  await key("[", "BracketLeft", 219, undefined, 2);
  assert.equal(await panel("dialog.open"), false);
  assert.deepEqual(await page("(removeEventListener('keydown', listen), heard)"), []);
  assert.equal(await panel("dialog.querySelector('h3').textContent"), "Move", "a host's row under our heading stays there");
  assert.equal(await panel("dialog.textContent.includes(':s/old')"), false);
  assert.equal(await panel("dialog.textContent.includes('format')"), false, "there is no formatter");
  assert.equal(await panel("[...dialog.querySelectorAll('kbd')].some((kbd) => kbd.textContent === ':')"), true);
});

test("gc comments a selection with the host's marker, and is listed only when there is one", async () => {
  const listsComment = "[...dialog.querySelectorAll('kbd')].filter((kbd) => /^gcc?$/.test(kbd.textContent)).length";
  await page(`mount({ text: "one\\n  two\\nthree", lineComment: "#" }); editor.focus()`);
  await typed("V", "j", "g", "c");
  await assertState("editor", "normal", "# one\n#   two\nthree");
  await typed("j", "g", "c", "c");
  await assertState("editor", "normal", "# one\n  two\nthree");
  await page("editor.showKeys()");
  assert.equal(await panel(listsComment), 2);
  await panel("dialog.close()");
  await page(`editor.bind("gc", { does: "count", group: "Code", run() {} }); editor.showKeys()`);
  assert.equal(await panel(listsComment), 1, "gc is the host's now, so vici's gcc goes");
  await panel("dialog.close()");
  await page(`mount({ text: "one", lineComment: "# " }); editor.bind("c", { does: "copy", group: "Code", run() {} }); editor.focus(); editor.showKeys()`);
  assert.equal(await panel(listsComment), 1, "c is the host's now, so gcc does nothing");
  await panel("dialog.close()");
  await typed("V", "g");
  assert.equal(await page("editor.keysAfter().some(({ keys }) => keys === 'c')"), true);
  await typed("c");
  await assertState("editor", "normal", "# one");
  await page(`mount({ text: "one" }); editor.focus()`);
  await typed("g", "c", "c");
  await assertState("editor", "normal", "one");
  await typed("g");
  assert.equal(await page("editor.keysAfter().some(({ keys }) => keys === 'c')"), false);
  await typed("<Esc>");
  await page("editor.showKeys()");
  assert.equal(await panel(listsComment), 0);
  await panel("dialog.close()");
});

test("destroy takes away the editor and everything attached to it", async () => {
  const gone = await page(`(async () => {
    const { attachLsp, LspClient, PageKeys } = window.modules.index;
    const { attachToyLspServer } = window.modules.toyLsp;
    const channel = new MessageChannel();
    attachToyLspServer(channel.port2);
    const client = new LspClient(channel.port1);
    const sent = [];
    const { didOpen, didClose } = client;
    client.didOpen = (uri, ...rest) => { sent.push("open " + uri); return didOpen.call(client, uri, ...rest); };
    client.didClose = (uri) => { sent.push("close " + uri); return didClose.call(client, uri); };
    const told = [];
    const nexts = [];
    const keys = new PageKeys({ group: "Shop", onNext: (next) => nexts.push(next.join(" ")),
      keys: { gn: { does: "next", run: (at) => told.push(at === null ? "no editor" : "editor") } } });
    let answer;
    mount({ text: "one", format: () => new Promise((done) => { answer = done; }), onWrite: () => told.push("written") });
    const first = editor;
    keys.attach(first);
    const lsp = await attachLsp(first, client, { uri: "file:///a" });
    first.addHook({ onEdit: () => told.push("edit"), onRender: () => {} });
    first.onDestroy(() => told.push("destroy"));
    first.runFormat({ write: true });
    first.handle("g");
    first.destroy();
    first.destroy();
    lsp.destroy();
    answer("two");
    await new Promise((done) => setTimeout(done, 20));
    const left = { host: first.host.childNodes.length, classes: first.host.className, popups: document.querySelectorAll(".vici-completion").length };
    // One that goes while the server is still starting.
    const slow = new LspClient(new MessageChannel().port1);
    slow.initialize = async () => { editor.destroy(); };
    slow.didOpen = (uri) => sent.push("open " + uri);
    slow.didClose = (uri) => sent.push("close " + uri);
    mount({ text: "one" });
    left.binding = await attachLsp(editor, slow, { uri: "file:///b" });
    left.popups += document.querySelectorAll(".vici-completion").length;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    keys.destroy();
    client.dispose();
    mount();
    return { told, nexts, sent, left };
  })()`);
  assert.deepEqual(gone, {
    told: ["destroy", "no editor"],
    nexts: ["n", "", "n", ""],
    sent: ["open file:///a", "close file:///a"],
    left: { host: 0, classes: "", popups: 0, binding: null },
  });
});

test("an editor destroyed by its host's own code tells and asks nothing more", async () => {
  await page(`window.told = [];
    // The first to hear of \`what\` destroys the editor; the second must not hear of it.
    window.endOn = (what) => {
      editor.addHook({ [what]: () => { told.push(what); editor.destroy(); } });
      editor.addHook({ [what]: () => told.push("second"), onRender: () => told.push("render") });
      editor.onDestroy(() => told.push("destroyed"));
    };`);
  const told = (run) => page(`(async () => { told.length = 0; ${run}; await later(); return told; })()`);
  const onChange = `onChange: () => told.push("change")`;
  assert.deepEqual(await told(`mount({ ${onChange} }); endOn("onKey"); editor.handle("x")`), ["onKey", "destroyed"]);
  assert.deepEqual(await told(`mount({ ${onChange} }); endOn("onEdit"); editor.handle("x")`), ["change", "onEdit", "destroyed"]);
  assert.deepEqual(await told(`mount(); endOn("onModeChange"); editor.handle("i")`), ["onModeChange", "destroyed"]);
  assert.deepEqual(await told(`mount({ diagnostics: [{ start: 0, end: 5 }] }); endOn("onDiagnosticClick");
    editor.host.querySelector("[class*=vici-diag]").click()`), ["onDiagnosticClick", "destroyed"]);
  // A highlighter asked in the same turn, and a save whose edit ends the editor.
  assert.deepEqual(await told(`mount({ highlight: () => { told.push("highlight"); return []; } }); editor.destroy()`), []);
  assert.deepEqual(await told(`mount({ text: "one", format: () => "two", onWrite: () => told.push("written"),
    onChange: () => editor.destroy() }); editor.runFormat({ write: true })`), []);
  // An accepted item that ends in a trigger character asks for what follows it.
  assert.deepEqual(await told(`
    mount({ text: "", onChange: (text) => { if (text === "stream:") editor.destroy(); } });
    const items = window.modules.index.attachCompletion(editor, { debounceMs: 0,
      complete: ({ prefix }) => { told.push(prefix); return ["stream:"].map((label) => ({ label })); } });
    editor.handle("i"); editor.handle("s"); await later();
    items.accept()`), ["s"]);
  // A hook that takes another off stops it from hearing of what is being told.
  assert.deepEqual(await told(`mount(); let off = () => {};
    editor.addHook({ onModeChange: () => off() });
    off = editor.addHook({ onModeChange: () => told.push("off") });
    editor.handle("i")`), []);
  // The same while the editor goes, and nothing that one does then is told to the rest.
  assert.deepEqual(await told(`mount(); let off = () => {};
    off = editor.onDestroy(() => told.push("off"));
    editor.onDestroy(() => off());
    editor.destroy(); editor.onDestroy(() => told.push("now"))`), ["now"]);
  assert.deepEqual(await told(`mount({ ${onChange} });
    const off = editor.bind(",n", { modes: ["visual"], does: "n", group: "G", run() {} });
    editor.handle("v"); editor.handle(",");
    editor.onDestroy(() => { off(); editor.setText("two"); });
    editor.addHook({ onModeChange: () => told.push("mode"), onEdit: () => told.push("edit") });
    editor.destroy()`), []);
  // A key, a draw and a host's binding, once it has gone.
  assert.deepEqual(await told(`mount({ ${onChange} }); for (const key of ":s/alpha/x/") editor.handle(key);
    editor.destroy(); editor.handle("<CR>"); told.push(editor.text())`), ["alpha bravo\ncharlie delta"]);
  assert.deepEqual(await told(`mount(); const { code } = editor; editor.destroy(); code.textContent = "left"; editor.render(); told.push(code.textContent)`), ["left"]);
  assert.deepEqual(await told(`mount(); editor.bind("K", { does: "k", group: "G", run: () => told.push("K") });
    editor.addHook({ onRender: () => editor.destroy() }); editor.handle("K")`), []);
  assert.deepEqual(await told(`mount({ text: "one", format: () => { told.push("format"); return "two"; } });
    editor.addHook({ onRender: () => editor.destroy() }); editor.runFormat()`), []);
  assert.deepEqual(await told(`mount({ newLine: () => { editor.destroy(); return ""; }, ${onChange} }); editor.handle("o")`), []);
  assert.deepEqual(await told(`mount(); editor.showKeys(); editor.destroy(); editor.showKeys(); told.push(editor.showsKeys, editor.host.children.length)`), [false, 0]);
  // One thing that fails to go leaves the rest going, and the page empty.
  assert.deepEqual(await told(`mount(); editor.onDestroy(() => told.push("first"));
    editor.onDestroy(() => { throw new Error("stuck"); });
    window.modules.index.attachCompletion(editor, { complete: () => [] });
    try { editor.destroy(); } catch ({ message }) { told.push(message); }
    told.push(editor.host.childNodes.length, document.querySelectorAll(".vici-completion").length, editor.host.className)`),
  ["first", "stuck", 0, 0, ""]);
  // What was attached to it does nothing afterwards, nor after its own end.
  assert.deepEqual(await told(`mount(); const marks = window.modules.index.attachDiagnostics(editor); marks.destroy();
    marks.setDiagnostics([{ start: 0, end: 1 }]); told.push(editor.getDiagnostics().length);
    editor.setDiagnostics([{ start: 0, end: 1 }]); marks.clear(); told.push(editor.getDiagnostics().length)`), [0, 1]);
  // Diagnostics already taken away have nothing more to clear.
  assert.deepEqual(await told(`mount(); const marks = window.modules.index.attachDiagnostics(editor);
    marks.destroy(); editor.setDiagnostics([{ start: 0, end: 1 }]); marks.destroy(); told.push(editor.getDiagnostics().length)`), [1]);
  await page("mount()");
});

test("attachLsp gives null for an editor that is gone before it is done", async () => {
  assert.deepEqual(await page(`(async () => {
    const { attachLsp, LspClient } = window.modules.index;
    const sent = [];
    const client = new LspClient(new MessageChannel().port1);
    client.initialize = async () => {};
    client.didOpen = () => sent.push("open");
    client.didClose = () => sent.push("close");
    Object.defineProperty(client, "capabilities", { value: { semanticTokensProvider: { full: true } } });
    let answer;
    client.semanticTokensFull = () => new Promise((done) => { answer = done; });
    mount({ text: "one" });
    const attaching = attachLsp(editor, client);
    await later();
    editor.destroy();
    answer(null);
    const during = await attaching;
    const after = await attachLsp(editor, client);
    const left = editor.host.childNodes.length;
    client.dispose();
    mount();
    return { sent, during, after, left };
  })()`), { sent: ["open", "close"], during: null, after: null, left: 0 });
});

test("<C-y> before the answer accepts the item that <C-p> picked", async () => {
  assert.equal(await page(`(async () => {
    mount({ text: "" });
    window.modules.index.attachCompletion(editor, { debounceMs: 0, minPrefix: 9,
      complete: () => later(5).then(() => ["alpha", "arrow"].map((label) => ({ label }))) });
    for (const key of ["i", "a", "<C-p>", "<C-y>"]) editor.handle(key);
    await later(40);
    const text = editor.text();
    mount();
    return text;
  })()`), "arrow");
});

test("destroy ends what Plain and markdown have under way", async () => {
  await page(`mount({ text: "one two", input: new window.modules.index.Plain() }); editor.focus();
    window.listeners = new Set();
    const { addEventListener, removeEventListener } = document;
    document.addEventListener = function (type, ...rest) { if (type === "selectionchange") listeners.add(rest[0]); return addEventListener.call(this, type, ...rest); };
    document.removeEventListener = function (type, ...rest) { if (type === "selectionchange") listeners.delete(rest[0]); return removeEventListener.call(this, type, ...rest); };
    editor.blur(); editor.focus();`);
  assert.equal(await page("listeners.size"), 1);
  await page("editor.destroy()");
  assert.equal(await page("listeners.size"), 0);
  await page("delete document.addEventListener; delete document.removeEventListener");
  assert.equal(await page(`(async () => {
    mount({ markdown: true, text: "# one\\n" });
    await new Promise((done) => setTimeout(done, 200));
    editor.handle("x");
    editor.destroy();
    await new Promise((done) => setTimeout(done, 250));
    // Parsed again, " one" would be a paragraph.
    return editor.blocks[0].type;
  })()`), "atx_heading");
  // A parse still running when the editor goes asks for nothing more.
  assert.deepEqual(await page(`(async () => {
    const asked = [];
    let answer;
    const node = (type, start, end, children = []) => ({ type, start, end, children });
    mount({ markdown: true, text: "# one\\n", languages: {
      parse: () => new Promise((done) => { answer = done; }),
      syntaxOf: (name) => { asked.push(name); return null; },
      guestSpans: () => { asked.push("spans"); return []; },
    } });
    await later(20);
    editor.destroy();
    answer({ root: node("document", 0, 6) });
    await later(20);
    return [typeof answer, asked, editor.blocks];
  })()`), ["function", [], null]);
  await page("mount()");
});

test("PageKeys binds none of an editor's keys when one is refused", async () => {
  assert.deepEqual(await page(`(() => {
    const keys = new window.modules.index.PageKeys({ group: "Shop", keys: { gn: { does: "next", run() {} } } });
    mount();
    let refused = "";
    try {
      keys.attach(editor, { gz: { does: "bad", modes: ["insert"], run() {} } });
    } catch (error) {
      refused = error.name;
    }
    editor.handle("g");
    const next = editor.keysAfter().map(({ keys }) => keys).filter((each) => each === "n" || each === "z");
    keys.destroy();
    return { refused, next };
  })()`), { refused: "TypeError", next: [] });
});

test("PageKeys drops keys half typed before its first editor came", async () => {
  await page(`window.ran = 0; document.activeElement?.blur();
    window.pageKeys = new window.modules.index.PageKeys({ group: "Shop", keys: { gn: { does: "next", run: () => { ran += 1; } } } })`);
  try {
    await key("g", "KeyG", 71, "g");
    await page(`mount({ text: "one" }); document.activeElement.blur(); pageKeys.attach(editor)`);
    await key("n", "KeyN", 78, "n");
    assert.equal(await page("ran"), 0);
    await key("g", "KeyG", 71, "g");
    await key("n", "KeyN", 78, "n");
    assert.equal(await page("ran"), 1);
  } finally {
    await page("pageKeys.destroy()");
  }
});

test("PageKeys answers a page's keys outside the editor and in it, and says what may follow", async () => {
  await page(`document.body.insertAdjacentHTML("beforeend", "<input id='box'>");
    window.ran = []; window.nexts = []; window.seen = []; window.on = true;
    const binding = (name, more) => ({ does: name, run: (at, { count }) => ran.push([name, at === editor, count]), ...more });
    window.pageKeys = new window.modules.index.PageKeys({ group: "Shop",
      keys: { gn: binding("next"), gxy: binding("deep"), ge: binding("editor", { where: "page" }), "g?": binding("list", { run: () => pageKeys.list() }) },
      rows: [{ keys: "<C-CR>", does: "check out" }],
      active: () => on, before: () => ran.push("before"), onNext: (next) => nexts.push(next.join(" ")) });
    window.addEventListener("keydown", (event) => seen.push(event.key), true);
    mount({ text: "one" }); pageKeys.attach(editor, { "g.": binding("own") }); document.activeElement.blur()`);
  // Through the browser, since these are read from the window.
  const press = async (...names) => {
    for (const name of names) {
      if (name === "<Esc>") await key("Escape", "Escape", 27);
      else await key(name, "", name.toUpperCase().charCodeAt(0), name);
    }
  };
  const after = async (...typing) => {
    await page("ran = []; nexts = []; seen = []");
    await press(...typing);
    return page("[ran, nexts, seen]");
  };
  try {
    const ran = (name) => ["before", [name, true, null]];
    assert.deepEqual(await after("g", "n"), [ran("next"), ["n xy e ?", ""], ["g"]]);
    assert.deepEqual(await after("g", "x", "y"), [ran("deep"), ["n xy e ?", "y", ""], ["g", "x"]]);
    assert.deepEqual(await after("g", "g", "e"), [ran("editor"), ["n xy e ?", ""], ["g", "g"]]);
    assert.deepEqual(await after("g", "."), [[], ["n xy e ?", ""], ["g", "."]], "the editor's own");
    // Escape drops what was typed, and is otherwise the page's.
    assert.deepEqual(await after("g", "<Esc>", "<Esc>", "n"), [[], ["n xy e ?", ""], ["g", "Escape", "n"]]);
    await page("on = false");
    assert.deepEqual(await after("g", "n"), [[], [], ["g", "n"]]);
    await page("on = true; document.querySelector('#box').focus()");
    assert.deepEqual(await after("g", "n"), [[], [], ["g", "n"]]);
    assert.equal(await page("document.querySelector('#box').value"), "gn");

    await page("editor.focus()");
    assert.deepEqual((await after("3", "g", "n")).slice(0, 2), [[["next", true, 3]], [". ? n xy", ""]]);
    assert.deepEqual((await after("g", ".")).slice(0, 2), [[["own", true, null]], [". ? n xy", ""]]);
    assert.deepEqual((await after("i", "g", "n", "<Esc>")).slice(0, 2), [[], []]);
    await press("g");
    await click("#outside-text");
    assert.deepEqual(await page("[nexts.at(-1), editor.keysAfter().length]"), ["", 0]);

    const listed = () => panel("[...dialog.querySelectorAll('section')].find((el) => el.querySelector('h3').textContent === 'Shop').textContent");
    await press("g", "?");
    assert.match(await listed(), /ge\s*editor.*check out/);
    assert.deepEqual(await after("g", "n"), [[], [], ["g", "n"]], "the open list has the keyboard");
    await panel("dialog.close()");
    await page("editor.focus()");
    await press("g", "?");
    assert.doesNotMatch(await listed(), /ge\s*editor/);
    await panel("dialog.close()");
    // Outside, the editor's mode doesn't matter: every key works there.
    await page("editor.focus()");
    await press("i");
    await page("document.activeElement.blur()");
    await press("g", "?");
    assert.match(await listed(), /gn\s*next.*ge\s*editor/);
    await panel("dialog.close()");
    await page("editor.focus()");
    await press("<Esc>");

    // The next editor takes over, and the last one's redraws say nothing.
    await page(`window.old = editor; old.focus(); old.handle("g"); mount({ text: "two" }); pageKeys.attach(editor); nexts = []; old.render(); document.activeElement.blur()`);
    assert.deepEqual(await page("nexts"), []);
    assert.deepEqual((await after("g", "n"))[0], ran("next"));
    // Keys half typed go with the editor they were typed beside.
    await press("g");
    assert.equal(await page("nexts.at(-1) === ''"), false);
    await page(`mount({ text: "two" }); pageKeys.attach(editor)`);
    assert.equal(await page("nexts.at(-1)"), "");
    assert.deepEqual((await after("n"))[0], []);
    // Plain has no such keys inside it, so the list shows them all.
    await page(`mount({ text: "two", input: new window.modules.vici.Plain() }); pageKeys.attach(editor, { "g.": binding("own") }); editor.focus()`);
    assert.deepEqual(await after("g", "n"), [[], [], ["g", "n"]]);
    assert.equal(await page("editor.render(); editor.text()"), "gntwo");
    await page("document.activeElement.blur()");
    assert.deepEqual((await after("g", "n"))[0], ran("next"));
    await press("g", "?");
    assert.match(await listed(), /gn\s*next.*ge\s*editor/);
    await panel("dialog.close()");

    await page(`mount({ text: "two" }); pageKeys.attach(editor); editor.focus()`);
    assert.deepEqual((await after("g"))[1], ["? n xy"]);
    await page("pageKeys.destroy()");
    assert.deepEqual(await page("[nexts.at(-1), editor.keysAfter().some(({ does }) => does === 'next')]"), ["", false], "it takes its keys away");
    await page("document.activeElement.blur()");
    assert.deepEqual((await after("g", "n"))[0], []);
  } finally {
    await page("pageKeys.destroy(); document.querySelector('#box').remove()");
  }
});

test("PageKeys#list omits bindings that active() turns off in every mode", async () => {
  await page(`window.on = true;
    const noop = (name) => ({ does: name, run() {} });
    window.pageKeys = new window.modules.index.PageKeys({
      group: "Shop",
      keys: {
        gn: noop("next"),
        ge: { ...noop("editor"), where: "page" },
        "g?": { does: "list", run: () => pageKeys.list() },
      },
      rows: [{ keys: "<C-CR>", does: "check out" }],
      active: () => on,
    });`);
  const shopText = () => panel(`[...dialog.querySelectorAll("section")].find((el) => el.querySelector("h3").textContent === "Shop")?.textContent ?? ""`);
  try {
    // Plain mode: active() on lists page bindings + rows + Plain's keys; active() off omits page bindings.
    await page(`mount({ text: "two", input: new window.modules.vici.Plain() }); pageKeys.attach(editor); document.activeElement.blur(); pageKeys.list()`);
    assert.match(await shopText(), /gn\s*next.*ge\s*editor.*check out/);
    assert.equal(await panel("dialog.textContent.includes('undo')"), true);
    await page("on = false; pageKeys.list()");
    assert.doesNotMatch(await shopText(), /gn\s*next/);
    assert.doesNotMatch(await shopText(), /ge\s*editor/);
    assert.match(await shopText(), /check out/);
    assert.equal(await panel("dialog.textContent.includes('undo')"), true);
    await panel("dialog.close()");

    // vi normal mode (unfocused): active() off omits outside-only `ge` while keeping normal's bound `gn` and `rows`.
    await page(`on = true; mount({ text: "two" }); pageKeys.attach(editor); document.activeElement.blur(); pageKeys.list()`);
    assert.match(await shopText(), /ge\s*editor/);
    await page("on = false; pageKeys.list()");
    assert.doesNotMatch(await shopText(), /ge\s*editor/);
    assert.match(await shopText(), /gn\s*next/);
    assert.match(await shopText(), /check out/);
    await panel("dialog.close()");

    // vi insert mode (unfocused): active() off omits all page bindings (`gn`, `ge`, `g?`) while keeping `rows`.
    await page(`editor.handle("i"); on = true; pageKeys.list()`);
    assert.match(await shopText(), /gn\s*next.*ge\s*editor/);
    await page("on = false; pageKeys.list()");
    assert.doesNotMatch(await shopText(), /gn\s*next/);
    assert.doesNotMatch(await shopText(), /ge\s*editor/);
    assert.match(await shopText(), /check out/);
    await panel("dialog.close()");
  } finally {
    await page("pageKeys.destroy()");
  }
});

test("PageKeys reads keys as vi does, and leaves vi's own in other modes alone", async () => {
  await page(`window.ran = []; window.nexts = [];
    const binding = (name) => ({ does: name, run: () => ran.push(name) });
    window.pageKeys = new window.modules.index.PageKeys({ group: "Shop", onNext: (next) => nexts.push(next.join(" ")),
      keys: { "<Space>n": binding("space"), "<C-Space>": binding("ctrl"), "<Tab>": binding("tab"), gg: binding("top") } });
    mount({ text: "one\\ntwo" }); pageKeys.attach(editor); document.activeElement.blur();
    const send = (key, more) => window.dispatchEvent(new KeyboardEvent("keydown", { key, ...more }));
    send(" "); send("n"); send(" ", { ctrlKey: true }); send("i", { ctrlKey: true })`);
  try {
    assert.deepEqual(await page("[ran, nexts]"), [["space", "ctrl", "tab"], ["n", ""]]);
    await page(`nexts = []; for (const key of ["v", "g"]) editor.handle(key)`);
    assert.deepEqual(await page("nexts"), []);
  } finally {
    await page("pageKeys.destroy()");
  }
});

test("a click on an empty line's mark gives an empty range, inside a longer diagnostic too", async () => {
  await loadSheet();
  await page(`window.clicked = []; mount({ text: "a\\n\\nb" }); editor.addHook({ onDiagnosticClick: (range) => clicked.push(range) });
    editor.setDiagnostics([{ start: 0, end: 4, severity: 2, message: "long" }, { start: 2, end: 2, severity: 1, message: "empty" }])`);
  await click(".vici-diag-mark");
  assert.deepEqual(await page("clicked"), [{ start: 2, end: 2 }]);
});

test("a new line continues a comment, unless the host says not to", async () => {
  for (const [options, want] of [["", "  # one\n  # x"], [", continueComments: false", "  # one\n  x"]]) {
    await page(`mount({ text: "  # one", lineComment: "#"${options} }); editor.focus()`);
    await typed("o", "x", "<Esc>");
    await assertState("editor", "normal", want);
  }
});

const lsp = (body) => `(async () => {
  const at = (line, a, b, newText) => ({ range: { start: { line, character: a }, end: { line, character: b } }, newText });
  const uri = "file:///query";
  window.asked = [];
  window.answer = [];
  window.publish = null;
  window.settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  window.client = {
    initialized: true,
    capabilities: { documentFormattingProvider: true, codeActionProvider: true },
    semanticTokensLegend: null,
    documentVersion: () => 1,
    didOpen() {}, didChange() { return 1; }, didClose() {},
    onDiagnostics: (listener) => { publish = (diagnostics) => listener({ uri, version: 1, diagnostics }); return () => {}; },
    formatting: async (_uri, options) => { asked.push(options); return answer; },
    codeActions: async (_uri, range, context) => { asked.push({ range, context }); return answer; },
  };
  ${body}
})()`;

test("a server formats for :w, unless the host has a formatter of its own", async () => {
  const result = await page(lsp(`
    mount({ text: "one  two\\nthree", indent: 4 });
    const lsp = await index_attach(window.client, { uri, semanticTokens: false });
    answer = [at(0, 3, 5, " ")];
    window.wrote = [];
    editor.options.onWrite = (text) => wrote.push(text);
    await editor.runFormat({ write: true });
    const out = [editor.text(), editor.message, wrote, asked[0]];
    editor.handle("u");
    out.push(editor.text());
    lsp.destroy();
    out.push(editor.format);
    const own = () => "mine";
    mount({ text: "one", format: own });
    const second = await index_attach(window.client, { uri, semanticTokens: false });
    out.push(editor.format === own);
    second.destroy();
    out.push(editor.format === own);
    return out;
  `).replaceAll("index_attach(", "window.modules.index.attachLsp(editor, "));
  assert.deepEqual(result, ["one two\nthree", "written", ["one two\nthree"], { tabSize: 4, insertSpaces: true }, "one  two\nthree", null, true, true]);
});

test("formattingOptions are asked for with each request", async () => {
  const result = await page(lsp(`
    mount({ text: "one two" });
    const lsp = await window.modules.index.attachLsp(editor, window.client, {
      uri, semanticTokens: false, formattingOptions: () => ({ caret: editor.cursor, tabSize: 8 }),
    });
    await editor.runFormat();
    editor.handle("w");
    await editor.runFormat({ write: true });
    return asked;
  `));
  assert.deepEqual(result, [0, 4].map((caret) => ({ tabSize: 8, insertSpaces: true, caret })));
});

test("gra and a click on an underline apply the fix the server prefers", async () => {
  await page(lsp(`
    window.at = at;
    mount({ text: "é bad\\nok" });
    window.lsp = await window.modules.index.attachLsp(editor, client, { uri, semanticTokens: false });
    window.wrong = { range: at(0, 2, 5).range, severity: 1, message: "bad", data: { fix: 1 } };
    publish([wrong]);
    const edit = (newText) => ({ changes: { [uri]: [at(0, 2, 5, newText)] } });
    window.fixes = [
      { title: "a command", command: "x" },
      { title: "first", edit: edit("first") },
      { title: "off", isPreferred: true, disabled: { reason: "no" }, edit: edit("off") },
      { title: "good", isPreferred: true, edit: edit("good") },
    ];
    answer = fixes;
  `));
  await click(".vici-diag-error");
  await waitFor(`editor.text() === "é good\\nok"`);
  assert.deepEqual(await page("asked"), [{
    range: { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } },
    context: { diagnostics: [{ range: { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } }, severity: 1, message: "bad", data: { fix: 1 } }], only: ["quickfix"] },
  }]);
  await page(`editor.handle("u"); publish([wrong]); answer = fixes.slice(0, 2); asked = []; editor.jumpTo(4)`);
  await typed("g", "r", "a");
  await waitFor(`editor.text() === "é first\\nok"`);
  assert.deepEqual(await page("asked[0].range"), { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } });
  assert.equal(await page("editor.mode"), "normal");
  await page("answer = []; asked = []; editor.jumpTo(0)");
  await typed("g", "r", "a");
  await waitFor(`editor.message === "no fix here"`);
  assert.deepEqual(await page("asked"), [{
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    context: { diagnostics: [], only: ["quickfix"] },
  }]);
  // One about the end of a line is drawn on its last character, and found there.
  await page(`publish([{ range: at(0, 7, 7).range, severity: 1, message: "more" }]); asked = []; editor.jumpTo(7)`);
  await typed("g", "r", "a");
  await waitFor(`asked.length === 1`);
  assert.deepEqual(await page("[asked[0].range.start, asked[0].context.diagnostics.length]"), [{ line: 0, character: 7 }, 1]);
  await page(`editor.message = ""; asked = []`);
  await click(".vici-diag-error");
  await waitFor("asked.length === 1");
  await page("settle()");
  assert.equal(await page("editor.message"), "", "a click is quiet about it");
  // An answer about text that has since changed is dropped.
  await page("answer = fixes");
  await page(`(async () => { for (const k of "grax") editor.handle(k); await settle(); })()`);
  assert.equal(await page("editor.text()"), "é firs\nok");
  await page("lsp.destroy(); asked = []");
  await typed("g", "r", "a", "<Esc>");
  assert.equal(await page("asked.length"), 0);
});

test("a format that fails, is refused or is asked for again leaves the text and says so once", async () => {
  await page(`window.wrote = []; window.waiting = []; mount({ text: "one", onWrite: (text) => wrote.push(text),
    format: () => new Promise((resolve, reject) => waiting.push({ resolve, reject })) }); editor.focus();
    window.settle = () => new Promise((resolve) => setTimeout(resolve, 0))`);
  const after = async (body) => {
    await page(`(async () => { waiting = []; wrote = []; ${body}; await settle(); })()`);
    return page("[editor.text(), editor.message, wrote]");
  };
  const ask = "editor.runFormat({ write: true })";
  for (const [answer, message] of [
    ["waiting[0].resolve({ edits: [{ from: 0, to: 9, text: '' }] })", /^not written: .*past the end/],
    ["waiting[0].resolve(null)", /^not written: ./],
    ["waiting[0].reject(new Error('no server'))", /^not written: no server$/],
    ["editor.format = null; waiting[0].resolve('two')", /^not written: the formatter changed while formatting$/],
  ]) {
    const [text, said, wrote] = await after(`const { format } = editor; ${ask}; ${answer}; await settle(); editor.format = format`);
    assert.deepEqual([text, wrote], ["one", []], answer);
    assert.match(said, message);
  }
  // One that nobody typed a command for says nothing when it is no longer wanted.
  assert.equal((await after(`editor.runFormat({ quiet: true }); waiting[0].reject(new Error("no server"))`))[1], "not formatted: no server");
  for (const quiet of [
    "editor.format = null; editor.runFormat({ quiet: true })",
    "editor.runFormat({ quiet: true }); editor.format = null; waiting[0].reject(new Error('gone'))",
    "editor.runFormat({ quiet: true }); editor.handle('i'); waiting[0].reject(new Error('gone')); await settle(); editor.handle('<Esc>')",
  ]) assert.equal((await after(`editor.message = ""; const { format } = editor; ${quiet}; await settle(); editor.format = format`))[1], "", quiet);
  // A hook of the host's own that throws is the host's to hear of.
  assert.deepEqual(await page(`(async () => { waiting = [];
    const remove = editor.addHook({ onEdit: () => { throw new Error("hook"); } });
    const asked = editor.runFormat(); waiting[0].resolve("ones");
    const thrown = await asked.catch((error) => error.message); remove(); editor.setText("one");
    return [thrown, document.querySelector(".vici-message").textContent]; })()`), ["hook", ""]);
  // Asked twice, it writes once, whichever answer comes first.
  assert.deepEqual(await after(`${ask}; ${ask}; waiting[1].resolve("two"); await settle(); waiting[0].resolve("three")`),
    ["two", "written", ["two"]]);
  assert.deepEqual(await after(`${ask}; ${ask}; waiting[0].reject(new Error("old")); await settle(); waiting[1].resolve("two")`),
    ["two", "written (no change)", ["two"]]);
});

test("only what was formatted is written, whatever the host does as it is", async () => {
  // `draw` runs once, as the editor is next drawn.
  const run = (options, body) => page(`(async () => {
    window.out = [];
    let draw = null;
    mount({ text: "cat", format: (text) => { out.push("format " + text); return text.toUpperCase(); },
      onWrite: (text) => out.push("write " + text), ${options} });
    const drawn = editor.draw;
    editor.draw = (...args) => { const next = draw; draw = null; next?.(); drawn.apply(editor, args); };
    ${body};
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [...out, editor.text(), editor.message];
  })()`);
  const write = "editor.runFormat({ write: true })";
  const moved = "not written: the buffer changed while formatting";
  assert.deepEqual(await run('onChange: (text) => { if (text === "CAT") editor.setText("dog"); }', write),
    ["format cat", "dog", moved]);
  assert.deepEqual(await run("", `draw = () => editor.setText("dog"); ${write}`), ["dog", moved]);
  assert.deepEqual(await run("", `draw = () => { editor.format = null; }; ${write}`),
    ["cat", "not written: the formatter changed while formatting"]);
  // A command that can't be answered any more keeps no automatic format from its turn.
  const quiet = "editor.runFormat({ quiet: true })";
  assert.deepEqual(await run("", `const { format } = editor; let finish; editor.format = () => new Promise((resolve) => { finish = resolve; });
    ${write}; editor.format = format; ${quiet}; finish("OLD")`), ["format cat", "CAT", "formatting…"]);
  assert.deepEqual(await run("", `draw = () => { throw new Error("no"); };
    await ${write}.catch(({ message }) => out.push(message)); ${quiet}`), ["no", "format cat", "CAT", "formatting…"]);
});

test("a server that answers a change on the spot is asked about the right text, and not after it is let go", async () => {
  // `during` runs as the server is first told of a change.
  const run = (during, body) => page(`(async () => {
    const { LspClient, attachLsp } = window.modules.index;
    const wire = [];
    let held = "", during = null, lsp = null;
    const listeners = [];
    const answers = {
      initialize: () => ({ capabilities: { documentFormattingProvider: true, codeActionProvider: true } }),
      "textDocument/codeAction": () => [],
      "textDocument/formatting": () => [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: held.length } }, newText: held.toUpperCase() }],
    };
    const port = {
      postMessage({ id, method, params }) {
        if (method === "textDocument/didOpen") held = params.textDocument.text;
        if (method === "textDocument/didChange") held = params.contentChanges[0].text;
        if (method.startsWith("textDocument/")) wire.push(method.slice(13) + " " + held);
        if (id !== undefined) {
          const data = { jsonrpc: "2.0", id, result: answers[method]?.() ?? null };
          queueMicrotask(() => listeners.forEach((run) => run({ data })));
        }
        if (method === "textDocument/didChange") { const next = during; during = null; next?.(); }
      },
      addEventListener: (type, run) => { if (type === "message") listeners.push(run); }, removeEventListener() {}, start() {},
    };
    mount({ text: "cat", onWrite: (text) => wire.push("write " + text) });
    lsp = await attachLsp(editor, new LspClient(port));
    during = () => { ${during} };
    ${body};
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [...wire, editor.text()];
  })()`);
  const fix = 'for (const key of "gra") editor.handle(key);';
  assert.deepEqual(await run(`editor.setText("fox"); ${fix} editor.setText("dog");`, 'editor.setText("dog"); editor.runFormat({ write: true })'),
    ["didOpen cat", "didChange dog", "didChange fox", "codeAction fox", "didChange dog", "formatting dog", "didChange DOG", "write DOG", "DOG"]);
  // Told of another text on the way to a question, it isn't asked.
  assert.deepEqual(await run(`editor.setText("fox"); ${fix} editor.setText("dog");`,
    'editor.batch(() => { editor.setText("dog"); editor.runFormat({ write: true }); })'),
  ["didOpen cat", "didChange dog", "didChange fox", "codeAction fox", "didChange dog", "dog"]);
  assert.deepEqual(await run("lsp.destroy();", 'editor.batch(() => { editor.setText("dog"); editor.runFormat({ write: true }); })'),
    ["didOpen cat", "didChange dog", "didClose dog", "dog"]);
  assert.deepEqual(await run(`editor.setText("fox"); ${fix} throw new Error("late");`,
    'try { editor.setText("dog"); } catch {} editor.runFormat({ write: true })'),
    ["didOpen cat", "didChange dog", "didChange fox", "codeAction fox", "didChange fox", "formatting fox", "didChange FOX", "write FOX", "FOX"]);
});

test("a :w right after leaving insert mode still writes, though that asks for a format too", async () => {
  assert.deepEqual(await page(lsp(`
    mount({ text: "one  two", onWrite: (text) => out.push(text) });
    const out = [];
    const lsp = await window.modules.index.attachLsp(editor, client, { uri, semanticTokens: false, formatOnInsertLeave: true });
    answer = [at(0, 3, 5, " ")];
    editor.handle("i");
    editor.handle("<Esc>");
    for (const key of [":", "w", "<CR>"]) editor.handle(key);
    await settle();
    out.push(editor.message, asked.length);
    lsp.destroy();
    return out;
  `)), ["one two", "written", 2]);
});

test("a fix the server gets wrong says so, and one after destroy is dropped", async () => {
  const result = await page(lsp(`
    mount({ text: "bad" });
    const lsp = await window.modules.index.attachLsp(editor, client, { uri, semanticTokens: false });
    const out = [];
    const fix = async (next) => {
      client.codeActions = next;
      for (const key of "gra") editor.handle(key);
      await settle();
      out.push([editor.text(), editor.message]);
    };
    const changes = (...documentChanges) => async () => [{ title: "fix", edit: { documentChanges } }];
    const doc = { uri, version: 1 };
    await fix(async () => { throw new Error("no server"); });
    await fix(changes({ textDocument: doc, edits: [at(0, 0, 2, "x"), at(0, 1, 3, "y")] }));
    await fix(changes({ kind: "create", uri: "file:///other" }, { textDocument: doc, edits: [] }));
    await fix(changes({ kind: "create", uri: "file:///other" }, { textDocument: doc, edits: [at(0, 0, 1, "s")] },
      { textDocument: doc, edits: [at(0, 1, 2, "i")] }));
    // Edits for a text that the server has moved past, or not come to.
    client.documentVersion = () => 2;
    await fix(changes({ textDocument: { uri, version: 1 }, edits: [at(0, 0, 3, "old")] }));
    client.documentVersion = undefined;
    let give;
    await fix(() => new Promise((resolve) => { give = resolve; }));
    lsp.destroy();
    give(await changes({ textDocument: doc, edits: [at(0, 0, 3, "late")] })());
    await settle();
    out.push(editor.text());
    // A client that refuses the document leaves nothing attached.
    client.didOpen = () => { throw new Error("closed"); };
    await window.modules.index.attachLsp(editor, client, { uri }).catch((error) => out.push(error.message));
    editor.handle("g");
    out.push(editor.format, editor.keysAfter().filter(({ keys }) => keys === "ra").length);
    out.push(editor.host.querySelectorAll(".vici-diag-bar, .vici-completion").length);
    return out;
  `));
  const [refused, overlap, none, fixed, ...rest] = result;
  assert.deepEqual(refused, ["bad", "not fixed: no server"]);
  assert.deepEqual(overlap[0], "bad");
  assert.match(overlap[1], /^not fixed: .*overlap/);
  assert.deepEqual([none, fixed], [["bad", "no fix here"], ["sid", ""]]);
  assert.deepEqual(rest, [["sid", "no fix here"], ["sid", ""], "sid", "closed", null, 0, 0]);
});

test("a click on any part of an underline reports all of it, in vi and in Plain", async () => {
  await loadSheet();
  for (const input of ["", ", input: new window.modules.vici.Plain()"]) {
    await page(`mount({ text: "abcdef\\n\\nx"${input} }); window.clicks = [];
      editor.setSpans([{ start: 0, end: 2, scope: "keyword" }, { start: 2, end: 6, scope: "string" }]);
      editor.setDiagnostics([{ start: 0, end: 6, severity: 1 }, { start: 1, end: 5, severity: 2 }, { start: 7, end: 7, severity: 1 }]);
      editor.addHook({ onDiagnosticClick: ({ start, end }) => clicks.push([start, end]) }); editor.jumpTo(8)`);
    await page(`[...editor.code.querySelectorAll(".vici-diag-error")].forEach((el, i) => { el.id = "part" + i; })`);
    const drawn = await page(`editor.code.querySelectorAll(".vici-diag-error").length`);
    assert.equal(drawn, 3);
    await click("#part1");
    await page(`[...editor.code.querySelectorAll(".vici-diag-error")].forEach((el, i) => { el.id = "part" + i; })`);
    await click("#part2");
    assert.deepEqual(await page("clicks"), [[0, 6], [7, 7]], input);
    await page(`{ const { x, y, height } = editor.code.getBoundingClientRect(); window.from = [x + 2, y + height / 6]; }`);
    const [x, y] = await page("from");
    const mouse = (type, at) => command("Input.dispatchMouseEvent", { type, x: at, y, button: "left", buttons: 1, clickCount: 1 });
    await mouse("mousePressed", x);
    await mouse("mouseMoved", x + 20);
    await mouse("mouseReleased", x + 20);
    assert.equal(await page("clicks.length"), 2, "a drag isn't a click");
  }
});

test("onDiagnosticClick gives the bytes underlined, and leaves out the space of a blank caret", async () => {
  await page(`mount({ text: "ab\\n\\ncé d" }); window.clicks = [];
    window.modules.index.attachDiagnostics(editor).setDiagnostics([{ start: 4, end: 7, severity: 2, message: "m" }]);
    editor.addHook({ onDiagnosticClick: ({ start, end }) => clicks.push([start, end]) });
    editor.jumpTo(3); editor.focus()`);
  assert.equal(await page("editor.cursorEl.textContent"), " ");
  await click(".vici-diag-warning");
  assert.deepEqual(await page("clicks"), [[4, 7]]);
  await click(".vici-status");
  assert.equal(await page("clicks.length"), 1);
  // Insert mode's caret at the end of an earlier line is blank too.
  await page(`editor.jumpTo(1); editor.handle("a")`);
  assert.equal(await page("editor.cursorEl.textContent"), " ");
  await click(".vici-diag-warning");
  assert.deepEqual(await page("clicks[1]"), [4, 7]);
});

test("newLine says what a line opened by o, O and <CR> starts with", async () => {
  await page(`window.lines = []; mount({ text: "  a # b\\nc", lineComment: "#", newLine: (line) => {
    lines.push(line); return line.above ? "| <" : null; } }); editor.focus()`);
  await typed("O", "x", "<Esc>");
  await assertState("editor", "normal", "| <x\n  a # b\nc");
  assert.deepEqual(await page("lines"), [{ text: "\n  a # b\nc", offset: 0, above: true }]);
  await typed("j", "o", "y", "<Esc>");
  await assertState("editor", "normal", "| <x\n  a # b\n  y\nc");
  assert.deepEqual(await page("[lines[1].offset, lines[1].above]"), [13, false]);
  await typed("u", "u");
  await assertState("editor", "normal", "  a # b\nc");
  await typed("j", "O", "<Esc>", ".");
  await assertState("editor", "normal", "  a # b\n| <\n| <\nc");
});

test("newLine is asked nothing for the copies of a count, which are made in normal mode", async () => {
  await page(`window.asked = 0; mount({ text: "one\\ntwo", newLine: () => { asked += 1; return "x"; } }); editor.focus()`);
  await typed("2", "o", "<Esc>");
  await assertState("editor", "normal", "one\nx\nx\ntwo");
  assert.equal(await page("asked"), 1);
  // One that ends the insert itself gets no prefix typed as commands.
  await page(`mount({ text: "one two", newLine: () => { editor.handle("<Esc>"); return "x"; } }); editor.focus()`);
  await typed("o");
  await assertState("editor", "normal", "one two\n");
});

test("an edit made while one is being told is told next, whole and in order", async () => {
  for (const input of ["", "input: new window.modules.vici.Plain(),"]) {
    for (const first of ["onChange", "onEdit"]) {
      const told = await page(`(() => {
        const told = [];
        const nested = () => { if (editor.text() === "ab") { editor.applyEdits([{ from: 0, to: 0, text: "x" }]); told.push("nested"); } };
        mount({ text: "b", ${input} ${first === "onChange" ? "onChange: nested" : ""} });
        if (${first === "onEdit"}) editor.addHook({ onEdit: nested });
        editor.addHook({ onEdit: (text, edits) => told.push(text + edits.length) });
        editor.applyEdits([{ from: 0, to: 0, text: "a" }]);
        return told;
      })()`);
      assert.deepEqual(told, ["nested", "ab1", "xab1"], input + first);
    }
  }
  // Modes keep their place among the edits.
  assert.deepEqual(await page(`(() => {
    const told = [];
    mount({ text: "b", onChange: () => { if (editor.mode === "insert") editor.handle("<Esc>"); } });
    editor.addHook({ onEdit: (text) => told.push(text), onModeChange: (mode) => told.push(mode) });
    editor.handle("i"); editor.handle("a");
    return told;
  })()`), ["insert", "ab", "normal"]);
  // A listener that throws keeps nothing from the others, and the caller still hears of it.
  assert.deepEqual(await page(`(() => {
    const told = [];
    mount({ text: "", onChange: () => { throw new Error("first"); } });
    editor.addHook({ onEdit: (text) => { if (text === "a") { editor.applyEdits([{ from: 0, to: 0, text: "x" }]); throw new Error("second"); } } });
    editor.addHook({ onEdit: (text) => told.push(text) });
    try { editor.applyEdits([{ from: 0, to: 0, text: "a" }]); } catch ({ message }) { told.push(message); }
    return told;
  })()`), ["a", "xa", "first"]);
});

test("a key that edits and changes the mode is told of as a whole, whatever a listener does", async () => {
  // The mode was read once the edit's listeners had run, so one that changed it back hid both changes.
  assert.deepEqual(await page(`(() => {
    const told = [];
    mount({ text: "abc", onChange: () => editor.handle("<Esc>") });
    editor.addHook({ onEdit: () => told.push("edit"), onModeChange: (mode) => told.push(mode) });
    editor.handle("o");
    return told;
  })()`), ["edit", "insert", "normal"]);
  // One that threw kept the mode from being told, and the edit from being drawn.
  assert.deepEqual(await page(`(() => {
    const told = [];
    mount({ text: "abc", onChange: () => { throw new Error("no"); } });
    editor.addHook({ onModeChange: (mode) => told.push(mode) });
    for (const run of [() => editor.handle("o"), () => editor.setText("new")]) {
      const off = editor.addHook({ onEdit: () => { throw new Error("no"); } });
      try { run(); } catch ({ message }) { told.push(message); }
      off();
      told.push(editor.code.textContent);
    }
    return told;
  })()`), ["insert", "no", "abc\n ", "normal", "no", "new"]);
});

test("a report's edits are its own, and one list whoever applied them", async () => {
  for (const input of ["null", "new window.modules.vici.Plain()"]) {
    assert.deepEqual(await page(`(() => {
      const told = [];
      mount({ text: "", input: ${input}, onChange: (text) => {
        if (text === "a") editor.applyEdits([{ from: 1, to: 1, text: "b" }]).pop();
      } });
      editor.addHook({ onEdit: (text, edits) => told.push([text, edits.length, Object.isFrozen(edits)]) });
      editor.applyEdits([{ from: 0, to: 0, text: "a" }]);
      return told;
    })()`), [["a", 1, true], ["ab", 1, true]]);
  }
});

test("an edit newLine makes is reported after the line it was asked about", async () => {
  const opened = (newLine) => page(`(() => {
    const told = [];
    mount({ text: "abc", newLine: () => { ${newLine}; return "  "; } });
    editor.addHook({
      onEdit: (text, edits) => told.push([text, edits && edits.map((edit) => edit.startByte)]),
      onModeChange: (mode) => told.push(mode),
    });
    editor.handle("o");
    return told;
  })()`);
  assert.deepEqual(await opened('editor.applyEdits([{ from: 0, to: 0, text: "+" }])'),
    [["+abc\n  ", [3, 0, 5, 6]], "insert"]);
  assert.deepEqual(await opened('editor.setText("foo")'), [["foo", null]]);
  await page(`mount({ text: "abc", newLine: () => { throw new Error("no"); } }); window.told = [];
    editor.addHook({ onEdit: (text) => told.push(text), onModeChange: (mode) => told.push(mode) })`);
  assert.equal(await page('(() => { try { editor.handle("o"); } catch ({ message }) { return message; } })()'), "no");
  assert.deepEqual(await page("told"), ["abc\n", "insert"]);
  assert.deepEqual(await page("[editor.code.textContent, document.querySelector('.vici-mode').textContent]"), ["abc\n ", "-- INSERT --"]);
});

test("a server knows of every edit before it is asked anything, and a command is about the text it was given on", async () => {
  // The report of an edit made by a hook waits its turn. A request sent before
  // the server was told got an answer about the text before, which then
  // replaced the new one.
  const run = (setup, keys) => page(`(async () => {
    window.wire = [];
    let held = "";
    const client = {
      initialized: true,
      capabilities: { documentFormattingProvider: true, codeActionProvider: true },
      didOpen: (uri, language, text) => { held = text; },
      didChange: (uri, text) => {
        if (window.failing) { failing -= 1; wire.push("lost " + text); throw new Error("no worker"); }
        held = text; wire.push("change " + text);
      },
      didClose() {},
      onDiagnostics: () => () => {},
      codeActions: async (uri, { start }) => { wire.push("fix " + held + " at " + start.character); return []; },
      formatting: async () => {
        wire.push("format " + held);
        const line = held.length;
        return held === held.toUpperCase() ? [] : [{
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: line } }, newText: held.toUpperCase() }];
      },
    };
    mount({ text: "cat", onWrite: (text) => wire.push("write " + text) });
    ${setup}
    await window.modules.index.attachLsp(editor, client, { formatOnInsertLeave: true });
    ${keys}
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [...wire, editor.text()];
  })()`);
  const left = (then) => `editor.addHook({ onModeChange: (mode, from) => { if (from === "insert") { ${then} } } });`;
  const press = 'editor.handle("i"); editor.handle("<Esc>");';
  assert.deepEqual(await run(left('editor.setText("dog")'), press), ["change dog", "format dog", "change DOG", "DOG"]);
  assert.deepEqual(await run(left('editor.setText("dog"); editor.runFormat()'), press),
    ["change dog", "format dog", "change DOG", "DOG"]);
  assert.deepEqual(await run(left('editor.setText("dog"); for (const key of ["g", "r", "a"]) editor.handle(key)'), press),
    ["change dog", "fix dog at 0", "format dog", "change DOG", "DOG"]);
  // Back in insert mode, nobody wants it.
  assert.deepEqual(await run(left('editor.handle("i")'), press), ["cat"]);
  assert.deepEqual(await run("", 'editor.batch(() => { for (const key of ["i", "a", "<Esc>"]) editor.handle(key); });'),
    ["change acat", "format acat", "change ACAT", "ACAT"]);
  // A command is about the text and the place it was given at.
  const write = 'for (const key of [":", "w", "<CR>"]) editor.handle(key);';
  assert.deepEqual(await run("", `editor.batch(() => { ${write} editor.setText("dog"); });`), ["format cat", "change dog", "dog"]);
  assert.deepEqual(await run(left(`${write} editor.setText("dog");`), press), ["format cat", "change dog", "format dog", "change DOG", "DOG"]);
  assert.deepEqual(await run("", 'editor.batch(() => { for (const key of "gral") editor.handle(key); });'), ["fix cat at 0", "cat"]);
  // The server may miss an edit. It is told again before it is asked, or not asked.
  const lose = (times) => run(`window.failing = 0; ${left('editor.setText("dog")')}`,
    `editor.handle("i"); failing = ${times}; try { editor.handle("<Esc>"); } catch ({ message }) { wire.push(message); } failing = 0;`);
  assert.deepEqual(await lose(1), ["lost dog", "change dog", "dog"]);
  assert.deepEqual(await lose(2), ["lost dog", "lost dog", "no worker", "dog"]);
  // `:w` has its turn, whether it was asked for before the hook or after.
  assert.deepEqual(await run(left('for (const key of [":", "w", "<CR>"]) editor.handle(key)'), press),
    ["format cat", "change CAT", "write CAT", "CAT"]);
  assert.deepEqual(await run("", `${left('for (const key of [":", "w", "<CR>"]) editor.handle(key)')} ${press}`),
    ["format cat", "format cat", "change CAT", "write CAT", "CAT"]);
});

test("a document opened in a closed one's place gets none of its diagnostics", async () => {
  assert.deepEqual(await page(`(async () => {
    const { LspClient, attachLsp } = window.modules.index;
    const listeners = [];
    const port = { postMessage(message) {
      if (message.method === "initialize") {
        queueMicrotask(() => listeners.forEach((run) => run({ data: { jsonrpc: "2.0", id: message.id, result: { capabilities: {} } } })));
      }
    }, addEventListener: (type, run) => { if (type === "message") listeners.push(run); }, removeEventListener() {}, start() {} };
    const client = new LspClient(port);
    const publish = (version) => listeners.forEach((run) => run({ data: { jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: {
      uri: "file:///buffer", version, diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: "v" + version }] } } }));
    const open = async (text) => { mount({ text }); return attachLsp(editor, client); };
    const lsp = await open("one");
    editor.applyEdits([{ from: 0, to: 0, text: "x" }]);
    lsp.destroy();
    await open("two");
    const seen = [];
    for (const version of [1, 2, 4, 3]) { publish(version); seen.push(editor.getDiagnostics().map((each) => each.message)); }
    return seen;
  })()`), [[], [], [], ["v3"]]);
});

test("diagnostics about a text a batch only passed through are not shown", async () => {
  assert.deepEqual(await page(`(async () => {
    let publish;
    const client = {
      initialized: true, capabilities: { documentFormattingProvider: true },
      didOpen() {}, didChange() {}, didClose() {}, formatting: async () => [],
      onDiagnostics: (run) => { publish = (message) => run({ uri: "file:///buffer", diagnostics: [
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } }, message }] }); return () => {}; },
    };
    mount({ text: "cat" });
    await window.modules.index.attachLsp(editor, client);
    const shown = () => editor.getDiagnostics().map(({ message }) => message);
    editor.batch(() => { for (const key of ["x", ":", "w", "<CR>", "u"]) editor.handle(key); });
    publish("about at");
    const seen = [editor.text(), shown()];
    editor.handle("x");
    publish("about at");
    return [...seen, shown()];
  })()`), ["cat", [], ["about at"]]);
});

test("needsEscape covers Plain's completion list and an IME, and a used key is left alone", async () => {
  await loadSheet();
  await page(`mount({ text: "", input: new window.modules.vici.Plain() }); editor.focus();
    window.items = window.modules.index.attachCompletion(editor, { debounceMs: 0, complete: () => [{ label: "stream" }] })`);
  assert.deepEqual(await page("[editor.focused, editor.needsEscape]"), [true, false]);
  await page("items.open()");
  assert.equal(await page("editor.needsEscape"), true, "a list on its way");
  await page("later()");
  assert.deepEqual(await page("[items.isOpen, editor.needsEscape]"), [true, true]);
  await page("items.close()");
  assert.equal(await page("editor.needsEscape"), false);
  await preedit("漢");
  assert.equal(await page("editor.needsEscape"), true);
  await page("document.activeElement.blur()");
  assert.equal(await page("editor.focused"), false);
  for (const input of ["", "input: new window.modules.vici.Plain()"]) {
    const text = await page(`(() => {
      mount({ text: "ab", ${input} }); editor.focus(); editor.handle("i");
      const take = (event) => event.preventDefault();
      window.addEventListener("keydown", take, { capture: true, once: true });
      const press = () => editor.view.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      press();
      const used = editor.text();
      press();
      return [used, editor.text()];
    })()`);
    assert.deepEqual(text, ["ab", "\nab"], input);
  }
});

test("a paste during a composition in Plain goes where the caret was, whatever the IME has selected", async () => {
  await page(`mount({ text: "abc", input: new window.modules.vici.Plain() }); editor.focus(); editor.jumpTo(1)`);
  await preedit("漢字");
  await page(`{ const range = document.createRange(); range.selectNodeContents(editor.code);
    getSelection().removeAllRanges(); getSelection().addRange(range); }`);
  await paste("X");
  await page(`editor.view.dispatchEvent(new CompositionEvent("compositionend", { data: "漢字", bubbles: true }))`);
  assert.deepEqual(await page("[editor.text(), editor.cursor, editor.composing]"), ["aXbc", 2, false]);
});

test("newLine writes tabs, and sees the text a <CR> carries down", async () => {
  await page(`window.lines = []; mount({ text: "one two", newLine: (line) => { lines.push(line); return "\t- "; } });
    editor.focus(); editor.jumpTo(4)`);
  await typed("i", "<CR>", "<Esc>");
  await assertState("editor", "normal", "one \n\t- two");
  assert.deepEqual(await page("lines"), [{ text: "one \ntwo", offset: 5, above: false }]);
});

test("reindent moves a line as its first character is typed", async () => {
  const mount = (text, wanted = '""') => page(`window.lines = []; window.edits = []; mount({ text: ${JSON.stringify(text)}, reindent: (line) => {
    lines.push(line.offset); return new TextEncoder().encode(line.text)[line.offset] === 124 ? ${wanted} : null; } }); editor.focus();
    editor.addHook({ onEdit: (text) => edits.push(text) })`);
  await mount("  é\n");
  await typed("o", "|", " ", "|", "<Esc>");
  await assertState("editor", "normal", "  é\n| |\n");
  assert.deepEqual(await page("[lines, edits]"), [[7], ["  é\n  \n", "  é\n|\n", "  é\n| \n", "  é\n| |\n"]]);
  await typed("k", ".");
  await assertState("editor", "normal", "  é\n| |\n| |\n");
  await typed("u", "u");
  await assertState("editor", "normal", "  é\n");
  // Further in, before what is on the line already.
  await mount("a\nb", '"\\t "');
  await typed("j", "I", "|", "<Esc>");
  await assertState("editor", "normal", "a\n\t |b");
  // Other characters, other modes, and one that isn't the line's first are left.
  await mount("  a");
  await typed("i", "x", "|", "<Esc>", "0", "r", "|", "R", "|", "<Esc>");
  await assertState("editor", "normal", "||  a");
  await page(`mount({ text: "  ", reindent: () => { editor.handle("<Esc>"); return ""; } }); editor.focus()`);
  await typed("A", "|");
  await assertState("editor", "normal", "  |");
});

test("undoPath keeps each step's object until it is undone", async () => {
  await page(`mount({ text: "one" }); editor.focus(); window.opened = editor.undoPath()[0]`);
  await typed("x");
  assert.deepEqual(await page("[editor.undoPath().length, editor.undoPath()[0] === opened]"), [2, true]);
  await typed("u");
  assert.equal(await page("editor.undoPath().length"), 1);
});

test("replaceText changes only the lines that differ, as one undo step", async () => {
  await page(`mount({ text: "one\\ntwo\\nthree" }); editor.focus(); editor.jumpTo(9); editor.replaceText("zero\\none\\ntwo\\nthree")`);
  assert.deepEqual(await page("[editor.text(), editor.cursor, editor.mode]"), ["zero\none\ntwo\nthree", 14, "normal"]);
  await page(`editor.replaceText(editor.text()); editor.handle("u")`);
  await assertState("editor", "normal", "one\ntwo\nthree");
  await page(`editor.handle("i"); editor.replaceText("two\\nthree")`);
  await assertState("editor", "insert", "two\nthree");
});

test("select leaves a visual selection from any mode, and an empty one only moves", async () => {
  const chosen = () => page("window.getSelection().toString() || editor.view.querySelector('.vici-selection')?.textContent");
  await page(`window.modes = []; mount({ text: "one twé three" }); editor.focus();
    editor.addHook({ onModeChange: (mode) => modes.push(mode) })`);
  for (const before of [[], ["i"], ["R"], ["v"], ["V"], [":"], ["d"], ["g"]]) {
    await page(`editor.jumpTo(0); for (const k of ${JSON.stringify(before)}) editor.handle(k); editor.select(4, 8)`);
    assert.deepEqual(await page("[editor.mode, editor.cursor, exLine()]"), ["visual", 6, null], String(before));
    await page(`editor.handle("<Esc>")`);
  }
  // Whatever a host binds, and saying only where it ends up.
  await page(`window.freed = ["v", "<Esc>"].map((keys) => editor.bind(keys, { does: "x", group: "x", run() {} }));
    editor.handle("i"); modes = []; editor.select(8, 4)`);
  assert.deepEqual(await page("[modes, editor.mode, editor.cursor]"), [["visual"], "visual", 4]);
  await page("freed.forEach((free) => free())");
  await page("editor.select(4, 8); modes = []; editor.select(0, 3)");
  assert.deepEqual(await page("modes"), [], "it never left visual mode");
  await typed("d");
  await assertState("editor", "normal", " twé three");
  await page("editor.select(5, 5)");
  assert.deepEqual(await page("[editor.mode, editor.cursor]"), ["normal", 5]);
  await page(`mount({ text: "one two", input: new window.modules.vici.Plain() }); editor.focus(); editor.select(4, 7)`);
  assert.deepEqual([await page("editor.cursor"), await chosen()], [7, "two"]);
});

test("a redraw scrolls the page only for the editor that has focus", async () => {
  await page(`mount({ text: "x\\n".repeat(200) }); document.body.style.paddingTop = "3000px"; window.scrollTo(0, 0);
    Object.assign(editor.view.style, { maxHeight: "100px", overflow: "auto" }); editor.view.blur(); editor.jumpTo(300)`);
  assert.equal(await page("window.scrollY"), 0);
  assert.ok(await page("editor.view.scrollTop > 0"), "the view itself scrolls");
  assert.equal(await page(`(() => { const a = editor.cursorEl.getBoundingClientRect(), b = editor.view.getBoundingClientRect();
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; })()`), true);
  await page("editor.focus()");
  assert.ok(await page("window.scrollY > 0"));
  await page(`document.body.style.paddingTop = ""; window.scrollTo(0, 0)`);
});

test("label names the view, and showsKeys says whether the list of keys is open", async () => {
  await page(`mount({ text: "a", label: "Query" })`);
  assert.equal(await page("editor.view.getAttribute('aria-label')"), "Query");
  assert.equal(await page("editor.showsKeys"), false);
  await page("editor.showKeys()");
  assert.equal(await page("editor.showsKeys"), true);
  await panel("dialog.close()");
  assert.equal(await page("editor.showsKeys"), false);
});

test("completion documentation box follows selection, stays hidden on noselect and empty items, and never steals focus or moves the menu", async () => {
  await loadSheet();
  await mountAsks();
  await key("f", "KeyF", 70, "f");
  await waitFor("asks.length === 1");
  const items = [
    { label: "first", detail: "plain doc", documentation: "Line one\n  indented  spaces\n<b>literal</b>" },
    { label: "second", detail: "no doc" },
    {
      label: "third",
      detail: "markdown doc",
      documentation: {
        kind: "markdown",
        value: "Uses `alpha` and <img src=x>.\n\n```\nline 1\n  line 2\n```\n\n" + "Scrollable paragraph.\n\n".repeat(16),
      },
    },
  ];
  await page(`asks[0].resolve(${JSON.stringify(items)})`);
  await waitFor("comp.isOpen");

  // Auto-opened menu selects nothing: no doc box yet.
  assert.deepEqual(await page("({ selected: comp.selectedIndex, docHidden: comp.docEl.hidden })"), {
    selected: -1,
    docHidden: true,
  });
  const menuBefore = await page("comp.popupEl.getBoundingClientRect().toJSON()");

  // First Down selects item 0 (plaintext): box appears, preserves whitespace, and ties aria-describedby.
  await key("ArrowDown", "ArrowDown", 40);
  const onFirst = await page(`(() => {
    const selected = comp.popupEl.querySelector("[aria-selected=true]");
    return {
      hidden: comp.docEl.hidden,
      text: comp.docEl.textContent,
      htmlTags: comp.docEl.querySelectorAll("b, img, script").length,
      describedBy: selected?.getAttribute("aria-describedby"),
      docId: comp.docEl.id,
      menu: comp.popupEl.getBoundingClientRect().toJSON(),
    };
  })()`);
  assert.equal(onFirst.hidden, false);
  assert.equal(onFirst.text, "Line one\n  indented  spaces\n<b>literal</b>");
  assert.equal(onFirst.htmlTags, 0);
  assert.equal(onFirst.describedBy, onFirst.docId);
  assert.deepEqual(onFirst.menu, menuBefore, "menu never moved when the doc box opened");

  // Second Down selects item 1 (no documentation): box hides cleanly, aria-describedby removed.
  await key("ArrowDown", "ArrowDown", 40);
  const onSecond = await page(`({
    hidden: comp.docEl.hidden,
    describedBy: comp.popupEl.querySelector("[aria-selected=true]")?.getAttribute("aria-describedby"),
    menu: comp.popupEl.getBoundingClientRect().toJSON(),
  })`);
  assert.equal(onSecond.hidden, true);
  assert.equal(onSecond.describedBy, null);
  assert.deepEqual(onSecond.menu, menuBefore, "menu never moved when the doc box hid");

  // Third Down selects item 2 (markdown + long scrollable text).
  await key("ArrowDown", "ArrowDown", 40);
  const onThird = await page(`({
    hidden: comp.docEl.hidden,
    inlineCode: comp.docEl.querySelector(".vici-completion-doc-p code")?.textContent,
    blockCode: comp.docEl.querySelector(".vici-completion-doc-code code")?.textContent,
    htmlTags: comp.docEl.querySelectorAll("img, script").length,
    scrollable: comp.docEl.scrollHeight > comp.docEl.clientHeight,
    menu: comp.popupEl.getBoundingClientRect().toJSON(),
  })`);
  assert.equal(onThird.hidden, false);
  assert.equal(onThird.inlineCode, "alpha");
  assert.equal(onThird.blockCode, "line 1\n  line 2");
  assert.equal(onThird.htmlTags, 0);
  assert.equal(onThird.scrollable, true, "long documentation scrolls in the box");
  assert.deepEqual(onThird.menu, menuBefore, "menu never moved when selection changed");

  // Clicking and scrolling the doc box keeps focus in the editor, keeps the menu open, and accepts nothing.
  await click(".vici-completion-doc");
  await page("comp.docEl.scrollTop = 40");
  assert.deepEqual(await page("({ focus: state().focus, open: comp.isOpen, text: editor.text(), scrollTop: comp.docEl.scrollTop })"), {
    focus: "editor",
    open: true,
    text: "f",
    scrollTop: 40,
  });

  // Typing with filter:false marks both menu and doc box stale together.
  await key("o", "KeyO", 79, "o");
  assert.deepEqual(await page("({ menuStale: comp.popupEl.dataset.stale, docStale: comp.docEl.dataset.stale, docHidden: comp.docEl.hidden })"), {
    menuStale: "true",
    docStale: "true",
    docHidden: false,
  });

  // Closing hides both.
  await key("Escape", "Escape", 27);
  assert.deepEqual(await page("({ open: comp.isOpen, menuHidden: comp.popupEl.hidden, docHidden: comp.docEl.hidden })"), {
    open: false,
    menuHidden: true,
    docHidden: true,
  });
});

for (const [label, width, height, columns, expectedSide] of [
  ["wide right", 1280, 720, 0, "right"],
  ["wide left near right edge", 1280, 720, 120, "left"],
  ["narrow 390 stacked", 390, 700, 0, "below"],
]) {
  test(`completion documentation box placement (${label}) never covers menu or caret line`, async () => {
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    try {
      await loadSheet();
      await mountAsks();
      await page(`editor.setText("x".repeat(${columns})); editor.handle("A")`);
      await key("n", "KeyN", 78, undefined, 2);
      await waitFor("asks.length > 0");
      const doc = {
        kind: "markdown",
        value: "Keeps only the rows where the condition holds.\n\n```\n| where .total > 20\n```",
      };
      await page(`asks.at(-1).resolve([{ label: "where", detail: "keep rows that match", documentation: ${JSON.stringify(doc)} }, { label: "sort", detail: "put rows in order" }])`);
      await waitFor("comp.isOpen && !comp.docEl.hidden");
      const boxes = await page(`({
        menu: comp.popupEl.getBoundingClientRect().toJSON(),
        doc: comp.docEl.getBoundingClientRect().toJSON(),
        caret: editor.cursorEl.getBoundingClientRect().toJSON(),
        vw: document.documentElement.clientWidth,
        vh: window.innerHeight,
      })`);
      const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      const caretLine = { left: 0, right: boxes.vw, top: boxes.caret.top, bottom: boxes.caret.bottom };
      assert.equal(overlaps(boxes.doc, boxes.menu), false, `doc covers menu: ${JSON.stringify(boxes)}`);
      assert.equal(overlaps(boxes.doc, caretLine), false, `doc covers caret line: ${JSON.stringify(boxes)}`);
      assert.ok(boxes.doc.left >= 0 && boxes.doc.right <= boxes.vw + 0.5, `doc leaves x viewport: ${JSON.stringify(boxes)}`);
      assert.ok(boxes.doc.top >= 0 && boxes.doc.bottom <= boxes.vh + 0.5, `doc leaves y viewport: ${JSON.stringify(boxes)}`);
      if (expectedSide === "right") assert.ok(boxes.doc.left >= boxes.menu.right, "placed to the right");
      else if (expectedSide === "left") assert.ok(boxes.doc.right <= boxes.menu.left, "placed to the left");
      else assert.ok(boxes.doc.top >= boxes.menu.bottom, "stacked below menu on 390px");
    } finally {
      await command("Emulation.clearDeviceMetricsOverride");
    }
  });
}

test("completion documentation box avoids caret line near bottom of viewport and follows scroll", async () => {
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 420, deviceScaleFactor: 1, mobile: false });
  try {
    await loadSheet();
    await page(`(() => {
      const spacer = document.createElement("div");
      spacer.style.height = "340px";
      document.body.insertBefore(spacer, document.getElementById("host"));
    })()`);
    await mountAsks();
    await page(`editor.handle("a")`);
    await waitFor("asks.length > 0");
    await page(`asks.at(-1).resolve([
      { label: "alpha", documentation: { kind: "markdown", value: "Explains alpha.\\n\\n\`\`\`\\nalpha 1\\n\`\`\`" } },
      { label: "beta", documentation: "Explains beta." },
      { label: "gamma", documentation: "Explains gamma." },
      { label: "delta", documentation: "Explains delta." },
    ])`);
    await waitFor("comp.isOpen");
    await key("ArrowDown", "ArrowDown", 40);
    await waitFor("!comp.docEl.hidden");
    const boxes = await page(`({
      menu: comp.popupEl.getBoundingClientRect().toJSON(),
      doc: comp.docEl.getBoundingClientRect().toJSON(),
      caret: editor.cursorEl.getBoundingClientRect().toJSON(),
      vw: document.documentElement.clientWidth,
      vh: window.innerHeight,
    })`);
    const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const caretLine = { left: 0, right: boxes.vw, top: boxes.caret.top, bottom: boxes.caret.bottom };
    assert.equal(overlaps(boxes.doc, boxes.menu), false, `doc covers menu: ${JSON.stringify(boxes)}`);
    assert.equal(overlaps(boxes.doc, caretLine), false, `doc covers caret line: ${JSON.stringify(boxes)}`);
    assert.ok(boxes.doc.top >= 0 && boxes.doc.bottom <= boxes.vh + 0.5, `doc leaves y viewport: ${JSON.stringify(boxes)}`);
  } finally {
    await command("Emulation.clearDeviceMetricsOverride");
  }
});
