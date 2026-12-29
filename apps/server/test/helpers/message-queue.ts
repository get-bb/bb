import {
  acquireProjectAttachmentOwnership,
  type DbConnection,
  type DbNotifier,
} from "@bb/db";
import { projectAttachmentPaths } from "@bb/domain";
import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { createProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import type {
  ThreadRewound,
  TurnRequested,
} from "@get-bb/plugin-sdk/internal/graph-types";
import { MessageQueue as Contract } from "@get-bb/plugin/bb-only";
import { openTables } from "@get-bb/plugin/internal/tables";
import { createQueue } from "bb-plugin-bb--threads/queue";
import { catchUp } from "bb-plugin-bb--threads/queue/catch-up";
import {
  createContext,
  type QueueContext,
} from "bb-plugin-bb--threads/queue/context";
import * as send from "bb-plugin-bb--threads/queue/send";
import { toThreadQueuedMessage } from "bb-plugin-bb--threads/queue/rows";
import * as store from "bb-plugin-bb--threads/queue/store";
import { queuedThreadMessages } from "bb-plugin-bb--threads/queue/table";
import { ApiError } from "../../src/errors.js";
import { listenToThreadWrites } from "../../src/services/plugins/plugin-thread-writes.js";
import {
  createMessageQueue,
  type MessageQueue,
} from "../../src/services/threads/message-queue.js";

export * from "bb-plugin-bb--threads/queue/store";
export * from "bb-plugin-bb--threads/queue/rows";

const contexts = new WeakMap<DbConnection, QueueContext>();
const stopOf = new WeakMap<DbConnection, () => void>();

interface QueueDeps {
  readonly db: DbConnection;
}

/** The message queue as the bundled plugin keeps it, without starting plugins. */
export function createTestMessageQueue(db: DbConnection): MessageQueue {
  const plugin = "bb--threads";
  const link = createMessageQueue(db);
  const context = createContext({
    db: openTables({
      pluginId: plugin,
      database: db,
      adopted: ["queued_thread_messages"],
      assertLive() {},
    }).open(queuedThreadMessages),
    delivery: new Proxy({} as QueueContext["delivery"], {
      get: (_target, name) => Reflect.get(link.delivery, name),
    }),
    log: { debug() {}, info() {}, warn() {} },
  });
  contexts.set(db, context);
  const queue = createQueue(context);
  const onError = (error: unknown) => {
    throw error;
  };
  stopOf.get(db)?.();
  const stopRequested = listenToThreadWrites(db, {
    event: "turnRequested",
    listener: (request) => queue.turnRequested(request as TurnRequested),
    onError,
  });
  const stopRewound = listenToThreadWrites(db, {
    event: "rewound",
    listener: (rewind) => queue.rewound(rewind as ThreadRewound),
    onError,
  });
  stopOf.set(db, () => {
    stopRequested();
    stopRewound();
  });
  const { provider } = createProvider(
    Contract as unknown as GraphService,
    queue.service,
    {
      plugin,
      signal: new AbortController().signal,
      live: () => true,
      whenLive: (start) => start(),
      invoke: async (_label, run) => run(),
      invalidate: () => {},
      publish: () => {},
    },
  );
  link.connect(provider);
  return link;
}

/** What the plugin does each time it starts. */
export function restartTestMessageQueue(deps: QueueDeps): void {
  const context = contextOf(deps);
  context.sending.clear();
  catchUp(context);
}

function contextOf({ db }: QueueDeps): QueueContext {
  const context = contexts.get(db);
  if (!context) throw new Error("This test has no message queue");
  return context;
}

export function createQueuedThreadMessage(
  db: DbConnection,
  notifier: DbNotifier,
  input: store.CreateQueuedThreadMessageInput,
): store.QueuedThreadMessageRow {
  return db.transaction((tx) => {
    const row = store.createQueuedThreadMessage(db, notifier, input);
    acquireProjectAttachmentOwnership(
      tx,
      input.threadId,
      projectAttachmentPaths(input.content),
    );
    return row;
  });
}

export const sendNextQueuedMessageIfPresent = (
  deps: QueueDeps,
  { threadId }: { threadId: string },
) => send.sendNext(contextOf(deps), threadId);

export const createAutomaticQueuedMessageGroupEligibility = (
  deps: QueueDeps,
  args: { now: number; retryingFailure: boolean; thread: { id: string } },
) => send.eligibility(contextOf(deps), { ...args, threadId: args.thread.id });

function refuse(kind: string): void {
  if (kind === "not_found")
    throw new ApiError(404, "invalid_request", "Queued message not found");
  if (kind === "claimed")
    throw new ApiError(
      409,
      "invalid_request",
      "Queued message is already being sent",
    );
}

export async function sendQueuedMessage(
  deps: QueueDeps,
  args: {
    claimPolicy: store.QueuedThreadMessageGroupClaimPolicy;
    mode: "auto" | "steer";
    queuedMessageId: string;
    threadId: string;
  },
): Promise<void> {
  const result = await send.sendMessage(contextOf(deps), {
    id: args.queuedMessageId,
    mode: args.mode,
    policy: args.claimPolicy,
    threadId: args.threadId,
  });
  if (args.claimPolicy.kind === "automatic" && result.kind === "claimed")
    return;
  refuse(result.kind);
}

export async function sendQueuedMessageNow(
  deps: QueueDeps,
  args: { mode: "auto" | "steer"; queuedMessageId: string; threadId: string },
) {
  await sendQueuedMessage(deps, {
    ...args,
    claimPolicy: { kind: "explicit-send" },
  });
  const row = store.getQueuedThreadMessage(deps.db, args.queuedMessageId);
  return row
    ? { delivery: "queued" as const, queuedMessage: toThreadQueuedMessage(row) }
    : { delivery: "sent" as const };
}

export const releaseStaleQueuedMessageDispatchClaims = (
  deps: QueueDeps,
  now: number,
) => send.releaseStaleClaims(contextOf(deps), now);

export function releaseOrphanedQueuedMessageDispatchClaims(
  deps: QueueDeps,
  now: number,
): number {
  const { db, notifier, sending } = contextOf(deps);
  return store.releaseStaleQueuedMessageClaims(db, notifier, {
    claimedBefore: now + 1,
    protectedClaimTokens: [...sending],
  });
}

export function recordQueuedMessageDrainFailure(
  deps: QueueDeps,
  args: {
    error: unknown;
    now: number;
    row: { id: string; threadId: string };
    thread: { id: string };
  },
): void {
  const context = contextOf(deps);
  send.recordFailure(context, {
    message: context.delivery.explain(args.error).message,
    now: args.now,
    row: args.row,
  });
}
