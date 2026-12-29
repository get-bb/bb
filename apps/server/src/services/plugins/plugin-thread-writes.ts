import { queueStarted } from "../threads/message-queue.js";
import {
  rootConnectionOf,
  type DbConnection,
  type DbTransaction,
  type DbQueryConnection,
} from "@bb/db";
import type {
  MessageSent,
  ThreadRewound,
  TurnRequested,
} from "@get-bb/plugin-sdk/internal/graph-types";

interface ThreadWriteEvents {
  messageSent: MessageSent;
  rewound: ThreadRewound;
  turnRequested: TurnRequested;
}

interface ThreadWriteListener {
  event: string;
  listener(payload: unknown): unknown;
  onError(error: unknown): void;
}

const listenersOf = new WeakMap<DbConnection, Set<ThreadWriteListener>>();

export function listenToThreadWrites(
  db: DbConnection,
  listener: ThreadWriteListener,
): () => void {
  const listeners = listenersOf.get(db) ?? new Set();
  listenersOf.set(db, listeners.add(listener));
  return () => void listeners.delete(listener);
}

const startingOf = new WeakMap<DbConnection, Promise<void>>();

/** While bb starts, a message waits until the plugins that record it are ready. */
export function holdMessagesUntil(db: DbConnection, ready: Promise<void>) {
  startingOf.set(db, ready);
}

export async function threadWritesHeard(db: DbConnection): Promise<void> {
  await startingOf.get(db);
  await queueStarted(db);
}

export function emitThreadWrite<E extends keyof ThreadWriteEvents>(
  db: DbTransaction | DbQueryConnection,
  event: E,
  read: () => ThreadWriteEvents[E],
): void {
  const root = rootConnectionOf(db);
  const wanted = [...((root && listenersOf.get(root)) ?? [])].filter(
    (listener) => listener.event === event,
  );
  if (!wanted.length) return;
  const payload = read();
  for (const { listener, onError } of wanted) {
    try {
      db.transaction(() => {
        const result = listener(payload);
        if (result instanceof Promise) {
          result.catch(() => {});
          throw new Error(
            `A listener of "thread-writes/${event}" has to be synchronous`,
          );
        }
      });
    } catch (error) {
      onError(error);
    }
  }
}
