import Database from "better-sqlite3";
import { expect, onTestFinished, test } from "vitest";
import { patch } from "./contract.js";
import { createStore, migrations } from "./store.js";

function setup() {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  for (const sql of migrations) db.exec(sql);
  return { db, store: createStore(db) };
}
const schedule = { minutes: 1, prompt: "Check the news" };

test("owner-scoped edits retain the due time and never overwrite another owner's bot", () => {
  const { store } = setup();
  const bot = store.update("bot", "alice", { schedule }, 0);
  expect(() => store.update("bot", "bob", { memory: "replace" })).toThrow(
    "Not your bot",
  );
  expect(() => store.read("bot", "bob")).toThrow("Not your bot");
  expect(store.looks("bob")).toEqual({});
  expect(store.looks("alice")).toEqual({ bot: bot.look });
  expect(
    store.update("bot", "alice", { persona: "friendly" }, 500),
  ).toMatchObject({ nextAt: 60000, memory: "" });
  store.pause("bot");
  expect(store.due(90000)).toEqual([]);
  expect(store.update("bot", "alice", { paused: false }, 90000).nextAt).toBe(
    150000,
  );
  expect(
    store.update("bot", "alice", { schedule: null }, 95000).nextAt,
  ).toBeNull();
  expect(store.due(200000)).toEqual([]);
});

test("claim persists before dispatch, skips missed periods, and rejects stale or premature claims", () => {
  const { store, db } = setup();
  store.update("bot", "alice", { schedule }, 0);
  expect(store.claim("bot", "alice", 60000, 59999)).toBeNull();
  expect(store.claim("bot", "alice", 60000, 185000)).toBe(schedule.prompt);
  const restart = createStore(db);
  expect(restart.read("bot", "alice")).toMatchObject({
    lastAt: 185000,
    nextAt: 240000,
    lastResult: expect.stringContaining("unknown"),
  });
  expect(restart.claim("bot", "alice", 60000, 185000)).toBeNull();
  expect(restart.claim("bot", "alice", 240000, 240000)).toBe(schedule.prompt);
  store.unconfirmed("bot", "alice", 185000);
  restart.update("bot", "alice", { memory: "new" }, 240005);
  restart.finish("bot", "alice", 240000, "Queued");
  expect(store.read("bot", "alice")).toMatchObject({
    nextAt: 300000,
    memory: "new",
    paused: false,
    lastResult: "Queued",
  });
});

test("a late failure cannot pause a replacement schedule even with an identical next due time", () => {
  const { store } = setup();
  store.update("bot", "alice", { schedule }, 0);
  store.claim("bot", "alice", 60000, 60000);
  const replacement = store.update(
    "bot",
    "alice",
    { schedule: { ...schedule, prompt: "new" } },
    60000,
  );
  expect(replacement.nextAt).toBe(120000);
  store.unconfirmed("bot", "alice", 60000);
  expect(store.read("bot", "alice")).toEqual(replacement);
});

test("stale archive, claim, and completion do not recreate deleted bots", () => {
  const { store } = setup();
  store.update("bot", "alice", { schedule }, 0);
  store.remove("bot");
  store.pause("bot");
  expect(store.claim("bot", "alice", 60000, 60000)).toBeNull();
  store.finish("bot", "alice", 60000, "late");
  expect(store.looks("alice")).toEqual({});
});

test("existing looks become Plush without disturbing memory or scheduled work", () => {
  const { db, store } = setup();
  const saved = store.update(
    "bot",
    "alice",
    { schedule, memory: "tea", look: [1, 3, 1, 3] },
    0,
  );
  db.prepare(
    "UPDATE bots SET settings=json_set(settings,'$.look',json('[1,3,1,3,1,4]')) WHERE thread='bot'",
  ).run();
  db.exec(migrations[1]);
  expect(store.looks("alice")).toEqual({ bot: saved.look });
  expect(store.read("bot", "alice")).toEqual(saved);
  expect(store.due(60000)).toHaveLength(1);
});

test("new and legacy profiles default to all tools and opt-outs survive restart without rescheduling", () => {
  const { db, store } = setup();
  store.update("bot", "alice", { schedule }, 0);
  db.exec("UPDATE bots SET settings=json_remove(settings,'$.capabilities')");
  const defaults = {
    webSearch: true,
    machines: true,
    filesystem: true,
    shell: true,
    skills: true,
    browser: true,
    pluginTools: true,
    subagents: true,
  };
  expect(store.read("bot", "alice").capabilities).toEqual(defaults);
  store.update("bot", "alice", { capabilities: { webSearch: false } });
  store.update("bot", "alice", { capabilities: { browser: false } });
  const restart = createStore(db);
  expect(restart.read("bot", "alice")).toMatchObject({
    capabilities: { ...defaults, webSearch: false, browser: false },
    nextAt: 60000,
  });
  expect(restart.read("other", "alice").capabilities).toEqual(defaults);
});

test("capability patches reject unknown tools and non-boolean grants", () => {
  expect(() => patch.parse({ capabilities: { all: true } })).toThrow();
  expect(() => patch.parse({ capabilities: { shell: "false" } })).toThrow();
});
