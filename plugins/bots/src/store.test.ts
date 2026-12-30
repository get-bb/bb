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
  expect(store.claim("bot", "alice", 60000, 185000)).toEqual([
    { kind: "check-in", at: 60000, prompt: schedule.prompt },
  ]);
  const restart = createStore(db);
  expect(restart.read("bot", "alice")).toMatchObject({
    lastAt: 185000,
    nextAt: 240000,
    lastResult: expect.stringContaining("unknown"),
  });
  expect(restart.claim("bot", "alice", 60000, 185000)).toBeNull();
  expect(restart.claim("bot", "alice", 240000, 240000)).toEqual([
    { kind: "check-in", at: 240000, prompt: schedule.prompt },
  ]);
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
    nextAt: 60000,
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
    `UPDATE bots SET settings=json_remove(settings, '$.capabilities.bbSdk', '$.quiet', '$.autoMemory', '$.learned', '$.goal', '$.followUp', '$.followUpBudget')`,
  );
  const defaults = {
    quiet: true,
    autoMemory: true,
    learned: "",
    goal: "",
    followUp: null,
    followUpBudget: 0,
  };
  expect(store.read("other", "alice")).toMatchObject(defaults);
  expect(store.read("bot", "alice")).toMatchObject({
    ...defaults,
    capabilities: { browser: false, shell: false, bbSdk: true },
    memory: "tea",
  });
  store.update("bot", "alice", {
    quiet: false,
    autoMemory: false,
    capabilities: { bbSdk: false },
  });
  const change = { capabilities: { skills: false } };
  expect(patch.parse(change)).toEqual(change);
  store.update("bot", "alice", patch.parse(change));
  expect(createStore(db).read("bot", "alice")).toMatchObject({
    quiet: false,
    autoMemory: false,
    capabilities: { browser: false, shell: false, bbSdk: false, skills: false },
  });
});

test("automatic learning is owner-scoped, append-only, bounded and separate from explicit memory", () => {
  const { store, db } = setup();
  store.update("bot", "alice", { memory: "tea", schedule }, 0);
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
    nextAt: 60000,
  });
  restart.update("bot", "alice", { learned: "x".repeat(8000) });
  expect(() => restart.learn("bot", "alice", "new")).toThrow("full");
  restart.update("bot", "alice", { autoMemory: false, learned: "" });
  expect(() => store.learn("bot", "alice", "again")).toThrow("off");
  expect(store.read("bot", "alice")).toMatchObject({
    memory: "tea",
    learned: "",
    nextAt: 60000,
  });
});

const followUp = { at: 300000, prompt: "Water tomatoes" };
const goal = "Keep tomatoes alive";

test("requires a goal and a bounded future time, including for owner edits", () => {
  const { store } = setup();
  expect(() =>
    store.update("bot", "alice", { goal: "  ", followUp }, 0),
  ).toThrow("goal");
  expect(() => store.planFollowUp("bot", "alice", followUp, 0)).toThrow("goal");
  for (const at of [1, 299999, 30 * 86400000 + 1, Infinity, 300000.5]) {
    expect(() =>
      store.update("bot", "alice", { goal, followUp: { ...followUp, at } }, 0),
    ).toThrow();
  }
  for (const changes of [
    { followUpBudget: 10 },
    { followUp: { ...followUp, prompt: " " } },
    { goal: "x".repeat(2001) },
    { learned: "x".repeat(8001) },
  ]) {
    expect(() => patch.parse(changes)).toThrow();
  }
  expect(store.due(999999)).toEqual([]);
});

test("automatic plans cannot overwrite a pending task or chain forever across restarts", () => {
  const { store, db } = setup();
  store.update("bot", "alice", { goal }, 0);
  for (let i = 0; i < 3; i++) {
    const now = i * 300000;
    const task = { ...followUp, at: now + 300000 };
    const saved = createStore(db).planFollowUp("bot", "alice", task, now);
    expect(saved.followUpBudget).toBe(2 - i);
    expect(() => store.planFollowUp("bot", "alice", task, now)).toThrow(
      "already",
    );
    expect(store.claim("bot", "alice", task.at, task.at)).toEqual([
      { kind: "follow-up", ...task },
    ]);
    store.finish("bot", "alice", task.at, "Submitted");
  }
  const restart = createStore(db);
  restart.update("bot", "alice", {
    goal: " " + goal,
    paused: false,
    quiet: false,
  });
  expect(() =>
    restart.planFollowUp("bot", "alice", { ...followUp, at: 1200000 }, 900000),
  ).toThrow("limit");
  expect(
    restart.update("bot", "alice", { goal: "New goal" }).followUpBudget,
  ).toBe(3);
});

test("editing, canceling and clearing a goal preserve the independent recurring cadence", () => {
  const { store } = setup();
  const recurring = { ...schedule, minutes: 10 };
  store.update("bot", "alice", { schedule: recurring, goal, followUp }, 0);
  store.update("bot", "alice", { followUp: { ...followUp, at: 500000 } }, 5000);
  expect(store.claim("bot", "alice", 300000, 300000)).toBeNull();
  store.update("bot", "alice", { followUp: null }, 6000);
  expect(store.due(500000)).toEqual([]);
  store.planFollowUp("bot", "alice", { ...followUp, at: 500000 }, 7000);
  expect(store.update("bot", "alice", { goal: " " }, 8000)).toMatchObject({
    goal: "",
    followUp: null,
    followUpBudget: 0,
    nextAt: 600000,
  });
  expect(store.due(600000)).toEqual([
    { thread: "bot", owner: "alice", due: 600000 },
  ]);
});

test("a crash after claiming a one-off cannot replay it or drop the later recurring check", () => {
  const { store, db } = setup();
  store.update(
    "bot",
    "alice",
    { goal, schedule: { ...schedule, minutes: 10 } },
    0,
  );
  expect(() => store.planFollowUp("bot", "bob", followUp, 0)).toThrow(
    "Not your bot",
  );
  expect(() => store.planFollowUp("bot", "alice", followUp, 1)).toThrow(
    "5 minutes",
  );
  expect(store.planFollowUp("bot", "alice", followUp, 0).followUpBudget).toBe(
    2,
  );
  store.update(
    "bot",
    "alice",
    { followUp: { ...followUp, prompt: "Updated" } },
    290000,
  );
  expect(store.claim("bot", "alice", 300000, 301000)).toEqual([
    { ...followUp, kind: "follow-up", prompt: "Updated" },
  ]);
  const restart = createStore(db);
  expect(restart.read("bot", "alice")).toMatchObject({
    nextAt: 600000,
    followUp: null,
    followUpBudget: 2,
    lastResult: expect.stringContaining("unknown"),
  });
  expect(restart.due(599999)).toEqual([]);
  expect(restart.due(600000)).toHaveLength(1);
});
