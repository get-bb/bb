import Database from "better-sqlite3";
import { expect, onTestFinished, test } from "vitest";
import { initial, patch } from "./contract.js";
import { createStore, migrations } from "./store.js";

function setup() {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  for (const sql of migrations) db.exec(sql);
  return { db, store: createStore(db) };
}
test("retiring schedules drops task rows but preserves identity, files and profile fields", () => {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  for (const sql of migrations.slice(0, -1)) db.exec(sql);
  db.prepare("INSERT INTO bots VALUES ('bot','alice',?,1,0)").run(
    JSON.stringify({
      ...initial("bot"),
      goal: "Old",
      paused: false,
      memory: "Keep",
    }),
  );
  db.exec(
    "INSERT INTO bot_tasks VALUES('old','bot','alice','{}',1,0);INSERT INTO bot_memory_files VALUES('bot','alice','/home/bot/USER.md',1,x'746561')",
  );
  db.exec(migrations.at(-1)!);
  const store = createStore(db);
  expect(db.prepare("SELECT count(*) FROM bot_tasks").pluck().get()).toBe(0);
  expect(store.read("bot", "alice")).toEqual({
    ...initial("bot"),
    memory: "Keep",
    learned: "tea",
  });
  expect(() => patch.parse({ followUp: null })).toThrow();
  expect(() => store.update("bot", "bob", { memory: "replace" })).toThrow(
    "Not your bot",
  );
  expect(store.looks("bob")).toEqual({});
  expect(store.looks("alice")).toEqual({ bot: initial("bot").look });
  store.remove("bot");
  expect(store.looks("alice")).toEqual({});
});

test("new and legacy profiles default to all tools and opt-outs survive restart", () => {
  const { db, store } = setup();
  store.update("bot", "alice", { persona: "test" });
  db.exec("UPDATE bots SET settings=json_remove(settings,'$.capabilities')");
  const defaults = {
    webSearch: true,
    bbSdk: true,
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
  });
  expect(restart.read("other", "alice").capabilities).toEqual(defaults);
});

test("capability patches reject unknown tools and non-boolean grants", () => {
  expect(() => patch.parse({ capabilities: { all: true } })).toThrow();
  expect(() => patch.parse({ capabilities: { shell: "false" } })).toThrow();
});

test("legacy switches upgrade without reenabling disabled tools or injecting patch defaults", () => {
  const { store, db } = setup();
  store.update("bot", "alice", {
    capabilities: { browser: false, shell: false },
    memory: "tea",
  });
  db.exec(
    `UPDATE bots SET settings=json_remove(settings, '$.capabilities.bbSdk', '$.autoMemory', '$.learned')`,
  );
  const defaults = {
    autoMemory: true,
    learned: "",
  };
  expect(store.read("other", "alice")).toMatchObject(defaults);
  expect(store.read("bot", "alice")).toMatchObject({
    ...defaults,
    capabilities: { browser: false, shell: false, bbSdk: true },
    memory: "tea",
  });
  store.update("bot", "alice", {
    autoMemory: false,
    capabilities: { bbSdk: false },
  });
  const change = { capabilities: { skills: false } };
  expect(patch.parse(change)).toEqual(change);
  store.update("bot", "alice", patch.parse(change));
  expect(createStore(db).read("bot", "alice")).toMatchObject({
    autoMemory: false,
    capabilities: { browser: false, shell: false, bbSdk: false, skills: false },
  });
});

test("automatic learning is owner-scoped, bounded and separate from explicit memory", () => {
  const { store, db } = setup();
  store.update("bot", "alice", { memory: "tea" });
  expect(() => store.learn("bot", "bob", "coffee")).toThrow("Not your bot");
  expect(() => store.learn("bot", "alice", " ")).toThrow();
  expect(() => store.learn("bot", "alice", "x".repeat(1001))).toThrow();
  store.learn("bot", "alice", " milk ");
  store.learn("bot", "alice", "milk");
  store.learn("bot", "alice", "honey");
  const restart = createStore(db);
  expect(restart.read("bot", "alice")).toMatchObject({
    memory: "tea",
    learned: "milk\nhoney",
  });
  restart.update("bot", "alice", { learned: "x".repeat(8000) });
  expect(() => restart.learn("bot", "alice", "new")).toThrow("full");
  restart.update("bot", "alice", { autoMemory: false, learned: "" });
  expect(() => store.learn("bot", "alice", "again")).toThrow("off");
  expect(store.read("bot", "alice")).toMatchObject({
    memory: "tea",
    learned: "",
  });
});

test("existing looks become Plush without disturbing memory", () => {
  const { db, store } = setup();
  const saved = store.update("bot", "alice", {
    memory: "tea",
    look: [1, 3, 1, 3],
  });
  db.exec(
    "UPDATE bots SET settings=json_set(settings,'$.look',json('[1,3,1,3,1,4]')) WHERE thread='bot'",
  );
  db.exec(migrations[1]);
  expect(store.looks("alice")).toEqual({ bot: saved.look });
  expect(store.read("bot", "alice")).toEqual(saved);
});
