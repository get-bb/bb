import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, onTestFinished, test } from "vitest";
import { createMemoryComputer } from "./memory.js";
import { migrations } from "./store.js";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "bots-memory-"));
  const path = join(dir, "bots.db");
  let db = new Database(path);
  for (const sql of migrations) db.exec(sql);
  let computer = createMemoryComputer(db);
  onTestFinished(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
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

test("serializes modifications, rolls back on failure or quota and clears on deletion", async () => {
  const { run, computer } = setup();
  await Promise.all([run("echo first > log"), run("echo second >> log")]);
  expect((await run("echo overwrite > log; false")).exitCode).not.toBe(0);
  await expect(run("touch item{1..513}")).rejects.toThrow(
    "Memory home is full",
  );
  await expect(
    run("printf '%16384s' x > seed; for i in {1..64}; do cp seed file$i; done"),
  ).rejects.toThrow("Memory home is full");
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
