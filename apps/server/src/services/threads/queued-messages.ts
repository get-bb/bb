import {
  getEnvironment,
  getStoredProviderSession,
  getThread,
  type DbQueryConnection,
} from "@bb/db";
import type { Thread, ThreadQueuedMessage } from "@bb/domain";
import type { QueuedExecution } from "@get-bb/plugin/bb-only";
import type {
  CreateQueuedMessageRequest,
  UpdateQueuedMessageRequest,
} from "@bb/server-contract";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  goneThreadEnvironmentDetails,
  threadEnvironmentUnavailableDetails,
  throwThreadEnvironmentUnavailable,
} from "../lib/lifecycle-api-errors.js";
import { threadWritesHeard } from "../plugins/plugin-thread-writes.js";
import { resolvePromptAttachmentReferences } from "../projects/attachments.js";
import { threadTargetHostId } from "./dispatch-attempt.js";
import { requireQueue } from "./message-queue.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { buildExecutionOptions } from "./thread-commands.js";
import { isActiveTurnMainRunIdle } from "./thread-events.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";
import {
  countMessageSent,
  ensureThreadQueueIsWritable,
  resolveMessageSenderThreadId,
} from "./thread-send.js";

export interface CreateQueuedMessageForThreadArgs {
  payload: CreateQueuedMessageRequest;
  senderUserId: string | null;
  thread: Thread;
}

function admitQueuedMessage(
  db: DbQueryConnection,
  thread: Thread,
): { hasProviderSession: boolean } {
  ensureThreadQueueIsWritable(thread);
  const hasProviderSession =
    getStoredProviderSession(db, thread.id).kind !== "none";
  if (thread.environmentId === null) {
    if (hasProviderSession) {
      throwThreadEnvironmentUnavailable(
        threadEnvironmentUnavailableDetails("never_attached", null),
      );
    }
    return { hasProviderSession };
  }
  const environment = getEnvironment(db, thread.environmentId);
  assertThreadHostAcceptsWork(db, thread);
  const goneDetails = environment
    ? goneThreadEnvironmentDetails(environment)
    : null;
  if (goneDetails) {
    throwThreadEnvironmentUnavailable(goneDetails);
  }
  return { hasProviderSession };
}

export async function createQueuedMessageForThread(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: CreateQueuedMessageForThreadArgs,
): Promise<ThreadQueuedMessage> {
  const { payload, thread } = args;
  ensureThreadQueueIsWritable(thread);
  await threadWritesHeard(deps.db);
  const queue = requireQueue(deps.db);
  const input = await resolvePromptAttachmentReferences({
    db: deps.db,
    dataDir: deps.config.dataDir,
    input: payload.input,
    projectId: thread.projectId,
    hostId: threadTargetHostId(deps, thread),
  });
  const { model, reasoningLevel, permissionMode, serviceTier } =
    await buildExecutionOptions(deps, payload, { threadId: thread.id });
  const senderThreadId = resolveMessageSenderThreadId(deps, {
    senderThreadId: payload.senderThreadId,
    targetThread: thread,
  });
  const { currentThread, hasProviderSession, queuedMessage } =
    deps.db.transaction(
      (tx) => {
        const currentThread = getThread(tx, thread.id);
        if (!currentThread) {
          throw new ApiError(404, "thread_not_found", "Thread not found");
        }
        const { hasProviderSession } = admitQueuedMessage(tx, currentThread);
        const queuedMessage = queue.add({
          threadId: thread.id,
          content: input,
          senderThreadId,
          senderUserId: args.senderUserId,
          execution: { model, reasoningLevel, permissionMode, serviceTier },
          sendAt: null,
          payload: { kind: "inline" },
          systemNotice: null,
          deliveryMode: "queue",
        });
        return { currentThread, hasProviderSession, queuedMessage };
      },
      { behavior: "immediate" },
    );
  if (senderThreadId === null && payload.input.length > 0) {
    countMessageSent(deps, {
      isChildThread: thread.parentThreadId !== null,
      messageSource: "queued_message",
      providerId: thread.providerId,
      initiator: "user",
    });
  }
  if (
    (currentThread.status === "idle" && hasProviderSession) ||
    isActiveTurnMainRunIdle(deps, currentThread)
  ) {
    requestQueuedMessageDispatch(deps, {
      kind: "thread-ready",
      threadId: thread.id,
    });
  }
  return queuedMessage;
}

export interface ResolveQueuedMessageExecutionChangeArgs {
  expectedUpdatedAt: number;
  queuedMessageId: string;
  request: Pick<
    UpdateQueuedMessageRequest,
    "model" | "permissionMode" | "reasoningLevel" | "serviceTier"
  >;
  thread: Thread;
}

export async function resolveQueuedMessageExecutionChange(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: ResolveQueuedMessageExecutionChangeArgs,
): Promise<QueuedExecution | null> {
  const { request } = args;
  if (
    request.model === undefined &&
    request.permissionMode === undefined &&
    request.reasoningLevel === undefined &&
    request.serviceTier === undefined
  ) {
    return null;
  }
  const current = requireQueue(deps.db).get(args.queuedMessageId);
  if (
    current === null ||
    current.threadId !== args.thread.id ||
    current.state === "claimed" ||
    current.updatedAt !== args.expectedUpdatedAt
  ) {
    return null;
  }
  const resolved = await buildExecutionOptions(
    deps,
    {
      model: request.model ?? current.model,
      permissionMode: request.permissionMode ?? current.permissionMode,
      reasoningLevel: request.reasoningLevel ?? current.reasoningLevel,
      serviceTier: request.serviceTier ?? current.serviceTier,
    },
    { threadId: args.thread.id },
  );
  return {
    model: resolved.model,
    permissionMode: resolved.permissionMode,
    reasoningLevel: resolved.reasoningLevel,
    serviceTier: resolved.serviceTier,
  };
}
