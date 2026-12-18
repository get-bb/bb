import Database from "better-sqlite3";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { WorkerOptions } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import { startWalCheckpointer } from "../src/wal-checkpointer.js";

vi.mock("node:worker_threads", () => ({
  Worker: class SynchronousWorker extends EventEmitter {
    private readonly port = new EventEmitter();

    constructor(source: string, { workerData }: WorkerOptions) {
      super();
      const require = createRequire(import.meta.url);
      const parentPort = Object.assign(this.port, {
        postMessage: (message: unknown) => this.emit("message", message),
        close: () => this.emit("exit", 0),
      });
      runInNewContext(source, {
        setTimeout,
        clearTimeout,
        require: (name: string) =>
          name === "node:worker_threads"
            ? { parentPort, workerData }
            : require(name),
      });
    }

    unref() {}
    postMessage(message: unknown) {
      this.port.emit("message", message);
    }
  },
}));

it("shares one idle deadline while probing every attached WAL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bb-wal-poll-"));
  const first = new Database(join(dir, "first.db"));
  const second = new Database(join(dir, "second.db"));
  const checkpointer = startWalCheckpointer({
    logger: { info: vi.fn(), warn: vi.fn() },
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pragma = vi.spyOn(Database.prototype, "pragma");
  try {
    first.pragma("journal_mode = WAL");
    second.pragma("journal_mode = WAL");
    checkpointer.attach(first);
    vi.advanceTimersByTime(40);
    checkpointer.attach(second);
    pragma.mockClear();
    const timers = vi.getTimerCount();
    vi.advanceTimersByTime(60);
    const atFirstDeadline = pragma.mock.calls.length;
    vi.advanceTimersByTime(40);
    expect(pragma.mock.calls).toEqual([
      ["wal_checkpoint(NOOP)"],
      ["wal_checkpoint(NOOP)"],
    ]);
    expect({ timers, atFirstDeadline }).toEqual({
      timers: 1,
      atFirstDeadline: 2,
    });
    expect(vi.getTimerCount()).toBe(1);

    await checkpointer.detach(first);
    pragma.mockClear();
    vi.advanceTimersByTime(100);
    expect(pragma.mock.calls).toEqual([["wal_checkpoint(NOOP)"]]);
    await checkpointer.detach(second);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await checkpointer.stop();
    pragma.mockRestore();
    vi.useRealTimers();
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
