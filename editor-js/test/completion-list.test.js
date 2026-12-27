import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionList } from "../src/completion-list.js";

const named = (...labels) => labels.map((label) => ({ label }));

function listOf(...labels) {
  const list = new CompletionList();
  list.show(named(...labels));
  return list;
}

test("a list that opens by itself selects nothing, and would accept its first item", () => {
  const list = listOf("a", "b");
  assert.deepEqual([list.open, list.selected, list.chosen.label], [true, -1, "a"]);
});

test("stepping wraps, and starts from the end it goes away from", () => {
  for (const [steps, selected] of [[[1], 0], [[-1], 2], [[1, -1], 2], [[1, 1, 1, 1], 0], [[4], 0], [[-5], 1], [[1, 7], 1], [[1, -8], 1]]) {
    const list = listOf("a", "b", "c");
    for (const delta of steps) list.step(delta);
    assert.equal(list.selected, selected, String(steps));
    list.show(named("a", "b", "c"), { steps });
    assert.equal(list.selected, selected, `${steps} made before the items came`);
  }
});

test("pick selects an end", () => {
  const list = listOf("a", "b", "c");
  list.show(named("a", "b", "c"), { pick: "last" });
  assert.equal(list.selected, 2);
  list.show(named("a", "b", "c"), { pick: "first" });
  assert.equal(list.selected, 0);
});

test("a refreshed list keeps the item selected, by label and by which of its namesakes", () => {
  const cases = [
    [["a", "b"], 1, ["b", "a"], 0],
    [["x", "a", "x"], 2, ["x", "x", "a"], 1],
    [["x", "a", "x"], 2, ["x", "a"], -1],
    [["a", "b"], 1, ["a"], -1],
  ];
  for (const [before, selected, after, expected] of cases) {
    const list = listOf(...before);
    list.selected = selected;
    list.show(named(...after));
    assert.equal(list.selected, expected, `${before} to ${after}`);
  }
});

test("a stale list keeps its items and forgets its selection", () => {
  const list = listOf("a", "b");
  list.step(1);
  list.markStale();
  assert.deepEqual([list.open, list.stale, list.selected], [true, true, -1]);
  list.show(named("a", "b"));
  assert.deepEqual([list.stale, list.selected], [false, -1]);
});

test("narrowing keeps what the word could still become, by filterText before label", () => {
  const list = new CompletionList();
  list.show([{ label: "Count" }, { label: "sum" }, { label: ".x", filterText: "cx" }, { label: "cut", textEdit: {} }]);
  list.step(1);
  list.narrow("C");
  assert.deepEqual(list.items.map(({ label }) => label), ["Count", ".x"]);
  assert.equal(list.selected, -1);
  list.narrow("cz");
  assert.equal(list.open, false);
});
