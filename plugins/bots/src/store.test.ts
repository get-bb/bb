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
const followUp = { at: 300000, prompt: "Water tomatoes" };
const goal = "Keep tomatoes alive";

test("upgrading drops interval settings, preserving only unpaused goal timers", () => {
  const { db } = setup();
  const insert = db.prepare(
    "INSERT INTO bots(thread,owner,settings,due) VALUES(?,?,?,?)",
  );
  for (const key of ["recurring", "both", "paused", "one-shot"]) {
    const paused = key === "paused";
    const recurring = key !== "one-shot";
    const planned = key !== "recurring";
    const settings = {
      ...initial(key),
      memory: "tea",
      capabilities: { ...initial(key).capabilities, shell: false },
      schedule: recurring ? { minutes: 1, prompt: "News" } : null,
      nextAt: recurring && !paused ? 60000 : null,
      paused,
      goal: planned ? goal : "",
      followUp: planned ? followUp : null,
      followUpBudget: planned ? 2 : 0,
    };
    insert.run(
      key,
      "alice",
      JSON.stringify(settings),
      paused ? null : recurring ? 60000 : followUp.at,
    );
  }
  db.exec(migrations[2]);
  const store = createStore(db);
  for (const key of ["recurring", "both", "paused", "one-shot"]) {
    const saved = store.read(key, "alice");
    expect(saved).not.toHaveProperty("schedule");
    expect(saved).not.toHaveProperty("nextAt");
    expect(saved).toMatchObject({
      memory: "tea",
      capabilities: { shell: false },
    });
  }
  expect(store.due(60000)).toEqual([]);
  expect(store.due(900000).map((item) => item.thread)).toEqual([
    "both",
    "one-shot",
  ]);
  expect(store.read("paused", "alice")).toMatchObject({
    paused: true,
    followUp,
    followUpBudget: 2,
  });
  expect(store.claim("both", "alice", followUp.at, 900000)).toEqual(followUp);
  expect(store.claim("one-shot", "alice", followUp.at, 900000)).toEqual(
    followUp,
  );
  expect(createStore(db).due(9999999)).toEqual([]);
  expect(() => patch.parse({ schedule: null })).toThrow();
});

test("owner-scoped edits retain the due time and never overwrite another owner's bot", () => {
  const { store } = setup();
  const bot = store.update("bot", "alice", { goal, followUp }, 0);
  expect(() => store.update("bot", "bob", { memory: "replace" })).toThrow(
    "Not your bot",
  );
  expect(() => store.read("bot", "bob")).toThrow("Not your bot");
  expect(store.looks("bob")).toEqual({});
  expect(store.looks("alice")).toEqual({ bot: bot.look });
  expect(
    store.update("bot", "alice", { persona: "friendly" }, 500),
  ).toMatchObject({ followUp, memory: "" });
  store.pause("bot");
  expect(store.due(followUp.at)).toEqual([]);
  store.update("bot", "alice", { paused: false }, 90000);
  expect(store.due(followUp.at)).toHaveLength(1);
  store.update("bot", "alice", { followUp: null }, 95000);
  expect(store.due(followUp.at)).toEqual([]);
});

test("a late failure cannot pause a replacement follow-up", () => {
  const { store } = setup();
  store.update("bot", "alice", { goal, followUp }, 0);
  expect(store.claim("bot", "alice", followUp.at, followUp.at - 1)).toBeNull();
  expect(store.claim("bot", "alice", followUp.at, followUp.at)).toEqual(
    followUp,
  );
  const replacement = store.update(
    "bot",
    "alice",
    { followUp: { at: 600000, prompt: "New" } },
    followUp.at,
  );
  expect(store.unconfirmed("bot", "alice", followUp.at)).toBe(false);
  expect(store.read("bot", "alice")).toEqual(replacement);
});

test("stale archive, claim, and completion do not recreate deleted bots", () => {
  const { store } = setup();
  store.update("bot", "alice", { goal, followUp }, 0);
  store.remove("bot");
  store.pause("bot");
  expect(store.claim("bot", "alice", followUp.at, followUp.at)).toBeNull();
  store.finish("bot", "alice", followUp.at, "late");
  expect(store.looks("alice")).toEqual({});
});

test("existing looks become Plush without disturbing memory or scheduled work", () => {
  const { db, store } = setup();
  const saved = store.update(
    "bot",
    "alice",
    { goal, followUp, memory: "tea", look: [1, 3, 1, 3] },
    0,
  );
  db.prepare(
    "UPDATE bots SET settings=json_set(settings,'$.look',json('[1,3,1,3,1,4]')) WHERE thread='bot'",
  ).run();
  db.exec(migrations[1]);
  expect(store.looks("alice")).toEqual({ bot: saved.look });
  expect(store.read("bot", "alice")).toEqual(saved);
  expect(store.due(followUp.at)).toHaveLength(1);
});

test("new and legacy profiles default to all tools and opt-outs survive restart without rescheduling", () => {
  const { db, store } = setup();
  store.update("bot", "alice", { goal, followUp }, 0);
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
    followUp,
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
  store.update("bot", "alice", { memory: "tea", goal, followUp }, 0);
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
    followUp,
  });
  restart.update("bot", "alice", { learned: "x".repeat(8000) });
  expect(() => restart.learn("bot", "alice", "new")).toThrow("full");
  restart.update("bot", "alice", { autoMemory: false, learned: "" });
  expect(() => store.learn("bot", "alice", "again")).toThrow("off");
  expect(store.read("bot", "alice")).toMatchObject({
    memory: "tea",
    learned: "",
    followUp,
  });
});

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
    expect(store.claim("bot", "alice", task.at, task.at)).toEqual(task);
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

test("editing, canceling and clearing a goal invalidate stale follow-ups", () => {
  const { store } = setup();
  store.update("bot", "alice", { goal, followUp }, 0);
  store.update("bot", "alice", { followUp: { ...followUp, at: 500000 } }, 5000);
  expect(store.claim("bot", "alice", 300000, 300000)).toBeNull();
  store.update("bot", "alice", { followUp: null }, 6000);
  expect(store.due(500000)).toEqual([]);
  store.planFollowUp("bot", "alice", { ...followUp, at: 500000 }, 7000);
  expect(store.update("bot", "alice", { goal: " " }, 8000)).toMatchObject({
    goal: "",
    followUp: null,
    followUpBudget: 0,
  });
  expect(store.due(600000)).toEqual([]);
});

test("a crash after claiming a one-off cannot replay it", () => {
  const { store, db } = setup();
  store.update("bot", "alice", { goal }, 0);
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
  expect(store.claim("bot", "alice", 300000, 301000)).toEqual({
    ...followUp,
    prompt: "Updated",
  });
  const restart = createStore(db);
  expect(restart.read("bot", "alice")).toMatchObject({
    followUp: null,
    followUpBudget: 2,
    lastResult: expect.stringContaining("unknown"),
  });
  expect(restart.due(600000)).toEqual([]);
});
