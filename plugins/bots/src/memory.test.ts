import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, onTestFinished, test } from "vitest";
import { createMemoryComputer } from "./memory.js";
import { migrations } from "./store.js";

function setup(legacy?: string) {
  const dir = mkdtempSync(join(tmpdir(), "bots-memory-"));
  const path = join(dir, "bots.db");
  let db = new Database(path);
  for (const sql of migrations) {
    db.exec(sql);
    if (legacy && sql.includes("CREATE TABLE bot_memory_home("))
      db.prepare("INSERT INTO bot_memory_home VALUES('moss','alice',?)").run(
        legacy,
      );
  }
  let computer = createMemoryComputer(db);
  onTestFinished(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get db() {
      return db;
    },
    run(command: string, thread = "moss", owner = "alice") {
      return computer.run(
        thread,
        command,
        new AbortController().signal,
        async () => owner,
      );
    },
    restart() {
      db.close();
      db = new Database(path);
      computer = createMemoryComputer(db);
    },
    computer,
  };
}

test("a fresh worker and reopened database restore just this Bot's virtual home", async () => {
  const { run, restart } = setup();
  expect(
    await run(
      "mkdir -p notes/empty && echo 'Basil 🌿' > notes/basil && touch /tmp/transient && pwd",
    ),
  ).toMatchObject({ exitCode: 0, stdout: "/home/bot\n" });
  restart();
  expect(
    await run(
      "test -d notes/empty && test ! -e /tmp/transient && rg Basil notes",
    ),
  ).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("Basil 🌿") });
  expect((await run("ls -A", "pepper")).stdout).toBe("");
  expect((await run("ls -A", "moss", "bob")).stdout).toBe("");
  expect((await run("mv notes/basil journal && rm -r notes")).exitCode).toBe(0);
  expect((await run("ls")).stdout.trim()).toBe("journal");
});

test("serializes modifications, rolls back on failure and clears on deletion", async () => {
  const { run, computer } = setup();
  await Promise.all([run("echo first > log"), run("echo second >> log")]);
  expect((await run("echo overwrite > log; false")).exitCode).not.toBe(0);
  expect((await run("touch item{1..513}")).exitCode).toBe(0);
  expect(
    (
      await run(
        "printf '%16384s' x > seed; for i in {1..64}; do cp seed file$i; done",
      )
    ).exitCode,
  ).toBe(0);
  expect((await run("cat log")).stdout).toBe("first\nsecond\n");
  const queued = run("touch stale");
  computer.remove("moss");
  await expect(queued).rejects.toThrow();
  expect((await run("ls -A")).stdout).toBe("");
});

test("does not save when access is revoked during execution or the request is canceled", async () => {
  const { run, computer } = setup();
  let allowed = true;
  await expect(
    computer.run(
      "moss",
      "touch stale",
      new AbortController().signal,
      async () => {
        if (!allowed) throw new Error("archived");
        allowed = false;
        return "alice";
      },
    ),
  ).rejects.toThrow("archived");
  const stop = new AbortController();
  const job = computer.run(
    "moss",
    "touch canceled",
    stop.signal,
    async () => "alice",
  );
  stop.abort(new Error("stopping"));
  await expect(job).rejects.toThrow("stopping");
  expect((await run("ls -A")).stdout).toBe("");
});

test("no host files, host environment, network commands or native interpreters", async () => {
  const { run } = setup();
  const result = await run(
    'test ! -e /etc/passwd && test -z "$npm_package_name" && ! command -v curl && ! command -v python && ! command -v node && ! command -v git',
  );
  expect(result).toMatchObject({ exitCode: 0 });
});

test("upgrades a saved snapshot without losing binary content or empty directories", async () => {
  const { run, restart } = setup(
    JSON.stringify([
      { path: "/home/bot/old", modified: 0, data: null },
      {
        path: "/home/bot/note",
        modified: 123,
        data: Buffer.from("café").toString("base64"),
      },
    ]),
  );
  expect((await run("test -d old && cat note")).stdout).toBe("café");
  await run("echo '!' >> note");
  restart();
  expect((await run("cat note")).stdout).toBe("café!\n");
});

test("fills the entry quota, rolls back overflow and frees space with rm", async () => {
  const { run, restart } = setup();
  for (let i = 1; i <= 16384; i += 4096) {
    expect(
      (await run("touch item{" + i + ".." + (i + 4095) + "}")).exitCode,
    ).toBe(0);
  }
  restart();
  await expect(run("rm item1; touch extra spare")).rejects.toThrow(
    "Memory home is full",
  );
  expect(
    (await run("test -f item1 && test ! -f extra && rm item1 && touch extra"))
      .exitCode,
  ).toBe(0);
});

test("small edits in a nearly full 64 MiB home change one row and preserve the byte limit", async () => {
  const fixture = setup();
  const put = fixture.db.prepare(
    "INSERT INTO bot_memory_files VALUES('moss','alice',?,0,?)",
  );
  const block = Buffer.from(("a".repeat(99) + "\n").repeat(10475) + "proof\n");
  fixture.db.transaction(() => {
    for (let i = 0; i < 64; i++) put.run("/home/bot/block" + i, block);
  })();
  fixture.restart();
  const count = () =>
    fixture.db.prepare("SELECT total_changes()").pluck().get();
  const before = count();
  expect(
    await fixture.run("echo launch > checklist && rg proof block63"),
  ).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("proof") });
  expect(count()).toBe(Number(before) + 1);
  await expect(
    fixture.run("echo changed > checklist; cp block1 extra"),
  ).rejects.toThrow("Memory home is full");
  expect((await fixture.run("cat checklist")).stdout).toBe("launch\n");
  expect(count()).toBe(Number(before) + 1);
});
