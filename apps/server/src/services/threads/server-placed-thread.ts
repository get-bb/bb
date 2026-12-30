import {
  getThread,
  hasStoredProviderTurnCompletedSince,
  hasStoredTurnCompleted,
  hasStoredThreadInterruptedSince,
  listNonDeletedThreadIdsForProviderInStatuses,
  listThreadIdsWithTurnRequestsForHost,
} from "@bb/db";
import { threadScope } from "@bb/domain";
import type {
  ClientTurnRequestId,
  PromptInput,
  QueuedMessageSystemNotice,
  ResolvedThreadExecutionOptions,
  Thread,
} from "@bb/domain";
import { ApiError } from "../../errors.js";
import { requirePersonalSession } from "../providers/external-sessions.js";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import {
  SERVER_PLACEMENT_HOST_ID,
  type ServerBridgeRuntime,
} from "../providers/server-bridge-runtime.js";
import type { DispatchAuthor } from "./dispatch-author.js";
import {
  finishThreadLifecycleInBackground,
  runThreadLifecycle,
} from "./lifecycle/finish.js";
import type { TurnRequestAnswer } from "./lifecycle/machine.js";
import { runThreadLifecycleInTransaction } from "./lifecycle/run.js";
import { buildServerPlacedExecutionOptions } from "./thread-commands.js";
import {
  appendThreadEvent,
  appendThreadEventInTransaction,
  createClientTurnRequestId,
  requireDispatchableProviderThreadId,
  type TurnRequestRetryMarker,
} from "./thread-events.js";
import {
  resolvePermissionEscalation,
  resolveServerPlacedRuntimeConfig,
} from "./thread-runtime-config.js";
import type { ThreadForkDescriptor } from "./thread-startup-store.js";
import {
  appendAndQueueSendThreadMessageInTransaction,
  recordSentTurnRequestInTransaction,
  type SendThreadMessageTransactionPreflight,
} from "./thread-send.js";

type ServerPlacedDeps = LoggedPendingInteractionWorkSessionDeps;

interface SendServerPlacedThreadMessageArgs {
  author: DispatchAuthor;
  beforeAppendInTransaction: SendThreadMessageTransactionPreflight;
  execution: ResolvedThreadExecutionOptions;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  originPluginId: string | null;
  replacementProviderThreadId?: string;
  retryOf?: TurnRequestRetryMarker;
  senderUserId: string | null;
  steer: ServerPlacedSteer | null;
  systemNotice: QueuedMessageSystemNotice | null;
  thread: Thread;
}

export interface ServerPlacedSteer {
  expectedTurnId: string;
  mode: "auto" | "steer";
}

interface SubmitServerPlacedTurnArgs {
  bridge: ServerBridgeRuntime;
  execution: ResolvedThreadExecutionOptions;
  initiator: DispatchAuthor["initiator"];
  input: PromptInput[];
  kind: "new-turn" | "steer" | "thread-start";
  providerThreadId: string | null;
  requestId: ClientTurnRequestId;
  steer: ServerPlacedSteer | null;
  thread: Thread;
}

export function serverBridgeForProvider(
  deps: Pick<AppDeps, "providerRegistry">,
  providerId: string,
): ServerBridgeRuntime | null {
  return deps.providerRegistry.get(providerId)?.serverBridge ?? null;
}

export function isServerPlacedProvider(
  deps: Pick<AppDeps, "providerRegistry">,
  providerId: string,
): boolean {
  return deps.providerRegistry.get(providerId)?.placement === "server";
}

export function isServerPlacedProviderSteerable(
  deps: Pick<AppDeps, "providerRegistry">,
  providerId: string,
): boolean {
  return serverBridgeForProvider(deps, providerId)?.steerable === true;
}

function requireServerBridge(
  deps: Pick<AppDeps, "providerRegistry">,
  providerId: string,
): ServerBridgeRuntime {
  const bridge = serverBridgeForProvider(deps, providerId);
  if (bridge === null) {
    throw new ApiError(
      409,
      "invalid_request",
      `Provider "${providerId}" has no server bridge running`,
    );
  }
  return bridge;
}

function refusedAnswer(
  deps: ServerPlacedDeps,
  error: unknown,
  args: SubmitServerPlacedTurnArgs,
): TurnRequestAnswer {
  const expectedTurnId = args.steer?.expectedTurnId ?? null;
  return {
    kind: "refused",
    code: "provider_request_failed",
    commandType: args.kind === "thread-start" ? "thread.start" : "turn.submit",
    expectedTurnCompleted:
      expectedTurnId !== null &&
      hasStoredTurnCompleted(deps.db, {
        threadId: args.thread.id,
        turnId: expectedTurnId,
      }),
    message: error instanceof Error ? error.message : String(error),
    scopeTurnId: expectedTurnId,
  };
}

const submissionsInOrder = new WeakMap<
  ServerBridgeRuntime,
  Map<string, Promise<void>>
>();

function submissionsOf(
  bridge: ServerBridgeRuntime,
): Map<string, Promise<void>> {
  const ofBridge = submissionsInOrder.get(bridge) ?? new Map();
  submissionsInOrder.set(bridge, ofBridge);
  return ofBridge;
}

function holdSubmissionsUntil(
  bridge: ServerBridgeRuntime,
  threadId: string,
  work: Promise<unknown>,
): void {
  const ofBridge = submissionsOf(bridge);
  const settled = Promise.allSettled([ofBridge.get(threadId), work]).then(
    () => undefined,
  );
  ofBridge.set(threadId, settled);
  void settled.then(() => {
    if (ofBridge.get(threadId) === settled) {
      ofBridge.delete(threadId);
    }
  });
}

function submitServerPlacedTurnInOrder(
  deps: ServerPlacedDeps,
  args: SubmitServerPlacedTurnArgs,
): Promise<void> {
  const threadId = args.thread.id;
  const earlier = submissionsOf(args.bridge).get(threadId) ?? Promise.resolve();
  const submitted = earlier.then(() => submitServerPlacedTurn(deps, args));
  holdSubmissionsUntil(args.bridge, threadId, submitted);
  return submitted;
}

async function submitServerPlacedTurn(
  deps: ServerPlacedDeps,
  args: SubmitServerPlacedTurnArgs,
): Promise<void> {
  const { thread } = args;
  const submittedAt = Date.now();
  let answer: TurnRequestAnswer;
  try {
    const config = await resolveServerPlacedRuntimeConfig(deps, {
      model: args.execution.model,
      thread,
    });
    const turn = {
      clientRequestId: args.requestId,
      dynamicTools: config.dynamicTools,
      dynamicToolNamespaces: config.dynamicToolNamespaces,
      input: args.input,
      instructionMode: config.instructionMode,
      instructions: config.instructions,
      options: buildServerPlacedExecutionOptions(deps, {
        execution: args.execution,
        input: args.input,
        permissionEscalation: resolvePermissionEscalation({
          initiator: args.initiator,
        }),
        thread,
      }),
      threadId: thread.id,
    };
    const result =
      args.steer === null
        ? await args.bridge.submitTurn({
            ...turn,
            providerThreadId: args.providerThreadId,
            providerThreadPrompted: args.providerThreadId !== null,
          })
        : null;
    if (args.steer !== null) {
      await args.bridge.steerTurn({
        ...turn,
        expectedTurnId: args.steer.expectedTurnId,
      });
    }
    await args.bridge.whenEventsStored();
    answer = {
      kind: "accepted",
      threadStart:
        result !== null && args.kind === "thread-start"
          ? {
              emptyFork: false,
              executionId: args.requestId,
              providerThreadId: result.providerThreadId,
              stale:
                hasStoredThreadInterruptedSince(deps.db, {
                  createdAt: submittedAt,
                  threadId: thread.id,
                }) ||
                hasStoredProviderTurnCompletedSince(deps.db, {
                  createdAt: submittedAt,
                  providerThreadId: result.providerThreadId,
                  threadId: thread.id,
                }),
            }
          : null,
    };
  } catch (error) {
    deps.logger.warn(
      { err: error, providerId: thread.providerId, threadId: thread.id },
      "Server-placed provider refused a turn",
    );
    answer = refusedAnswer(deps, error, args);
  }
  await runThreadLifecycle(deps, thread.id, {
    type: "request.answered",
    requestId: args.requestId,
    answer,
  });
}

export function checkExternalSessionSend(
  deps: ServerPlacedDeps,
  thread: Thread,
  input: PromptInput[],
  senderUserId: string | null,
  providerThreadId?: string | null,
) {
  const hooks = serverBridgeForProvider(
    deps,
    thread.providerId,
  )?.externalSessions;
  if (!hooks) return;
  requirePersonalSession(deps, senderUserId ?? undefined);
  const target =
    providerThreadId ?? requireDispatchableProviderThreadId(deps, thread.id);
  if (target === null)
    throw new ApiError(409, "invalid_request", "Missing external session");
  try {
    hooks.checkSend({ threadId: thread.id, providerThreadId: target, input });
  } catch (error) {
    throw new ApiError(
      409,
      "invalid_request",
      error instanceof Error ? error.message : "External session unavailable",
    );
  }
}

export function sendServerPlacedThreadMessage(
  deps: ServerPlacedDeps,
  args: SendServerPlacedThreadMessageArgs,
): number {
  const { thread } = args;
  const bridge = requireServerBridge(deps, thread.providerId);
  if (bridge.externalSessions && args.replacementProviderThreadId !== undefined)
    throw new ApiError(
      409,
      "invalid_request",
      "Cannot replace an external session",
    );
  const providerThreadId =
    args.replacementProviderThreadId ??
    requireDispatchableProviderThreadId(deps, thread.id);
  if (bridge.externalSessions)
    checkExternalSessionSend(
      deps,
      thread,
      args.input,
      args.senderUserId,
      providerThreadId,
    );
  const opening = providerThreadId === null || thread.status === "pending";
  const steer = opening ? null : args.steer;
  const kind = opening ? "thread-start" : steer === null ? "new-turn" : "steer";
  const requestId = createClientTurnRequestId();
  const queued = appendAndQueueSendThreadMessageInTransaction({
    ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
    beforeAppendInTransaction: args.beforeAppendInTransaction,
    db: deps.db,
    environmentId: null,
    execution: args.execution,
    initiator: args.author.initiator,
    input: args.input,
    inputGroups: args.inputGroups,
    originPluginId: args.originPluginId,
    senderUserId: args.senderUserId,
    queueInTransaction: ({ tx }) => {
      if (args.replacementProviderThreadId !== undefined) {
        appendThreadEventInTransaction(tx, {
          threadId: thread.id,
          environmentId: null,
          providerThreadId: args.replacementProviderThreadId,
          type: "thread/identity",
          scope: threadScope(),
          data: { providerThreadId: args.replacementProviderThreadId },
        });
      }
      const lifecycleDeps = { db: tx, hub: deps.hub, logger: deps.logger };
      if (thread.status === "pending") {
        const prepared = runThreadLifecycleInTransaction(
          lifecycleDeps,
          thread.id,
          { type: "provisioning.started" },
        );
        if (prepared.refusal !== null) {
          throw new ApiError(
            409,
            "invalid_request",
            `Thread ${thread.id} cannot start (${prepared.refusal})`,
          );
        }
      }
      return {
        lifecycle: recordSentTurnRequestInTransaction(lifecycleDeps, {
          hostId: SERVER_PLACEMENT_HOST_ID,
          kind,
          requestId,
          threadId: thread.id,
        }),
      };
    },
    requestId,
    senderThreadId: args.author.senderThreadId,
    systemNotice: args.systemNotice ?? undefined,
    target:
      steer === null
        ? { kind: opening ? "thread-start" : "new-turn" }
        : { kind: steer.mode, expectedTurnId: steer.expectedTurnId },
    thread,
  });
  deps.hub.notifyThread(
    thread.id,
    queued.request.notificationChanges,
    queued.request.notificationMetadata,
  );
  finishThreadLifecycleInBackground(deps, {
    ...queued.lifecycle,
    statusChanged:
      queued.lifecycle.statusChanged || thread.status === "pending",
  });
  void submitServerPlacedTurnInOrder(deps, {
    bridge,
    execution: args.execution,
    initiator: args.author.initiator,
    input: args.input,
    kind,
    providerThreadId,
    requestId,
    steer,
    thread,
  }).catch((error: unknown) => {
    deps.logger.error(
      { err: error, threadId: thread.id },
      "Server-placed turn submission could not be settled",
    );
  });
  return queued.request.sequence;
}

export async function forkServerPlacedSession(
  deps: ServerPlacedDeps,
  args: {
    copyHistory: (() => Promise<void>) | null;
    descriptor: ThreadForkDescriptor;
    sourceThreadId: string;
    thread: Thread;
  },
): Promise<void> {
  const { thread } = args;
  const { threadFork } = requireServerBridge(deps, thread.providerId);
  const { sourceProviderCheckpointId, sourceProviderThreadId } =
    args.descriptor;
  let providerThreadId: string | undefined;
  try {
    providerThreadId = (
      await threadFork?.({
        threadId: thread.id,
        sourceThreadId: args.sourceThreadId,
        sourceProviderThreadId,
        ...(sourceProviderCheckpointId === undefined
          ? {}
          : { providerCheckpointId: sourceProviderCheckpointId }),
      })
    )?.providerThreadId;
  } catch (error) {
    throw new ApiError(
      400,
      "fork_source_session_unavailable",
      `Cannot fork: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (providerThreadId === undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      `Provider "${thread.providerId}" does not support thread forks`,
    );
  }
  await args.copyHistory?.();
  appendThreadEvent(deps, {
    threadId: thread.id,
    environmentId: null,
    providerThreadId,
    type: "thread/identity",
    scope: threadScope(),
    data: { providerThreadId },
  });
}

export function recordIdleServerPlacedFork(
  deps: ServerPlacedDeps,
  args: {
    execution: ResolvedThreadExecutionOptions;
    input: PromptInput[];
    originPluginId: string | null;
    senderUserId: string | null;
    sourceThreadId: string;
    thread: Thread;
  },
): void {
  const { thread } = args;
  const seeded = args.input.length > 0;
  const recorded = appendAndQueueSendThreadMessageInTransaction({
    db: deps.db,
    environmentId: null,
    execution: args.execution,
    initiator: seeded ? "agent" : "user",
    input: args.input,
    opening: true,
    originPluginId: args.originPluginId,
    queueInTransaction: ({ tx }) => {
      const lifecycleDeps = { db: tx, hub: deps.hub, logger: deps.logger };
      runThreadLifecycleInTransaction(lifecycleDeps, thread.id, {
        type: "provisioning.started",
      });
      const lifecycle = runThreadLifecycleInTransaction(
        lifecycleDeps,
        thread.id,
        { type: "provisioning.seeded" },
      );
      if (lifecycle.refusal !== null) {
        throw new ApiError(
          409,
          "invalid_request",
          `Thread ${thread.id} cannot start (${lifecycle.refusal})`,
        );
      }
      return { lifecycle };
    },
    requestId: createClientTurnRequestId(),
    senderThreadId: seeded ? args.sourceThreadId : null,
    senderUserId: args.senderUserId,
    systemNotice: undefined,
    target: { kind: "thread-start" },
    thread,
  });
  deps.hub.notifyThread(
    thread.id,
    recorded.request.notificationChanges,
    recorded.request.notificationMetadata,
  );
  finishThreadLifecycleInBackground(deps, {
    ...recorded.lifecycle,
    statusChanged: true,
  });
}

export async function stopServerPlacedThread(
  deps: ServerPlacedDeps,
  thread: Pick<Thread, "id" | "providerId">,
): Promise<void> {
  const bridge = serverBridgeForProvider(deps, thread.providerId);
  let providerCheckpointId: string | null = null;
  let stopped = bridge !== null;
  if (bridge !== null) {
    try {
      const stopping = bridge.stopThread({ threadId: thread.id });
      holdSubmissionsUntil(bridge, thread.id, stopping);
      ({ providerCheckpointId } = await stopping);
    } catch (error) {
      stopped = false;
      deps.logger.warn(
        { err: error, providerId: thread.providerId, threadId: thread.id },
        "Server-placed provider failed to stop a thread",
      );
    }
  }
  await runThreadLifecycle(deps, thread.id, {
    type: "stop.answered",
    answer: stopped
      ? { kind: "stopped", providerCheckpointId }
      : { kind: "gone" },
    now: Date.now(),
  });
}

export async function recoverServerPlacedThreads(
  deps: ServerPlacedDeps,
  providerId: string,
): Promise<void> {
  const bridge = serverBridgeForProvider(deps, providerId);
  const requested = new Set(
    listThreadIdsWithTurnRequestsForHost(deps.db, {
      hostId: SERVER_PLACEMENT_HOST_ID,
    }),
  );
  const threadIds = [
    ...new Set([
      ...listNonDeletedThreadIdsForProviderInStatuses(deps.db, {
        providerId,
        statuses: ["active", "starting", "stopping"],
      }),
      ...[...requested].filter(
        (threadId) => getThread(deps.db, threadId)?.providerId === providerId,
      ),
    ]),
  ].filter((threadId) => bridge?.hasSession(threadId) !== true);
  const inFlight =
    bridge === null
      ? new Set<string>()
      : await bridge.recoverThreads(threadIds);
  for (const threadId of threadIds) {
    if (!inFlight.has(threadId)) {
      await runThreadLifecycle(deps, threadId, { type: "server-work.lost" });
      continue;
    }
    const thread = getThread(deps.db, threadId);
    if (thread?.status === "stopping") {
      await stopServerPlacedThread(deps, thread);
    }
  }
}
