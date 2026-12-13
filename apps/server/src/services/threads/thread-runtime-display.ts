import {
  getEnvironment,
  getSessionById,
  getThreadFailureKind,
  listActiveBackgroundTaskCountsByThreadIds,
  listLatestClosedSessionsForHosts,
  getLatestCompletedThreadProviderSwitchSequence,
  listLatestThreadStateEventRowsByThreadIds,
  listWorkEnvironmentIdsByThreadIds,
  type DbConnection,
  type HostDaemonSessionRow,
  type StoredEventRow,
  type ThreadWithPendingInteractionState,
} from "@bb/db";
import { LEGACY_CODEX_GOAL_EXTENSION_KIND } from "@bb/domain";
import type {
  Thread,
  ThreadActivityState,
  ThreadFailureKind,
  ThreadChangeMetadata,
  ThreadListEntry,
  ThreadQueuedWork,
  ThreadRuntimeState,
  ThreadStatus,
  ThreadWithRuntime,
} from "@bb/domain";
import {
  extractThreadTimelineActivePlanTurn,
  type ThreadEventWithMeta,
} from "@bb/thread-view";
import type { ThreadResponse } from "@bb/server-contract";
import type { NotificationHub } from "../../ws/hub.js";
import { isHostDisconnectHidden } from "../hosts/host-disconnect-display.js";
import { resolveProviderPlanCommand } from "../providers/provider-plan-command.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import { listQueuedThreadMessageCountsByThreadIds } from "@bb/db";
import { resolveEnvironmentWorkspaceDisplayKind } from "../environments/environment-response.js";
import { canThreadSpawnChild } from "./thread-parent.js";
import { canRestoreThreadEnvironment } from "./thread-environment-restore.js";
import {
  canThreadEditMessages,
  type ThreadMessageEditPolicyDeps,
} from "./thread-message-edit-policy.js";
import { listOpenTurnRequestRows } from "./thread-head-state.js";
import { toThreadEventWithMeta } from "./timeline.js";
import { intendedThreadHostId } from "./dispatch-attempt.js";
import { loadThreadFailedTurn } from "./turn-retry.js";

type ThreadRuntimeDisplayHub = Pick<
  NotificationHub,
  "getDaemonSessionIdForHost"
>;

interface ThreadRuntimeDisplayDeps {
  db: DbConnection;
  hub: ThreadRuntimeDisplayHub;
}

interface ThreadPromptBannerDeps extends ThreadRuntimeDisplayDeps {
  providerRegistry: ProviderRegistryService;
}

interface ResolveThreadRuntimeStateArgs {
  environmentHostId: string | null;
  failure: ThreadFailureKind | null;
  now?: number;
  status: ThreadStatus;
}

interface ResolveThreadRuntimeStateFromLatestSessionArgs {
  environmentHostId: string | null;
  failure: ThreadFailureKind | null;
  hostConnected: boolean;
  latestClosedSession: HostDaemonSessionRow | null;
  now?: number;
  status: ThreadStatus;
}

interface ToThreadResponseFromThreadArgs {
  now?: number;
  thread: Thread;
}

interface ToThreadResponseWithHostArgs extends ToThreadResponseFromThreadArgs {
  environmentHostId: string | null;
}

interface ToThreadListEntryResponsesArgs {
  now?: number;
  threads: readonly ThreadWithPendingInteractionState[];
}

interface ToThreadListEntryResponseFromLatestSessionArgs {
  activity: ThreadActivityState;
  hostConnected: boolean;
  latestClosedSession: HostDaemonSessionRow | null;
  now?: number;
  queuedWork: ThreadQueuedWork;
  thread: ThreadWithPendingInteractionState;
  workEnvironmentIds: string[];
}

type ThreadWithStatusChangedAt = Thread &
  Pick<ThreadListEntry, "statusChangedAt"> & {
    failureKind: ThreadFailureKind | null;
  };

interface BuildThreadStatusChangeMetadataByThreadIdArgs {
  environmentHostId: string;
  threads: readonly ThreadWithStatusChangedAt[];
}

interface ToThreadStatusChangeMetadataArgs {
  activity: ThreadActivityState;
  runtime: ThreadRuntimeState;
  thread: ThreadWithStatusChangedAt;
}

interface PromptBannerActivityState extends Pick<
  ThreadActivityState,
  "activePlanModeCount"
> {
  activePlanTurnId: string | null;
}

const EMPTY_THREAD_ACTIVITY: ThreadActivityState = {
  activeBackgroundAgentCount: 0,
  activeBackgroundCommandCount: 0,
  activePlanModeCount: 0,
  activeWorkflowCount: 0,
};

function threadStatusRuntimeState(
  status: ThreadStatus,
  failure: ThreadFailureKind | null,
): ThreadRuntimeState {
  switch (status) {
    case "pending":
    case "starting":
    case "idle":
    case "active":
    case "stopping":
    case "error":
      return { displayStatus: status, failure };
  }
}

function hasOpenDaemonSessionForHost(
  deps: ThreadRuntimeDisplayDeps,
  hostId: string,
): boolean {
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);
  if (!sessionId) {
    return false;
  }
  const session = getSessionById(deps.db, { sessionId });
  return session?.hostId === hostId && session.status === "active";
}

function toPublicThread(thread: Thread): Thread {
  return {
    id: thread.id,
    projectId: thread.projectId,
    environmentId: thread.environmentId,
    providerId: thread.providerId,
    title: thread.title,
    titleFallback: thread.titleFallback,
    sectionId: thread.sectionId,
    status: thread.status,
    parentThreadId: thread.parentThreadId,
    sourceThreadId: thread.sourceThreadId,
    lifecycleOwnerThreadId: thread.lifecycleOwnerThreadId,
    originKind: thread.originKind,
    originPluginId: thread.originPluginId,
    visibility: thread.visibility,
    parentNotifications: thread.parentNotifications,
    archivedAt: thread.archivedAt,
    pinnedAt: thread.pinnedAt,
    deletedAt: thread.deletedAt,
    lastReadAt: thread.lastReadAt,
    latestAttentionAt: thread.latestAttentionAt,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
}

export function resolveThreadRuntimeState(
  deps: ThreadRuntimeDisplayDeps,
  args: ResolveThreadRuntimeStateArgs,
): ThreadRuntimeState {
  if (args.status !== "active" || args.environmentHostId === null) {
    return resolveThreadRuntimeStateFromLatestSession({
      environmentHostId: args.environmentHostId,
      failure: args.failure,
      hostConnected: false,
      latestClosedSession: null,
      now: args.now,
      status: args.status,
    });
  }

  const hostConnected = hasOpenDaemonSessionForHost(
    deps,
    args.environmentHostId,
  );
  return resolveThreadRuntimeStateFromLatestSession({
    environmentHostId: args.environmentHostId,
    failure: args.failure,
    hostConnected,
    latestClosedSession: getLatestClosedSessionForHost(deps, {
      hostConnected,
      hostId: args.environmentHostId,
    }),
    now: args.now,
    status: args.status,
  });
}

function resolveThreadRuntimeStateFromLatestSession(
  args: ResolveThreadRuntimeStateFromLatestSessionArgs,
): ThreadRuntimeState {
  // A `pending` thread needs no special case: it is never `active`, so it
  // falls straight through to `threadStatusRuntimeState`, which reports it as
  // itself. This used to short-circuit to a separate `held` display status
  // derived from live dispatch holds — the holds are gone and `pending` is the
  // status, so the derivation and its second vocabulary went with them.
  if (args.status !== "active" || args.environmentHostId === null) {
    return threadStatusRuntimeState(args.status, args.failure);
  }

  if (
    args.hostConnected ||
    isHostDisconnectHidden(args.latestClosedSession, args.now ?? Date.now())
  ) {
    return threadStatusRuntimeState("active", args.failure);
  }
  return { displayStatus: "waiting-for-host", failure: args.failure };
}

function getLatestClosedSessionForHost(
  deps: ThreadRuntimeDisplayDeps,
  args: { hostConnected: boolean; hostId: string },
): HostDaemonSessionRow | null {
  if (args.hostConnected) {
    return null;
  }
  return (
    listLatestClosedSessionsForHosts(deps.db, { hostIds: [args.hostId] })[0] ??
    null
  );
}

function resolveThreadEnvironmentHostId(
  deps: ThreadRuntimeDisplayDeps,
  thread: Thread,
): string | null {
  if (thread.environmentId === null) {
    return null;
  }
  return getEnvironment(deps.db, thread.environmentId)?.hostId ?? null;
}

export function buildThreadStatusChangeMetadata(
  deps: ThreadPromptBannerDeps,
  thread: ThreadWithStatusChangedAt,
): ThreadChangeMetadata {
  return toThreadStatusChangeMetadata({
    activity:
      buildThreadActivityStateByThreadId(deps, [thread]).get(thread.id) ??
      EMPTY_THREAD_ACTIVITY,
    runtime: resolveThreadRuntimeState(deps, {
      environmentHostId: resolveThreadEnvironmentHostId(deps, thread),
      failure: thread.failureKind,
      status: thread.status,
    }),
    thread,
  });
}

export function buildThreadStatusChangeMetadataByThreadId(
  deps: ThreadPromptBannerDeps,
  args: BuildThreadStatusChangeMetadataByThreadIdArgs,
): Map<string, ThreadChangeMetadata> {
  if (args.threads.length === 0) {
    return new Map();
  }
  const activityByThreadId = buildThreadActivityStateByThreadId(
    deps,
    args.threads,
  );
  const hostConnected = hasOpenDaemonSessionForHost(
    deps,
    args.environmentHostId,
  );
  const latestClosedSession = getLatestClosedSessionForHost(deps, {
    hostConnected,
    hostId: args.environmentHostId,
  });
  return new Map(
    args.threads.map((thread) => [
      thread.id,
      toThreadStatusChangeMetadata({
        activity: activityByThreadId.get(thread.id) ?? EMPTY_THREAD_ACTIVITY,
        runtime: resolveThreadRuntimeStateFromLatestSession({
          environmentHostId: args.environmentHostId,
          failure: thread.failureKind,
          hostConnected,
          latestClosedSession,
          status: thread.status,
        }),
        thread,
      }),
    ]),
  );
}

function toThreadStatusChangeMetadata(
  args: ToThreadStatusChangeMetadataArgs,
): ThreadChangeMetadata {
  return {
    projectId: args.thread.projectId,
    statusChange: {
      status: args.thread.status,
      runtime: args.runtime,
      activity: args.activity,
      latestAttentionAt: args.thread.latestAttentionAt,
      statusChangedAt: args.thread.statusChangedAt,
      updatedAt: args.thread.updatedAt,
    },
  };
}

function toThreadResponseWithHost(
  deps: ThreadRuntimeDisplayDeps,
  args: ToThreadResponseWithHostArgs,
): ThreadWithRuntime {
  const thread = toPublicThread(args.thread);
  return {
    ...thread,
    runtime: resolveThreadRuntimeState(deps, {
      environmentHostId: args.environmentHostId,
      failure: getThreadFailureKind(deps.db, thread.id),
      now: args.now,
      status: thread.status,
    }),
  };
}

export function toThreadResponseFromThread(
  deps: ThreadRuntimeDisplayDeps & ThreadMessageEditPolicyDeps,
  args: ToThreadResponseFromThreadArgs,
): ThreadResponse {
  const threadWithRuntime = toThreadResponseWithHost(deps, {
    ...args,
    environmentHostId: resolveThreadEnvironmentHostId(deps, args.thread),
  });
  return {
    ...threadWithRuntime,
    activeBackgroundAgentCount:
      listActiveBackgroundTaskCountsByThreadIds(deps.db, {
        threadIds: [args.thread.id],
      })[0]?.activeBackgroundAgentCount ?? 0,
    canRestoreEnvironment: canRestoreThreadEnvironment(deps, {
      thread: args.thread,
    }),
    canEditMessages: canThreadEditMessages(deps, args.thread),
    canSpawnChild: canThreadSpawnChild(deps, { thread: args.thread }),
    failedTurn: loadThreadFailedTurn(deps, args.thread),
    queuedMessageCount:
      listQueuedThreadMessageCountsByThreadIds(deps.db, {
        threadIds: [args.thread.id],
      })[0]?.queuedMessageCount ?? 0,
    workEnvironmentIds:
      listWorkEnvironmentIdsByThreadIds(deps.db, {
        threadIds: [args.thread.id],
      }).get(args.thread.id) ?? [],
  };
}

function getThreadPromptBannerActivityState(
  deps: ThreadPromptBannerDeps,
  thread: Thread,
  events: readonly ThreadEventWithMeta[],
): PromptBannerActivityState {
  const activePlanTurn = extractThreadTimelineActivePlanTurn({
    events,
    planCommand: resolveProviderPlanCommand(
      deps.providerRegistry,
      thread.providerId,
    ),
    providerId: thread.providerId,
    threadStatus: thread.status,
  });
  return {
    activePlanModeCount: activePlanTurn === null ? 0 : 1,
    activePlanTurnId: activePlanTurn?.turnId ?? null,
  };
}

function canThreadShowActivePlanMode(
  deps: ThreadPromptBannerDeps,
  thread: Thread,
): boolean {
  return (
    thread.status === "active" &&
    resolveProviderPlanCommand(deps.providerRegistry, thread.providerId) !==
      null
  );
}

function listPromptBannerActivityCandidateRows(
  deps: ThreadPromptBannerDeps,
  threads: readonly Thread[],
): StoredEventRow[] {
  return listOpenTurnRequestRows(
    deps.db,
    threads
      .filter((thread) => canThreadShowActivePlanMode(deps, thread))
      .map((thread) => thread.id),
  );
}

function buildThreadPromptBannerActivityByThreadId(
  deps: ThreadPromptBannerDeps,
  threads: readonly Thread[],
): Map<string, PromptBannerActivityState> {
  const rows = listPromptBannerActivityCandidateRows(deps, threads);
  const eventsByThreadId = new Map<string, ThreadEventWithMeta[]>();
  for (const row of rows) {
    const threadEvents = eventsByThreadId.get(row.threadId);
    const event = toThreadEventWithMeta(row);
    if (threadEvents) {
      threadEvents.push(event);
    } else {
      eventsByThreadId.set(row.threadId, [event]);
    }
  }

  const result = new Map<string, PromptBannerActivityState>();
  for (const thread of threads) {
    const activity = getThreadPromptBannerActivityState(
      deps,
      thread,
      eventsByThreadId.get(thread.id) ?? [],
    );
    if (activity.activePlanModeCount > 0) {
      result.set(thread.id, activity);
    }
  }
  return result;
}

export function threadHasGoal(
  deps: ThreadPromptBannerDeps,
  thread: Thread,
): boolean {
  // A Goal set before a provider switch ended with the previous session.
  const switchSequence =
    getLatestCompletedThreadProviderSwitchSequence(deps.db, {
      threadId: thread.id,
    }) ?? -1;
  return listLatestThreadStateEventRowsByThreadIds(deps.db, {
    threadIds: [thread.id],
    kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
  })
    .filter((row) => row.sequence > switchSequence)
    .map(toThreadEventWithMeta)
    .some(
      ({ event }) =>
        event.type === "thread/extensionState/updated" &&
        event.kind === LEGACY_CODEX_GOAL_EXTENSION_KIND &&
        event.payload !== null,
    );
}

export function getThreadPromptBannerActivity(
  deps: ThreadPromptBannerDeps,
  thread: Thread,
): PromptBannerActivityState {
  return (
    buildThreadPromptBannerActivityByThreadId(deps, [thread]).get(
      thread.id,
    ) ?? {
      activePlanModeCount: 0,
      activePlanTurnId: null,
    }
  );
}

function buildThreadActivityStateByThreadId(
  deps: ThreadPromptBannerDeps,
  threads: readonly Thread[],
): Map<string, ThreadActivityState> {
  const backgroundTaskActivityByThreadId = new Map(
    listActiveBackgroundTaskCountsByThreadIds(deps.db, {
      threadIds: threads.map((thread) => thread.id),
    }).map((activity) => [activity.threadId, activity]),
  );
  const promptBannerActivityByThreadId =
    buildThreadPromptBannerActivityByThreadId(deps, threads);
  const result = new Map<string, ThreadActivityState>();
  for (const thread of threads) {
    const backgroundActivity = backgroundTaskActivityByThreadId.get(thread.id);
    const promptBannerActivity = promptBannerActivityByThreadId.get(thread.id);
    if (!backgroundActivity && !promptBannerActivity) {
      continue;
    }
    result.set(thread.id, {
      activeBackgroundAgentCount:
        backgroundActivity?.activeBackgroundAgentCount ??
        EMPTY_THREAD_ACTIVITY.activeBackgroundAgentCount,
      activeBackgroundCommandCount:
        backgroundActivity?.activeBackgroundCommandCount ??
        EMPTY_THREAD_ACTIVITY.activeBackgroundCommandCount,
      activePlanModeCount:
        promptBannerActivity?.activePlanModeCount ??
        EMPTY_THREAD_ACTIVITY.activePlanModeCount,
      activeWorkflowCount:
        backgroundActivity?.activeWorkflowCount ??
        EMPTY_THREAD_ACTIVITY.activeWorkflowCount,
    });
  }
  return result;
}

/**
 * Whether each thread has queued work, from one grouped count over live queued
 * rows. Threads with an empty queue are absent, so the caller fills "none".
 *
 * A failure outranks a plain wait: a row that failed to go out is the one the
 * reader has to do something about, and a thread can easily hold both.
 */
function buildThreadQueuedWorkByThreadId(
  deps: ThreadRuntimeDisplayDeps,
  threads: readonly Thread[],
): Map<string, ThreadQueuedWork> {
  const result = new Map<string, ThreadQueuedWork>();
  for (const counts of listQueuedThreadMessageCountsByThreadIds(deps.db, {
    threadIds: threads.map((thread) => thread.id),
  })) {
    if (counts.failedQueuedMessageCount > 0) {
      result.set(counts.threadId, "failed");
    } else if (counts.userQueuedMessageCount > 0) {
      result.set(counts.threadId, "waiting");
    }
  }
  return result;
}

export function toThreadListEntryResponses(
  deps: ThreadPromptBannerDeps,
  args: ToThreadListEntryResponsesArgs,
): ThreadListEntry[] {
  const activityByThreadId = buildThreadActivityStateByThreadId(
    deps,
    args.threads,
  );
  const activeHostIds = [
    ...new Set(
      args.threads.flatMap((thread) =>
        thread.status === "active" && thread.environmentHostId !== null
          ? [thread.environmentHostId]
          : [],
      ),
    ),
  ];
  const connectedActiveHostIds = new Set(
    activeHostIds.filter((hostId) => hasOpenDaemonSessionForHost(deps, hostId)),
  );
  const latestClosedSessionByHostId = new Map(
    listLatestClosedSessionsForHosts(deps.db, {
      hostIds: activeHostIds.filter(
        (hostId) => !connectedActiveHostIds.has(hostId),
      ),
    }).map((session) => [session.hostId, session]),
  );
  const queuedWorkByThreadId = buildThreadQueuedWorkByThreadId(
    deps,
    args.threads,
  );
  const workEnvironmentIdsByThreadId = listWorkEnvironmentIdsByThreadIds(
    deps.db,
    { threadIds: args.threads.map((thread) => thread.id) },
  );
  return args.threads.map((thread) => {
    const entry = toThreadListEntryResponseFromLatestSession({
      activity: activityByThreadId.get(thread.id) ?? EMPTY_THREAD_ACTIVITY,
      queuedWork: queuedWorkByThreadId.get(thread.id) ?? "none",
      workEnvironmentIds: workEnvironmentIdsByThreadId.get(thread.id) ?? [],
      hostConnected:
        thread.environmentHostId !== null &&
        connectedActiveHostIds.has(thread.environmentHostId),
      latestClosedSession:
        thread.environmentHostId === null
          ? null
          : (latestClosedSessionByHostId.get(thread.environmentHostId) ?? null),
      now: args.now,
      thread,
    });
    return thread.environmentHostId === null &&
      (thread.status === "pending" || thread.status === "starting")
      ? {
          ...entry,
          environmentHostId: intendedThreadHostId(deps, thread.id),
        }
      : entry;
  });
}

function toThreadListEntryResponseFromLatestSession(
  args: ToThreadListEntryResponseFromLatestSessionArgs,
): ThreadListEntry {
  const thread = toPublicThread(args.thread);
  return {
    ...thread,
    activity: args.activity,
    queuedWork: args.queuedWork,
    pinSortKey: args.thread.pinSortKey,
    statusChangedAt: args.thread.statusChangedAt,
    environmentBranchName: args.thread.environmentBranchName,
    environmentHostId: args.thread.environmentHostId,
    environmentName: args.thread.environmentName,
    environmentPath: args.thread.environmentPath,
    environmentStatus: args.thread.environmentStatus,
    environmentHostLifecycle: args.thread.environmentHostLifecycle,
    environmentProviderId: args.thread.environmentProviderId,
    environmentIsWorktree: args.thread.environmentIsWorktree,
    environmentWorkspaceDisplayKind: resolveEnvironmentWorkspaceDisplayKind({
      environmentProviderId: args.thread.environmentProviderId,
      isWorktree: args.thread.environmentIsWorktree,
    }),
    hasPendingInteraction: args.thread.hasPendingInteraction,
    workEnvironmentIds: args.workEnvironmentIds,
    runtime: resolveThreadRuntimeStateFromLatestSession({
      environmentHostId: args.thread.environmentHostId,
      failure: args.thread.failureKind,
      hostConnected: args.hostConnected,
      latestClosedSession: args.latestClosedSession,
      now: args.now,
      status: thread.status,
    }),
  };
}
