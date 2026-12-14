import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { writeJsonAtomically } from "./command-store.js";
import {
  missing,
  replaceFile,
  requireRegularFile,
  withFileMutationQueue,
} from "./file-mutation-queue.js";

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

interface ReceivingPut {
  state: "receiving";
  path: string;
  size: number;
  sha256: string;
  at: number;
}

interface PlacedPut extends Omit<ReceivingPut, "state"> {
  state: "applying" | "done";
  before: string | null;
  created: boolean;
}

type PutEntry = ReceivingPut | PlacedPut;

export interface FilePuts {
  put(chunk: PutChunk): Promise<PutOutcome>;
}

export interface FilePutsArgs {
  directory: string;
  now?(): number;
  beforeFileIsReplaced?(): void | Promise<void>;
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
    await requireRegularFile(path);
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(path)) {
      hash.update(bytes as Buffer);
    }
    return hash.digest("hex");
  } catch (error) {
    if (missing(error)) {
      return null;
    }
    throw error;
  }
}

export function createFilePuts(args: FilePutsArgs): FilePuts {
  const now = args.now ?? (() => Date.now());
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
    entry: PlacedPut,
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

  async function place(
    id: string,
    target: string,
    entry: PutEntry,
  ): Promise<PutOutcome> {
    const part = partPath(id);
    if ((await shaOfFile(part)) !== entry.sha256) {
      await rm(part, { force: true });
      return {
        status: "failed",
        error: `The bytes that arrived for ${entry.path} are not the file that was sent; nothing was written`,
      };
    }
    const before = await shaOfFile(target);
    const placing: PlacedPut = {
      ...entry,
      state: "applying",
      before,
      created: before === null,
    };
    await writeJsonAtomically(entryPath(id), placing);
    await args.beforeFileIsReplaced?.();
    await replaceFile(target, await readFile(part));
    await writeJsonAtomically(entryPath(id), { ...placing, state: "done" });
    await rm(part, { force: true });
    return applied(placing, "applied");
  }

  async function resume(
    id: string,
    target: string,
    entry: PlacedPut,
  ): Promise<PutOutcome | null> {
    if ((await readEntry(id))?.state === "done") {
      return applied(entry, "repeated");
    }
    const current = await shaOfFile(target);
    if (current === entry.sha256) {
      await writeJsonAtomically(entryPath(id), { ...entry, state: "done" });
      await rm(partPath(id), { force: true });
      return applied(entry, "repeated");
    }
    if (current !== entry.before) {
      return {
        status: "failed",
        error: `${entry.path} was changed by something else after this change began, so it was not applied again`,
      };
    }
    return (await exists(partPath(id))) ? place(id, target, entry) : null;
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
      const cutOff = entry;
      const resumed = await withFileMutationQueue(entry.path, (target) =>
        resume(chunk.id, target, cutOff),
      );
      if (resumed !== null) {
        return resumed;
      }
      entry = null;
    }
    if (entry === null) {
      void sweep().catch(() => undefined);
      entry = {
        state: "receiving",
        path: chunk.path,
        size: chunk.size,
        sha256: chunk.sha256,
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
    const complete = entry;
    return withFileMutationQueue(entry.path, (target) =>
      place(chunk.id, target, complete),
    );
  }

  return {
    put(chunk) {
      const key = `${chunk.id}:${chunk.offset}`;
      const existing = running.get(key);
      if (existing !== undefined) {
        return existing;
      }
      const started = receive(chunk)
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
