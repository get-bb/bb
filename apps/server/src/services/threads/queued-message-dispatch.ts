import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import { isMachineWaitingForExecution } from "../machines/lifecycle.js";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import { waitForMachineMaintenance } from "../machines/provider-orchestration.js";
import {
  getAppSettings,
  getQueuedThreadMessage,
  getThread,
  getThreadBusyCoalescedQueuedThreadMessage,
  hasLiveQueuedRetry,
  hasOtherClaimedCoalescedQueuedThreadMessage,
  hasPendingCoalescedTurnRequest,
  listDueScheduledQueuedThreadMessages,
  listIdleThreadsWithQueuedMessages,
  listReadySystemNoticesOnBusyThreads,
  listWaitingCoalescedSystemNoticesOnActiveThreads,
  listQueuedThreadMessagePluginWaitRefs,
  listQueuedThreadMessagesByWaitHolder,
  listQueuedThreadMessagesWaitingOnKind,
  listRetryableFailedQueuedThreadMessages,
  listThreadIdsWithAppUpdateQueueWaits,
  listThreadIdsWithHostOfflineQueueWaits,
} from "@bb/db";
import {
  QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX,
  type QueuedMessageWaitingOnKind,
  type Thread,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { deferAfterResponse } from "../lib/response-deferral.js";
import {
  isCommandTimeoutError,
  runtimeErrorLogFields,
} from "../lib/error-log-fields.js";
import {
  isDispatchRequeuedRecently,
  isPluginDispatchRequeuedRecently,
} from "./dispatch-hooks.js";
import { recordQueuedMessageDrainFailure } from "./queue-drain-failure.js";
import { clearQueuedMessageWait } from "./queue-waits.js";
import { defineItemSweep, type ItemSweep } from "../system/item-sweep.js";
import {
  createAutomaticQueuedMessageGroupEligibility,
  releaseStaleQueuedMessageDispatchClaims,
  sendNextQueuedMessageIfPresent,
  sendQueuedMessage,
} from "./queued-messages.js";
import {
  isServerPlacedProvider,
  isServerPlacedProviderSteerable,
} from "./server-placed-thread.js";
import { isManualCompactionActive } from "./thread-events.js";

export interface QueueWaitPluginDirectory {
  isPluginExpectedToRun(pluginId: string): boolean;
}

export type QueuedMessageDispatchWake =
  | { kind: "thread-ready"; threadId: string }
  | { kind: "turn-started"; threadId: string }
  | { kind: "workspace-ready"; threadId: string }
  | { kind: "provisioning-ended"; threadId: string }
  | { kind: "interaction-settled"; threadId: string }
  | {
      kind: "coalesced-wait-released";
      coalesceKey: string;
      threadId: string;
    }
  | { kind: "edit-released"; queuedMessageId: string; threadId: string }
  | { kind: "host-connected"; hostId: string }
  | { kind: "app-update-released" }
  | { kind: "time-reached"; now: number }
  | { kind: "plugin-recheck" }
  | { kind: "plugin-unregistered"; pluginId: string }
  | { kind: "idle-recovery"; now: number }
  | { kind: "failed-retry"; now: number }
  | {
      kind: "orphaned-plugin-recovery";
      plugins: QueueWaitPluginDirectory;
    };

type QueueDispatchDeps = LoggedPendingInteractionWorkSessionDeps;

interface QueuedMessageDispatchRef {
  id: string;
  threadId: string;
}

type PreparedQueuedMessageDispatchWake = Exclude<
  QueuedMessageDispatchWake,
  { kind: "provisioning-ended" }
>;

const pendingPluginRechecks = new WeakSet<
  QueueDispatchDeps["lifecycleDedupers"]
>();

function clearThreadQueueWaitsOfKind(
  deps: Pick<QueueDispatchDeps, "db" | "hub">,
  args: { threadId: string; kind: QueuedMessageWaitingOnKind },
): number {
  const rows = listQueuedThreadMessagesWaitingOnKind(deps.db, args);
  for (const row of rows) {
    clearQueuedMessageWait(deps, {
      queuedMessageId: row.id,
      threadId: args.threadId,
    });
  }
  return rows.length;
}

function prepareQueuedMessageDispatchWake(
  deps: Pick<QueueDispatchDeps, "db" | "hub" | "logger">,
  wake: QueuedMessageDispatchWake,
): PreparedQueuedMessageDispatchWake[] {
  switch (wake.kind) {
    case "workspace-ready":
      return [wake];
    case "provisioning-ended":
      clearThreadQueueWaitsOfKind(deps, {
        threadId: wake.threadId,
        kind: "provisioning",
      });
      return [];
    case "host-connected": {
      if (isMachineWaitingForExecution(deps, wake.hostId)) return [];
      return [wake];
    }
    default:
      return [wake];
  }
}

function dispatchWakeContext(
  wake: PreparedQueuedMessageDispatchWake,
): Record<string, number | string | undefined> {
  switch (wake.kind) {
    case "host-connected":
      return { hostId: wake.hostId, wake: wake.kind };
    case "workspace-ready":
    case "thread-ready":
    case "turn-started":
    case "interaction-settled":
      return { threadId: wake.threadId, wake: wake.kind };
    case "coalesced-wait-released":
      return {
        coalesceKey: wake.coalesceKey,
        threadId: wake.threadId,
        wake: wake.kind,
      };
    case "edit-released":
      return {
        queuedMessageId: wake.queuedMessageId,
        threadId: wake.threadId,
        wake: wake.kind,
      };
    case "idle-recovery":
    case "failed-retry":
      return { now: wake.now, wake: wake.kind };
    case "orphaned-plugin-recovery":
    case "app-update-released":
      return { wake: wake.kind };
    case "time-reached":
      return { now: wake.now, wake: wake.kind };
    case "plugin-recheck":
      return { wake: wake.kind };
    case "plugin-unregistered":
      return { pluginId: wake.pluginId, wake: wake.kind };
  }
}

function schedulePreparedQueuedMessageDispatch(
  deps: QueueDispatchDeps,
  wake: PreparedQueuedMessageDispatchWake,
): void {
  if (wake.kind === "plugin-recheck") {
    if (pendingPluginRechecks.has(deps.lifecycleDedupers)) return;
    pendingPluginRechecks.add(deps.lifecycleDedupers);
  }
  deferAfterResponse({
    config: deps.config,
    context: dispatchWakeContext(wake),
    logger: deps.logger,
    name: "Queued message dispatch",
    work: async () => {
      if (wake.kind === "plugin-recheck") {
        pendingPluginRechecks.delete(deps.lifecycleDedupers);
      }
      await executePreparedQueuedMessageDispatch(deps, wake);
    },
  });
}

const queuedMachineReadiness = new WeakMap<
  QueueDispatchDeps["db"],
  Set<string>
>();

export function requestQueuedMachineReadiness(
  deps: QueueDispatchDeps,
  hostId: string,
): void {
  const pending = queuedMachineReadiness.get(deps.db) ?? new Set<string>();
  queuedMachineReadiness.set(deps.db, pending);
  if (pending.has(hostId)) return;
  pending.add(hostId);
  void waitForMachineMaintenance(deps, hostId)
    .then(() => {
      return ensureHostSessionReadyForWork(deps, { hostId });
    })
    .then(() => {
      requestQueuedMessageDispatch(deps, { kind: "host-connected", hostId });
    })
    .catch((error) => {
      deps.logger.warn(
        { hostId, error },
        "Could not prepare machine for queued messages",
      );
    })
    .finally(() => pending.delete(hostId));
}

export function requestQueuedMessageDispatch(
  deps: QueueDispatchDeps,
  wake: QueuedMessageDispatchWake,
): void {
  if (isServerMoveFrozen(deps.db)) {
    return;
  }
  if (
    wake.kind === "host-connected" &&
    isMachineWaitingForExecution(deps, wake.hostId)
  ) {
    if (
      listThreadIdsWithHostOfflineQueueWaits(deps.db, wake.hostId).length > 0
    ) {
      requestQueuedMachineReadiness(deps, wake.hostId);
    }
    return;
  }
  for (const prepared of prepareQueuedMessageDispatchWake(deps, wake)) {
    schedulePreparedQueuedMessageDispatch(deps, prepared);
  }
}

export function requestQueuedMessageDispatchAt(
  deps: QueueDispatchDeps,
  at: number,
): void {
  setTimeout(
    () => {
      if (Date.now() < at) {
        requestQueuedMessageDispatchAt(deps, at);
        return;
      }
      requestQueuedMessageDispatch(deps, {
        kind: "time-reached",
        now: Date.now(),
      });
    },
    Math.max(0, at - Date.now()),
  ).unref();
}

export async function runQueuedMessageDispatch(
  deps: QueueDispatchDeps,
  wake: QueuedMessageDispatchWake,
): Promise<void> {
  if (isServerMoveFrozen(deps.db)) {
    return;
  }
  for (const prepared of prepareQueuedMessageDispatchWake(deps, wake)) {
    await executePreparedQueuedMessageDispatch(deps, prepared);
  }
}

async function executePreparedQueuedMessageDispatch(
  deps: QueueDispatchDeps,
  wake: PreparedQueuedMessageDispatchWake,
): Promise<void> {
  switch (wake.kind) {
    case "host-connected":
      for (const threadId of listThreadIdsWithHostOfflineQueueWaits(
        deps.db,
        wake.hostId,
      )) {
        await offerHostOfflineQueuedMessages(deps, threadId, {
          respectRequeuePacing: false,
        });
      }
      return;
    case "app-update-released":
      for (const threadId of listThreadIdsWithAppUpdateQueueWaits(deps.db)) {
        for (const row of listQueuedThreadMessagesWaitingOnKind(deps.db, {
          kind: "app-update",
          threadId,
        })) {
          await attemptAutomaticQueuedMessage(deps, row, {
            now: Date.now(),
            respectRequeuePacing: false,
            retryingFailure: false,
          });
        }
      }
      return;
    case "workspace-ready":
      await runWorkspaceReadyDispatch(deps, wake.threadId);
      return;
    case "thread-ready":
      releaseProvisioningWaitsOnIdleThread(deps, wake.threadId);
      await runThreadReadyDispatch(deps, wake.threadId);
      return;
    case "turn-started":
      await runTurnStartedDispatch(deps, wake.threadId);
      return;
    case "interaction-settled":
      await runInteractionSettledDispatch(deps, wake.threadId);
      return;
    case "coalesced-wait-released":
      await runCoalescedWaitReleasedDispatch(deps, {
        coalesceKey: wake.coalesceKey,
        threadId: wake.threadId,
      });
      return;
    case "edit-released":
      await runEditReleasedDispatch(deps, {
        id: wake.queuedMessageId,
        threadId: wake.threadId,
      });
      return;
    case "plugin-recheck":
      await runPluginRecheckDispatch(deps);
      return;
    case "plugin-unregistered":
      await runPluginUnregisteredDispatch(deps, wake.pluginId);
      return;
    case "time-reached":
      await dueScheduledQueueSweep(deps, wake.now).run(deps, wake.now);
      return;
    case "idle-recovery":
      releaseStaleQueuedMessageDispatchClaims(deps, wake.now);
      await idleThreadQueueSweep(deps).run(deps, wake.now);
      return;
    case "failed-retry":
      await failedQueueRetrySweep(deps, wake.now).run(deps, wake.now);
      return;
    case "orphaned-plugin-recovery":
      await orphanedPluginWaitSweep(deps, wake.plugins).run(deps, Date.now());
      return;
  }
}

function releaseProvisioningWaitsOnIdleThread(
  deps: QueueDispatchDeps,
  threadId: string,
): void {
  if (getThread(deps.db, threadId)?.status !== "idle") return;
  clearThreadQueueWaitsOfKind(deps, { threadId, kind: "provisioning" });
}

async function offerHostOfflineQueuedMessages(
  deps: QueueDispatchDeps,
  threadId: string,
  args: { respectRequeuePacing: boolean },
): Promise<void> {
  for (const row of listQueuedThreadMessagesWaitingOnKind(deps.db, {
    kind: "host-offline",
    threadId,
  })) {
    await attemptAutomaticQueuedMessage(deps, row, {
      now: Date.now(),
      respectRequeuePacing: args.respectRequeuePacing,
      retryingFailure: false,
    });
  }
}

function listThreadIdsParkedOnConnectedHosts(
  deps: QueueDispatchDeps,
): string[] {
  return deps.hub
    .listConnectedHostIds()
    .filter((hostId) => !isMachineWaitingForExecution(deps, hostId))
    .flatMap((hostId) =>
      listThreadIdsWithHostOfflineQueueWaits(deps.db, hostId),
    );
}

async function runThreadReadyDispatch(
  deps: QueueDispatchDeps,
  threadId: string,
): Promise<void> {
  try {
    await deps.lifecycleDedupers.queuedMessageDispatch.run(
      threadId,
      async () => {
        await sendNextQueuedMessageIfPresent(deps, { threadId });
      },
    );
  } catch (error) {
    const log = isCommandTimeoutError(error)
      ? deps.logger.debug.bind(deps.logger)
      : deps.logger.warn.bind(deps.logger);
    log(
      { threadId, ...runtimeErrorLogFields(deps.config, error) },
      "Queued message dispatch failed",
    );
  }
}

async function runTurnStartedDispatch(
  deps: QueueDispatchDeps,
  threadId: string,
): Promise<void> {
  const turnStartingRows = listQueuedThreadMessagesWaitingOnKind(deps.db, {
    kind: "turn-starting",
    threadId,
  });
  const provisioningRows = listQueuedThreadMessagesWaitingOnKind(deps.db, {
    kind: "provisioning",
    threadId,
  });
  for (const row of provisioningRows) {
    clearQueuedMessageWait(deps, {
      queuedMessageId: row.id,
      threadId,
    });
  }
  const rows = [...turnStartingRows, ...provisioningRows].sort(
    (left, right) => {
      if (left.sortKey !== right.sortKey) {
        return left.sortKey < right.sortKey ? -1 : 1;
      }
      if (left.id === right.id) return 0;
      return left.id < right.id ? -1 : 1;
    },
  );
  for (const row of rows) {
    await attemptAutomaticQueuedMessage(deps, row, {
      now: Date.now(),
      respectRequeuePacing: false,
      retryingFailure: false,
    });
  }
}

function isActiveThreadHoldingNotices(
  deps: QueueDispatchDeps,
  thread: Pick<Thread, "id" | "providerId" | "status">,
): boolean {
  return (
    (isServerPlacedProvider(deps, thread.providerId) &&
      !isServerPlacedProviderSteerable(deps, thread.providerId)) ||
    (getAppSettings(deps.db).resumeThreadsAfterRestart &&
      hasLiveQueuedRetry(deps.db, thread.id)) ||
    isManualCompactionActive(deps, thread)
  );
}

async function runCoalescedWaitReleasedDispatch(
  deps: QueueDispatchDeps,
  args: { coalesceKey: string; threadId: string },
): Promise<void> {
  const thread = getThread(deps.db, args.threadId);
  if (
    thread === null ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null
  ) {
    return;
  }
  if (thread.status === "idle" || thread.status === "pending") {
    await runThreadReadyDispatch(deps, args.threadId);
    return;
  }
  if (thread.status !== "active") {
    return;
  }
  if (
    isActiveThreadHoldingNotices(deps, thread) ||
    hasPendingCoalescedTurnRequest(deps.db, args)
  ) {
    return;
  }
  const row = getThreadBusyCoalescedQueuedThreadMessage(deps.db, args);
  if (row === null) return;
  if (
    hasOtherClaimedCoalescedQueuedThreadMessage(deps.db, {
      coalesceKey: args.coalesceKey,
      excludeIds: [row.id],
      threadId: args.threadId,
    })
  ) {
    return;
  }
  const cleared = clearQueuedMessageWait(deps, {
    queuedMessageId: row.id,
    threadId: args.threadId,
  });
  if (cleared === null) return;
  await attemptAutomaticQueuedMessage(deps, cleared, {
    now: Date.now(),
    respectRequeuePacing: false,
    retryingFailure: false,
  });
}

async function runWorkspaceReadyDispatch(
  deps: QueueDispatchDeps,
  threadId: string,
): Promise<void> {
  const thread = getThread(deps.db, threadId);
  if (thread?.status === "starting") return;
  const rows = listQueuedThreadMessagesWaitingOnKind(deps.db, {
    kind: "provisioning",
    threadId,
  });
  for (const row of rows) {
    clearQueuedMessageWait(deps, {
      queuedMessageId: row.id,
      threadId,
    });
  }
  for (const row of rows) {
    await attemptAutomaticQueuedMessage(deps, row, {
      now: Date.now(),
      respectRequeuePacing: false,
      retryingFailure: false,
    });
  }
}

async function runInteractionSettledDispatch(
  deps: QueueDispatchDeps,
  threadId: string,
): Promise<void> {
  if (deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(threadId))
    return;
  const cleared = clearThreadQueueWaitsOfKind(deps, {
    threadId,
    kind: "interaction",
  });
  if (cleared > 0) {
    await runThreadReadyDispatch(deps, threadId);
  }
}

async function runEditReleasedDispatch(
  deps: QueueDispatchDeps,
  row: QueuedMessageDispatchRef,
): Promise<void> {
  await attemptAutomaticQueuedMessage(deps, row, {
    now: Date.now(),
    respectRequeuePacing: false,
    retryingFailure: false,
  });
  await runThreadReadyDispatch(deps, row.threadId);
}

export async function attemptQueuedMessageNow(
  deps: QueueDispatchDeps,
  row: QueuedMessageDispatchRef,
): Promise<void> {
  await attemptAutomaticQueuedMessage(deps, row, {
    now: Date.now(),
    respectRequeuePacing: false,
    retryingFailure: false,
  });
}

async function attemptAutomaticQueuedMessage(
  deps: QueueDispatchDeps,
  row: QueuedMessageDispatchRef,
  args: {
    now: number;
    respectRequeuePacing: boolean;
    retryingFailure: boolean;
  },
): Promise<void> {
  if (args.respectRequeuePacing && isDispatchRequeuedRecently(row.threadId))
    return;
  if (getQueuedThreadMessage(deps.db, row.id) === null) return;
  const thread = getThread(deps.db, row.threadId);
  if (!thread || thread.archivedAt !== null || thread.deletedAt !== null)
    return;
  try {
    await sendQueuedMessage(deps, {
      claimPolicy: {
        kind: "automatic",
        isGroupEligible: createAutomaticQueuedMessageGroupEligibility(deps, {
          now: args.now,
          retryingFailure: args.retryingFailure,
          thread,
        }),
        retryingFailure: args.retryingFailure,
      },
      mode: "auto",
      queuedMessageId: row.id,
      threadId: row.threadId,
    });
  } catch (error) {
    if (isCommandTimeoutError(error)) {
      deps.logger.debug(
        {
          queuedMessageId: row.id,
          threadId: row.threadId,
          ...runtimeErrorLogFields(deps.config, error),
        },
        "Queued message dispatch deferred by host timeout",
      );
      return;
    }
    recordQueuedMessageDrainFailure(deps, {
      error,
      now: args.now,
      row,
      thread,
    });
    deps.logger.warn(
      {
        queuedMessageId: row.id,
        threadId: row.threadId,
        ...runtimeErrorLogFields(deps.config, error),
      },
      "Queued message dispatch failed",
    );
  }
}

async function runPluginRecheckDispatch(
  deps: QueueDispatchDeps,
): Promise<void> {
  const now = Date.now();
  for (const row of listQueuedThreadMessagePluginWaitRefs(deps.db)) {
    const pluginId = row.waitHolder.slice(
      QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX.length,
    );
    if (isPluginDispatchRequeuedRecently(row.threadId, pluginId)) continue;
    await attemptAutomaticQueuedMessage(deps, row, {
      now,
      respectRequeuePacing: false,
      retryingFailure: false,
    });
  }
}

async function runPluginUnregisteredDispatch(
  deps: QueueDispatchDeps,
  pluginId: string,
): Promise<void> {
  const holder =
    `${QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX}${pluginId}` as const;
  const threadIds = new Set<string>();
  for (const row of listQueuedThreadMessagesByWaitHolder(deps.db, holder)) {
    deps.logger.info(
      { queuedMessageId: row.id, pluginId, threadId: row.threadId },
      "Clearing a queue wait: its holding plugin was unregistered",
    );
    clearQueuedMessageWait(deps, {
      queuedMessageId: row.id,
      threadId: row.threadId,
    });
    threadIds.add(row.threadId);
  }
  await runThreadReadyDispatches(deps, threadIds);
}

export function dueScheduledQueueSweep(
  deps: QueueDispatchDeps,
  now: number,
): ItemSweep {
  return defineItemSweep({
    name: "due-scheduled-queue-dispatch",
    concurrency: 1,
    list: () => listDueScheduledQueuedThreadMessages(deps.db, now),
    key: (row) => row.id,
    process: (row) =>
      attemptAutomaticQueuedMessage(deps, row, {
        now,
        respectRequeuePacing: true,
        retryingFailure: false,
      }),
  });
}

/**
 * Re-attempts rows whose booked retry has come due.
 *
 * This is the only automatic path that may claim a row with a recorded
 * failure, and it exists because a failure is not a verdict about the message:
 * it is what the server was able to do at one instant, usually an instant
 * during a restart. Every other wake asks "did the thing this row waits for
 * happen?", which a row that failed can no longer be asked — its wait may have
 * gone stale while it sat there, and the edge that would have cleared it has
 * passed. So this one re-asks the whole question instead, and the row's
 * remaining attempts are what stop it asking forever.
 */
export function failedQueueRetrySweep(
  deps: QueueDispatchDeps,
  now: number,
): ItemSweep {
  return defineItemSweep({
    name: "failed-queue-message-retry",
    concurrency: 1,
    list: () => listRetryableFailedQueuedThreadMessages(deps.db, now),
    key: (row) => row.id,
    process: (row) => {
      deps.logger.info(
        {
          failureCount: row.failureCount,
          queuedMessageId: row.id,
          threadId: row.threadId,
        },
        "Retrying a queued message whose dispatch failed",
      );
      return attemptAutomaticQueuedMessage(deps, row, {
        now,
        respectRequeuePacing: true,
        retryingFailure: true,
      });
    },
  });
}

type IdleQueueRecoveryItem =
  | { kind: "host-returned-thread"; threadId: string }
  | { kind: "idle-thread"; threadId: string }
  | { kind: "busy-thread-notice"; row: QueuedMessageDispatchRef }
  | {
      kind: "released-coalesced-notice";
      coalesceKey: string;
      rowId: string;
      threadId: string;
    };

export function idleThreadQueueSweep(deps: QueueDispatchDeps): ItemSweep {
  return defineItemSweep<IdleQueueRecoveryItem>({
    name: "queued-message-auto-send",
    concurrency: 1,
    list: () => [
      ...listThreadIdsParkedOnConnectedHosts(deps).map(
        (threadId): IdleQueueRecoveryItem => ({
          kind: "host-returned-thread",
          threadId,
        }),
      ),
      ...listIdleThreadsWithQueuedMessages(deps.db).map(
        (candidate): IdleQueueRecoveryItem => ({
          kind: "idle-thread",
          threadId: candidate.threadId,
        }),
      ),
      ...listReadySystemNoticesOnBusyThreads(deps.db).map(
        (row): IdleQueueRecoveryItem => ({ kind: "busy-thread-notice", row }),
      ),
      ...listWaitingCoalescedSystemNoticesOnActiveThreads(deps.db)
        .filter(
          (row): row is typeof row & { coalesceKey: string } =>
            row.coalesceKey !== null &&
            !hasPendingCoalescedTurnRequest(deps.db, {
              coalesceKey: row.coalesceKey,
              threadId: row.threadId,
            }) &&
            !hasOtherClaimedCoalescedQueuedThreadMessage(deps.db, {
              coalesceKey: row.coalesceKey,
              excludeIds: [row.id],
              threadId: row.threadId,
            }),
        )
        .map((row): IdleQueueRecoveryItem => ({
          kind: "released-coalesced-notice",
          coalesceKey: row.coalesceKey,
          rowId: row.id,
          threadId: row.threadId,
        })),
    ],
    key: (item) => {
      switch (item.kind) {
        case "host-returned-thread":
          return `host-offline:${item.threadId}`;
        case "idle-thread":
          return `thread:${item.threadId}`;
        case "busy-thread-notice":
          return `notice:${item.row.id}`;
        case "released-coalesced-notice":
          return `coalesced-notice:${item.rowId}`;
      }
    },
    process: (item) => {
      switch (item.kind) {
        case "host-returned-thread":
          return offerHostOfflineQueuedMessages(deps, item.threadId, {
            respectRequeuePacing: true,
          });
        case "idle-thread":
          return runThreadReadyDispatch(deps, item.threadId);
        case "busy-thread-notice":
          return attemptAutomaticQueuedMessage(deps, item.row, {
            now: Date.now(),
            respectRequeuePacing: true,
            retryingFailure: false,
          });
        case "released-coalesced-notice":
          return runCoalescedWaitReleasedDispatch(deps, {
            coalesceKey: item.coalesceKey,
            threadId: item.threadId,
          });
      }
    },
  });
}

export function orphanedPluginWaitSweep(
  deps: QueueDispatchDeps,
  plugins: QueueWaitPluginDirectory,
): ItemSweep {
  return defineItemSweep({
    name: "orphaned-queue-wait-clear",
    concurrency: 1,
    list: () => {
      const rowsByThread = new Map<
        string,
        Array<{ id: string; pluginId: string }>
      >();
      for (const row of listQueuedThreadMessagePluginWaitRefs(deps.db)) {
        const pluginId = row.waitHolder.slice(
          QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX.length,
        );
        if (plugins.isPluginExpectedToRun(pluginId)) continue;
        const rows = rowsByThread.get(row.threadId) ?? [];
        rows.push({ id: row.id, pluginId });
        rowsByThread.set(row.threadId, rows);
      }
      return [...rowsByThread].map(([threadId, rows]) => ({ rows, threadId }));
    },
    key: (item) => item.threadId,
    process: async (item) => {
      for (const row of item.rows) {
        deps.logger.info(
          {
            queuedMessageId: row.id,
            pluginId: row.pluginId,
            threadId: item.threadId,
          },
          "Clearing a queue wait: its holding plugin is not going to run",
        );
        clearQueuedMessageWait(deps, {
          queuedMessageId: row.id,
          threadId: item.threadId,
        });
      }
      await runThreadReadyDispatch(deps, item.threadId);
    },
  });
}

async function runThreadReadyDispatches(
  deps: QueueDispatchDeps,
  threadIds: Iterable<string>,
): Promise<void> {
  for (const threadId of threadIds) {
    await runThreadReadyDispatch(deps, threadId);
  }
}
