import { emitThreadWrite } from "../plugins/plugin-thread-writes.js";
import { createHash, randomUUID } from "node:crypto";
import {
  deleteThreadEventSuffixInTransaction,
  deleteQueuedRetriesForThreadEventSuffixInTransaction,
  findLastRootStoredTurnStarted,
  findLatestEditableUserTurnRequestRow,
  findStoredEditMessageOperationRow,
  findStoredEventRow,
  getActivePendingInteractionForThread,
  getHighWaterMarks,
  getThread,
  hasClaimedQueuedThreadMessages,
  hasRootStoredTurnStarted,
  listStoredTurnCompletedRowsByTurnIds,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  classifyStoredProviderThreadClaim,
  wouldRemoveSharedProviderSessionClaim,
  listOpenBackgroundTaskItemRowsForThread,
  listThreadEventSuffixBackgroundSettlementRows,
  type AppendStoredThreadEventArgs,
  type DbQueryConnection,
  type QueuedThreadMessageRow,
} from "@bb/db";
import {
  isStandaloneBuiltinCompactCommand,
  threadScope,
  type ClientTurnRequestId,
  type PromptInput,
  type Thread,
  type ThreadEvent,
} from "@bb/domain";
import type {
  EditMessageRequest,
  EditMessageResponse,
} from "@bb/server-contract";
import type {
  HostDaemonCommand,
  HostDaemonCommandResult,
} from "@bb/host-daemon-contract";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  appendThreadEventInTransaction,
  appendThreadEventsInTransaction,
  createClientTurnRequestId,
  parseStoredTurnRequestEvent,
} from "./thread-events.js";
import { parseStoredEvent } from "./thread-data.js";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
} from "./thread-commands.js";
import { resolveDispatchAuthor } from "./dispatch-author.js";
import { resolvePermissionEscalation } from "./thread-runtime-config.js";
import { requireReadyThreadEnvironment } from "./thread-turn-dispatch.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import {
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  runLiveHostCommand,
} from "../hosts/live-command.js";
import {
  isServerPlacedProvider,
  sendServerPlacedThreadMessage,
  serverBridgeForProvider,
} from "./server-placed-thread.js";
import {
  formatAgentThreadInput,
  type SendThreadMessageTransactionPreflight,
  resolveMessageSenderThreadId,
} from "./thread-send.js";
import { listOpenThreadBackgroundTasks } from "./background-task-reconciliation.js";
import { attemptDispatch } from "./dispatch-attempt.js";
import { labelReferencedImages } from "./image-reference-labels.js";
import { emitPluginMessageCancelled } from "../plugins/plugin-thread-events.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import {
  requestThreadStopForCurrentState,
  stopThreadForCurrentState,
} from "./thread-lifecycle.js";
import { getLeadingAgentOnlyInput } from "./deferred-first-turn-context.js";
import { resolveThreadMessageEditRefusal } from "./thread-message-edit-policy.js";

type ThreadRewindPrepareCommand = Extract<
  HostDaemonCommand,
  { type: "thread.rewind.prepare" }
>;

interface EditableTurn {
  leadingAgentOnlyInput: PromptInput[];
  clientRequestId: ClientTurnRequestId;
  currentTurnId: string;
  oldMaxSequence: number;
  precedingProviderCheckpoint: string | null;
  requestSequence: number;
  sourceProviderThreadId: string | null;
}

function conflict(message: string): never {
  throw new ApiError(409, "invalid_request", message);
}

function requestFingerprint(payload: EditMessageRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        expectedRequestSequence: payload.expectedRequestSequence,
        executionInputSources: payload.executionInputSources,
        input: payload.input,
        model: payload.model,
        permissionMode: payload.permissionMode,
        reasoningLevel: payload.reasoningLevel,
        senderThreadId: payload.senderThreadId,
        serviceTier: payload.serviceTier,
      }),
    )
    .digest("hex");
}

function findCommittedOperation(
  db: DbQueryConnection,
  args: { operationId: string; threadId: string },
): { fingerprint: string; requestSequence: number } | null {
  const row = findStoredEditMessageOperationRow(db, args);
  if (!row) return null;
  const event = parseStoredEvent(row);
  if (event.type !== "system/operation") return null;
  const fingerprint = event.metadata?.fingerprint;
  const requestSequence = event.metadata?.requestSequence;
  return typeof fingerprint === "string" && typeof requestSequence === "number"
    ? { fingerprint, requestSequence }
    : null;
}

const EDIT_MESSAGE_STOP_TIMEOUT_MS = 60_000;

function isMessageEditThreadQuiescent(thread: Pick<Thread, "status">): boolean {
  return thread.status === "idle" || thread.status === "error";
}

async function stopThreadBeforeMessageEdit(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    environment: Parameters<typeof requireReadyThreadEnvironment>[0] | null;
    threadId: string;
  },
): Promise<Thread> {
  let thread = getThread(deps.db, args.threadId);
  if (!thread) conflict("Thread not found");
  if (isMessageEditThreadQuiescent(thread)) return thread;

  if (args.environment !== null) {
    await ensureHostSessionReadyForWork(deps, {
      hostId: args.environment.hostId,
    });
  }
  requestThreadStopForCurrentState(deps, thread);

  const deadline = Date.now() + EDIT_MESSAGE_STOP_TIMEOUT_MS;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      conflict("The thread did not stop before the message edit timed out");
    }
    const waiter = deps.hub.registerThreadEventWaiter(args.threadId, remaining);
    thread = getThread(deps.db, args.threadId);
    if (!thread) {
      waiter.cancel();
      conflict("Thread not found");
    }
    if (isMessageEditThreadQuiescent(thread)) {
      waiter.cancel();
      return thread;
    }
    if ((await waiter.promise) === null) {
      conflict("The thread did not stop before the message edit timed out");
    }
  }
}

function getTurnCompletion(
  db: DbQueryConnection,
  threadId: string,
  turnId: string,
): Extract<ThreadEvent, { type: "turn/completed" }> | null {
  const row = listStoredTurnCompletedRowsByTurnIds(db, {
    threadId,
    turnIds: [turnId],
  }).at(-1);
  if (!row) return null;
  const event = parseStoredEvent(row);
  return event.type === "turn/completed" ? event : null;
}

const CODEX_NATIVE_TURN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveTurnProviderCheckpointId(args: {
  providerCheckpointId: string | null | undefined;
  providerId: string;
  turnId: string;
}): string | null {
  if (args.providerCheckpointId) {
    return args.providerCheckpointId;
  }
  return args.providerId === "codex" &&
    CODEX_NATIVE_TURN_ID_PATTERN.test(args.turnId)
    ? args.turnId
    : null;
}

function resolveEditableTurnCandidate(
  db: DbQueryConnection,
  thread: Thread,
  requestRow: Parameters<typeof parseStoredTurnRequestEvent>[0],
  serverPlaced: boolean,
): EditableTurn {
  const request = parseStoredTurnRequestEvent(requestRow);
  if (
    request.initiator !== "user" ||
    (serverPlaced && isStandaloneBuiltinCompactCommand(request.input)) ||
    request.senderThreadId !== null ||
    (request.target.kind !== "new-turn" &&
      request.target.kind !== "thread-start")
  ) {
    conflict("The selected request is not an editable user turn");
  }
  if (request.inputGroups !== undefined) {
    conflict("Grouped messages cannot be edited yet");
  }

  const acceptedRows = listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
    afterSequence: requestRow.sequence,
    clientRequestIds: [request.requestId],
    threadId: thread.id,
  });
  const accepted = acceptedRows.length === 1 ? acceptedRows[0] : undefined;
  if (!accepted?.turnId) {
    conflict("The selected request was not accepted into exactly one turn");
  }

  if (
    !hasRootStoredTurnStarted(db, {
      threadId: thread.id,
      turnId: accepted.turnId,
    })
  ) {
    conflict("The selected message does not belong to a root turn");
  }
  const precedingTurn = serverPlaced
    ? null
    : findLastRootStoredTurnStarted(db, {
        atOrBeforeSequence: requestRow.sequence - 1,
        threadId: thread.id,
      });
  const precedingTurnId = precedingTurn?.turnId ?? null;
  const precedingCompletion =
    precedingTurnId === null
      ? null
      : getTurnCompletion(db, thread.id, precedingTurnId);
  if (
    precedingTurnId !== null &&
    (precedingCompletion === null ||
      precedingCompletion.providerThreadId === null)
  ) {
    conflict("This earlier turn has no provider history");
  }
  const sourceProviderThreadId = serverPlaced
    ? accepted.providerThreadId
    : (precedingCompletion?.providerThreadId ?? null);
  const sourceSessionClaim =
    sourceProviderThreadId === null
      ? null
      : classifyStoredProviderThreadClaim(db, {
          providerThreadId: sourceProviderThreadId,
          threadId: thread.id,
        });
  if (sourceSessionClaim === "foreign") {
    conflict(
      "This earlier turn is recorded under another thread's provider session",
    );
  }
  if (sourceSessionClaim === "ambiguous") {
    conflict(
      "This earlier turn is recorded under a provider session another thread announced at the same moment",
    );
  }
  if (serverPlaced && sourceSessionClaim !== "owned") {
    conflict("The selected message has no owned server session");
  }
  const precedingProviderCheckpoint =
    precedingTurnId === null
      ? null
      : resolveTurnProviderCheckpointId({
          providerCheckpointId: precedingCompletion?.providerCheckpointId,
          providerId: thread.providerId,
          turnId: precedingTurnId,
        });
  if (precedingTurnId !== null && precedingProviderCheckpoint === null) {
    conflict("This earlier provider turn has no editable history checkpoint");
  }
  const oldMaxSequence = getHighWaterMarks(db, [thread.id])[thread.id] ?? 0;
  if (
    wouldRemoveSharedProviderSessionClaim(db, {
      cutoffSequence: requestRow.sequence,
      oldMaxSequence,
      threadId: thread.id,
    })
  ) {
    conflict(
      "Editing this message would erase provider session ownership shared with another thread. Clear context (/clear or bb thread clear) for a new session; history is kept.",
    );
  }
  return {
    leadingAgentOnlyInput: getLeadingAgentOnlyInput(request.input),
    clientRequestId: request.requestId,
    currentTurnId: accepted.turnId,
    oldMaxSequence,
    precedingProviderCheckpoint,
    requestSequence: requestRow.sequence,
    sourceProviderThreadId,
  };
}

function resolveEditableTurn(
  db: DbQueryConnection,
  policyDeps: Pick<LoggedPendingInteractionWorkSessionDeps, "providerRegistry">,
  thread: Thread,
  requestSequence?: number,
): EditableTurn {
  const refusal = resolveThreadMessageEditRefusal(policyDeps, thread);
  if (refusal !== null) {
    conflict(refusal);
  }

  const serverPlaced = isServerPlacedProvider(policyDeps, thread.providerId);
  if (requestSequence !== undefined) {
    const requestRow = findStoredEventRow(db, {
      afterSequence: requestSequence - 1,
      threadId: thread.id,
      type: "client/turn/requested",
    });
    if (requestRow?.sequence === requestSequence) {
      return resolveEditableTurnCandidate(db, thread, requestRow, serverPlaced);
    }
    conflict("The thread has no editable user message");
  }

  let beforeSequence: number | null = null;
  while (true) {
    const requestRow = findLatestEditableUserTurnRequestRow(db, {
      beforeSequence,
      threadId: thread.id,
    });
    if (requestRow === null) break;
    beforeSequence = requestRow.sequence;
    try {
      return resolveEditableTurnCandidate(db, thread, requestRow, serverPlaced);
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.status !== 409 ||
        error.body.code !== "invalid_request"
      ) {
        throw error;
      }
    }
  }
  conflict("The thread has no editable user message");
}

function listCarriedBackgroundSettlements(
  db: DbQueryConnection,
  args: {
    cutoffSequence: number;
    environmentId: string | null;
    oldMaxSequence: number;
    threadId: string;
  },
): AppendStoredThreadEventArgs[] {
  return listThreadEventSuffixBackgroundSettlementRows(
    db,
    args,
  ).flatMap<AppendStoredThreadEventArgs>((row) => {
    const event = parseStoredEvent(row);
    const carried = {
      environmentId: args.environmentId,
      scope: threadScope(),
      threadId: args.threadId,
    };
    switch (event.type) {
      case "item/backgroundTask/completed":
        return [
          {
            ...carried,
            providerThreadId: event.providerThreadId,
            type: event.type,
            data: {
              providerThreadId: event.providerThreadId,
              item: event.item,
            },
          },
        ];
      case "item/delegation/completed":
        return [
          {
            ...carried,
            providerThreadId: event.providerThreadId,
            type: event.type,
            data: {
              providerThreadId: event.providerThreadId,
              item: event.item,
            },
          },
        ];
      default:
        return [];
    }
  });
}

function rewindPrepareCommandFromStart(
  start: Extract<HostDaemonCommand, { type: "thread.start" }>,
  args: {
    leaseId: string;
    retainThroughProviderCheckpoint: string;
    sourceProviderThreadId: string;
  },
): ThreadRewindPrepareCommand {
  const {
    type: _type,
    requestId: _requestId,
    input: _input,
    inputGroups: _inputGroups,
    threadStoragePath: _threadStoragePath,
    fork: _fork,
    ...context
  } = start;
  return { type: "thread.rewind.prepare", ...context, ...args };
}

export async function editThreadMessage(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    environment: Parameters<typeof requireReadyThreadEnvironment>[0] | null;
    payload: EditMessageRequest;
    senderUserId: string | null;
    thread: Thread;
  },
): Promise<EditMessageResponse> {
  const fingerprint = requestFingerprint(args.payload);
  const committed = findCommittedOperation(deps.db, {
    operationId: args.payload.operationId,
    threadId: args.thread.id,
  });
  if (committed) {
    if (committed.fingerprint !== fingerprint) {
      conflict("The edit operation id was already used for different input");
    }
    return {
      ok: true,
      operationId: args.payload.operationId,
      requestSequence: committed.requestSequence,
    };
  }
  if (
    deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(
      args.thread.id,
    )
  ) {
    conflict("Resolve the pending interaction before editing the message");
  }
  if (hasClaimedQueuedThreadMessages(deps.db, args.thread.id)) {
    conflict("Wait for queued messages being sent before editing a message");
  }
  const initialThread = getThread(deps.db, args.thread.id);
  if (!initialThread) conflict("Thread not found");
  const senderThreadId = resolveMessageSenderThreadId(deps, {
    senderThreadId: args.payload.senderThreadId,
    targetThread: initialThread,
  });
  const author = resolveDispatchAuthor({
    retrying: false,
    systemNotice: false,
    senderThreadId,
    startedOnBehalfOf: null,
  });

  const initialTarget = resolveEditableTurn(
    deps.db,
    deps,
    initialThread,
    args.payload.expectedRequestSequence,
  );
  let editableThread = await stopThreadBeforeMessageEdit(deps, {
    environment: args.environment,
    threadId: initialThread.id,
  });
  if (
    listOpenBackgroundTaskItemRowsForThread(deps.db, {
      threadId: initialThread.id,
    }).length > 0
  ) {
    if (args.environment !== null) {
      await ensureHostSessionReadyForWork(deps, {
        hostId: args.environment.hostId,
      });
      await stopThreadForCurrentState(deps, editableThread, args.environment, {
        requireStopped: true,
      });
    } else {
      const threadId = editableThread.id;
      const bridge = serverBridgeForProvider(deps, editableThread.providerId);
      for (const task of listOpenThreadBackgroundTasks(deps.db, { threadId })) {
        if (task.script && task.stoppable) {
          await bridge?.stopBackgroundScript({
            threadId,
            jobId: task.script.jobId,
          });
        }
      }
      if (listOpenThreadBackgroundTasks(deps.db, { threadId }).length > 0) {
        conflict("The background tasks did not stop before the edit");
      }
    }
    const stoppedThread = getThread(deps.db, initialThread.id);
    if (!stoppedThread) conflict("Thread not found");
    editableThread = stoppedThread;
  }
  const target = resolveEditableTurn(
    deps.db,
    deps,
    editableThread,
    initialTarget.requestSequence,
  );
  const readyEnvironment =
    args.environment === null
      ? null
      : requireReadyThreadEnvironment(args.environment);
  if (readyEnvironment !== null) {
    await ensureHostSessionReadyForWork(deps, {
      hostId: readyEnvironment.hostId,
    });
  }
  const execution = await buildExecutionOptions(deps, args.payload, {
    threadId: editableThread.id,
  });

  let stagedProviderThreadId: string | null = null;
  let rewindLeaseId: string | null = null;
  if (readyEnvironment === null) {
    const bridge = serverBridgeForProvider(deps, editableThread.providerId);
    if (!bridge?.prepareMessageEdit || target.sourceProviderThreadId === null) {
      conflict("This message has no editable server session");
    }
    try {
      const prepared = await bridge.prepareMessageEdit({
        threadId: editableThread.id,
        providerThreadId: target.sourceProviderThreadId,
        clientRequestId: target.clientRequestId,
      });
      stagedProviderThreadId = prepared.providerThreadId;
    } catch (error) {
      conflict(
        error instanceof Error
          ? error.message
          : "The provider could not prepare the edit",
      );
    }
  } else if (target.precedingProviderCheckpoint !== null) {
    if (target.sourceProviderThreadId === null) {
      conflict("This earlier turn has no provider session");
    }
    rewindLeaseId = randomUUID();
    const startCommand = await buildThreadStartCommand(deps, {
      thread: editableThread,
      fork: null,
      input: [],
      requestId: createClientTurnRequestId(),
      execution,
      permissionEscalation: resolvePermissionEscalation({
        initiator: author.initiator,
      }),
      environment: readyEnvironment,
      projectId: editableThread.projectId,
      providerId: editableThread.providerId,
      syncGeneratedTitle: false,
    });
    const prepared: HostDaemonCommandResult<"thread.rewind.prepare"> =
      await runLiveHostCommand(deps, {
        command: rewindPrepareCommandFromStart(startCommand, {
          leaseId: rewindLeaseId,
          retainThroughProviderCheckpoint: target.precedingProviderCheckpoint,
          sourceProviderThreadId: target.sourceProviderThreadId,
        }),
        hostId: readyEnvironment.hostId,
        timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
      });
    stagedProviderThreadId = prepared.providerThreadId;
  }

  let requestSequence = target.oldMaxSequence + 2;
  const discardStagedRewind =
    readyEnvironment === null ||
    stagedProviderThreadId === null ||
    rewindLeaseId === null
      ? undefined
      : async () => {
          try {
            await runLiveHostCommand(deps, {
              command: {
                type: "thread.rewind.discard",
                environmentId: readyEnvironment.id,
                threadId: editableThread.id,
                leaseId: rewindLeaseId,
              },
              hostId: readyEnvironment.hostId,
              timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
            });
          } catch (error) {
            deps.logger.warn(
              { err: error, threadId: editableThread.id },
              "Failed to discard staged message-edit rewind",
            );
          }
        };
  const {
    operationId: _operationId,
    expectedRequestSequence: _expectedRequestSequence,
    ...sendPayload
  } = args.payload;
  let cancelledRetries: QueuedThreadMessageRow[] = [];
  const beforeAppendInTransaction: SendThreadMessageTransactionPreflight = ({
    tx,
  }) => {
    if (getActivePendingInteractionForThread(tx, editableThread.id)) {
      conflict("Resolve the pending interaction before editing the message");
    }
    if (hasClaimedQueuedThreadMessages(tx, editableThread.id)) {
      conflict("Wait for queued messages being sent before editing a message");
    }
    const currentThread = getThread(tx, editableThread.id);
    if (!currentThread) conflict("Thread not found");
    if (!isMessageEditThreadQuiescent(currentThread)) {
      conflict("The thread changed while the edit was being prepared");
    }
    const currentTarget = resolveEditableTurn(
      tx,
      deps,
      currentThread,
      target.requestSequence,
    );
    if (
      currentTarget.oldMaxSequence !== target.oldMaxSequence ||
      currentTarget.currentTurnId !== target.currentTurnId
    ) {
      conflict("The thread changed while the edit was being prepared");
    }
    if (
      args.environment === null &&
      stagedProviderThreadId !== null &&
      classifyStoredProviderThreadClaim(tx, {
        threadId: editableThread.id,
        providerThreadId: stagedProviderThreadId,
      }) !== "unannounced"
    ) {
      conflict("The provider did not prepare a new session");
    }
    const carriedSettlements = listCarriedBackgroundSettlements(tx, {
      cutoffSequence: target.requestSequence,
      environmentId: editableThread.environmentId,
      oldMaxSequence: target.oldMaxSequence,
      threadId: editableThread.id,
    });
    requestSequence = target.oldMaxSequence + 2 + carriedSettlements.length;
    appendThreadEventInTransaction(tx, {
      threadId: editableThread.id,
      environmentId: editableThread.environmentId,
      type: "system/operation",
      scope: threadScope(),
      data: {
        operation: "edit_message",
        status: "completed",
        message: "Message edited",
        operationId: args.payload.operationId,
        metadata: {
          cutoffSequence: target.requestSequence,
          oldMaxSequence: target.oldMaxSequence,
          removedTurnId: target.currentTurnId,
          replacementProviderThreadId: stagedProviderThreadId,
          fingerprint,
          requestSequence,
        },
      },
    });
    cancelledRetries = deleteQueuedRetriesForThreadEventSuffixInTransaction(
      tx,
      {
        cutoffSequence: target.requestSequence,
        oldMaxSequence: target.oldMaxSequence,
        threadId: editableThread.id,
      },
    );
    deleteThreadEventSuffixInTransaction(tx, {
      cutoffSequence: target.requestSequence,
      oldMaxSequence: target.oldMaxSequence,
      threadId: editableThread.id,
    });
    emitThreadWrite(tx, "rewound", () => ({
      threadId: editableThread.id,
      from: target.requestSequence,
      to: target.oldMaxSequence,
    }));
    appendThreadEventsInTransaction(tx, carriedSettlements);
  };
  const input = [...target.leadingAgentOnlyInput, ...sendPayload.input];
  try {
    if (args.environment === null) {
      if (stagedProviderThreadId === null) conflict("Missing prepared session");
      sendServerPlacedThreadMessage(deps, {
        author,
        beforeAppendInTransaction,
        execution,
        input: labelReferencedImages(
          senderThreadId === null
            ? input
            : formatAgentThreadInput({ input, senderThreadId }),
        ),
        originPluginId: null,
        replacementProviderThreadId: stagedProviderThreadId,
        senderUserId: args.senderUserId,
        steer: null,
        systemNotice: null,
        thread: editableThread,
      });
    } else {
      await attemptDispatch(deps, {
        thread: editableThread,
        payload: { ...sendPayload, input, mode: "start" },
        source: {
          kind: "operation",
          environment: args.environment,
          beforeAppendInTransaction,
          historyReplacement: {
            forkSourceProviderThreadId: stagedProviderThreadId,
            ...(discardStagedRewind !== undefined
              ? { onCommandSettled: discardStagedRewind }
              : {}),
          },
        },
        queuePayload: { kind: "inline" },
        pluginSubmission: null,
        systemNotice: null,
        origin: null,
        originPluginId: null,
        senderUserId: args.senderUserId,
        startedOnBehalfOf: null,
        trigger: "user",
      });
    }
    deps.hub.notifyThread(
      editableThread.id,
      [
        "history-rewritten",
        ...(cancelledRetries.length > 0 ? ["queue-changed" as const] : []),
      ],
      {
        projectId: editableThread.projectId,
      },
    );
  } catch (error) {
    await discardStagedRewind?.();
    const concurrentCommit = findCommittedOperation(deps.db, {
      operationId: args.payload.operationId,
      threadId: editableThread.id,
    });
    if (!concurrentCommit || concurrentCommit.fingerprint !== fingerprint) {
      throw error;
    }
    return {
      ok: true,
      operationId: args.payload.operationId,
      requestSequence: concurrentCommit.requestSequence,
    };
  }
  for (const retry of cancelledRetries) {
    emitPluginMessageCancelled(toThreadQueuedMessage(retry));
  }
  return {
    ok: true,
    operationId: args.payload.operationId,
    requestSequence,
  };
}
