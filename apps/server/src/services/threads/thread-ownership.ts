import {
  archiveThread,
  getThread,
  listUnarchivedAssignedChildThreads,
  type DbNotifier,
  type DbTransaction,
  updateThread,
} from "@bb/db";
import type { Thread } from "@bb/domain";
import type { QueuedExecution } from "@get-bb/plugin/bb-only";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { NotificationBuffer } from "../lib/notification-buffer.js";
import { emitPluginThreadParentChanged } from "../plugins/plugin-thread-events.js";
import { queuedExecution, queueOf, queueReady } from "./message-queue.js";
import { buildExecutionOptions } from "./thread-commands.js";
import {
  appendThreadOwnershipChangeEvent,
  appendThreadOwnershipChangeEventInTransaction,
} from "./thread-events.js";

interface HandleThreadOwnershipChangeArgs {
  previousThread: Thread;
  updatedThread: Thread;
}

interface QueueThreadOwnershipNoticesArgs {
  childThread: Thread;
  nextParentThreadId: string | null;
  previousParentThreadId: string | null;
}

interface ReleaseUnarchivedChildrenFromArchivedThreadArgs {
  parentThreadId: string;
  sectionId: string | null;
}

interface ArchiveThreadAndReleaseChildrenArgs {
  threadId: string;
}

interface ThreadOwnershipTransactionDeps {
  db: DbTransaction;
  hub: DbNotifier;
}

function getWritableParent(
  deps: LoggedPendingInteractionWorkSessionDeps,
  parentThreadId: string | null,
): Thread | null {
  if (parentThreadId === null) return null;
  const parent = getThread(deps.db, parentThreadId);
  return parent && parent.archivedAt === null && parent.deletedAt === null
    ? parent
    : null;
}

async function noticeTo(
  deps: LoggedPendingInteractionWorkSessionDeps,
  parent: Thread | null,
): Promise<{ threadId: string; execution: QueuedExecution } | null> {
  if (parent === null) return null;
  const execution = await buildExecutionOptions(
    deps,
    {},
    { threadId: parent.id },
  );
  return { threadId: parent.id, execution: queuedExecution(execution) };
}

async function queueThreadOwnershipNotices(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueThreadOwnershipNoticesArgs,
): Promise<void> {
  await queueReady(deps.db);
  const [from, to] = await Promise.all(
    [args.previousParentThreadId, args.nextParentThreadId].map((id) =>
      noticeTo(deps, getWritableParent(deps, id)),
    ),
  );
  const { id, projectId, title, parentNotifications } = args.childThread;
  queueOf(deps.db)?.childMoved({
    childThread: { id, projectId, title },
    previousParentThreadId: args.previousParentThreadId,
    from: from ?? null,
    to: to ?? null,
    notifiesRemoval: parentNotifications === "auto",
  });
}

export async function handleThreadOwnershipChange(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: HandleThreadOwnershipChangeArgs,
): Promise<void> {
  const previousParentThreadId = args.previousThread.parentThreadId;
  const nextParentThreadId = args.updatedThread.parentThreadId;
  if (nextParentThreadId === previousParentThreadId) {
    return;
  }

  appendThreadOwnershipChangeEvent(deps, {
    threadId: args.updatedThread.id,
    environmentId: args.updatedThread.environmentId,
    previousParentThreadId,
    nextParentThreadId,
  });
  emitPluginThreadParentChanged(args.updatedThread, previousParentThreadId);

  try {
    await queueThreadOwnershipNotices(deps, {
      childThread: args.updatedThread,
      nextParentThreadId,
      previousParentThreadId,
    });
  } catch (error) {
    deps.logger.error(
      {
        childThreadId: args.updatedThread.id,
        nextParentThreadId,
        previousParentThreadId,
        err: error,
      },
      "Failed to queue parent ownership system messages",
    );
  }
}

function releaseUnarchivedChildrenFromArchivedThreadInTransaction(
  deps: ThreadOwnershipTransactionDeps,
  args: ReleaseUnarchivedChildrenFromArchivedThreadArgs,
): Thread[] {
  const childThreads = listUnarchivedAssignedChildThreads(deps.db, {
    parentThreadId: args.parentThreadId,
  });
  const released: Thread[] = [];

  for (const childThread of childThreads) {
    const updatedThread = updateThread(deps.db, deps.hub, childThread.id, {
      parentThreadId: null,
      sectionId: args.sectionId,
    });
    if (!updatedThread) {
      continue;
    }
    appendThreadOwnershipChangeEventInTransaction(deps, {
      threadId: updatedThread.id,
      environmentId: updatedThread.environmentId,
      previousParentThreadId: childThread.parentThreadId,
      nextParentThreadId: updatedThread.parentThreadId,
    });
    released.push(updatedThread);
  }
  return released;
}

export function archiveThreadAndReleaseChildren(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db" | "hub">,
  args: ArchiveThreadAndReleaseChildrenArgs,
): Thread | null {
  const notificationBuffer = new NotificationBuffer();
  const result = deps.db.transaction(
    (tx) => {
      const archivedThread = archiveThread(
        tx,
        notificationBuffer,
        args.threadId,
      );
      if (!archivedThread) {
        return null;
      }

      const released = releaseUnarchivedChildrenFromArchivedThreadInTransaction(
        {
          db: tx,
          hub: notificationBuffer,
        },
        {
          parentThreadId: archivedThread.id,
          sectionId: archivedThread.sectionId,
        },
      );

      return { archivedThread, released };
    },
    { behavior: "immediate" },
  );

  notificationBuffer.flushInto(deps.hub);
  if (result === null) return null;
  for (const thread of result.released) {
    emitPluginThreadParentChanged(thread, result.archivedThread.id);
  }
  return result.archivedThread;
}
