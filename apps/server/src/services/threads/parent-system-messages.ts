import { getThread } from "@bb/db";
import type {
  PromptInput,
  SystemMessageKind,
  Thread,
  ThreadQueuedMessage,
  SystemMessageSubject,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { buildExecutionOptions } from "./thread-commands.js";
import { queuedExecution, queueOf, queueReady } from "./message-queue.js";
import { runQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { sendNoticeWithoutQueue } from "./unqueued-notice.js";

interface QueueParentSystemMessageArgs {
  input: PromptInput[];
  parentThreadId: string;
  systemMessageKind: SystemMessageKind;
  systemMessageSubject: SystemMessageSubject | null;
}

export async function queueParentSystemMessage(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueParentSystemMessageArgs,
): Promise<boolean> {
  const message = await insertParentSystemMessage(deps, args);
  if (message === null) return false;
  if (message !== "sent") {
    await runQueuedMessageDispatch(deps, {
      kind: "message-ready",
      queuedMessageId: message.id,
      threadId: message.threadId,
    });
  }
  return true;
}

export async function queueParentSystemMessageWithoutDispatch(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueParentSystemMessageArgs,
): Promise<boolean> {
  return (await insertParentSystemMessage(deps, args)) !== null;
}

async function insertParentSystemMessage(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueParentSystemMessageArgs,
): Promise<ThreadQueuedMessage | "sent" | null> {
  const threadId = args.parentThreadId;
  if (!isWritableParent(getThread(deps.db, threadId))) {
    return null;
  }
  const execution = await buildExecutionOptions(deps, {}, { threadId });
  await queueReady(deps.db);
  const systemNotice = {
    kind: args.systemMessageKind,
    subject: args.systemMessageSubject,
  };
  const queue = queueOf(deps.db);
  if (queue === undefined) {
    const sent = await sendNoticeWithoutQueue(deps, {
      input: args.input,
      notice: systemNotice,
      threadId,
    });
    return sent ? "sent" : null;
  }
  return deps.db.transaction(
    (tx) =>
      isWritableParent(getThread(tx, threadId))
        ? queue.add({
            threadId,
            content: args.input,
            senderThreadId: null,
            senderUserId: null,
            execution: queuedExecution(execution),
            waitingOn: null,
            sendAt: null,
            payload: { kind: "inline" },
            systemNotice,
            deliveryMode: "steer-if-supported",
          })
        : null,
    { behavior: "immediate" },
  );
}

function isWritableParent(thread: Thread | null): thread is Thread {
  return (
    thread !== null && thread.archivedAt === null && thread.deletedAt === null
  );
}
