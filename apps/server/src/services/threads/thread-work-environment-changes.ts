import { getEnvironment, listWorkEnvironmentIdsByThreadIds } from "@bb/db";
import { environmentHolderThreadId } from "@bb/domain";
import type { EnvironmentChangeKind } from "@bb/domain";
import type { AppDeps } from "../../types.js";

const WORK_ENVIRONMENT_LIST_CHANGE_KINDS: ReadonlySet<EnvironmentChangeKind> =
  new Set(["environment-created", "metadata-changed", "status-changed"]);

/**
 * Tells a thread's readers when the environments it made change: one is made,
 * becomes ready, or is destroyed. A thread's response lists them
 * (`workEnvironmentIds`), and nothing about the thread's own row changes when
 * they do, so without this a client would keep the list it first read.
 *
 * An environment's metadata changes far more often than the list does, so the
 * thread is told only when the list it would now read differs from the one it
 * was last told about.
 */
export function notifyThreadsOfWorkEnvironmentChanges(
  deps: Pick<AppDeps, "db" | "hub">,
): () => void {
  const toldByThreadId = new Map<string, string>();
  return deps.hub.onChangedMessage((message) => {
    if (message.entity === "thread") {
      if (
        message.id !== undefined &&
        message.changes.includes("thread-deleted")
      ) {
        toldByThreadId.delete(message.id);
      }
      return;
    }
    if (
      message.entity !== "environment" ||
      message.id === undefined ||
      !message.changes.some((change) =>
        WORK_ENVIRONMENT_LIST_CHANGE_KINDS.has(change),
      )
    ) {
      return;
    }
    const threadId = environmentHolderThreadId(
      getEnvironment(deps.db, message.id)?.heldBy ?? null,
    );
    if (threadId === null) return;
    const ids = (
      listWorkEnvironmentIdsByThreadIds(deps.db, { threadIds: [threadId] }).get(
        threadId,
      ) ?? []
    ).join(",");
    if (toldByThreadId.get(threadId) === ids) return;
    toldByThreadId.set(threadId, ids);
    deps.hub.notifyThread(threadId, ["environment-changed"]);
  });
}
