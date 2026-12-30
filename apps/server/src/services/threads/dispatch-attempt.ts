import { threadWritesHeard } from "../plugins/plugin-thread-writes.js";
import {
  requestQueuedMachineReadiness,
  requestQueuedMessageDispatch,
} from "./queued-message-dispatch.js";
import {
  cancelPreparingMachinePause,
  isMachineWaitingForExecution,
} from "../machines/lifecycle.js";
import {
  deleteClaimedQueuedThreadMessageBatchInTransaction,
  getEnvironment,
  getAppSettings,
  hasLiveQueuedRetry,
  hasOtherClaimedCoalescedQueuedThreadMessage,
  hasPendingCoalescedTurnRequest,
  isAppUpdateSendHoldSet,
  type EnvironmentRow,
  getThread,
  isThreadCopyingForkHistory,
  isThreadQueueAutoSendPaused,
  listRunningThreads,
  type ClaimedQueuedThreadMessageRow,
  type DbQueryConnection,
  type RunningThreadRow,
  type ThreadTurnRequestMessage,
  FORK_HISTORY_COPY_MARK,
} from "@bb/db";
import {
  createStandaloneBuiltinCompactCommandInput,
  isStandaloneBuiltinCompactCommand,
  promptInputSchema,
  type PromptInput,
  type QueuedMessagePayload,
  type QueuedMessageDeliveryMode,
  type QueuedMessageSystemNotice,
  type QueuedMessageWaitingOn,
  type ResolvedThreadExecutionOptions,
  startedOnBehalfOfSchema,
  type StartedOnBehalfOf,
  type Thread,
  type ThreadCreateOrigin,
  type ThreadQueuedMessage,
} from "@bb/domain";
import type { SendMessageRequest } from "@bb/server-contract";
import type {
  MessageDispatchHookContext,
  PluginDispatchEnvironmentIntent,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { requirePublicProject } from "../lib/entity-lookup.js";
import {
  goneThreadEnvironmentDetails,
  throwThreadNotWritable,
} from "../lib/lifecycle-api-errors.js";
import { resolvePromptAttachmentReferences } from "../projects/attachments.js";
import {
  dispatchEnvironmentAndHost,
  dispatchExecutionSources,
  dispatchWaitReasonForPass,
  hasMessageDispatchHooks,
  noteDispatchRequeued,
  runMessageDispatchHookPass,
  type DispatchAttemptKind,
} from "./dispatch-hooks.js";
import {
  createQueuedMessageAutoSendPausedError,
  createQueuedMessageClaimLostError,
  recordQueuedMessageWait,
  settleQueueRowDispatched,
  type QueuedDispatchMessage,
} from "./queue-waits.js";
import { runThreadLifecycleInTransaction } from "./lifecycle/run.js";
import {
  isServerPlacedProvider,
  isServerPlacedProviderSteerable,
  sendServerPlacedThreadMessage,
} from "./server-placed-thread.js";
import { buildExecutionOptions } from "./thread-commands.js";
import {
  getActiveTurnId,
  isActiveTurnMainRunIdle,
  isManualCompactionActive,
} from "./thread-events.js";
import { requireThreadCommandEnvironment } from "./thread-command-environment.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";
import {
  requestThreadProvision,
  scheduleThreadProvisioningAdvance,
} from "./thread-provisioning.js";
import {
  threadForkDescriptorSchema,
  threadProvisionEnvironmentIntentSchema,
} from "./thread-startup-store.js";
import {
  readThreadProvisionContext,
  readThreadStartupContextOfKind,
} from "./thread-startup-store.js";
import {
  buildThreadStatusChangeMetadata,
  toThreadResponseFromThread,
} from "./thread-runtime-display.js";
import { addSenderName } from "./sender-name.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import { isPreStartThreadStatus } from "./thread-status.js";
import { queueInputForStartingTurn } from "./thread-turn-starting.js";
import {
  appendPluginMentionContext,
  ensureThreadIsWritable,
  formatAgentThreadInput,
  messageSender,
  resolveMessageSenderThreadId,
  sendThreadMessage,
  type SendThreadMessageTransactionPreflight,
} from "./thread-send.js";
import {
  resolveDispatchAuthor,
  type DispatchAuthor,
} from "./dispatch-author.js";
import type { TurnRequestRetryMarker } from "./thread-events.js";
import { restoreInterruptedThreadStartupRequest } from "./thread-provisioning.js";
import {
  prependDeferredFirstTurnContext,
  requireDeferredFirstTurnContextCurrent,
  resolveDeferredFirstTurnContext,
} from "./deferred-first-turn-context.js";
import { markTurnTraceSpan } from "../system/turn-trace.js";

export const pendingThreadStartContextSchema = z.object({
  environmentIntent: threadProvisionEnvironmentIntentSchema,
  fork: threadForkDescriptorSchema.nullable(),
  historyCopy: z.literal(FORK_HISTORY_COPY_MARK).optional(),
  /** Provider-facing input when it differs from the persisted start seed. */
  providerInput: z.array(promptInputSchema).optional(),
  startedOnBehalfOf: startedOnBehalfOfSchema.nullable(),
  titleProvided: z.boolean(),
});
export type PendingThreadStartContext = z.infer<
  typeof pendingThreadStartContextSchema
>;

export function readPendingThreadStartContext(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
): PendingThreadStartContext | null {
  return readThreadStartupContextOfKind(
    deps.db,
    threadId,
    "pending",
    pendingThreadStartContextSchema,
  );
}

export function hostIdForEnvironmentIntent(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  intent: PendingThreadStartContext["environmentIntent"],
): string | null {
  if (intent.type === "reuse") {
    return getEnvironment(deps.db, intent.environmentId)?.hostId ?? null;
  }
  return intent.machine.type === "existing" ? intent.machine.hostId : null;
}

function toPluginEnvironmentIntent(
  intent: PendingThreadStartContext["environmentIntent"],
): PluginDispatchEnvironmentIntent {
  switch (intent.type) {
    case "reuse":
      return { kind: "environment", environmentId: intent.environmentId };
    case "provider":
      return {
        kind: "provider",
        environmentProviderId: intent.environmentProviderId,
        machine: intent.machine,
        inputs: intent.inputs,
      };
  }
}

function intendedThreadIntent(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
): PendingThreadStartContext["environmentIntent"] | null {
  return (
    readThreadProvisionContext(deps.db, threadId)?.request.environmentIntent ??
    readPendingThreadStartContext(deps, threadId)?.environmentIntent ??
    null
  );
}

export function intendedThreadEnvironmentIntent(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  thread: Pick<Thread, "id" | "environmentId">,
): PluginDispatchEnvironmentIntent | null {
  if (thread.environmentId !== null) {
    return { kind: "environment", environmentId: thread.environmentId };
  }
  const intent = intendedThreadIntent(deps, thread.id);
  return intent === null ? null : toPluginEnvironmentIntent(intent);
}

/**
 * The machine a not-yet-attached thread was admitted toward.
 *
 * Before provisioning attaches an environment, the thread's host exists only
 * in its start intent — in the pending context creation wrote, then in the
 * in-memory provisioning context once admission consumed it. Resolving it
 * here is what lets a per-host admission policy count a cold start against
 * the pool it is about to occupy instead of against no pool at all.
 */
export function intendedThreadHostId(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
): string | null {
  const intent = intendedThreadIntent(deps, threadId);
  return intent === null ? null : hostIdForEnvironmentIntent(deps, intent);
}

export function threadTargetHostId(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  thread: Pick<Thread, "id" | "environmentId">,
): string | null {
  return thread.environmentId !== null
    ? (getEnvironment(deps.db, thread.environmentId)?.hostId ?? null)
    : intendedThreadHostId(deps, thread.id);
}

/**
 * `listRunningThreads` with the intent-derived host filled in for rows whose
 * environment is not attached yet, so one starting cold thread and one active
 * warm one count against the same machine's pool the same way.
 */
export function listRunningThreadsWithIntendedHosts(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
): RunningThreadRow[] {
  return listRunningThreads(deps.db).map((row) =>
    row.hostId !== null
      ? row
      : { ...row, hostId: intendedThreadHostId(deps, row.id) },
  );
}

/**
 * How this attempt reached the checkpoint.
 *
 * `inline` is somebody sending right now; `drain` is a re-attempt of rows a
 * drain already claimed. The two run the SAME checkpoint — that is the whole
 * point — and differ only in what queueing does (create a row vs. hand the
 * claimed one back) and in whether a failure has a caller to report to.
 */
export type DispatchAttemptSource =
  | { kind: "inline" }
  | {
      kind: "drain";
      claimed: ClaimedQueuedThreadMessageRow[];
      respectManualStopPause: boolean;
      /**
       * Send-now. Bypasses every plugin wait AND the row's own `sendAt`; core
       * waits are NOT overridable, because they guard invariants rather than
       * express a policy — a message cannot join a turn that is not running,
       * and cannot interrupt an interaction the user has not answered.
       */
      sendNow: boolean;
    }
  | {
      kind: "operation";
      environment: EnvironmentRow;
      beforeAppendInTransaction?: SendThreadMessageTransactionPreflight;
      historyReplacement?: {
        forkSourceProviderThreadId: string | null;
        onCommandSettled?: () => void | Promise<void>;
      };
    };

export interface DispatchAttemptArgs {
  thread: Thread;
  payload: SendMessageRequest & { inputGroups?: PromptInput[][] };
  source: DispatchAttemptSource;
  /**
   * The start context creation just wrote, on the attempt that is creating the
   * thread. Absent on a drain re-attempt, which reads it back off the thread.
   */
  startContext?: PendingThreadStartContext;
  /** What the queued row would carry; `retry` for a re-submitted failed turn. */
  queuePayload: QueuedMessagePayload;
  pluginSubmission: MessageDispatchHookContext["experimental_submission"];
  systemNotice: QueuedMessageSystemNotice | null;
  /** Retry provenance, when this attempt re-submits a failed turn. */
  retryOf?: TurnRequestRetryMarker;
  origin: ThreadCreateOrigin | null;
  originPluginId: string | null;
  senderUserId: string | null;
  startedOnBehalfOf: StartedOnBehalfOf | null;
  /** Execution defaults resolved by creation, which the thread row lacks. */
  executionDefaults?: Parameters<typeof buildExecutionOptions>[2];
  trigger: "auto-dispatch" | "user";
}

export type DispatchAttemptOutcome =
  | { kind: "dispatched"; messageSequence: number | null }
  | { kind: "queued"; entry: ThreadQueuedMessage };

/**
 * Whether this attempt starts a turn or joins one that is already running.
 *
 * Read off the thread's live status and the message's own delivery mode, which
 * is exactly what makes "steers are hooked uniformly" implementable: the same
 * message is a `join-turn` attempt against a running thread and a `start-turn`
 * attempt against an idle one, and it is the drain firing at the right moment
 * — not a separate code path — that decides which.
 */
export function resolveDispatchAttemptKind(
  thread: Thread,
  mode: SendMessageRequest["mode"],
): DispatchAttemptKind {
  if (thread.status !== "active") return "start-turn";
  return mode === "steer" ||
    mode === "steer-if-active" ||
    mode === "steer-if-supported" ||
    mode === "auto"
    ? "join-turn"
    : "start-turn";
}

/**
 * THE dispatch checkpoint.
 *
 * Every message on its way to a provider passes through here exactly once per
 * attempt, whether it was just sent, was queued and became eligible again, or
 * is a retry of a turn that failed. Two named exceptions skip the plugin pass
 * by design: a user's Send-now (an explicit override of policy waits), and the
 * conversation operations — compaction, an edit's re-send — that never come
 * through here at all. The shape is the plan's three steps:
 *
 * 1. **Plugin policy.** One hook pass decides whether the submission may
 *    proceed before operational state can defer it.
 * 2. **Core waits.** Scheduling, thread, workspace, host, and interaction
 *    state queue an admitted message until it can physically run.
 * 3. **Dispatch.** A cleared first attempt moves a `pending` thread to
 *    `starting` and rides the cold-start command; every other cleared attempt
 *    sends or steers exactly as it does today.
 *
 * When nothing blocks it, no queued row is ever created and the path is the
 * one that existed before the queue did.
 */
export function attemptDispatch(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: DispatchAttemptArgs,
): Promise<DispatchAttemptOutcome> {
  return runDispatchAttempt(deps, args, {
    deliveryMode: deliveryModeForSendMode(args.payload.mode),
    reattempted: false,
  });
}

function deliveryModeForSendMode(
  mode: SendMessageRequest["mode"],
): QueuedMessageDeliveryMode {
  if (mode === "queue-if-active" || mode === "start") return "queue";
  return mode === "steer-if-supported" ? "steer-if-supported" : "steer";
}

async function runOperationDispatch(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: DispatchAttemptArgs,
  source: Extract<DispatchAttemptSource, { kind: "operation" }>,
): Promise<DispatchAttemptOutcome> {
  const messageSequence = await sendThreadMessage(deps, {
    environment: source.environment,
    originPluginId: args.originPluginId,
    payload: args.payload,
    senderUserId: args.senderUserId,
    thread: args.thread,
    trigger: args.trigger,
    ...(source.beforeAppendInTransaction !== undefined
      ? { beforeAppendInTransaction: source.beforeAppendInTransaction }
      : {}),
    ...(source.historyReplacement !== undefined
      ? { historyReplacement: source.historyReplacement }
      : {}),
  });
  return { kind: "dispatched", messageSequence };
}

interface DispatchAttemptRun {
  deliveryMode: QueuedMessageDeliveryMode;
  reattempted: boolean;
}

async function runDispatchAttempt(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: DispatchAttemptArgs,
  run: DispatchAttemptRun,
): Promise<DispatchAttemptOutcome> {
  const { thread } = args;
  let { payload } = args;
  if (args.source.kind === "operation") {
    return runOperationDispatch(deps, args, args.source);
  }
  // A stopping thread is writable HERE and nowhere upstream: the checkpoint
  // below turns it into a core wait, which is a truthful "not yet" the row can
  // recover from, rather than the 409 that used to make a stop a dead end for
  // everything the user lined up behind it.
  ensureThreadIsWritable(thread, true);
  if (
    thread.status === "pending" &&
    isThreadCopyingForkHistory(deps.db, thread.id)
  ) {
    throw new ApiError(
      409,
      "fork_history_copying",
      "This fork is still copying its history; send the message again once it finishes",
    );
  }
  assertThreadHostAcceptsWork(deps.db, thread);
  await deps.providerRegistry.whenProviderRegistered(thread.providerId);
  await threadWritesHeard(deps.db);
  if (
    args.source.kind !== "drain" &&
    thread.environmentId === null &&
    deps.providerRegistry.get(thread.providerId) === null
  ) {
    throw new ApiError(
      409,
      "invalid_request",
      `This thread's provider "${thread.providerId}" is not running on this bb server, so the thread can be read but not continued. The plugin that provides it is off, not installed, or behind an experiment that is off.`,
    );
  }
  if (
    payload.mode === "queue-if-active" &&
    isActiveTurnMainRunIdle(deps, thread)
  ) {
    payload = {
      ...payload,
      mode: args.source.kind === "drain" ? "auto" : "steer-if-active",
    };
    args = { ...args, payload };
  }
  if (args.trigger === "user" && args.source.kind === "inline") {
    // Reject what can never deliver while the sender is still listening; a
    // drain has nobody to tell, and its rows were validated when they were queued.
    const input = await resolvePromptAttachmentReferences({
      db: deps.db,
      dataDir: deps.config.dataDir,
      input: payload.input,
      projectId: thread.projectId,
      hostId: threadTargetHostId(deps, thread),
    });
    payload = { ...payload, input };
    args = { ...args, payload };
  }
  const senderThreadId = resolveMessageSenderThreadId(deps, {
    ...(payload.senderThreadId !== undefined
      ? { senderThreadId: payload.senderThreadId }
      : {}),
    targetThread: thread,
  });

  const systemNotice = args.systemNotice;
  const interruptedStartupRequest =
    systemNotice === null &&
    (thread.status === "error" || thread.status === "idle") &&
    thread.environmentId === null
      ? await restoreInterruptedThreadStartupRequest(deps, thread.id)
      : null;
  const firstDispatch =
    systemNotice === null &&
    (thread.status === "pending" || interruptedStartupRequest !== null);
  const retryStartContext: PendingThreadStartContext | null =
    interruptedStartupRequest === null
      ? null
      : {
          environmentIntent: interruptedStartupRequest.environmentIntent,
          fork: interruptedStartupRequest.fork,
          startedOnBehalfOf: args.startedOnBehalfOf,
          titleProvided: interruptedStartupRequest.titleProvided,
        };
  const author = resolveDispatchAuthor({
    retrying: args.retryOf !== undefined,
    systemNotice: systemNotice !== null,
    senderThreadId,
    startedOnBehalfOf: args.startedOnBehalfOf,
  });
  const claimed = args.source.kind === "drain" ? args.source.claimed : null;
  const sendNow = args.source.kind === "drain" && args.source.sendNow;
  const respectManualStopPause =
    args.source.kind === "drain" && args.source.respectManualStopPause;
  const attempt = resolveDispatchAttemptKind(thread, payload.mode);
  const serverPlaced = isServerPlacedProvider(deps, thread.providerId);
  const heldUntilTurnEnds =
    serverPlaced && !isServerPlacedProviderSteerable(deps, thread.providerId);

  const execution = await buildExecutionOptions(
    deps,
    payload,
    args.executionDefaults ?? { threadId: thread.id },
  );
  const executionInputSources =
    claimed?.[0]?.executionInputSources ?? payload.executionInputSources ?? {};
  const { compactFirst: _compactFirst, ...messagePayload } = payload;
  const resolvedPayload = resolveExecutionIntoPayload(
    messagePayload,
    execution,
  );
  const queuedMessage: QueuedDispatchMessage = {
    input: payload.input,
    execution,
    senderThreadId,
    origin: args.origin,
    originPluginId: args.originPluginId,
    senderUserId: args.senderUserId,
    requestedBy: args.startedOnBehalfOf,
    payload: args.queuePayload,
    systemNotice,
    deliveryMode: run.deliveryMode,
    executionInputSources,
    compactFirst: payload.compactFirst === true,
  };

  const retriesGoFirst = getAppSettings(deps.db).resumeThreadsAfterRestart;
  const waitOn = (
    waitingOn: QueuedMessageWaitingOn,
    recheckAt: number | null = null,
  ): DispatchAttemptOutcome => {
    const entry = recordQueuedMessageWait(deps, {
      thread,
      message: {
        ...queuedMessage,
        compactFirst: payload.compactFirst === true,
      },
      placement:
        retriesGoFirst && args.queuePayload.kind === "retry" ? "front" : "back",
      waitingOn,
      sendAt:
        waitingOn.kind === "time"
          ? (payload.sendAt ?? null)
          : futureSendAt(payload.sendAt, sendNow),
      recheckAt,
      claimed,
      preserveSchedule: !sendNow,
    });
    if (entry === null) {
      // The row vanished under a re-queue (the user deleted it). Nothing is
      // waiting and nothing dispatched; report it as dispatched-away so the
      // drain stops rather than looping on a row that no longer exists.
      return { kind: "dispatched", messageSequence: null };
    }
    return { kind: "queued", entry };
  };

  // --- 1. plugin policy ---------------------------------------------------

  const admitted: { value: PendingThreadAdmission | null } = {
    value: null,
  };
  const continued: {
    outcome: DispatchAttemptOutcome | null;
    reattemptThread: Thread | null;
  } = {
    outcome: null,
    reattemptThread: null,
  };

  const continueThroughCoreWaits = async (): Promise<void> => {
    const sendAt = payload.sendAt ?? null;
    if (!sendNow && sendAt !== null && sendAt > Date.now()) {
      continued.outcome = waitOn({ kind: "time" });
      return;
    }

    if (isAppUpdateSendHoldSet(deps.db)) {
      continued.outcome = waitOn({ kind: "app-update" });
      return;
    }

    if (
      claimed !== null &&
      !sendNow &&
      args.queuePayload.kind !== "retry" &&
      retriesGoFirst &&
      hasLiveQueuedRetry(deps.db, thread.id)
    ) {
      continued.outcome = waitOn({ kind: "thread-busy" });
      return;
    }

    if (thread.status === "stopping") {
      continued.outcome = waitOn({ kind: "stopping" });
      return;
    }

    const currentThread = getThread(deps.db, thread.id);
    if (currentThread === null) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    if (
      currentThread.status !== thread.status ||
      currentThread.environmentId !== thread.environmentId ||
      currentThread.archivedAt !== thread.archivedAt ||
      currentThread.deletedAt !== thread.deletedAt
    ) {
      continued.reattemptThread = currentThread;
      return;
    }

    if (
      systemNotice !== null &&
      thread.environmentId === null &&
      !serverPlaced
    ) {
      continued.outcome = waitOn({ kind: "provisioning" });
      return;
    }

    if (thread.status === "active" && payload.mode === "start") {
      throwThreadNotWritable(
        thread,
        "already_active",
        "Thread is already active",
      );
    }

    const { environment: dispatchEnvironment, host: dispatchHost } =
      dispatchEnvironmentAndHost(deps, thread.environmentId);
    if (
      dispatchHost !== null &&
      isMachineWaitingForExecution(deps, dispatchHost.id)
    ) {
      cancelPreparingMachinePause(deps, dispatchHost.id);
      continued.outcome = waitOn({
        kind: "host-offline",
        hostName: dispatchHost.name,
      });
      requestQueuedMachineReadiness(deps, dispatchHost.id);
      return;
    }

    if (
      thread.status === "active" &&
      (heldUntilTurnEnds ||
        attempt === "start-turn" ||
        (run.deliveryMode === "queue" &&
          !isActiveTurnMainRunIdle(deps, currentThread)))
    ) {
      continued.outcome = waitOn({ kind: "thread-busy" });
      return;
    }

    if (
      dispatchEnvironment !== null &&
      goneThreadEnvironmentDetails(dispatchEnvironment) === null &&
      dispatchHost !== null &&
      !deps.hub.hasDaemonForHost(dispatchHost.id)
    ) {
      continued.outcome = waitOn({
        kind: "host-offline",
        hostName: dispatchHost.name,
      });
      return;
    }

    if (payload.mode !== "start" && isManualCompactionActive(deps, thread)) {
      continued.outcome = waitOn({ kind: "thread-busy" });
      return;
    }
    if (
      currentThread.status === "active" &&
      resolveDispatchAttemptKind(currentThread, payload.mode) === "join-turn" &&
      getActiveTurnId(deps, thread.id) === null
    ) {
      const outcome = queueInputForStartingTurn(deps, {
        claimed,
        preserveSchedule: !sendNow,
        input: queuedMessage,
        threadId: thread.id,
      });
      if (outcome.kind === "queued" || outcome.kind === "dispatched") {
        continued.outcome = outcome;
        return;
      }
      if (outcome.kind === "retry") {
        continued.reattemptThread = outcome.thread;
        return;
      }
    }
    if (!firstDispatch && isPreStartThreadStatus(thread.status)) {
      continued.outcome = waitOn({ kind: "provisioning" });
      return;
    }
    if (
      payload.mode !== "start" &&
      deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(thread.id)
    ) {
      continued.outcome = waitOn({ kind: "interaction" });
      return;
    }

    if (
      !sendNow &&
      thread.status === "active" &&
      attempt === "join-turn" &&
      claimed !== null &&
      hasWaitingCoalescedSteer(deps.db, { claimed, threadId: thread.id })
    ) {
      continued.outcome = waitOn({ kind: "thread-busy" });
      return;
    }

    if (payload.compactFirst === true) {
      await compactThreadContext(deps, thread, args.senderUserId);
      const { compactFirst: _compacted, ...request } = payload;
      payload = request;
      args = { ...args, payload };
      continued.outcome = waitOn({ kind: "thread-busy" });
      requestQueuedMessageDispatch(deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });
      return;
    }

    if (firstDispatch && !serverPlaced) {
      admitted.value = await admitPendingThread(deps, {
        author,
        claimed,
        originPluginId: args.originPluginId,
        payload:
          senderThreadId === null
            ? resolvedPayload
            : {
                ...resolvedPayload,
                input: formatAgentThreadInput({
                  input: resolvedPayload.input,
                  senderThreadId,
                }),
              },
        respectManualStopPause,
        retryOf: args.retryOf,
        senderUserId: args.senderUserId,
        startContext: args.startContext ?? retryStartContext,
        thread,
      });
      if (admitted.value === null) {
        const current = getThread(deps.db, thread.id);
        continued.reattemptThread = current;
      }
    }
  };

  if (!sendNow && hasMessageDispatchHooks()) {
    const outcome = await runMessageDispatchHookPass(deps, {
      thread,
      threadResponse: toThreadResponseFromThread(deps, { thread }),
      project: requirePublicProject(deps.db, thread.projectId),
      environmentId: thread.environmentId,
      intendedHostId:
        thread.environmentId !== null
          ? null
          : intendedThreadHostId(deps, thread.id),
      environmentIntent: intendedThreadEnvironmentIntent(deps, thread),
      input: payload.input,
      requestedExecution: {
        providerId: thread.providerId,
        model: execution.model,
        reasoningLevel: execution.reasoningLevel,
        serviceTier: execution.serviceTier,
        permissionMode: execution.permissionMode,
      },
      executionSources: dispatchExecutionSources(executionInputSources),
      attempt,
      initiator: author.initiator,
      senderThreadId: author.senderThreadId,
      origin: args.origin,
      originPluginId: args.originPluginId,
      startedOnBehalfOf: args.startedOnBehalfOf,
      parentThreadId: thread.parentThreadId,
      queuedMessages: claimed?.map(toThreadQueuedMessage) ?? [],
      pluginSubmission: args.pluginSubmission,
      continueAfterHooks: continueThroughCoreWaits,
    });
    if (outcome.kind === "wait") {
      if (claimed !== null) {
        noteDispatchRequeued(thread.id, outcome.waiter.pluginId);
      }
      return waitOn(
        {
          kind: "plugin",
          pluginId: outcome.waiter.pluginId,
          reason: dispatchWaitReasonForPass(outcome),
        },
        outcome.waiter.recheckAt,
      );
    }
  } else {
    await continueThroughCoreWaits();
  }

  if (continued.outcome !== null) {
    return continued.outcome;
  }
  if (continued.reattemptThread !== null) {
    return reattemptDispatchForThreadChange(
      deps,
      args,
      continued.reattemptThread,
      run,
      waitOn,
    );
  }

  // --- 2. dispatch --------------------------------------------------------

  const beforeAppendInTransaction: SendThreadMessageTransactionPreflight = ({
    tx,
  }) => {
    const current = getThread(tx, thread.id);
    if (
      current?.status !== thread.status ||
      current.archivedAt !== thread.archivedAt
    ) {
      throw new DispatchThreadChangedError();
    }
    if (
      payload.mode !== "start" &&
      deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(thread.id)
    ) {
      throw new DispatchThreadChangedError();
    }
    if (
      !sendNow &&
      thread.status === "active" &&
      attempt === "join-turn" &&
      claimed !== null &&
      hasWaitingCoalescedSteer(tx, { claimed, threadId: thread.id })
    ) {
      throw new DispatchThreadChangedError();
    }
    if (claimed !== null) {
      consumeClaimedRows(claimed, thread.id, respectManualStopPause)({ tx });
    }
  };

  const groups = payload.inputGroups ?? [payload.input];
  const requeueAs: ThreadTurnRequestMessage[] = groups.map((content, index) => {
    const row =
      claimed !== null && claimed.length === groups.length
        ? claimed[index]
        : undefined;
    return {
      content,
      senderThreadId: queuedMessage.senderThreadId,
      senderUserId: queuedMessage.senderUserId,
      origin: queuedMessage.origin,
      originPluginId: queuedMessage.originPluginId,
      requestedBy: queuedMessage.requestedBy,
      model: execution.model,
      reasoningLevel: execution.reasoningLevel,
      permissionMode: execution.permissionMode,
      serviceTier: execution.serviceTier,
      payload: queuedMessage.payload,
      systemNotice,
      deliveryMode: queuedMessage.deliveryMode,
      executionInputSources,
      ...(row?.coalesceKey != null && row.coalesceState !== null
        ? {
            coalesce: {
              key: row.coalesceKey,
              state: row.coalesceState,
            },
          }
        : {}),
    };
  });

  if (serverPlaced) {
    const mentioned = await appendPluginMentionContext(
      {
        input:
          senderThreadId === null
            ? args.retryOf !== undefined || systemNotice !== null
              ? resolvedPayload.input
              : addSenderName(deps.db, {
                  prompt: { input: resolvedPayload.input },
                  senderUserId: args.senderUserId,
                  threadId: thread.id,
                }).input
            : formatAgentThreadInput({
                input: resolvedPayload.input,
                senderThreadId,
              }),
      },
      messageSender(senderThreadId, args.senderUserId),
    );
    const deferredContext =
      args.retryOf !== undefined ||
      isStandaloneBuiltinCompactCommand(mentioned.input)
        ? null
        : resolveDeferredFirstTurnContext(deps.db, thread.id);
    const { input } = prependDeferredFirstTurnContext(
      mentioned,
      deferredContext,
    );
    const steeredTurnId =
      attempt === "join-turn" ? getActiveTurnId(deps, thread.id) : null;
    if (attempt === "join-turn" && steeredTurnId === null) {
      return reattemptDispatchForThreadChange(
        deps,
        args,
        getThread(deps.db, thread.id),
        run,
        waitOn,
      );
    }
    let messageSequence: number;
    try {
      messageSequence = sendServerPlacedThreadMessage(deps, {
        author,
        beforeAppendInTransaction: ({ tx }) => {
          beforeAppendInTransaction({ tx });
          if (deferredContext !== null) {
            requireDeferredFirstTurnContextCurrent(tx, {
              requestSequence: deferredContext.requestSequence,
              threadId: thread.id,
            });
          }
        },
        execution,
        input,
        originPluginId: args.originPluginId,
        requeueAs,
        ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
        senderUserId: args.senderUserId,
        steer:
          steeredTurnId === null
            ? null
            : {
                expectedTurnId: steeredTurnId,
                mode:
                  payload.mode === "auto" ||
                  payload.mode === "steer-if-supported"
                    ? "auto"
                    : "steer",
              },
        systemNotice,
        thread,
      });
    } catch (error) {
      if (!(error instanceof DispatchThreadChangedError)) {
        throw error;
      }
      return reattemptDispatchForThreadChange(
        deps,
        args,
        getThread(deps.db, thread.id),
        run,
        waitOn,
      );
    }
    if (claimed !== null) {
      settleQueueRowDispatched({ rows: claimed });
    }
    return { kind: "dispatched", messageSequence };
  }

  if (firstDispatch) {
    const admission = admitted.value;
    if (admission === null) {
      // The thread left `pending` underneath this attempt — a concurrent
      // attempt admitted it, or it was archived. Nothing was consumed and
      // nothing was sent, so the message is re-decided against the thread as
      // it is now: it queues behind the winner's cold start, or is refused
      // for a thread that is gone. Reporting a dispatch here would tell the
      // caller their message went when it went nowhere.
      const current = getThread(deps.db, thread.id);
      return reattemptDispatchForThreadChange(deps, args, current, run, waitOn);
    }
    await launchAdmittedThread(deps, admission);
    return { kind: "dispatched", messageSequence: admission.messageSequence };
  }

  markTurnTraceSpan("dispatch.checkpoint.done");
  const environment = await requireThreadCommandEnvironment(deps, { thread });
  let messageSequence: number | null;
  try {
    messageSequence = await sendThreadMessage(deps, {
      environment,
      originPluginId: args.originPluginId,
      payload: resolvedPayload,
      senderUserId: args.senderUserId,
      thread,
      trigger: args.trigger,
      ...(systemNotice !== null ? { systemNotice } : {}),
      ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
      requeueAs,
      beforeAppendInTransaction,
    });
  } catch (error) {
    if (!(error instanceof DispatchThreadChangedError)) {
      throw error;
    }
    return reattemptDispatchForThreadChange(
      deps,
      args,
      getThread(deps.db, thread.id),
      run,
      waitOn,
    );
  }
  if (claimed !== null) {
    settleQueueRowDispatched({ rows: claimed });
  }
  return { kind: "dispatched", messageSequence };
}

class DispatchThreadChangedError extends Error {}

function hasWaitingCoalescedSteer(
  db: DbQueryConnection,
  args: { claimed: readonly ClaimedQueuedThreadMessageRow[]; threadId: string },
): boolean {
  const coalesceKeys = [
    ...new Set(
      args.claimed.flatMap((row) =>
        row.coalesceKey !== null ? [row.coalesceKey] : [],
      ),
    ),
  ];
  const claimedIds = args.claimed.map((row) => row.id);
  return coalesceKeys.some(
    (coalesceKey) =>
      hasPendingCoalescedTurnRequest(db, {
        coalesceKey,
        threadId: args.threadId,
      }) ||
      hasOtherClaimedCoalescedQueuedThreadMessage(db, {
        coalesceKey,
        excludeIds: claimedIds,
        threadId: args.threadId,
      }),
  );
}

function futureSendAt(
  sendAt: number | undefined,
  sendNow: boolean,
): number | null {
  return !sendNow && sendAt !== undefined && sendAt > Date.now()
    ? sendAt
    : null;
}

async function reattemptDispatchForThreadChange(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: DispatchAttemptArgs,
  thread: Thread | null,
  run: DispatchAttemptRun,
  waitOn: (waitingOn: QueuedMessageWaitingOn) => DispatchAttemptOutcome,
): Promise<DispatchAttemptOutcome> {
  if (thread === null) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }
  if (run.reattempted) {
    ensureThreadIsWritable(thread, true);
    if (
      args.payload.mode !== "start" &&
      deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(thread.id)
    ) {
      return waitOn({ kind: "interaction" });
    }
    const outcome = waitOn({ kind: "thread-busy" });
    deps.logger.info(
      {
        queuedMessageId: outcome.kind === "queued" ? outcome.entry.id : null,
        status: thread.status,
        threadId: thread.id,
      },
      "Queued a message whose thread changed twice under its dispatch attempt",
    );
    requestQueuedMessageDispatch(deps, {
      kind: "thread-ready",
      threadId: thread.id,
    });
    return outcome;
  }
  return runDispatchAttempt(
    deps,
    { ...args, thread },
    { ...run, reattempted: true },
  );
}

/**
 * Consumes the rows a drain claimed, inside the same transaction that appends
 * the turn request. This is the exactly-once guarantee: the claim CAS picked
 * one winner, and the delete makes the dispatch and the consumption atomic, so
 * a double drain dispatches once and the loser finds nothing to claim.
 */
function consumeClaimedRows(
  claimed: readonly ClaimedQueuedThreadMessageRow[],
  threadId: string,
  respectManualStopPause: boolean,
): SendThreadMessageTransactionPreflight {
  return ({ tx }) => {
    if (respectManualStopPause && isThreadQueueAutoSendPaused(tx, threadId)) {
      throw createQueuedMessageAutoSendPausedError();
    }
    const consumed = deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
      queuedMessages: claimed,
    });
    if (!consumed) {
      throw createQueuedMessageClaimLostError();
    }
  };
}

interface AdmitPendingThreadArgs {
  author: DispatchAuthor;
  claimed: ClaimedQueuedThreadMessageRow[] | null;
  originPluginId: string | null;
  payload: SendMessageRequest & { inputGroups?: PromptInput[][] };
  respectManualStopPause: boolean;
  retryOf: TurnRequestRetryMarker | undefined;
  senderUserId: string | null;
  /** Creation's own record; null on a re-attempt, which reads it back. */
  startContext: PendingThreadStartContext | null;
  thread: Thread;
}

interface PendingThreadAdmission {
  claimedRows: readonly ClaimedQueuedThreadMessageRow[];
  messageSequence: number;
  startingThread: Thread;
}

/**
 * The committing half of a cleared FIRST attempt: the thread leaves `pending`
 * for `starting`, and the queued row that carried the message is consumed.
 *
 * This runs INSIDE the hook evaluation lock whenever a hook pass ran, which is
 * the whole flip-before-unlock invariant — the next attempt in the queue reads
 * a database that already contains this admission, so a limiter can answer
 * from `listRunning()` instead of tracking its own in-flight `proceed`s.
 *
 * Everything that can legitimately refuse the admission therefore happens
 * before or with the flip: a missing start context and the execution tuple
 * before it, and the row consumption inside the same transaction as it, so
 * that a lost claim CAS or a lost flip leaves both the thread and the row
 * exactly as they were. Returns null when the thread moved on underneath the
 * attempt; the caller re-decides the message rather than calling it sent.
 */
class PendingThreadAdmissionLost extends Error {
  constructor() {
    super("The thread left pending under the attempt");
    this.name = "PendingThreadAdmissionLost";
  }
}

async function admitPendingThread(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: AdmitPendingThreadArgs,
): Promise<PendingThreadAdmission | null> {
  const startContext =
    args.startContext ?? readPendingThreadStartContext(deps, args.thread.id);
  if (startContext === null) {
    // Admission clears the context, so a thread that has none and is no
    // longer pending was admitted by a concurrent attempt: this one lost, and
    // the caller re-decides its message. A thread still pending with no
    // context is a broken row, not a race.
    if (getThread(deps.db, args.thread.id)?.status !== "pending") {
      return null;
    }
    throw new ApiError(
      500,
      "internal_error",
      `Thread ${args.thread.id} is pending but has no start context to dispatch`,
    );
  }
  const execution = await buildExecutionOptions(deps, args.payload, {
    threadId: args.thread.id,
  });
  const claimedRows = args.claimed ?? [];
  let admitted: {
    messageSequence: number;
    startingThread: NonNullable<ReturnType<typeof getThread>>;
  };
  try {
    admitted = deps.db.transaction(
      (tx) => {
        // The row is consumed and the thread flipped in ONE transaction: a
        // flip that loses to a concurrent attempt rolls the consumption back,
        // so the row stays claimed for the caller to hand back rather than
        // being deleted under a message that never dispatched.
        if (args.claimed !== null && args.claimed.length > 0) {
          consumeClaimedRows(
            args.claimed,
            args.thread.id,
            args.respectManualStopPause,
          )({ tx });
        }
        const prepared = runThreadLifecycleInTransaction(
          { db: tx, hub: deps.hub, logger: deps.logger },
          args.thread.id,
          { type: "provisioning.started" },
        );
        if (prepared.refusal !== null) {
          throw new PendingThreadAdmissionLost();
        }
        const starting = getThread(tx, args.thread.id);
        if (starting === null) throw new PendingThreadAdmissionLost();
        const { messageSequence } = requestThreadProvision(deps, {
          author: args.author,
          thread: starting,
          environmentIntent: startContext.environmentIntent,
          execution,
          fork: startContext.fork,
          input: args.payload.input,
          originPluginId: args.originPluginId,
          ...(startContext.providerInput === undefined
            ? {}
            : { providerInput: startContext.providerInput }),
          ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
          senderUserId: args.senderUserId,
          startedOnBehalfOf: startContext.startedOnBehalfOf,
          titleProvided: startContext.titleProvided,
        });
        return { messageSequence, startingThread: starting };
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    if (!(error instanceof PendingThreadAdmissionLost)) {
      throw error;
    }
    // Archived, deleted or already started under the attempt. The caller
    // re-decides the message against the thread as it is now.
    deps.logger.warn(
      { threadId: args.thread.id, status: args.thread.status },
      "A cleared first dispatch could not move its thread out of pending",
    );
    return null;
  }
  const { messageSequence, startingThread } = admitted;
  deps.hub.notifyThread(
    startingThread.id,
    ["status-changed"],
    buildThreadStatusChangeMetadata(deps, startingThread),
  );
  return {
    claimedRows,
    messageSequence,
    startingThread,
  };
}

async function launchAdmittedThread(
  deps: LoggedPendingInteractionWorkSessionDeps,
  admission: PendingThreadAdmission,
): Promise<void> {
  const { claimedRows, startingThread } = admission;
  settleQueueRowDispatched({ rows: claimedRows });
  scheduleThreadProvisioningAdvance(deps, startingThread.id);
}

/**
 * Writes the resolved execution tuple back onto the request the executor will
 * run, as EXPLICIT fields rather than leaving it to be re-derived, so the
 * executor's own `buildExecutionOptions` is idempotent — the same trick the
 * queue drain has always used to replay a frozen tuple.
 */
function resolveExecutionIntoPayload(
  payload: SendMessageRequest & { inputGroups?: PromptInput[][] },
  execution: ResolvedThreadExecutionOptions,
): SendMessageRequest & { inputGroups?: PromptInput[][] } {
  return {
    ...payload,
    model: execution.model,
    reasoningLevel: execution.reasoningLevel,
    serviceTier: execution.serviceTier,
    permissionMode: execution.permissionMode,
    executionInputSources: {
      ...(payload.executionInputSources ?? {}),
      model: "explicit",
      reasoningLevel: "explicit",
      serviceTier: "explicit",
      permissionMode: "explicit",
    },
  };
}

export function assertThreadCanCompact(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "providerRegistry">,
  thread: Thread,
): void {
  ensureThreadIsWritable(thread);
  if (!deps.providerRegistry.supportsManualCompaction(thread.providerId)) {
    throw new ApiError(
      409,
      "invalid_request",
      `Provider "${thread.providerId}" does not support manual context compaction`,
    );
  }
  if (thread.status !== "idle" && thread.status !== "error") {
    throw new ApiError(
      409,
      "invalid_request",
      "Context can only be compacted while the thread is idle or errored",
    );
  }
}

export async function compactThreadContext(
  deps: LoggedPendingInteractionWorkSessionDeps,
  thread: Thread,
  senderUserId: string | null,
): Promise<void> {
  assertThreadCanCompact(deps, thread);
  if (isServerPlacedProvider(deps, thread.providerId)) {
    const input = createStandaloneBuiltinCompactCommandInput();
    sendServerPlacedThreadMessage(deps, {
      author: { initiator: "user", senderThreadId: null },
      beforeAppendInTransaction: ({ tx }) => {
        if (getThread(tx, thread.id)?.status !== thread.status) {
          throw new ApiError(
            409,
            "invalid_request",
            "Context can only be compacted while the thread is idle or errored",
          );
        }
      },
      execution: await buildExecutionOptions(deps, {}, { threadId: thread.id }),
      input,
      originPluginId: null,
      senderUserId,
      steer: null,
      systemNotice: null,
      thread,
    });
    return;
  }
  const environment = await requireThreadCommandEnvironment(deps, { thread });
  await attemptDispatch(deps, {
    thread,
    payload: {
      input: createStandaloneBuiltinCompactCommandInput(),
      mode: "start",
    },
    source: { kind: "operation", environment },
    queuePayload: { kind: "inline" },
    pluginSubmission: null,
    systemNotice: null,
    origin: null,
    originPluginId: null,
    senderUserId,
    startedOnBehalfOf: null,
    trigger: "user",
  });
}
