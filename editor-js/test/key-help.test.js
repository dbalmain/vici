import test from "node:test";
import assert from "node:assert/strict";
import { inputKeyLabel, plainGroups } from "../src/key-help.js";

test("inputKeyLabel formats Plain InputKey modifiers and arrows", () => {
  const mk = (key, mods = {}) => ({ key, ctrl: false, alt: false, shift: false, meta: false, ...mods });
  assert.equal(inputKeyLabel(mk("Left")), "←");
  assert.equal(inputKeyLabel(mk("Right", { ctrl: true })), "Ctrl-→");
  assert.equal(inputKeyLabel(mk("z", { meta: true })), "Cmd-z");
  assert.equal(inputKeyLabel(mk("z", { ctrl: true, shift: true })), "Ctrl-Shift-z");
  assert.equal(inputKeyLabel(mk("z", { meta: true, shift: true })), "Cmd-Shift-z");
  assert.equal(inputKeyLabel(mk("Tab", { shift: true })), "Shift-Tab");
  assert.equal(inputKeyLabel(mk("x", { alt: true })), "Alt-x");
});

test("plainGroups lists Plain's editing keys under vi's group headings", () => {
  const groups = plainGroups({ completions: false, extra: [] });
  assert.deepEqual(
    groups.map(({ name }) => name),
    ["Move", "Select", "Change", "Insert", "Repeat"],
  );
  const byGroup = Object.fromEntries(groups.map(({ name, rows }) => [name, rows]));
  assert.deepEqual(byGroup.Move, [
    { labels: ["←"], does: "left" },
    { labels: ["→"], does: "right" },
    { labels: ["↑"], does: "up" },
    { labels: ["↓"], does: "down" },
    { labels: ["Ctrl-←"], does: "previous word" },
    { labels: ["Ctrl-→"], does: "next word" },
    { labels: ["Home"], does: "start of the line" },
    { labels: ["End"], does: "end of the line" },
    { labels: ["Ctrl-Home"], does: "start of the text" },
    { labels: ["Ctrl-End"], does: "end of the text" },
    { labels: ["PageUp"], does: "page up" },
    { labels: ["PageDown"], does: "page down" },
    { labels: ["Shift"], does: "with any of these: select" },
  ]);
  assert.deepEqual(byGroup.Select, [
    { labels: ["Ctrl-a", "Cmd-a"], does: "select all" },
  ]);
  assert.deepEqual(byGroup.Change, [
    { labels: ["Backspace"], does: "delete the character before" },
    { labels: ["Delete"], does: "delete the character" },
    { labels: ["Ctrl-Backspace"], does: "delete the word before" },
    { labels: ["Ctrl-Delete"], does: "delete the word after" },
    { labels: ["Tab"], does: "indent the selected lines" },
    { labels: ["Shift-Tab"], does: "unindent the selected lines" },
  ]);
  assert.deepEqual(byGroup.Insert, [
    { labels: ["Enter"], does: "a new line" },
  ]);
  assert.deepEqual(byGroup.Repeat, [
    { labels: ["Ctrl-z", "Cmd-z"], does: "undo" },
    { labels: ["Ctrl-Shift-z", "Cmd-Shift-z", "Ctrl-y"], does: "redo" },
  ]);
});

test("plainGroups adds completion keys only when completions are attached, and puts host groups first", () => {
  const withComp = plainGroups({
    completions: true,
    extra: [
      { keys: "<C-CR>", does: "run the query", group: "Page" },
      { keys: "<C-Space>", does: "open suggestions", group: "Suggestions" },
    ],
  });
  assert.deepEqual(
    withComp.map(({ name }) => name),
    ["Page", "Move", "Select", "Change", "Insert", "Repeat", "Suggestions"],
  );
  assert.deepEqual(withComp[0].rows, [{ labels: ["Ctrl-Enter"], does: "run the query" }]);
  assert.deepEqual(withComp.at(-1).rows, [
    { labels: ["↑", "↓"], does: "choose a suggestion" },
    { labels: ["Tab", "Enter"], does: "accept the suggestion" },
    { labels: ["Esc"], does: "close suggestions" },
    { labels: ["Ctrl-Space"], does: "open suggestions" },
  ]);
});
