import { isUint8Array } from "node:util/types";
import { Worker } from "node:worker_threads";
import type Database from "better-sqlite3";
import { z } from "zod";
import { memoryResult } from "./contract.js";
import { indexFile, noteText, userFile } from "./working-memory.js";

const entry = z.strictObject({
  path: z.string().startsWith("/home/bot/").max(1024),
  modified: z.number().int(),
  data: z.custom<Uint8Array>(isUint8Array).nullable(),
});
const stored = entry.extend({
  data: z.union([
    entry.shape.data,
    z.string().transform((value) => Buffer.from(value, "base64")),
  ]),
});
const response = memoryResult.extend({
  changes: z.array(entry),
  removed: z.array(entry.shape.path),
});

async function execute(
  command: string,
  files: z.infer<typeof entry>[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const url = new URL(
    import.meta.url.endsWith(".ts")
      ? "./memory-worker.ts"
      : "./memory-worker.js",
    import.meta.url,
  );
  const worker = new Worker(url, {
    workerData: { command, files },
    transferList: files.flatMap(({ data }) =>
      data && data.byteLength >= 16384 && data.buffer instanceof ArrayBuffer
        ? [data.buffer]
        : [],
    ),
    env: {},
    execArgv: [],
    resourceLimits: {
      maxOldGenerationSizeMb: 192,
      maxYoungGenerationSizeMb: 16,
    },
  });
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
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
  const load = db.prepare(
    "SELECT path,modified,data FROM bot_memory_files WHERE thread=? AND owner=? ORDER BY path",
  );
  const put =
    db.prepare(`INSERT INTO bot_memory_files(thread,owner,path,modified,data) VALUES(?,?,?,?,?)
    ON CONFLICT(thread,path) DO UPDATE SET modified=excluded.modified,data=excluded.data WHERE owner=excluded.owner`);
  const unlink = db.prepare(
    "DELETE FROM bot_memory_files WHERE thread=? AND owner=? AND path=?",
  );
  const save = db.transaction(
    (thread: string, owner: string, result: z.infer<typeof response>) => {
      for (const path of result.removed) unlink.run(thread, owner, path);
      for (const file of result.changes) {
        if (
          put.run(thread, owner, file.path, file.modified, file.data)
            .changes !== 1
        )
          throw new Error("Cannot save this Bot’s memory home.");
      }
    },
  );
  const remove = db.prepare("DELETE FROM bot_memory_files WHERE thread=?");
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
      onEdit?: (
        path: string,
        data: Uint8Array | null | undefined,
        previous: string | null,
      ) => void,
    ) {
      if (pending.size >= 8)
        throw new Error("Memory computer is busy. Try again later.");
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, parent]);
      pending.set(controller, thread);
      const job = tail.then(async () => {
        signal.throwIfAborted();
        const owner = await authorize();
        const files = z.array(stored).parse(load.all(thread, owner));
        const roots = [userFile, indexFile].map((path) => {
          const old = files.find((file) => file.path === path);
          return { path, previous: old ? noteText(path, old.data) : "" };
        });
        const result = await execute(command, files, signal);
        if ((await authorize()) !== owner)
          throw new Error("Bot owner changed.");
        signal.throwIfAborted();
        for (const { path, previous } of roots) {
          const file = result.changes.find((f) => f.path === path);
          if (file || result.removed.includes(path))
            onEdit?.(path, file?.data, previous);
        }
        if (result.changes.length || result.removed.length)
          save.immediate(thread, owner, result);
        const { stdout, stderr, exitCode } = result;
        return { stdout, stderr, exitCode };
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
