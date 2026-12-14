import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { writeJsonAtomically } from "./command-store.js";
import {
  missing,
  replaceFile,
  requireRegularFile,
  withFileMutationQueue,
} from "./file-mutation-queue.js";
import { lineDiff } from "./line-diff.js";

export interface ChangeBounds {
  keepMs: number;
  keep: number;
  sweepEveryMs: number;
}

export const DEFAULT_CHANGE_BOUNDS: ChangeBounds = {
  keepMs: 24 * 60 * 60_000,
  keep: 1_000,
  sweepEveryMs: 60_000,
};

export interface AppliedChange {
  status: "applied" | "repeated";
  path: string;
  created: boolean;
  bytes: number;
  diff: string;
}

export interface FailedChange {
  status: "failed";
  error: string;
}

export type ChangeOutcome = AppliedChange | FailedChange;

interface JournalEntry {
  state: "applying" | "done";
  kind: "write" | "edit";
  path: string;
  before: string | null;
  after: string;
  created: boolean;
  bytes: number;
  diff: string;
  at: number;
}

export interface ChangeJournal {
  write(input: {
    id: string;
    path: string;
    content: string;
  }): Promise<ChangeOutcome>;
  edit(input: {
    id: string;
    path: string;
    oldText: string;
    newText: string;
  }): Promise<ChangeOutcome>;
  sweep(): Promise<void>;
}

export interface ChangeJournalArgs {
  directory: string;
  bounds?: Partial<ChangeBounds>;
  now?(): number;
  beforeFileIsReplaced?(): void | Promise<void>;
}

function sha(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function readText(path: string): Promise<string | null> {
  try {
    await requireRegularFile(path);
    return await readFile(path, "utf8");
  } catch (error) {
    if (missing(error)) {
      return null;
    }
    throw error;
  }
}

function failed(error: unknown): FailedChange {
  return {
    status: "failed",
    error: error instanceof Error ? error.message : String(error),
  };
}

export function createChangeJournal(args: ChangeJournalArgs): ChangeJournal {
  const bounds = { ...DEFAULT_CHANGE_BOUNDS, ...args.bounds };
  const now = args.now ?? (() => Date.now());
  const running = new Map<string, Promise<ChangeOutcome>>();
  let sweptAt = 0;

  const entryPath = (id: string): string => join(args.directory, `${id}.json`);

  async function readEntry(id: string): Promise<JournalEntry | null> {
    const text = await readText(entryPath(id));
    return text === null ? null : (JSON.parse(text) as JournalEntry);
  }

  function outcome(
    entry: JournalEntry,
    status: "applied" | "repeated",
  ): AppliedChange {
    return {
      status,
      path: entry.path,
      created: entry.created,
      bytes: entry.bytes,
      diff: entry.diff,
    };
  }

  async function apply(
    id: string,
    target: string,
    entry: JournalEntry,
    content: string,
    status: "applied" | "repeated",
  ): Promise<AppliedChange> {
    await mkdir(args.directory, { recursive: true });
    await writeJsonAtomically(entryPath(id), entry);
    await args.beforeFileIsReplaced?.();
    await replaceFile(target, content);
    await writeJsonAtomically(entryPath(id), { ...entry, state: "done" });
    return outcome(entry, status);
  }

  async function resume(
    id: string,
    target: string,
    entry: JournalEntry,
    content: (current: string | null) => string | null,
  ): Promise<ChangeOutcome> {
    const current = await readText(target);
    const currentSha = current === null ? null : sha(current);
    if (currentSha === entry.after) {
      await writeJsonAtomically(entryPath(id), { ...entry, state: "done" });
      return outcome(entry, "repeated");
    }
    if (currentSha !== entry.before) {
      return {
        status: "failed",
        error: `${entry.path} was changed by something else after this change began, so it was not applied again`,
      };
    }
    const next = content(current);
    if (next === null || sha(next) !== entry.after) {
      return {
        status: "failed",
        error: `The repeated change to ${entry.path} is not the change that began, so it was not applied`,
      };
    }
    return apply(id, target, entry, next, "repeated");
  }

  async function sweepNow(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(args.directory);
    } catch (error) {
      if (missing(error)) {
        return;
      }
      throw error;
    }
    const entries: { path: string; at: number }[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) {
        continue;
      }
      const path = join(args.directory, name);
      try {
        entries.push({ path, at: (await stat(path)).mtimeMs });
      } catch (error) {
        if (!missing(error)) {
          throw error;
        }
      }
    }
    entries.sort((left, right) => right.at - left.at);
    for (const [index, entry] of entries.entries()) {
      if (index >= bounds.keep || now() - entry.at > bounds.keepMs) {
        await rm(entry.path, { force: true });
      }
    }
  }

  function sweepWhenDue(): void {
    if (now() - sweptAt >= bounds.sweepEveryMs) {
      sweptAt = now();
      void sweepNow().catch(() => undefined);
    }
  }

  function once(
    id: string,
    path: string,
    work: (
      target: string,
      entry: JournalEntry | null,
    ) => Promise<ChangeOutcome>,
  ): Promise<ChangeOutcome> {
    const existing = running.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const started = readEntry(id)
      .then((entry) =>
        entry?.state === "done"
          ? outcome(entry, "repeated")
          : withFileMutationQueue(path, (target) => work(target, entry)),
      )
      .catch(failed)
      .finally(() => {
        running.delete(id);
        sweepWhenDue();
      });
    running.set(id, started);
    return started;
  }

  return {
    sweep: sweepNow,

    write(input) {
      return once(input.id, input.path, async (target, entry) => {
        if (entry !== null) {
          return resume(input.id, target, entry, () => input.content);
        }
        const before = await readText(target);
        return apply(
          input.id,
          target,
          {
            state: "applying",
            kind: "write",
            path: input.path,
            before: before === null ? null : sha(before),
            after: sha(input.content),
            created: before === null,
            bytes: Buffer.byteLength(input.content, "utf8"),
            diff: lineDiff(input.path, before ?? "", input.content),
            at: now(),
          },
          input.content,
          "applied",
        );
      });
    },

    edit(input) {
      return once(input.id, input.path, async (target, entry) => {
        const replaced = (before: string): string | null => {
          const first = before.indexOf(input.oldText);
          if (first === -1 || before.indexOf(input.oldText, first + 1) !== -1) {
            return null;
          }
          return (
            before.slice(0, first) +
            input.newText +
            before.slice(first + input.oldText.length)
          );
        };
        if (entry !== null) {
          return resume(input.id, target, entry, (current) =>
            current === null ? null : replaced(current),
          );
        }
        const before = await readText(target);
        if (before === null) {
          return {
            status: "failed",
            error: `${input.path} does not exist`,
          };
        }
        const first = before.indexOf(input.oldText);
        if (first === -1) {
          return {
            status: "failed",
            error: `The text to replace was not found in ${input.path}`,
          };
        }
        if (before.indexOf(input.oldText, first + 1) !== -1) {
          return {
            status: "failed",
            error: `The text to replace occurs more than once in ${input.path}: give more of the lines around it`,
          };
        }
        const after = replaced(before) ?? before;
        return apply(
          input.id,
          target,
          {
            state: "applying",
            kind: "edit",
            path: input.path,
            before: sha(before),
            after: sha(after),
            created: false,
            bytes: Buffer.byteLength(after, "utf8"),
            diff: lineDiff(input.path, before, after),
            at: now(),
          },
          after,
          "applied",
        );
      });
    },
  };
}
