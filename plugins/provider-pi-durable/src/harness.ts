import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineExtension,
  Harness,
  type Conversation,
  type Extension,
  type ModelRef,
  type Report,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export const PI_CONTEXT = BACKGROUND_CONTEXT;

const CRASH_ON_CLOSE_FLAG = "__bbPiDurableCrashOnClose";

function crashesOnClose(): boolean {
  return (globalThis as Record<string, unknown>)[CRASH_ON_CLOSE_FLAG] === true;
}

async function closeHarness(harness: Harness): Promise<void> {
  if (crashesOnClose()) {
    (harness as unknown as { fail(error: unknown): void }).fail(
      new Error("crash"),
    );
    return;
  }
  await harness.close(PI_CONTEXT).catch(() => undefined);
}

export interface ThreadHarness {
  harness: Harness;
  conversation: Conversation;
}

export interface ThreadHarnessesArgs {
  directory: string;
  extensions: (threadId: string) => readonly Extension[];
  resolveModels: () => Models;
  onReport: (threadId: string, report: Report) => void;
}

export interface ThreadHarnesses {
  open(threadId: string, model: ModelRef | null): Promise<ThreadHarness>;
  opened(threadId: string): ThreadHarness | undefined;
  exists(threadId: string): boolean;
  remove(threadId: string): Promise<void>;
  closeAll(): Promise<void>;
}

function storageFileName(threadId: string): string {
  return `${threadId.replace(/[^A-Za-z0-9_-]/gu, "_")}.sqlite`;
}

export function createThreadHarnesses(
  args: ThreadHarnessesArgs,
): ThreadHarnesses {
  const open = new Map<string, Promise<ThreadHarness>>();
  const settled = new Map<string, ThreadHarness>();
  const directory = join(args.directory, "threads");

  function pathOf(threadId: string): string {
    return join(directory, storageFileName(threadId));
  }

  async function openThread(
    threadId: string,
    model: ModelRef | null,
  ): Promise<ThreadHarness> {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const registry = createRegistry();
    for (const extension of args.extensions(threadId)) {
      registry.install(defineExtension(extension));
    }
    const harness = await Harness.open(
      await openNodeSqliteStorage(pathOf(threadId)),
      {
        models: args.resolveModels,
        registry,
        onReport: (report) => {
          args.onReport(threadId, report);
        },
      },
      PI_CONTEXT,
    );
    const conversation = await harness.root(
      PI_CONTEXT,
      model === null ? undefined : { agent: { model } },
    );
    const thread = { harness, conversation };
    settled.set(threadId, thread);
    void harness.closed.then(() => {
      if (settled.get(threadId) === thread) {
        settled.delete(threadId);
        open.delete(threadId);
      }
    });
    return thread;
  }

  return {
    open(threadId, model) {
      const existing = open.get(threadId);
      if (existing !== undefined) {
        return existing;
      }
      const opening = openThread(threadId, model);
      open.set(threadId, opening);
      opening.catch(() => {
        if (open.get(threadId) === opening) {
          open.delete(threadId);
        }
      });
      return opening;
    },

    opened(threadId) {
      return settled.get(threadId);
    },

    exists(threadId) {
      return open.has(threadId) || existsSync(pathOf(threadId));
    },

    async remove(threadId) {
      const opening = open.get(threadId);
      open.delete(threadId);
      settled.delete(threadId);
      if (opening !== undefined) {
        const thread = await opening.catch(() => null);
        if (thread !== null) {
          await closeHarness(thread.harness);
        }
      }
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${pathOf(threadId)}${suffix}`, { force: true });
      }
    },

    async closeAll() {
      const openings = [...open.values()];
      open.clear();
      settled.clear();
      await Promise.all(
        openings.map(async (opening) => {
          const thread = await opening.catch(() => null);
          if (thread !== null) {
            await closeHarness(thread.harness);
          }
        }),
      );
    },
  };
}
