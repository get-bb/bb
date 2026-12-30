import { emitThreadWrite } from "../plugins/plugin-thread-writes.js";
import { getEnvironment, getThread } from "@bb/db";
import type {
  DbConnection,
  DbTransaction,
  EnvironmentRow,
  ThreadTurnRequestMessage,
} from "@bb/db";
import type {
  ClientTurnRequestId,
  ThreadTurnRequestKind,
  PromptInput,
  QueuedMessageSystemNotice,
  ResolvedThreadExecutionOptions,
  Thread,
  ThreadTurnInitiator,
  TurnRequestTarget,
} from "@bb/domain";
import {
  flattenPromptInputGroups,
  isStandaloneBuiltinClearCommand,
} from "@bb/domain";
import type { SendMessageRequest } from "@bb/server-contract";
import { renderTemplate } from "@bb/templates";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import { ApiError } from "../../errors.js";
import type { HostDaemonCommandForType } from "../../internal/command-result-side-effects.js";
import {
  addRequestIdToTurnSubmitCommandPayload,
  buildExecutionOptions,
  buildThreadStartCommand,
  prepareTurnSubmitCommandPayload,
} from "./thread-commands.js";
import {
  appendPreparedClientTurnRequestedEventWithNotificationInTransaction,
  type AppendedClientTurnRequestWithNotification,
  createClientTurnRequestId,
  getActiveTurnId,
  type TurnRequestRetryMarker,
} from "./thread-events.js";
import { recoverThreadModelOverride } from "./thread-execution-override.js";
import {
  ensureThreadCanStartRequest,
  prepareReadyThreadTurnCommand,
} from "./thread-lifecycle.js";
import {
  dispatchTurnDuringReprovision,
  requireReadyThreadEnvironment,
} from "./thread-turn-dispatch.js";
import { resolveDispatchAuthor } from "./dispatch-author.js";
import { resolvePermissionEscalation } from "./thread-runtime-config.js";
import { resolveThreadRuntimeState } from "./thread-runtime-display.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import {
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  startLiveHostCommand,
} from "../hosts/live-command.js";
import {
  inactiveHostUnavailableDetails,
  threadNotWritableReasonForStatus,
  throwHostUnavailable,
  throwSenderThreadInvalid,
  throwThreadNotWritable,
} from "../lib/lifecycle-api-errors.js";
import { resolvePromptAttachmentReferences } from "../projects/attachments.js";
import { threadTargetHostId } from "./dispatch-attempt.js";
import { resolvePluginMentionContextInputs } from "../plugins/plugin-mentions.js";
import { clearThreadContext } from "./thread-context-clear.js";
import { withThreadSendGuard } from "./thread-context-mutation-guard.js";
import {
  runThreadLifecycleInTransaction,
  type ThreadLifecycleOutcome,
  type ThreadLifecycleTransactionDeps,
} from "./lifecycle/run.js";
import { finishThreadLifecycleInBackground } from "./lifecycle/finish.js";
import {
  prependDeferredFirstTurnContext,
  requireDeferredFirstTurnContextCurrent,
  resolveDeferredFirstTurnContext,
  type GroupedPrompt,
  type PromptWithGroups,
} from "./deferred-first-turn-context.js";
import { addSenderName } from "./sender-name.js";
import type {
  TelemetryInitiator,
  TelemetryMessageSource,
} from "../system/telemetry.js";
import {
  initiatorTelemetryProperty,
  resolveTelemetryInitiator,
} from "./telemetry-initiator.js";
import type { ActingFor } from "../access/principal.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";

type SendThreadMessageMode = SendMessageRequest["mode"];
type TextPromptInput = Extract<PromptInput, { type: "text" }>;
type SendThreadMessageTrigger = "auto-dispatch" | "user";

type SendThreadMessagePayload = SendMessageRequest & {
  inputGroups?: PromptInput[][];
};

interface SendThreadMessageArgs {
  beforeAppendInTransaction?: SendThreadMessageTransactionPreflight;
  retryOf?: TurnRequestRetryMarker;
  requeueAs?: ThreadTurnRequestMessage[];
  environment: EnvironmentRow;
  historyReplacement?: {
    forkSourceProviderThreadId: string | null;
    onCommandSettled?: () => void | Promise<void>;
  };
  originPluginId: string | null;
  payload: SendThreadMessagePayload;
  senderUserId: string | null;
  systemNotice?: QueuedMessageSystemNotice;
  thread: Thread;
  trigger: SendThreadMessageTrigger;
}

interface ResolveMessageSenderArgs {
  senderThreadId?: string;
  targetThread: Thread;
}

interface FormatAgentThreadInputArgs {
  input: PromptInput[];
  senderThreadId: string;
}

interface BuildAgentThreadMessageTextArgs {
  messageText: string;
  senderThreadId: string;
}

interface SendThreadMessageTransactionPreflightArgs {
  tx: DbTransaction;
}

interface SendThreadMessageQueueRequestArgs {
  requestEventSequence: number;
  tx: DbTransaction;
}

interface SendThreadMessageQueueRequestResult {
  lifecycle: ThreadLifecycleOutcome;
}

export interface SendThreadMessageTransactionPreflight {
  (args: SendThreadMessageTransactionPreflightArgs): void;
}

interface SendThreadMessageQueueRequest {
  (
    args: SendThreadMessageQueueRequestArgs,
  ): SendThreadMessageQueueRequestResult;
}

interface AppendAndQueueSendThreadMessageArgs {
  retryOf?: TurnRequestRetryMarker;
  beforeAppendInTransaction?: SendThreadMessageTransactionPreflight;
  db: DbConnection;
  environmentId: string | null;
  execution: ResolvedThreadExecutionOptions;
  initiator: ThreadTurnInitiator;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  opening?: boolean;
  originPluginId: string | null;
  queueInTransaction: SendThreadMessageQueueRequest;
  requestId: ClientTurnRequestId;
  senderThreadId: string | null;
  senderUserId: string | null;
  systemNotice: QueuedMessageSystemNotice | undefined;
  target: TurnRequestTarget;
  thread: Thread;
}

interface AppendAndQueueSendThreadMessageResult {
  lifecycle: ThreadLifecycleOutcome;
  request: AppendedClientTurnRequestWithNotification;
}

export function ensureThreadIsNotAwaitingUserInteraction(
  deps: Pick<AppDeps, "pendingInteractions">,
  threadId: string,
): void {
  if (
    !deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(threadId)
  ) {
    return;
  }

  throw new ApiError(
    409,
    "awaiting_user_interaction",
    "Thread is awaiting user interaction. Resolve the pending interaction before sending another prompt.",
  );
}

export function ensureThreadIsWritable(
  thread: Thread,
  allowStopping = false,
): void {
  if (thread.archivedAt) {
    throwThreadNotWritable(thread, "archived", "Thread is archived");
  }
  if (thread.status === "stopping" && !allowStopping) {
    throwThreadNotWritable(thread, "stopping", "Thread is stopping");
  }
  if (thread.deletedAt !== null) {
    throwThreadNotWritable(thread, "deleted", "Thread is deleted");
  }
}

export function ensureThreadQueueIsWritable(thread: Thread): void {
  ensureThreadIsWritable(thread, true);
}

function hasCommandMention(input: readonly PromptInput[]): boolean {
  return input.some(
    (item) =>
      item.type === "text" &&
      item.mentions.some((mention) => mention.resource.kind === "command"),
  );
}

function resolveSendMode(
  thread: Thread,
  requestedMode: SendThreadMessageMode,
): "start" | "auto" | "steer" {
  if (requestedMode === "start") {
    if (thread.status === "active") {
      throwThreadNotWritable(
        thread,
        "already_active",
        "Thread is already active",
      );
    }
    return "start";
  }
  if (requestedMode === "steer" || requestedMode === "steer-if-active") {
    if (thread.status === "active") {
      return "steer";
    }
    if (
      thread.status === "idle" ||
      (requestedMode === "steer-if-active" && thread.status === "error")
    ) {
      return "start";
    }
    throwThreadNotWritable(
      thread,
      threadNotWritableReasonForStatus(thread.status),
      "Thread is not active",
    );
  }
  if (requestedMode === "queue-if-active") {
    if (thread.status === "active") {
      throwThreadNotWritable(
        thread,
        "already_active",
        "Thread is already active",
      );
    }
    return "start";
  }
  if (thread.status === "active") {
    return "auto";
  }
  return "start";
}

function ensureRuntimeCanAcceptActiveSend(
  deps: Pick<AppDeps, "db" | "hub">,
  args: Pick<SendThreadMessageArgs, "environment" | "thread">,
): void {
  if (args.thread.status !== "active") {
    return;
  }

  const runtime = resolveThreadRuntimeState(deps, {
    environmentHostId: args.environment.hostId,
    failure: null,
    status: args.thread.status,
  });
  if (runtime.displayStatus === "active") {
    return;
  }

  throwHostUnavailable(
    502,
    "Host daemon is not connected",
    inactiveHostUnavailableDetails(),
  );
}

export function resolveMessageSenderThreadId(
  deps: Pick<AppDeps, "db">,
  args: ResolveMessageSenderArgs,
): string | null {
  if (!args.senderThreadId || args.senderThreadId === args.targetThread.id) {
    return null;
  }

  const senderThread = getThread(deps.db, args.senderThreadId);
  if (!senderThread) {
    throwSenderThreadInvalid("not_found");
  }
  if (senderThread.deletedAt !== null) {
    throwSenderThreadInvalid("deleted");
  }

  return senderThread.id;
}

export function buildAgentThreadMessageText(
  args: BuildAgentThreadMessageTextArgs,
): string {
  return renderTemplate("agentThreadMessage", {
    messageText: args.messageText,
    senderThreadId: args.senderThreadId,
  });
}

export function formatAgentThreadInput(
  args: FormatAgentThreadInputArgs,
): PromptInput[] {
  const firstTextIndex = args.input.findIndex((item) => item.type === "text");
  if (firstTextIndex === -1) {
    const textItem: TextPromptInput = {
      type: "text",
      text: buildAgentThreadMessageText({
        messageText: "",
        senderThreadId: args.senderThreadId,
      }),
      mentions: [],
    };
    return [textItem, ...args.input];
  }

  return args.input.map((item, index) => {
    if (index !== firstTextIndex || item.type !== "text") {
      return item;
    }
    return {
      ...item,
      text: buildAgentThreadMessageText({
        messageText: item.text,
        senderThreadId: args.senderThreadId,
      }),
    };
  });
}

/** Who a message comes from, for what its mentions may show. */
export function messageSender(
  threadId: string | null | undefined,
  userId: string | null,
): ActingFor | null {
  if (threadId) return { kind: "agent", threadId };
  return userId === null ? null : { kind: "person", userId };
}

export function appendPluginMentionContext(
  prompt: GroupedPrompt,
  sender: ActingFor | null,
): Promise<GroupedPrompt>;
export function appendPluginMentionContext(
  prompt: PromptWithGroups,
  sender: ActingFor | null,
): Promise<PromptWithGroups>;
export async function appendPluginMentionContext(
  prompt: PromptWithGroups,
  sender: ActingFor | null,
): Promise<PromptWithGroups> {
  const pluginMentionContext = await resolvePluginMentionContextInputs(
    prompt.input,
    sender,
  );
  if (pluginMentionContext.length === 0) {
    return prompt;
  }
  const inputGroups = prompt.inputGroups;
  return {
    input: [...prompt.input, ...pluginMentionContext],
    ...(inputGroups !== undefined
      ? {
          inputGroups:
            inputGroups.length > 0
              ? [
                  ...inputGroups.slice(0, -1),
                  [
                    ...inputGroups[inputGroups.length - 1]!,
                    ...pluginMentionContext,
                  ],
                ]
              : inputGroups,
        }
      : {}),
  };
}

export function countMessageSent(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "config" | "telemetry">,
  args: {
    isChildThread: boolean;
    messageSource: TelemetryMessageSource;
    providerId: string;
    initiator: TelemetryInitiator;
  },
): void {
  deps.telemetry.count({
    name: "message_sent",
    provider: args.providerId,
    ...initiatorTelemetryProperty(deps.config.featureFlags, args.initiator),
    isChildThread: args.isChildThread,
    messageSource: args.messageSource,
  });
}

export function appendAndQueueSendThreadMessageInTransaction({
  retryOf,
  beforeAppendInTransaction,
  db,
  environmentId,
  execution,
  initiator,
  input,
  inputGroups,
  opening = false,
  originPluginId,
  queueInTransaction,
  requestId,
  senderThreadId,
  senderUserId,
  systemNotice,
  target,
  thread,
}: AppendAndQueueSendThreadMessageArgs): AppendAndQueueSendThreadMessageResult {
  let lifecycle: ThreadLifecycleOutcome | null = null;
  const request = db.transaction(
    (tx) => {
      assertThreadHostAcceptsWork(tx, thread);
      beforeAppendInTransaction?.({ tx });
      const appended =
        appendPreparedClientTurnRequestedEventWithNotificationInTransaction(
          tx,
          {
            threadId: thread.id,
            environmentId,
            type: "client/turn/requested",
            ...(retryOf !== undefined ? { retryOf } : {}),
            input,
            ...(inputGroups !== undefined ? { inputGroups } : {}),
            execution,
            initiator,
            originPluginId,
            senderThreadId,
            senderUserId,
            ...(systemNotice !== undefined
              ? {
                  systemMessageKind: systemNotice.kind,
                  systemMessageSubject: systemNotice.subject,
                }
              : {}),
            requestMethod: opening ? "thread/start" : "turn/start",
            source: opening ? "spawn" : "tell",
            target,
            requestId,
          },
        );
      emitThreadWrite(tx, "messageSent", () => ({
        threadId: thread.id,
        projectId: thread.projectId,
        parentThreadId: thread.parentThreadId,
        sequence: appended.sequence,
        opening: target.kind === "thread-start",
        initiator,
        userId: senderUserId,
        input,
        hostId: threadTargetHostId({ db }, thread),
      }));
      const queueResult = queueInTransaction({
        requestEventSequence: appended.sequence,
        tx,
      });
      lifecycle = queueResult.lifecycle;
      return appended;
    },
    { behavior: "immediate" },
  );
  if (lifecycle === null) {
    throw new Error(`Thread ${thread.id} send recorded no lifecycle outcome`);
  }
  return { lifecycle, request };
}

export function recordSentTurnRequestInTransaction(
  deps: ThreadLifecycleTransactionDeps,
  args: {
    hostId: string;
    kind: ThreadTurnRequestKind;
    messages?: ThreadTurnRequestMessage[] | null;
    requestId: ClientTurnRequestId;
    threadId: string;
  },
): ThreadLifecycleOutcome {
  const outcome = runThreadLifecycleInTransaction(deps, args.threadId, {
    type: "request.sent",
    request: {
      hostId: args.hostId,
      kind: args.kind,
      messages: args.messages,
      requestId: args.requestId,
      syncTitle: false,
    },
    now: Date.now(),
  });
  if (outcome.refusal !== null) {
    throw new ApiError(
      409,
      "invalid_request",
      `Thread ${args.threadId} cannot take a ${args.kind} request (${outcome.refusal})`,
    );
  }
  return outcome;
}

export async function sendThreadMessage(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: SendThreadMessageArgs,
): Promise<number | null> {
  if (isStandaloneBuiltinClearCommand(args.payload.input)) {
    await clearThreadContext(deps, {
      ...(args.beforeAppendInTransaction !== undefined
        ? { beforeCommitInTransaction: args.beforeAppendInTransaction }
        : {}),
      environment: args.environment,
      thread: args.thread,
    });
    return null;
  }
  return withThreadSendGuard(args.thread.id, () =>
    sendThreadMessageWithoutContextClear(deps, args),
  );
}

async function sendThreadMessageWithoutContextClear(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: SendThreadMessageArgs,
): Promise<number> {
  const { environment, payload, thread } = args;
  ensureThreadIsWritable(thread);
  if (args.trigger === "user") {
    ensureThreadIsNotAwaitingUserInteraction(deps, thread.id);
  }
  const mode = resolveSendMode(thread, payload.mode);
  const interrupt = payload.mode !== "steer-if-supported";
  ensureRuntimeCanAcceptActiveSend(deps, args);
  if (mode === "start") {
    ensureThreadCanStartRequest(thread);
  }
  const senderThreadId = resolveMessageSenderThreadId(deps, {
    senderThreadId: payload.senderThreadId,
    targetThread: thread,
  });
  let inputGroups = payload.inputGroups
    ? payload.inputGroups.map((inputGroup) =>
        senderThreadId
          ? formatAgentThreadInput({
              input: inputGroup,
              senderThreadId,
            })
          : inputGroup,
      )
    : undefined;
  let input =
    inputGroups !== undefined
      ? flattenPromptInputGroups(inputGroups)
      : senderThreadId
        ? formatAgentThreadInput({
            input: payload.input,
            senderThreadId,
          })
        : payload.input;
  if (!senderThreadId && args.retryOf === undefined && !args.systemNotice) {
    ({ input, inputGroups } = addSenderName(deps.db, {
      prompt: { input, ...(inputGroups !== undefined ? { inputGroups } : {}) },
      senderUserId: args.senderUserId,
      threadId: thread.id,
    }));
  }
  ({ input, inputGroups } = await appendPluginMentionContext(
    { input, ...(inputGroups !== undefined ? { inputGroups } : {}) },
    messageSender(senderThreadId, args.senderUserId),
  ));
  const deferredFirstTurnContext =
    args.retryOf === undefined
      ? resolveDeferredFirstTurnContext(deps.db, thread.id)
      : null;
  ({ input, inputGroups } = prependDeferredFirstTurnContext(
    { input, ...(inputGroups !== undefined ? { inputGroups } : {}) },
    deferredFirstTurnContext,
  ));
  const beforeAppendInTransaction: SendThreadMessageTransactionPreflight = ({
    tx,
  }) => {
    args.beforeAppendInTransaction?.({ tx });
    if (args.trigger === "user" && mode !== "start") {
      ensureThreadIsNotAwaitingUserInteraction(deps, thread.id);
    }
    if (deferredFirstTurnContext) {
      requireDeferredFirstTurnContextCurrent(tx, {
        requestSequence: deferredFirstTurnContext.requestSequence,
        threadId: thread.id,
      });
    }
  };
  const resolvedInput = await resolvePromptAttachmentReferences({
    db: deps.db,
    dataDir: deps.config.dataDir,
    input,
    projectId: thread.projectId,
    hostId: threadTargetHostId(deps, thread),
  });
  const resolvedByInput = new Map(
    input.map((item, index) => [item, resolvedInput[index]!]),
  );
  input = resolvedInput;
  inputGroups = inputGroups?.map((group) =>
    group.map((item) => resolvedByInput.get(item) ?? item),
  );

  const { initiator } = resolveDispatchAuthor({
    retrying: args.retryOf !== undefined,
    systemNotice: args.systemNotice !== undefined,
    senderThreadId,
    startedOnBehalfOf: null,
  });
  const shouldCaptureUserMessageSent =
    args.trigger === "user" && initiator === "user" && input.length > 0;
  const telemetryInitiator = resolveTelemetryInitiator({
    origin: args.payload.originPluginId === undefined ? null : "plugin",
    originPluginId: args.payload.originPluginId ?? null,
    initiator,
  });
  const expectedSteerTurnId =
    mode === "auto" || mode === "steer"
      ? getActiveTurnId(deps, thread.id)
      : null;

  if (initiator === "user") {
    await recoverThreadModelOverride(deps, {
      model: payload.model,
      modelSource:
        payload.executionInputSources === undefined
          ? "explicit"
          : payload.executionInputSources.model,
      reasoningLevel: payload.reasoningLevel,
      reasoningLevelSource:
        payload.executionInputSources === undefined
          ? "explicit"
          : payload.executionInputSources.reasoningLevel,
      thread,
    });
  }
  const execution = await buildExecutionOptions(deps, payload, {
    senderUserId: args.senderUserId,
    threadId: thread.id,
  });

  const permissionEscalation = resolvePermissionEscalation({
    initiator,
  });

  const countUserMessageSent = () => {
    if (shouldCaptureUserMessageSent) {
      countMessageSent(deps, {
        isChildThread: thread.parentThreadId !== null,
        messageSource: "thread_send",
        providerId: thread.providerId,
        initiator: telemetryInitiator,
      });
    }
  };

  const reprovisionDispatch = await dispatchTurnDuringReprovision({
    beforeRequestAppendInTransaction: beforeAppendInTransaction,
    deps,
    environment,
    execution,
    initiator,
    input,
    inputGroups,
    originPluginId: args.originPluginId,
    ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
    senderThreadId,
    senderUserId: args.senderUserId,
    ...(args.systemNotice !== undefined
      ? {
          systemMessageKind: args.systemNotice.kind,
          systemMessageSubject: args.systemNotice.subject,
        }
      : {}),
    thread,
  });
  if (reprovisionDispatch !== null) {
    countUserMessageSent();
    return reprovisionDispatch.messageSequence;
  }
  const readyEnvironment = requireReadyThreadEnvironment(
    getEnvironment(deps.db, environment.id) ?? environment,
  );
  const requestId = createClientTurnRequestId();
  const commandArgs = {
    thread,
    input,
    ...(inputGroups !== undefined ? { inputGroups } : {}),
    execution,
    permissionEscalation,
    environment: {
      id: readyEnvironment.id,
      hostId: readyEnvironment.hostId,
      path: readyEnvironment.path,
      status: readyEnvironment.status,
    },
  };
  let target: TurnRequestTarget;
  let command: HostDaemonCommandForType<"thread.start" | "turn.submit">;
  let kind: ThreadTurnRequestKind;
  if (mode === "start") {
    target = {
      kind:
        args.historyReplacement !== undefined &&
        args.historyReplacement.forkSourceProviderThreadId === null
          ? "thread-start"
          : "new-turn",
    };
    const startArgs = {
      ...commandArgs,
      requestId,
      projectId: thread.projectId,
      providerId: thread.providerId,
      syncGeneratedTitle: false,
    };
    const prepared = args.historyReplacement
      ? {
          command: await buildThreadStartCommand(deps, {
            ...startArgs,
            fork:
              args.historyReplacement.forkSourceProviderThreadId === null
                ? null
                : {
                    sourceProviderThreadId:
                      args.historyReplacement.forkSourceProviderThreadId,
                  },
          }),
          mode: "thread.start" as const,
        }
      : await prepareReadyThreadTurnCommand(deps, {
          ...startArgs,
          joinRunningTurn:
            payload.mode !== "start" &&
            args.retryOf === undefined &&
            !hasCommandMention(input)
              ? { interrupt }
              : null,
        });
    command = prepared.command;
    kind = prepared.mode === "turn.submit" ? "new-turn" : "thread-start";
  } else {
    target = { kind: mode, expectedTurnId: expectedSteerTurnId };
    await ensureHostSessionReadyForWork(deps, {
      hostId: readyEnvironment.hostId,
    });
    const preparedCommand = await prepareTurnSubmitCommandPayload(deps, {
      ...commandArgs,
      target: {
        mode,
        expectedTurnId: expectedSteerTurnId,
        interrupt,
      },
    });
    command = addRequestIdToTurnSubmitCommandPayload({
      preparedCommand,
      requestId,
    });
    kind = "steer";
  }

  const queuedRequest = appendAndQueueSendThreadMessageInTransaction({
    ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
    beforeAppendInTransaction: ({ tx }) => {
      beforeAppendInTransaction({ tx });
      if (mode === "start") {
        ensureThreadCanStartRequest(thread);
      }
    },
    db: deps.db,
    environmentId: thread.environmentId,
    execution,
    initiator,
    input,
    inputGroups,
    originPluginId: args.originPluginId,
    queueInTransaction: ({ tx }) => ({
      lifecycle: recordSentTurnRequestInTransaction(
        { db: tx, hub: deps.hub, logger: deps.logger },
        {
          hostId: readyEnvironment.hostId,
          kind,
          messages: kind === "steer" ? (args.requeueAs ?? null) : null,
          requestId,
          threadId: thread.id,
        },
      ),
    }),
    requestId,
    senderThreadId,
    senderUserId: args.senderUserId,
    systemNotice: args.systemNotice,
    target,
    thread,
  });
  deps.hub.notifyThread(
    thread.id,
    queuedRequest.request.notificationChanges,
    queuedRequest.request.notificationMetadata,
  );
  finishThreadLifecycleInBackground(deps, queuedRequest.lifecycle);
  const onSettled =
    mode === "start" ? args.historyReplacement?.onCommandSettled : undefined;
  startLiveHostCommand(deps, {
    command,
    hostId: readyEnvironment.hostId,
    timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    ...(onSettled !== undefined ? { onSettled } : {}),
    onError: ({ error }) => {
      deps.logger.warn(
        { err: error, threadId: thread.id },
        mode === "start"
          ? "Live ready turn command failed"
          : "Live turn submit command failed",
      );
    },
  });
  countUserMessageSent();
  return queuedRequest.request.sequence;
}
