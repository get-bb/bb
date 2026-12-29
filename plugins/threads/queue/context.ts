import type { MessageDelivery } from "@get-bb/plugin/bb-only";
import { threads, type PluginDatabase } from "@get-bb/plugin/bb-only/tables";
import type { Client } from "@get-bb/plugin";
import { eq } from "drizzle-orm";
import type { QueueNotifier } from "./store.js";

export interface QueueOptions {
  readonly db: PluginDatabase;
  readonly delivery: Client<typeof MessageDelivery>;
  readonly log: {
    debug(message: string): void;
    info(message: string): void;
    warn(message: string): void;
  };
}

export interface QueueContext extends QueueOptions {
  readonly notifier: QueueNotifier;
  readonly sending: Set<string>;
  readonly drain: (
    threadId: string,
    task: () => Promise<void>,
  ) => Promise<void>;
}

export function createRerunner(): QueueContext["drain"] {
  const running = new Map<string, { again: boolean; done: Promise<void> }>();
  return (key, task) => {
    const current = running.get(key);
    if (current) {
      current.again = true;
      return current.done;
    }
    const state = { again: true, done: Promise.resolve() };
    const run = async () => {
      const errors: unknown[] = [];
      while (state.again) {
        state.again = false;
        await task().catch((error: unknown) => errors.push(error));
      }
      running.delete(key);
      if (errors.length) throw errors[0];
    };
    running.set(key, state);
    state.done = Promise.resolve().then(run);
    return state.done;
  };
}

export function createContext(options: QueueOptions): QueueContext {
  return {
    ...options,
    notifier: {
      notifyThread: (threadId) => options.delivery.changed(threadId),
    },
    sending: new Set(),
    drain: createRerunner(),
  };
}

export function threadOf({ db }: Pick<QueueContext, "db">, threadId: string) {
  return (
    db.select().from(threads).where(eq(threads.id, threadId)).get() ?? null
  );
}

export type QueueThread = NonNullable<ReturnType<typeof threadOf>>;

export const isLive = (thread: QueueThread | null): thread is QueueThread =>
  thread !== null && thread.archivedAt === null && thread.deletedAt === null;
