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
  getStoredTurnStartedSequence,
  getLatestCompletedThreadContextClearSequence,
  type DbTransaction,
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
  threadScope,
  turnScope,
  isStandaloneBuiltinClearCommand,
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
import { ompMessagePoint } from "./omp-message-point.js";
import { withThreadContextClearGuard } from "./thread-context-mutation-guard.js";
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
import { resolveMessageSenderThreadId } from "./thread-send.js";
import { attemptDispatch } from "./dispatch-attempt.js";
import { emitPluginMessageCancelled } from "../plugins/plugin-thread-events.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import {
  requestThreadStopForCurrentState,
  stopThreadForCurrentState,
} from "./thread-lifecycle.js";
import { runThreadLifecycleInTransaction } from "./lifecycle/run.js";
import { finishThreadLifecycle } from "./lifecycle/finish.js";
import { getLeadingAgentOnlyInput } from "./deferred-first-turn-context.js";
import {
  resolveThreadMessageEditRefusal,
  type ThreadMessageEditPolicyDeps,
} from "./thread-message-edit-policy.js";

type ThreadRewindPrepareCommand = Extract<
  HostDaemonCommand,
  { type: "thread.rewind.prepare" }
>;

interface EditableTurn {
  assistant?: { itemId: string; text: string; first: number };
  closeTurn?: boolean;
  earlierGroups?: PromptInput[][];
  leadingAgentOnlyInput: PromptInput[];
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
        inputGroupIndex: payload.inputGroupIndex,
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
    environment: Parameters<typeof requireReadyThreadEnvironment>[0];
    threadId: string;
  },
): Promise<Thread> {
  let thread = getThread(deps.db, args.threadId);
  if (!thread) conflict("Thread not found");
  if (isMessageEditThreadQuiescent(thread)) return thread;

  await ensureHostSessionReadyForWork(deps, {
    hostId: args.environment.hostId,
  });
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
): EditableTurn {
  const request = parseStoredTurnRequestEvent(requestRow);
  if (
    request.initiator !== "user" ||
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
  const precedingTurn = findLastRootStoredTurnStarted(db, {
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
  const precedingSessionClaim =
    precedingCompletion?.providerThreadId == null
      ? null
      : classifyStoredProviderThreadClaim(db, {
          providerThreadId: precedingCompletion.providerThreadId,
          threadId: thread.id,
        });
  if (precedingSessionClaim === "foreign") {
    conflict(
      "This earlier turn is recorded under another thread's provider session",
    );
  }
  if (precedingSessionClaim === "ambiguous") {
    conflict(
      "This earlier turn is recorded under a provider session another thread announced at the same moment",
    );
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
    currentTurnId: accepted.turnId,
    oldMaxSequence,
    precedingProviderCheckpoint,
    requestSequence: requestRow.sequence,
    sourceProviderThreadId:
      precedingTurnId === null
        ? null
        : (precedingCompletion?.providerThreadId ?? null),
  };
}

function resolveOmpEdit(
  db: DbQueryConnection,
  thread: Thread,
  sequence: number,
  payload: EditMessageRequest,
): EditableTurn {
  const point = ompMessagePoint(db, thread, sequence);
  const { request, turnId, providerThreadId } = point;
  const oldMaxSequence = getHighWaterMarks(db, [thread.id])[thread.id] ?? 0;
  if (
    wouldRemoveSharedProviderSessionClaim(db, {
      threadId: thread.id,
      oldMaxSequence,
      cutoffSequence: point.first,
    })
  ) {
    conflict("This edit would remove a shared session identity");
  }
  const base = {
    currentTurnId: turnId,
    oldMaxSequence,
    requestSequence: sequence,
    sourceProviderThreadId: providerThreadId,
  };
  if (!request) {
    const [part] = payload.input;
    if (
      !point.itemId ||
      part?.type !== "text" ||
      !part.text.trim() ||
      payload.input.length !== 1 ||
      payload.inputGroupIndex !== undefined ||
      (payload.senderThreadId && payload.senderThreadId !== thread.id)
    ) {
      conflict(
        "An assistant edit requires a single text replacement from this thread",
      );
    }
    return {
      ...base,
      leadingAgentOnlyInput: [],
      assistant: { itemId: point.itemId, text: part.text, first: point.first },
      precedingProviderCheckpoint: JSON.stringify({
        ...point.checkpoint,
        role: "assistant",
        action: "replace",
        text: part.text,
      }),
    };
  }
  if (
    request.initiator !== "user" ||
    request.senderThreadId !== null ||
    isStandaloneBuiltinClearCommand(payload.input)
  ) {
    conflict(
      "Select an editable user message and enter a replacement, not a context reset",
    );
  }
  const group =
    payload.inputGroupIndex ??
    (payload.expectedRequestSequence === undefined && request.inputGroups
      ? request.inputGroups.length - 1
      : undefined);
  if (
    group === undefined
      ? request.inputGroups !== undefined
      : !request.inputGroups?.[group]
  ) {
    conflict("Select one message from the group");
  }
  const start = getStoredTurnStartedSequence(db, {
    threadId: thread.id,
    turnId,
  });
  const closeTurn = start !== null && start < sequence;
  const previous = findLastRootStoredTurnStarted(db, {
    threadId: thread.id,
    atOrBeforeSequence: sequence - 1,
  });
  const clearedAt = getLatestCompletedThreadContextClearSequence(db, {
    threadId: thread.id,
    atOrBeforeSequence: sequence,
  });
  const fresh =
    !previous || (clearedAt !== null && previous.sequence < clearedAt);
  return {
    ...base,
    closeTurn,
    leadingAgentOnlyInput: getLeadingAgentOnlyInput(
      request.inputGroups?.[group ?? 0] ?? request.input,
    ),
    ...(group !== undefined && group > 0
      ? { earlierGroups: request.inputGroups!.slice(0, group) }
      : {}),
    sourceProviderThreadId: fresh ? null : providerThreadId,
    precedingProviderCheckpoint: fresh
      ? null
      : JSON.stringify({ ...point.checkpoint, action: "before" }),
  };
}

function resolveEditableTurn(
  db: DbQueryConnection,
  policyDeps: ThreadMessageEditPolicyDeps,
  thread: Thread,
  payload: EditMessageRequest,
  requestSequence = payload.expectedRequestSequence,
): EditableTurn {
  const refusal = resolveThreadMessageEditRefusal(policyDeps, thread);
  if (refusal !== null) {
    conflict(refusal);
  }

  if (
    payload.inputGroupIndex !== undefined &&
    (thread.providerId !== "acp-omp" || requestSequence === undefined)
  )
    conflict("Select an OMP message group");
  if (requestSequence !== undefined) {
    if (thread.providerId === "acp-omp")
      return resolveOmpEdit(db, thread, requestSequence, payload);
    const requestRow = findStoredEventRow(db, {
      afterSequence: requestSequence - 1,
      threadId: thread.id,
      type: "client/turn/requested",
    });
    if (requestRow?.sequence === requestSequence) {
      return resolveEditableTurnCandidate(db, thread, requestRow);
    }
    conflict("The thread has no editable user message");
  }

  let beforeSequence: number | null = null;
  while (true) {
    const requestRow = findLatestEditableUserTurnRequestRow(db, {
      beforeSequence,
      threadId: thread.id,
      includeSteers: thread.providerId === "acp-omp",
    });
    if (requestRow === null) break;
    beforeSequence = requestRow.sequence;
    try {
      if (thread.providerId === "acp-omp")
        return resolveOmpEdit(db, thread, requestRow.sequence, payload);
      return resolveEditableTurnCandidate(db, thread, requestRow);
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
    environment: Parameters<typeof requireReadyThreadEnvironment>[0];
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
  const { initiator } = resolveDispatchAuthor({
    retrying: false,
    systemNotice: false,
    senderThreadId,
    startedOnBehalfOf: null,
  });

  const initialTarget = resolveEditableTurn(
    deps.db,
    deps,
    initialThread,
    args.payload,
  );
  let editableThread = await stopThreadBeforeMessageEdit(deps, {
    environment: args.environment,
    threadId: initialThread.id,
  });
  if (
    initialThread.providerId === "acp-omp" ||
    listOpenBackgroundTaskItemRowsForThread(deps.db, {
      threadId: initialThread.id,
    }).length > 0
  ) {
    await ensureHostSessionReadyForWork(deps, {
      hostId: args.environment.hostId,
    });
    await stopThreadForCurrentState(deps, editableThread, args.environment, {
      requireStopped: true,
    });
    const stoppedThread = getThread(deps.db, initialThread.id);
    if (!stoppedThread) conflict("Thread not found");
    editableThread = stoppedThread;
  }
  const target = resolveEditableTurn(
    deps.db,
    deps,
    editableThread,
    args.payload,
    initialTarget.requestSequence,
  );
  const readyEnvironment = requireReadyThreadEnvironment(args.environment);
  await ensureHostSessionReadyForWork(deps, {
    hostId: readyEnvironment.hostId,
  });
  const execution = await buildExecutionOptions(deps, args.payload, {
    threadId: editableThread.id,
  });

  let stagedProviderThreadId: string | null = null;
  let rewindLeaseId: string | null = null;
  if (target.precedingProviderCheckpoint !== null) {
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
        initiator,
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
  const releaseStage = async () => {
    if (!rewindLeaseId) return;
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
    rewindLeaseId = null;
  };
  const discardStagedRewind = async () => {
    try {
      await releaseStage();
    } catch (error) {
      deps.logger.warn(
        { err: error, threadId: editableThread.id },
        "Failed to discard staged message-edit rewind",
      );
    }
  };
  const resumePrepared =
    editableThread.providerId === "acp-omp" && stagedProviderThreadId !== null;
  const {
    operationId: _operationId,
    expectedRequestSequence: _expectedRequestSequence,
    inputGroupIndex: _inputGroupIndex,
    ...sendPayload
  } = args.payload;
  let cancelledRetries: QueuedThreadMessageRow[] = [];
  const rewrite = ({ tx }: { tx: DbTransaction }) => {
    if (getActivePendingInteractionForThread(tx, editableThread.id)) {
      conflict("Resolve the pending interaction before editing the message");
    }
    if (hasClaimedQueuedThreadMessages(tx, editableThread.id)) {
      conflict("Wait for queued messages being sent before editing a message");
    }
    const currentThread = getThread(tx, editableThread.id);
    if (!currentThread) conflict("Thread not found");
    if (
      !isMessageEditThreadQuiescent(currentThread) ||
      currentThread.environmentId !== readyEnvironment.id
    ) {
      conflict("The thread changed while the edit was being prepared");
    }
    const currentTarget = resolveEditableTurn(
      tx,
      deps,
      currentThread,
      args.payload,
      target.requestSequence,
    );
    if (
      currentTarget.oldMaxSequence !== target.oldMaxSequence ||
      currentTarget.currentTurnId !== target.currentTurnId ||
      currentTarget.sourceProviderThreadId !== target.sourceProviderThreadId ||
      currentTarget.precedingProviderCheckpoint !==
        target.precedingProviderCheckpoint
    ) {
      conflict("The thread changed while the edit was being prepared");
    }
    const cutoffSequence = target.assistant?.first ?? target.requestSequence;
    const carriedSettlements = listCarriedBackgroundSettlements(tx, {
      cutoffSequence,
      environmentId: editableThread.environmentId,
      oldMaxSequence: target.oldMaxSequence,
      threadId: editableThread.id,
    });
    requestSequence =
      target.oldMaxSequence +
      2 +
      carriedSettlements.length +
      Number(resumePrepared) +
      Number(target.closeTurn === true);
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
          cutoffSequence,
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
        cutoffSequence,
        oldMaxSequence: target.oldMaxSequence,
        threadId: editableThread.id,
      },
    );
    deleteThreadEventSuffixInTransaction(tx, {
      cutoffSequence,
      oldMaxSequence: target.oldMaxSequence,
      threadId: editableThread.id,
    });
    appendThreadEventsInTransaction(tx, carriedSettlements);
    const common = {
      threadId: editableThread.id,
      environmentId: editableThread.environmentId,
      scope: turnScope(target.currentTurnId),
    };
    if (resumePrepared && stagedProviderThreadId) {
      const providerThreadId = stagedProviderThreadId;
      if (
        providerThreadId === target.sourceProviderThreadId ||
        classifyStoredProviderThreadClaim(tx, {
          threadId: editableThread.id,
          providerThreadId,
        }) !== "unannounced"
      )
        conflict("OMP did not return a new session");
      appendThreadEventInTransaction(tx, {
        ...common,
        type: "thread/identity",
        scope: threadScope(),
        providerThreadId,
        data: { providerThreadId },
      });
      if (target.assistant) {
        appendThreadEventInTransaction(tx, {
          ...common,
          type: "item/completed",
          providerThreadId,
          data: {
            providerThreadId,
            item: {
              type: "agentMessage",
              id: target.assistant.itemId,
              text: target.assistant.text,
            },
          },
        });
      }
    }
    if (target.assistant || target.closeTurn) {
      const providerThreadId = target.assistant
        ? stagedProviderThreadId
        : target.sourceProviderThreadId;
      appendThreadEventInTransaction(tx, {
        ...common,
        type: "turn/completed",
        providerThreadId,
        data: { providerThreadId, status: "completed" },
      });
    }
  };
  try {
    if (resumePrepared) await releaseStage();
    if (target.assistant) {
      const outcome = await withThreadContextClearGuard(
        editableThread.id,
        async () =>
          deps.db.transaction(
            (tx) => {
              rewrite({ tx });
              const settled = runThreadLifecycleInTransaction(
                { db: tx, hub: deps.hub, logger: deps.logger },
                editableThread.id,
                { type: "answer.edited" },
              );
              if (settled.refusal)
                conflict("The thread changed during the edit");
              return settled;
            },
            { behavior: "immediate" },
          ),
      );
      await finishThreadLifecycle(deps, outcome);
    } else {
      const input = [...target.leadingAgentOnlyInput, ...sendPayload.input];
      await attemptDispatch(deps, {
        thread: editableThread,
        payload: {
          ...sendPayload,
          input,
          ...(target.earlierGroups
            ? { inputGroups: [...target.earlierGroups, input] }
            : {}),
          mode: "start",
        },
        source: {
          kind: "operation",
          environment: args.environment,
          beforeAppendInTransaction: rewrite,
          historyReplacement: {
            forkSourceProviderThreadId: stagedProviderThreadId,
            ...(rewindLeaseId ? { onCommandSettled: discardStagedRewind } : {}),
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
    await discardStagedRewind();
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
