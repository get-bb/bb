import Database from "better-sqlite3";
import { expect, onTestFinished, test } from "vitest";
import { initial } from "./contract.js";
import { createMemoryComputer } from "./memory.js";
import { createStore, migrations } from "./store.js";
import { checkMemoryEdit, userFile, indexFile } from "./working-memory.js";

function setup() {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  for (const migration of migrations.slice(0, -1)) db.exec(migration);
  const profile = {
    ...initial("bot"),
    memory: "Keep pinned",
    learned: "I prefer tea.",
  };
  const insert = db.prepare(
    "INSERT INTO bots(thread,owner,settings) VALUES(?,'alice',?)",
  );
  for (const id of ["bot", "collision", "off"])
    insert.run(id, JSON.stringify({ ...profile, autoMemory: id !== "off" }));
  db.prepare(
    "INSERT INTO bot_memory_files VALUES('collision','alice',?,1,?)",
  ).run(userFile, Buffer.from("Do not overwrite"));
  db.exec(migrations.at(-1)!);
  const computer = createMemoryComputer(db);
  const store = createStore(db);
  function current(id = "bot") {
    return store.read(id, "alice");
  }
  function sections(id = "bot") {
    return store.sections(id, "alice", current(id));
  }
  function run(command: string, ownerText?: string[]) {
    return computer.run(
      "bot",
      command,
      new AbortController().signal,
      async () => "alice",
      ownerText
        ? (path, data, previous) =>
            checkMemoryEdit(path, data, previous, ownerText)
        : undefined,
    );
  }
  return { db, store, current, sections, run };
}

test("moves old preferences once, retains pin and disabled state and never replaces an existing USER.md", async () => {
  const { db, store, current, sections, run } = setup();
  expect((await run("cat USER.md")).stdout).toBe("I prefer tea.");
  expect(current()).toMatchObject({
    memory: "Keep pinned",
    learned: "I prefer tea.",
    legacyLearned: false,
  });
  expect(
    db.prepare("SELECT settings FROM bots WHERE thread='bot'").pluck().get(),
  ).not.toContain("tea");
  expect(current("off").autoMemory).toBe(false);
  expect(sections("off").learning).not.toContain("tea");
  expect(current("collision").legacyLearned).toBe(true);
  expect(sections("collision").learning).toContain("Do not overwrite");
  expect(sections("collision").learning).toContain("I prefer tea.");
  store.update("collision", "alice", { learned: "" });
  expect(current("collision")).toMatchObject({
    learned: "Do not overwrite",
    legacyLearned: false,
  });
  store.update(
    "bot",
    "alice",
    { goal: "Test", followUp: { at: 300000, prompt: "Check" } },
    0,
  );
  expect(store.claim("bot", "alice", 300000, 300000)).not.toBeNull();
  await run("rm USER.md");
  store.update("bot", "alice", { quiet: false });
  expect(createStore(db).read("bot", "alice")).toMatchObject({
    memory: "Keep pinned",
    learned: "",
  });
});

test("uses fresh root files, not arbitrary home contents, and only while opted in", async () => {
  const { sections, run, store } = setup();
  await run(
    "mkdir topics; echo 'launch: topics/plan' > MEMORY.md; echo PRIVATE_DETAIL > topics/plan",
  );
  expect(sections().memory_index).toContain("launch: topics/plan");
  expect(JSON.stringify(sections())).not.toContain("PRIVATE_DETAIL");
  expect(JSON.stringify(sections("other"))).not.toContain("launch");
  expect((await run("rg PRIVATE_DETAIL topics")).stdout).toContain(
    "PRIVATE_DETAIL",
  );
  for (const changes of [
    { autoMemory: false },
    { capabilities: { filesystem: false } },
    { capabilities: { shell: false } },
  ]) {
    store.update("bot", "alice", changes);
    expect(JSON.stringify(sections())).not.toMatch(/tea|launch/u);
    expect(() => store.learn("bot", "alice", "again")).toThrow("off");
    store.update("bot", "alice", {
      autoMemory: true,
      capabilities: { filesystem: true, shell: true },
    });
    expect(sections().memory_index).toContain("launch");
  }
  await run("printf '%5000s' X > MEMORY.md");
  expect(sections().memory_index).toContain("Not loaded");
  await run("rm USER.md; mkdir USER.md");
  expect(sections().learning).toContain("Not loaded");
  expect(() => store.update("bot", "alice", { learned: "replace" })).toThrow(
    "Inspect",
  );
  await run("rmdir USER.md; touch USER.md");
  store.learn("bot", "alice", "Empty works.");
  expect(sections().learning).toContain("Empty works.");
});

test("full homes keep legacy notes and reject new writes without partial settings changes", () => {
  const { db, store, current } = setup();
  db.prepare("DELETE FROM bot_memory_files WHERE thread='bot' AND path=?").run(
    userFile,
  );
  db.exec(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<16384)
    INSERT INTO bot_memory_files SELECT 'bot','alice','/home/bot/'||n,0,NULL FROM ids`);
  expect(() =>
    store.update("bot", "alice", { learned: "A note.", memory: "changed" }),
  ).toThrow("full");
  expect(current()).toMatchObject({ learned: "", memory: "Keep pinned" });
  db.exec(
    "UPDATE bots SET settings=json_set(settings,'$.learned','old') WHERE thread='bot'",
  );
  db.exec(migrations.at(-1)!);
  expect(current()).toMatchObject({ learned: "old", legacyLearned: true });
});

test("a correction and selective forget edit one source of truth and reject stale saves", async () => {
  const { sections, current, store, run } = setup();
  store.learn("bot", "alice", "Keep it short.");
  const original = current().learned;
  await run("sed -i 's/tea/coffee/' USER.md", ["I prefer coffee."]);
  expect(current().learned).toContain("I prefer coffee.");
  expect(sections().learning).not.toContain("tea");
  expect(() =>
    store.update("bot", "alice", {
      expectedLearned: original,
      learned: "stale",
    }),
  ).toThrow("Reopen");
  await run("sed -i '/coffee/d' USER.md", ["Forget my drink preference."]);
  expect(current().learned.trim()).toBe("Keep it short.");
  expect(sections().learning).not.toMatch(/coffee|tea/u);
  store.update("bot", "alice", { learned: "" });
  expect((await run("test ! -e USER.md")).exitCode).toBe(0);
  expect(current().memory).toBe("Keep pinned");
});

test("invalid automatic writes roll back the whole command, including unrelated files", async () => {
  const { current, run } = setup();
  await expect(
    run("touch leaked; echo invented > USER.md", ["Hello"]),
  ).rejects.toThrow("exact quotes");
  await expect(run("rm USER.md", [])).rejects.toThrow("direct owner");
  await expect(run("echo hello > MEMORY.md", [])).rejects.toThrow(
    "direct owner",
  );
  expect(() =>
    checkMemoryEdit(indexFile, Buffer.from([255]), "", ["hello"]),
  ).toThrow("UTF-8");
  expect(current().learned).toBe("I prefer tea.");
  expect((await run("test ! -e leaked && test ! -e MEMORY.md")).exitCode).toBe(
    0,
  );
});
