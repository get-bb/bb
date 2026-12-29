import {
  QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX,
  type QueuedMessageWaitingOnKind,
} from "@bb/domain";
import type { QueueWake } from "@get-bb/plugin/bb-only";
import { threadOf, type QueueContext } from "./context.js";
import {
  attemptMessage,
  releaseStaleClaims,
  sendNext,
  type MessageRef,
} from "./send.js";
import {
  clearQueuedThreadMessageWaitingOn,
  listDueScheduledQueuedThreadMessages,
  listIdleThreadsWithQueuedMessages,
  listQueuedThreadMessagePluginWaitRefs,
  listQueuedThreadMessagesByWaitHolder,
  listQueuedThreadMessagesWaitingOnKind,
  listReadySystemNoticesOnBusyThreads,
  listRetryableFailedQueuedThreadMessages,
  listThreadIdsWithAppUpdateQueueWaits,
  listThreadIdsWithHostOfflineQueueWaits,
} from "./store.js";

const attemptNow = (
  ctx: QueueContext,
  row: MessageRef,
  now: number = Date.now(),
) => attemptMessage(ctx, row, { now, paced: false, retryingFailure: false });

const waitingOn = (
  { db }: QueueContext,
  threadId: string,
  kind: QueuedMessageWaitingOnKind,
) => listQueuedThreadMessagesWaitingOnKind(db, { kind, threadId });

export function endWait(
  ctx: QueueContext,
  threadId: string,
  kind: QueuedMessageWaitingOnKind,
): number {
  const rows = waitingOn(ctx, threadId, kind);
  for (const row of rows)
    clearQueuedThreadMessageWaitingOn(ctx.db, ctx.notifier, row);
  return rows.length;
}

async function threadReady(ctx: QueueContext, threadId: string) {
  try {
    await ctx.drain(threadId, async () => {
      await sendNext(ctx, threadId);
    });
  } catch (error) {
    const failure = ctx.delivery.explain(error);
    ctx.log[failure.kind === "timeout" ? "debug" : "warn"](
      `Could not send the next message of thread ${threadId}: ${failure.detail}`,
    );
  }
}

async function turnStarted(ctx: QueueContext, threadId: string) {
  const starting = waitingOn(ctx, threadId, "turn-starting");
  const provisioning = waitingOn(ctx, threadId, "provisioning");
  endWait(ctx, threadId, "provisioning");
  const inOrder = [...starting, ...provisioning].sort((left, right) => {
    if (left.sortKey !== right.sortKey)
      return left.sortKey < right.sortKey ? -1 : 1;
    if (left.id === right.id) return 0;
    return left.id < right.id ? -1 : 1;
  });
  for (const row of inOrder) await attemptNow(ctx, row);
}

async function workspaceReady(ctx: QueueContext, threadId: string) {
  if (threadOf(ctx, threadId)?.status === "starting") return;
  const rows = waitingOn(ctx, threadId, "provisioning");
  endWait(ctx, threadId, "provisioning");
  for (const row of rows) await attemptNow(ctx, row);
}

async function offerHostOffline(
  ctx: QueueContext,
  threadId: string,
  paced: boolean,
) {
  for (const row of waitingOn(ctx, threadId, "host-offline"))
    await attemptMessage(ctx, row, {
      now: Date.now(),
      paced,
      retryingFailure: false,
    });
}

const holderOf = (waitHolder: string) =>
  waitHolder.slice(QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX.length);

async function pluginRecheck(ctx: QueueContext) {
  const now = Date.now();
  for (const row of listQueuedThreadMessagePluginWaitRefs(ctx.db)) {
    if (ctx.delivery.heldRecently(row.threadId, holderOf(row.waitHolder)))
      continue;
    await attemptNow(ctx, row, now);
  }
}

async function pluginGone(ctx: QueueContext, pluginId: string) {
  const threadIds = new Set<string>();
  for (const row of listQueuedThreadMessagesByWaitHolder(
    ctx.db,
    `${QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX}${pluginId}`,
  )) {
    ctx.log.info(
      `Queued message ${row.id} of thread ${row.threadId} no longer waits for ${pluginId}, which stopped`,
    );
    clearQueuedThreadMessageWaitingOn(ctx.db, ctx.notifier, row);
    threadIds.add(row.threadId);
  }
  for (const threadId of threadIds) await threadReady(ctx, threadId);
}

const dueMessages = (ctx: QueueContext, now: number) =>
  ctx.delivery.sweep({
    name: "due-scheduled-queue-dispatch",
    now,
    list: () => listDueScheduledQueuedThreadMessages(ctx.db, now),
    key: (row) => row.id,
    each: (row) =>
      attemptMessage(ctx, row, { now, paced: true, retryingFailure: false }),
  });

const failedMessages = (ctx: QueueContext, now: number) =>
  ctx.delivery.sweep({
    name: "failed-queue-message-retry",
    now,
    list: () => listRetryableFailedQueuedThreadMessages(ctx.db, now),
    key: (row) => row.id,
    each: (row) => {
      ctx.log.info(
        `Sending queued message ${row.id} of thread ${row.threadId} again after ${row.failureCount} failed attempts`,
      );
      return attemptMessage(ctx, row, {
        now,
        paced: true,
        retryingFailure: true,
      });
    },
  });

const idleThreads = (ctx: QueueContext, now: number) =>
  ctx.delivery.sweep({
    name: "queued-message-auto-send",
    now,
    list: () => [
      ...ctx.delivery
        .readyHosts()
        .flatMap((hostId) =>
          listThreadIdsWithHostOfflineQueueWaits(ctx.db, hostId),
        )
        .map((threadId) => ({
          key: `host-offline:${threadId}`,
          run: () => offerHostOffline(ctx, threadId, true),
        })),
      ...listIdleThreadsWithQueuedMessages(ctx.db).map(({ threadId }) => ({
        key: `thread:${threadId}`,
        run: () => threadReady(ctx, threadId),
      })),
      ...listReadySystemNoticesOnBusyThreads(ctx.db).map((row) => ({
        key: `notice:${row.id}`,
        run: () =>
          attemptMessage(ctx, row, {
            now: Date.now(),
            paced: true,
            retryingFailure: false,
          }),
      })),
    ],
    key: ({ key }) => key,
    each: ({ run }) => run(),
  });

const waitsOfGonePlugins = (ctx: QueueContext, now: number) =>
  ctx.delivery.sweep({
    name: "orphaned-queue-wait-clear",
    now,
    list: () => {
      const byThread = new Map<string, MessageRef[]>();
      for (const row of listQueuedThreadMessagePluginWaitRefs(ctx.db)) {
        if (ctx.delivery.willRun(holderOf(row.waitHolder))) continue;
        const rows = byThread.get(row.threadId) ?? [];
        byThread.set(row.threadId, [...rows, row]);
      }
      return [...byThread];
    },
    key: ([threadId]) => threadId,
    each: async ([threadId, rows]) => {
      for (const row of rows) {
        ctx.log.info(
          `Queued message ${row.id} of thread ${threadId} no longer waits for a plugin that is not going to run`,
        );
        clearQueuedThreadMessageWaitingOn(ctx.db, ctx.notifier, row);
      }
      await threadReady(ctx, threadId);
    },
  });

export async function runWake(
  ctx: QueueContext,
  wake: QueueWake,
): Promise<void> {
  switch (wake.kind) {
    case "thread-ready":
      if (threadOf(ctx, wake.threadId)?.status === "idle")
        endWait(ctx, wake.threadId, "provisioning");
      return threadReady(ctx, wake.threadId);
    case "turn-started":
      return turnStarted(ctx, wake.threadId);
    case "workspace-ready":
      return workspaceReady(ctx, wake.threadId);
    case "interaction-settled":
      if (
        ctx.delivery.isOver(wake.threadId, "interaction") &&
        endWait(ctx, wake.threadId, "interaction") > 0
      )
        await threadReady(ctx, wake.threadId);
      return;
    case "message-ready":
      return attemptNow(ctx, {
        id: wake.queuedMessageId,
        threadId: wake.threadId,
      });
    case "edit-released":
      await attemptNow(ctx, {
        id: wake.queuedMessageId,
        threadId: wake.threadId,
      });
      return threadReady(ctx, wake.threadId);
    case "host-connected":
      for (const threadId of listThreadIdsWithHostOfflineQueueWaits(
        ctx.db,
        wake.hostId,
      ))
        await offerHostOffline(ctx, threadId, false);
      return;
    case "app-update-released":
      for (const threadId of listThreadIdsWithAppUpdateQueueWaits(ctx.db))
        for (const row of waitingOn(ctx, threadId, "app-update"))
          await attemptNow(ctx, row);
      return;
    case "plugin-recheck":
      return pluginRecheck(ctx);
    case "plugin-unregistered":
      return pluginGone(ctx, wake.pluginId);
    case "release-claims":
      return ctx.delivery.sweep({
        name: "queued-message-claim-release",
        now: wake.now,
        list: () => ["queued-message-claim-release"],
        key: (key) => key,
        each: () => releaseStaleClaims(ctx, wake.now),
      });
    case "idle-recovery":
      releaseStaleClaims(ctx, wake.now);
      return idleThreads(ctx, wake.now);
    case "time-reached":
      return dueMessages(ctx, wake.now);
    case "failed-retry":
      return failedMessages(ctx, wake.now);
    case "orphaned-plugin-recovery":
      return waitsOfGonePlugins(ctx, wake.now);
  }
}
