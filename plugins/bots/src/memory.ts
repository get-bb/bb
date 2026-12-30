import { Worker } from "node:worker_threads";
import type Database from "better-sqlite3";
import { z } from "zod";
import { memoryResult } from "./contract.js";

const response = memoryResult.extend({
  image: z
    .string()
    .max(3 * 1024 * 1024)
    .nullable(),
});

async function execute(command: string, image: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const url = new URL(
    import.meta.url.endsWith(".ts")
      ? "./memory-worker.ts"
      : "./memory-worker.js",
    import.meta.url,
  );
  const worker = new Worker(url, {
    workerData: { command, image },
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8 },
  });
  const stop = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const terminate = () => {
    void worker.terminate();
  };
  stop.addEventListener("abort", terminate, { once: true });
  try {
    const result = await new Promise<unknown>((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", () =>
        reject(stop.reason ?? new Error("Memory worker stopped.")),
      );
    });
    stop.throwIfAborted();
    return response.parse(result);
  } finally {
    stop.removeEventListener("abort", terminate);
    await worker.terminate();
  }
}

export function createMemoryComputer(db: Database.Database) {
  const load = db
    .prepare("SELECT image FROM bot_memory_home WHERE thread=? AND owner=?")
    .pluck();
  const save =
    db.prepare(`INSERT INTO bot_memory_home(thread,owner,image) VALUES(?,?,?)
    ON CONFLICT(thread) DO UPDATE SET image=excluded.image WHERE owner=excluded.owner`);
  const remove = db.prepare("DELETE FROM bot_memory_home WHERE thread=?");
  let tail = Promise.resolve();
  const pending = new Map<AbortController, string>();
  function cancel(thread: string) {
    for (const [controller, id] of pending) {
      if (id === thread) controller.abort();
    }
  }
  return {
    cancel,
    remove(thread: string) {
      cancel(thread);
      remove.run(thread);
    },
    async run(
      thread: string,
      command: string,
      parent: AbortSignal,
      authorize: () => Promise<string>,
    ) {
      if (pending.size >= 8)
        throw new Error("Memory computer is busy. Try again later.");
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, parent]);
      pending.set(controller, thread);
      const job = tail.then(async () => {
        signal.throwIfAborted();
        const owner = await authorize();
        const previous = z.string().parse(load.get(thread, owner) ?? "[]");
        const { image, ...result } = await execute(command, previous, signal);
        if ((await authorize()) !== owner)
          throw new Error("Bot owner changed.");
        signal.throwIfAborted();
        if (image !== null && save.run(thread, owner, image).changes !== 1)
          throw new Error("Cannot save this Bot’s memory home.");
        return result;
      });
      tail = job.then(
        () => {},
        () => {},
      );
      try {
        return await job;
      } finally {
        pending.delete(controller);
      }
    },
  };
}
