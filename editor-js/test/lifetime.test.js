import { strict as assert } from "node:assert";
import { test } from "node:test";
import { InOrder, Lifetime } from "../src/lifetime.js";

test("a lifetime ends once, last first, and what is added later ends at once", () => {
  const told = [];
  const life = new Lifetime();
  life.add(() => told.push("a"));
  const off = life.add(() => told.push("off"));
  life.add(() => {
    told.push("b");
    off();
    life.end();
  });
  assert.equal(life.over, false);
  life.end();
  life.end();
  assert.deepEqual([told, life.over], [["b", "a"], true]);
  life.add(() => told.push("late"));
  assert.deepEqual(told, ["b", "a", "late"]);
});

test("everything ends though some of it throws, and the first error comes out", () => {
  const told = [];
  const life = new Lifetime();
  const fail = (message) => () => {
    throw new Error(message);
  };
  life.add(() => told.push("a"));
  life.add(fail("second"));
  life.add(fail("first"));
  assert.throws(() => life.end(), /first/);
  assert.deepEqual(told, ["a"]);
});

test("an operation is told of once it is over, and what it is told of keeps its order", () => {
  const told = [];
  const news = new InOrder(() => told.push("failed"));
  const say = (word) => () => void told.push(word);
  assert.equal(news.hold(() => {
    news.tell(() => {
      told.push("first");
      news.hold(() => news.tell(say("third")));
    });
    news.hold(() => news.tell(say("second")));
    told.push("done");
    return 7;
  }), 7);
  assert.deepEqual(told, ["done", "first", "second", "third"]);
  // An error keeps nothing from being told, and the operation's own comes out.
  told.length = 0;
  const fail = (message) => () => {
    throw new Error(message);
  };
  assert.throws(() => news.hold(() => {
    news.tell(fail("told"));
    news.tell(say("next"));
    fail("done")();
  }), /done/);
  assert.deepEqual(told, ["next", "failed"]);
  // Nor does one of what is done about it take its place.
  const worse = new InOrder(fail("failed"));
  assert.throws(() => worse.hold(fail("done")), /done/);
  assert.throws(() => worse.hold(() => worse.hold(fail("inner"))), /inner/);
});

test("news made while some is told waits its turn, past an error too", () => {
  const told = [];
  const news = new InOrder();
  const tell = () =>
    news.tell(() => {
      news.tell(() => told.push("next"));
      told.push("now");
      throw new Error("no");
    });
  assert.throws(tell, /no/);
  news.tell(() => told.push("later"));
  assert.deepEqual(told, ["now", "next", "later"]);
});
