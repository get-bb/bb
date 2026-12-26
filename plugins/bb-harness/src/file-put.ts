import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeJsonAtomically } from "./command-store.js";
import {
  createFileQueue,
  replaceFileWith,
  type FileQueue,
} from "./file-queue.js";

export const PUT_KEEP_MS = 24 * 60 * 60_000;

export interface PutChunk {
  id: string;
  path: string;
  offset: number;
  data: string;
  size: number;
  sha256: string;
}

export type PutOutcome =
  | { status: "received"; next: number }
  | {
      status: "applied" | "repeated";
      path: string;
      created: boolean;
      bytes: number;
      diff: string;
    }
  | { status: "failed"; error: string };

interface PutEntry {
  state: "receiving" | "applying" | "done";
  path: string;
  size: number;
  sha256: string;
  created: boolean;
  at: number;
}

export interface FilePuts {
  put(chunk: PutChunk): Promise<PutOutcome>;
}

export interface FilePutsArgs {
  directory: string;
  files?: FileQueue;
  now?(): number;
  beforeFileIsReplaced?(): void | Promise<void>;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (missing(error)) {
      return false;
    }
    throw error;
  }
}

async function shaOfFile(path: string): Promise<string | null> {
  try {
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  } catch (error) {
    if (missing(error)) {
      return null;
    }
    throw error;
  }
}

export function createFilePuts(args: FilePutsArgs): FilePuts {
  const now = args.now ?? (() => Date.now());
  const files = args.files ?? createFileQueue();
  const running = new Map<string, Promise<PutOutcome>>();
  const entryPath = (id: string): string => join(args.directory, `${id}.json`);
  const partPath = (id: string): string => join(args.directory, `${id}.part`);

  async function readEntry(id: string): Promise<PutEntry | null> {
    try {
      return JSON.parse(await readFile(entryPath(id), "utf8")) as PutEntry;
    } catch (error) {
      if (missing(error)) {
        return null;
      }
      throw error;
    }
  }

  async function sweep(): Promise<void> {
    for (const name of await readdir(args.directory)) {
      const path = join(args.directory, name);
      const info = await stat(path).catch(() => null);
      if (info !== null && now() - info.mtimeMs > PUT_KEEP_MS) {
        await rm(path, { force: true });
      }
    }
  }

  function applied(
    entry: PutEntry,
    status: "applied" | "repeated",
  ): PutOutcome {
    return {
      status,
      path: entry.path,
      created: entry.created,
      bytes: entry.size,
      diff: "",
    };
  }

  async function place(id: string, entry: PutEntry): Promise<PutOutcome> {
    const part = partPath(id);
    if ((await shaOfFile(part)) !== entry.sha256) {
      await rm(part, { force: true });
      return {
        status: "failed",
        error: `The bytes that arrived for ${entry.path} are not the file that was sent; nothing was written`,
      };
    }
    const placing = { ...entry, state: "applying" as const };
    await writeJsonAtomically(entryPath(id), placing);
    await args.beforeFileIsReplaced?.();
    await mkdir(dirname(entry.path), { recursive: true });
    await replaceFileWith(entry.path, async (temporary) => {
      await copyFile(part, temporary);
      const mode = await stat(entry.path)
        .then((info) => info.mode)
        .catch(() => null);
      if (mode !== null) {
        await chmod(temporary, mode);
      }
    });
    await writeJsonAtomically(entryPath(id), { ...entry, state: "done" });
    await rm(part, { force: true });
    return applied(entry, "applied");
  }

  async function receive(chunk: PutChunk): Promise<PutOutcome> {
    await mkdir(args.directory, { recursive: true });
    let entry = await readEntry(chunk.id);
    if (
      entry !== null &&
      (entry.path !== chunk.path ||
        entry.size !== chunk.size ||
        entry.sha256 !== chunk.sha256)
    ) {
      return {
        status: "failed",
        error: `This put of ${entry.path} began with another file or path, so it was not carried on`,
      };
    }
    if (entry?.state === "done") {
      return applied(entry, "repeated");
    }
    if (entry?.state === "applying") {
      if ((await shaOfFile(entry.path)) === entry.sha256) {
        await writeJsonAtomically(entryPath(chunk.id), {
          ...entry,
          state: "done",
        });
        return applied(entry, "repeated");
      }
      if (await exists(partPath(chunk.id))) {
        return place(chunk.id, entry);
      }
      entry = { ...entry, state: "receiving" };
      await writeJsonAtomically(entryPath(chunk.id), entry);
    }
    if (entry === null) {
      void sweep().catch(() => undefined);
      entry = {
        state: "receiving",
        path: chunk.path,
        size: chunk.size,
        sha256: chunk.sha256,
        created: !(await exists(chunk.path)),
        at: now(),
      };
      await writeJsonAtomically(entryPath(chunk.id), entry);
    }
    const bytes = Buffer.from(chunk.data, "base64");
    if (chunk.offset + bytes.length > chunk.size) {
      return {
        status: "failed",
        error: `More bytes arrived for ${chunk.path} than the file has`,
      };
    }
    const part = partPath(chunk.id);
    const handle = await open(part, (await exists(part)) ? "r+" : "w");
    try {
      await handle.write(bytes, 0, bytes.length, chunk.offset);
    } finally {
      await handle.close();
    }
    const next = chunk.offset + bytes.length;
    if (next < chunk.size) {
      return { status: "received", next };
    }
    return place(chunk.id, entry);
  }

  return {
    put(chunk) {
      const key = `${chunk.id}:${chunk.offset}`;
      const existing = running.get(key);
      if (existing !== undefined) {
        return existing;
      }
      const started = files
        .run(chunk.path, () => receive(chunk))
        .catch((error: unknown): PutOutcome => ({
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        }))
        .finally(() => running.delete(key));
      running.set(key, started);
      return started;
    },
  };
}
